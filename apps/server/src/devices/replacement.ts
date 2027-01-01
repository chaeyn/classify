import { verify } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { text } from "../db/rows.js";
import { parsePublicKey, revokeDevice } from "./devices.js";

export function replacementMessage(device: string, publicKey: string): Buffer {
  return Buffer.from(JSON.stringify(["classify.replace-joined.v1", device, publicKey]));
}

export function retirePreviousJoin(
  db: DatabaseSync,
  device: string,
  signature: string,
  connected: (id: string) => boolean,
  actor: string,
  now: string,
): void {
  const candidates = db.prepare(
    `SELECT old.id, old.public_key, current.public_key AS new_key
     FROM devices AS current JOIN devices AS old ON old.machine_id = current.machine_id
     WHERE current.id = ? AND current.kind = 'joined' AND current.revoked_at IS NULL
       AND old.kind = 'joined' AND old.revoked_at IS NULL AND old.id <> current.id
       AND old.paired_at <= current.paired_at AND old.public_key IS NOT NULL AND current.public_key IS NOT NULL`,
  ).all(device);
  for (const row of candidates) {
    const id = text(row, "id");
    if (connected(id)) continue;
    const message = replacementMessage(device, text(row, "new_key"));
    if (!verify(null, message, parsePublicKey(text(row, "public_key")), Buffer.from(signature, "base64url"))) continue;
    revokeDevice(db, id, actor, now);
    return;
  }
}
