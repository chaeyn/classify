import { createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import type { Move, Result } from "@chaeyn/classify-protocol";
import { DaemonError } from "../daemon/errors.js";
import { readPrimary } from "../devices/devices.js";
import type { DeviceAsks } from "../join/ask.js";
import { cloudflareAccessHeaderProvider } from "../join/cloudflare-access.js";
import { connectAs, dialReach, type DialReach } from "./dial.js";
import type { MoveLock } from "./lock.js";
import { joinedKeyFile, type MoveRecord } from "./record.js";

export interface HandOverSource {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly move: MoveLock;
  readonly asks: DeviceAsks;
  readonly retire: () => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly dial?: DialReach;
}

export async function handOver(
  source: HandOverSource,
  move: Move,
): Promise<void> {
  const device = readPrimary(source.db);
  if (device === null) throw new DaemonError("internal", "no main device");
  const privateKey = createPrivateKey(
    await readFile(joinedKeyFile(source.dataDir), "utf8"),
  );
  const dialed = await (source.dial ?? dialReach)(move.reach);
  try {
    const link = await connectAs(
      dialed.url,
      { device, privateKey },
      cloudflareAccessHeaderProvider(source.dataDir, source.env ?? process.env),
    );
    try {
      const status = await link.call("primary.status", {});
      const held = status.ok
        ? (status.result as Result<"primary.status">).move
        : null;
      if (held?.id !== move.id)
        throw new DaemonError(
          "refused",
          `${move.target.name} does not hold move ${move.id}`,
        );
      if (source.move.handedOver() === null)
        source.move.handOver(move.id, pairedKeys(source.db));
      const released = await link.call("primary.release", { move: move.id });
      if (!released.ok)
        throw new DaemonError(
          "refused",
          `${move.target.name} did not take over: ${released.error.message}`,
        );
    } finally {
      await link.stop();
    }
  } finally {
    dialed.stop();
  }
  await tellJoinedDevices(source, move);
  source.retire();
}

function pairedKeys(db: DatabaseSync): MoveRecord["devices"] {
  return db
    .prepare(
      "SELECT id, public_key FROM devices WHERE public_key IS NOT NULL AND revoked_at IS NULL ORDER BY id",
    )
    .all()
    .map((row) => ({ id: String(row.id), publicKey: String(row.public_key) }));
}

async function tellJoinedDevices(
  source: HandOverSource,
  move: Move,
): Promise<void> {
  const address = move.reach.kind === "address" ? move.reach.url : null;
  const joined = source.db
    .prepare(
      "SELECT id FROM devices WHERE kind = 'joined' AND revoked_at IS NULL",
    )
    .all()
    .map((row) => String(row.id))
    .filter((id) => id !== move.target.device && source.asks.online(id));
  await Promise.allSettled(
    joined.map((id) =>
      source.asks.ask(id, "primary.moved", {
        name: move.target.name,
        address,
      }),
    ),
  );
}
