import {
  isReadMethod,
  type MethodName,
  type Move,
  type MovePhase,
  type Reach,
} from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { readArrival, writeArrival, type ArrivalRecord } from "./arrival.js";
import {
  readMoveRecord,
  toMove,
  writeMoveRecord,
  type MoveRecord,
} from "./record.js";

export const STOOD_DOWN =
  "This device stopped acting as the main device. The main device went back to the computer it moved from.";

const TARGET_METHODS: ReadonlySet<MethodName> = new Set([
  "primary.release",
  "primary.abandon",
]);

export const MOVE_LIMIT_MS = 30 * 60_000;

export const RESTARTED = "Classify Server restarted during the move.";
export const TIMED_OUT = "The move took longer than 30 minutes.";

export const KEEP_MS = 7 * 24 * 60 * 60_000;

const HOLDING: ReadonlySet<MovePhase> = new Set(["locked", "carried"]);

const REFUSING: ReadonlySet<MovePhase> = new Set([...HOLDING, "handed-over"]);

interface MoveLockOptions {
  readonly file: string;
  readonly arrivalFile?: string;
  readonly now: () => Date;
  readonly pass: (move: Move) => void;
  readonly unlocked: () => void;
}

interface LockRequest {
  readonly id: string;
  readonly target: { readonly device: string; readonly name: string };
  readonly reach: Reach;
  readonly apps?: string | null;
}

export class MoveLock {
  readonly #options: MoveLockOptions;
  #record: MoveRecord | null;
  #arrival: ArrivalRecord | null;
  readonly #arrivalFile: string | null;
  #timer: NodeJS.Timeout | null = null;

  constructor(options: MoveLockOptions) {
    this.#options = options;
    this.#record = readMoveRecord(options.file);
    this.#arrivalFile = options.arrivalFile ?? null;
    this.#arrival =
      this.#arrivalFile === null ? null : readArrival(this.#arrivalFile);
    if (this.#holding()) this.cancel(RESTARTED);
  }

  current(): Move | null {
    this.#expire();
    if (this.#record !== null) return toMove(this.#record);
    return this.#arrival?.move ?? null;
  }

  arrival(): ArrivalRecord | null {
    return this.#arrival?.held === true ? this.#arrival : null;
  }

  refusal(): string | null {
    this.#expire();
    if (this.#arrival?.held === true)
      return this.#arrival.move.phase === "reverted"
        ? STOOD_DOWN
        : "This device holds a copy of the main device and waits for the hand-over.";
    const record = this.#record;
    if (record === null || !REFUSING.has(record.phase)) return null;
    return record.phase === "handed-over"
      ? `The main device moved to ${record.target.name}.`
      : `The main device is moving to ${record.target.name}.`;
  }

  assertAllows(method: MethodName): void {
    if (isReadMethod(method)) return;
    if (TARGET_METHODS.has(method) && this.#arrival !== null) return;
    const refusal = this.refusal();
    if (refusal !== null) throw new MethodError("unavailable", refusal);
  }

  lock(request: LockRequest): Move {
    this.#expire();
    if (this.#holding())
      throw new MethodError("conflict", "another move is in progress");
    const record: MoveRecord = {
      version: 1,
      id: request.id,
      target: request.target,
      reach: request.reach,
      ...(request.apps ? { apps: request.apps } : {}),
      phase: "locked",
      startedAt: this.#options.now().toISOString(),
      handedOverAt: null,
      keepUntil: null,
      copyDeletedAt: null,
      devices: [],
      reason: null,
    };
    this.#write(record);
    this.#timer = setTimeout(() => {
      this.#expire();
    }, MOVE_LIMIT_MS);
    this.#timer.unref();
    return toMove(record);
  }

  carried(id: string): void {
    const record = this.#record;
    if (record?.id !== id || record.phase !== "locked") return;
    this.#write({ ...record, phase: "carried" });
  }

  handedOver(): MoveRecord | null {
    return this.#record?.phase === "handed-over" ? this.#record : null;
  }

  handOver(id: string, devices: MoveRecord["devices"]): void {
    const record = this.#record;
    if (record?.id !== id || record.phase !== "carried")
      throw new MethodError("conflict", `move ${id} is not carried`);
    this.#clearTimer();
    const now = this.#options.now();
    this.#write({
      ...record,
      phase: "handed-over",
      handedOverAt: now.toISOString(),
      keepUntil: new Date(now.getTime() + KEEP_MS).toISOString(),
      devices,
    });
  }

  release(id: string, caller: string): Move {
    const arrival = this.#fromSource(id, caller);
    if (arrival.move.phase === "reverted")
      throw new MethodError("conflict", STOOD_DOWN);
    if (!arrival.held) return arrival.move;
    const move: Move = {
      ...arrival.move,
      phase: "handed-over",
      handedOverAt: this.#options.now().toISOString(),
    };
    this.#arrive({ ...arrival, held: false, move });
    this.#options.unlocked();
    return move;
  }

  abandon(id: string, caller: string): Move {
    const arrival = this.#fromSource(id, caller);
    if (arrival.move.phase === "reverted") return arrival.move;
    const move: Move = { ...arrival.move, phase: "reverted" };
    this.#arrive({ ...arrival, held: true, move });
    return move;
  }

  #fromSource(id: string, caller: string): ArrivalRecord {
    const arrival = this.#arrival;
    if (arrival?.move.id !== id)
      throw new MethodError("not_found", `this device holds no move ${id}`);
    if (caller !== arrival.source)
      throw new MethodError(
        "forbidden",
        "only the device the main device moved from may do this",
      );
    return arrival;
  }

  #arrive(arrival: ArrivalRecord): void {
    if (this.#arrivalFile === null)
      throw new MethodError("internal", "this daemon keeps no arrival record");
    writeArrival(this.#arrivalFile, arrival);
    this.#arrival = arrival;
    this.#options.pass(arrival.move);
  }

  cancel(reason: string): void {
    const record = this.#record;
    if (record === null || !HOLDING.has(record.phase)) return;
    this.#clearTimer();
    this.#write({ ...record, phase: "cancelled", reason });
    this.#options.unlocked();
  }

  close(): void {
    this.#clearTimer();
  }

  #holding(): boolean {
    return this.#record !== null && HOLDING.has(this.#record.phase);
  }

  #expire(): void {
    const record = this.#record;
    if (record === null || !HOLDING.has(record.phase)) return;
    if (
      this.#options.now().getTime() - Date.parse(record.startedAt) >=
      MOVE_LIMIT_MS
    )
      this.cancel(TIMED_OUT);
  }

  #write(record: MoveRecord): void {
    writeMoveRecord(this.#options.file, record);
    this.#record = record;
    this.#options.pass(toMove(record));
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
