import type { DatabaseSync } from "node:sqlite";
import type {
  Agent,
  Device,
  MoveBlocker,
  MoveSignIn,
  Params,
  Result,
} from "@chaeyn/classify-protocol";
import { hasBackupFolder } from "../backup/schedule.js";
import { listAgents } from "../agents/agents.js";
import { int, text } from "../db/rows.js";
import { listDevices, readDevice } from "../devices/devices.js";
import { MethodError } from "../protocol/errors.js";

export interface CheckSource {
  readonly db: DatabaseSync;
  readonly now: () => Date;
  readonly secretsLocked: boolean;
  readonly moving: string | null;
}

export type MoveCheck = Omit<Result<"primary.check">, "secrets">;

export function checkMove(
  source: CheckSource,
  params: Params<"primary.check">,
): MoveCheck {
  const target = readDevice(source.db, params.target);
  if (target === null || target.revoked)
    throw new MethodError("not_found", `no device ${params.target}`);
  const devices = listDevices(source.db).filter((device) => !device.revoked);
  const primary = devices.find((device) => device.kind === "primary");
  return {
    blockers: [...sourceBlockers(source), ...targetBlockers(target)],
    notes: notes(source.db, devices, target),
    signIns: signIns(
      primary === undefined ? [] : listAgents(source.db, primary.id),
      listAgents(source.db, target.id),
    ),
  };
}

function sourceBlockers(source: CheckSource): MoveBlocker[] {
  return [
    ...activeTurns(source.db),
    ...pendingApprovals(source.db, source.now().toISOString()),
    ...activeWorkers(source.db),
    ...(source.moving === null
      ? []
      : [blocker("Another move is in progress.")]),
    ...(source.secretsLocked
      ? [blocker("The secret store is locked. Run classify unlock first.")]
      : []),
  ];
}

function activeTurns(db: DatabaseSync): MoveBlocker[] {
  return db
    .prepare(
      `SELECT t.id, t.queued, b.name FROM turns t
       JOIN conversations c ON c.id = t.conversation_id JOIN bots b ON b.id = c.bot_id
       WHERE t.status = 'running' AND t.trigger != 'worker-stream' ORDER BY t.started_at, t.id`,
    )
    .all()
    .map((row) => {
      const state = int(row, "queued") === 1 ? "queued" : "running";
      return blocker(
        `Turn ${text(row, "id")} of ${text(row, "name")} is ${state}.`,
      );
    });
}

function pendingApprovals(db: DatabaseSync, nowIso: string): MoveBlocker[] {
  return db
    .prepare(
      `SELECT a.summary, b.name FROM approvals a JOIN bots b ON b.id = a.bot_id
       WHERE a.status = 'pending' AND a.expires_at > ? ORDER BY a.expires_at, a.id`,
    )
    .all(nowIso)
    .map((row) =>
      blocker(
        `${text(row, "name")} waits for an approval: ${text(row, "summary")}`,
      ),
    );
}

function activeWorkers(db: DatabaseSync): MoveBlocker[] {
  return db
    .prepare(
      `SELECT w.id, w.title, w.status, b.name FROM workers w JOIN bots b ON b.id = w.bot_id
       WHERE w.status IN ('running', 'waiting', 'blocked') ORDER BY w.started_at, w.id`,
    )
    .all()
    .map((row) =>
      blocker(
        `Worker ${text(row, "id")} (${text(row, "title")}) of ${text(row, "name")} is ${text(row, "status")}.`,
      ),
    );
}

function targetBlockers(target: Device): MoveBlocker[] {
  if (target.kind === "primary")
    return [
      { on: "target", text: `${target.name} is already the main device.` },
    ];
  if (target.kind === "client")
    return [
      {
        on: "target",
        text: `${target.name} is an app, not a computer that runs Classify Server.`,
      },
    ];
  if (target.kind === "joined" && target.state !== "online")
    return [{ on: "target", text: `${target.name} is offline.` }];
  return [];
}

function notes(db: DatabaseSync, devices: readonly Device[], target: Device): string[] {
  const lines = devices.flatMap((device) => {
    if (device.id === target.id) return [];
    if (device.kind === "client")
      return [`${device.name} asks once before it switches to ${target.name}.`];
    if (device.kind === "joined" && device.state !== "online") {
      return [
        `${device.name} is offline and will not follow by itself. Run classify primary follow there.`,
      ];
    }
    return [];
  });
  if (!hasBackupFolder(db)) return lines;
  return [...lines, `Choose a backup folder on ${target.name}.`];
}

function signIns(
  source: readonly Agent[],
  target: readonly Agent[],
): MoveSignIn[] {
  const names = [
    ...new Set([...source, ...target].map((agent) => agent.name)),
  ].sort();
  return names.map((name) => {
    const from = source.find((agent) => agent.name === name) ?? null;
    const to = target.find((agent) => agent.name === name) ?? null;
    return {
      name,
      source:
        from === null
          ? null
          : { version: from.version, signedIn: from.signedIn },
      target:
        to === null ? null : { version: to.version, signedIn: to.signedIn },
      signInAfter: from?.signedIn === true && to?.signedIn !== true,
    };
  });
}

function blocker(reason: string): MoveBlocker {
  return { on: "source", text: reason };
}
