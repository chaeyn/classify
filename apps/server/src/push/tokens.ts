import type { DatabaseSync } from "node:sqlite";
import { PUSH_ENVIRONMENTS, type Params, type PushEnvironment } from "@chaeyn/classify-protocol";
import { int, text } from "../db/rows.js";

export interface PushTarget {
  readonly device: string;
  readonly token: string;
  readonly environment: PushEnvironment;
  readonly topic: string;
  readonly preview: boolean;
}

export function registerPush(db: DatabaseSync, device: string, params: Params<"push.register">, now: string): void {
  db.prepare(
    `INSERT INTO push_tokens (device_id, token, environment, topic, preview, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (device_id) DO UPDATE SET
       token = excluded.token, environment = excluded.environment, topic = excluded.topic,
       preview = excluded.preview, updated_at = excluded.updated_at`,
  ).run(device, params.token, params.environment, params.topic, params.preview ? 1 : 0, now);
}

export function dropPushToken(db: DatabaseSync, device: string, token?: string): void {
  if (token === undefined) db.prepare("DELETE FROM push_tokens WHERE device_id = ?").run(device);
  else db.prepare("DELETE FROM push_tokens WHERE device_id = ? AND token = ?").run(device, token);
}

export function listPushTargets(db: DatabaseSync): PushTarget[] {
  return db
    .prepare(
      `SELECT push_tokens.device_id, token, environment, topic, preview FROM push_tokens
       JOIN devices ON devices.id = push_tokens.device_id
       WHERE devices.kind = 'client' AND devices.revoked_at IS NULL
       ORDER BY push_tokens.device_id`,
    )
    .all()
    .flatMap((row) => {
      const environment = PUSH_ENVIRONMENTS.find((item) => item === text(row, "environment"));
      if (environment === undefined) return [];
      return [{ device: text(row, "device_id"), token: text(row, "token"), environment, topic: text(row, "topic"), preview: int(row, "preview") === 1 }];
    });
}
