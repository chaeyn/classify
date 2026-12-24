import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  METHOD_NAMES,
  READ_METHODS,
  type MethodName,
  type Move,
} from "@chaeyn/classify-protocol";
import { movedTo } from "../join/moved.js";
import { MethodError } from "../protocol/errors.js";
import { MOVE_LIMIT_MS, MoveLock, RESTARTED, TIMED_OUT } from "./lock.js";
import { moveRecordFile, readMoveRecord } from "./record.js";

const NOW = Date.parse("2026-01-02T03:04:05.000Z");
const REQUEST = {
  id: "move-1",
  target: { device: "dev-ssh", name: "test-box" },
  reach: { kind: "ssh", host: "test-box", port: 8787 },
} as const;
const dirs: string[] = [];
const locks: MoveLock[] = [];

afterEach(() => {
  for (const lock of locks.splice(0)) lock.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("move lock", () => {
  it("writes the record beside the data directory and refuses a write", () => {
    const world = open();
    const move = world.lock.lock(REQUEST);
    expect(move).toMatchObject({ id: "move-1", phase: "locked", reason: null });
    expect(statSync(world.file).mode & 0o777).toBe(0o600);
    expect(readMoveRecord(world.file)).toMatchObject({
      version: 1,
      phase: "locked",
      devices: [],
    });
    expect(world.passed.map((entry) => entry.phase)).toEqual(["locked"]);
    expect(refusalOf(world.lock, "bot.create")).toEqual({
      code: "unavailable",
      message: "The main device is moving to test-box.",
    });
    expect(refusalOf(world.lock, "bot.list")).toBeNull();
    expect(refusalOf(world.lock, "primary.status")).toBeNull();
  });

  it("refuses every method that is not on the read list", () => {
    const world = open();
    world.lock.lock(REQUEST);
    const reads: ReadonlySet<string> = new Set(READ_METHODS);
    for (const method of METHOD_NAMES) {
      expect(refusalOf(world.lock, method)?.code, method).toBe(
        reads.has(method) ? undefined : "unavailable",
      );
    }
  });

  it("allows everything when no move holds the source", () => {
    const world = open();
    for (const method of METHOD_NAMES)
      expect(refusalOf(world.lock, method), method).toBeNull();
  });

  it("refuses a second move while one holds the source", () => {
    const world = open();
    world.lock.lock(REQUEST);
    expect(() => world.lock.lock({ ...REQUEST, id: "move-2" })).toThrow(
      "another move is in progress",
    );
  });

  it("cancels a lock older than 30 minutes and unlocks", () => {
    const world = open();
    world.lock.lock(REQUEST);
    world.clock.at = NOW + MOVE_LIMIT_MS - 1;
    expect(world.lock.refusal()).not.toBeNull();
    world.clock.at = NOW + MOVE_LIMIT_MS;
    expect(world.lock.refusal()).toBeNull();
    expect(world.lock.current()).toMatchObject({
      phase: "cancelled",
      reason: TIMED_OUT,
    });
    expect(readMoveRecord(world.file)).toMatchObject({
      phase: "cancelled",
      reason: TIMED_OUT,
    });
    expect(world.unlocked).toBe(1);
    expect(world.passed.map((entry) => entry.phase)).toEqual([
      "locked",
      "cancelled",
    ]);
  });

  it("cancels a locked move when the server starts again", () => {
    const world = open();
    world.lock.lock(REQUEST);
    world.lock.close();
    const again = open(world.dir);
    expect(again.lock.refusal()).toBeNull();
    expect(again.lock.current()).toMatchObject({
      id: "move-1",
      phase: "cancelled",
      reason: RESTARTED,
    });
    expect(readMoveRecord(world.file)).toMatchObject({
      phase: "cancelled",
      reason: RESTARTED,
    });
  });

  it("keeps a finished move as the last one at start", () => {
    const world = open();
    world.lock.lock(REQUEST);
    world.lock.cancel("stopped by a test");
    const again = open(world.dir);
    expect(again.lock.current()).toMatchObject({
      phase: "cancelled",
      reason: "stopped by a test",
    });
    expect(again.unlocked).toBe(0);
  });

  it("answers moved with the app address it kept for an ssh move, after a restart", () => {
    const world = open();
    world.lock.lock({ ...REQUEST, apps: "wss://test-box.example.ts.net:8443" });
    world.lock.carried("move-1");
    world.lock.handOver("move-1", []);
    world.lock.close();
    const record = open(world.dir).lock.handedOver();
    expect(record === null ? null : movedTo(record)).toEqual({
      name: "test-box",
      address: "wss://test-box.example.ts.net:8443",
      at: new Date(NOW).toISOString(),
    });
  });

  it("answers moved with no address for an ssh move with no app address", () => {
    const world = open();
    world.lock.lock(REQUEST);
    world.lock.carried("move-1");
    world.lock.handOver("move-1", []);
    const record = world.lock.handedOver();
    expect(record === null ? null : movedTo(record)?.address).toBeNull();
  });

  it("refuses a record file that is not a move record", () => {
    const world = open();
    writeFileSync(world.file, "{}\n");
    expect(() => open(world.dir)).toThrow("is not a valid move record");
  });
});

interface World {
  readonly dir: string;
  readonly file: string;
  readonly lock: MoveLock;
  readonly clock: { at: number };
  readonly passed: Move[];
  unlocked: number;
}

function open(existing?: string): World {
  const dir = existing ?? mkdtempSync(join(tmpdir(), "classify-move-"));
  if (existing === undefined) dirs.push(dir);
  const file = moveRecordFile(join(dir, "maru"));
  const clock = { at: NOW };
  const passed: Move[] = [];
  const world: Omit<World, "lock"> = { dir, file, clock, passed, unlocked: 0 };
  const lock = new MoveLock({
    file,
    now: () => new Date(clock.at),
    pass: (move) => passed.push(move),
    unlocked: () => {
      world.unlocked += 1;
    },
  });
  locks.push(lock);
  return Object.assign(world, { lock });
}

function refusalOf(
  lock: MoveLock,
  method: MethodName,
): { code: string; message: string } | null {
  try {
    lock.assertAllows(method);
    return null;
  } catch (error) {
    if (!(error instanceof MethodError)) throw error;
    return { code: error.code, message: error.message };
  }
}
