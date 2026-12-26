import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restoreData } from "../backup/backup.js";
import { clearBackupSchedule } from "../backup/schedule.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { DATABASE_FILENAME, FILE_MODE } from "../daemon/paths.js";
import { cloudflareAccessHeaders, resolveCloudflareAccessSync } from "../join/cloudflare-access.js";
import {
  arrivalFile,
  arriveStage,
  STAGE_KEY,
  STAGE_SEALED,
  writeArrival,
  type ArrivalRecord,
} from "./arrival.js";
import { takeMoveMembers, type Manifest } from "./bundle.js";
import { moveKeyFromPem, openEntries } from "./seal.js";
import { holding } from "./target.js";

export interface TargetService {
  readonly stop: () => Promise<void>;
  readonly start: () => Promise<void>;
}

interface ReceiveInput {
  readonly dataDir: string;
  readonly move: string;
  readonly from: string;
  readonly token: string;
  readonly service: TargetService;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
}

export async function receiveBundle(
  input: ReceiveInput,
): Promise<ArrivalRecord> {
  const holds = holding(input.dataDir);
  if (holds === "primary")
    throw new DaemonError(
      "refused",
      "this computer already holds a main device with its own data. Classify never overwrites it.",
    );
  if (holds === "joined")
    throw new DaemonError(
      "refused",
      "this computer is a joined device. A move to a joined device is not built yet.",
    );
  const stage = arriveStage(input.dataDir);
  const key = moveKeyFromPem(await readStageKey(stage));
  const bundle = join(stage, "bundle.tar");
  await download(input, bundle);
  const result: { arrival?: ArrivalRecord } = {};
  try {
    await input.service.stop();
    await restoreData({
      dataDir: input.dataDir,
      file: bundle,
      beforePublish: async (restored) => {
        const { manifest, sealed } = await takeMoveMembers(restored);
        if (manifest.move.id !== input.move)
          throw new DaemonError(
            "refused",
            `the bundle is for move ${manifest.move.id}, not ${input.move}`,
          );
        await keepSealed(stage, manifest, sealed, key.privateKey);
        applyRowChanges(join(restored, DATABASE_FILENAME), manifest);
        const arrival: ArrivalRecord = {
          version: 1,
          held: true,
          move: { ...manifest.move, phase: "carried" },
          source: manifest.source.device,
          counts: manifest.counts,
          sealKey: sealed === null ? null : manifest.sealKey,
        };
        writeArrival(arrivalFile(restored), arrival);
        result.arrival = arrival;
      },
    });
  } finally {
    await rm(bundle, { force: true });
  }
  if (result.arrival === undefined)
    throw new DaemonError("internal", "the bundle was not restored");
  await input.service.start();
  return result.arrival;
}

async function readStageKey(stage: string): Promise<string> {
  try {
    return await readFile(join(stage, STAGE_KEY), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT")
      throw new DaemonError(
        "refused",
        "no move is prepared here. Run classify primary prepare first.",
      );
    throw error;
  }
}

async function download(input: ReceiveInput, file: string): Promise<void> {
  const access = resolveCloudflareAccessSync(input.dataDir, input.env ?? process.env);
  const accessHeaders = cloudflareAccessHeaders(input.from, access);
  const response = await (input.fetch ?? globalThis.fetch)(input.from, {
    headers: { authorization: `Bearer ${input.token}`, ...(accessHeaders ?? {}) },
  });
  if (!response.ok)
    throw new DaemonError(
      "refused",
      `the source refused the bundle (HTTP ${String(response.status)})`,
    );
  await writeFile(file, Buffer.from(await response.arrayBuffer()), {
    mode: FILE_MODE,
  });
}

async function keepSealed(
  stage: string,
  manifest: Manifest,
  sealed: Buffer | null,
  privateKey: Parameters<typeof openEntries>[2],
): Promise<void> {
  if (sealed === null) return;
  if (manifest.sealKey === null)
    throw new DaemonError("refused", "the bundle has secrets but no seal key");
  openEntries(sealed, manifest.sealKey, privateKey, manifest.move.id).clear();
  await writeFile(join(stage, STAGE_SEALED), sealed, { mode: FILE_MODE });
}

function applyRowChanges(database: string, manifest: Manifest): void {
  const db = new DatabaseSync(database);
  try {
    const now = new Date().toISOString();
    withTransaction(db, () => {
      const source = db
        .prepare(
          "UPDATE devices SET kind = 'joined', public_key = ? WHERE id = ? AND kind = 'primary'",
        )
        .run(manifest.source.publicKey, manifest.source.device);
      const target = db
        .prepare(
          "UPDATE devices SET kind = 'primary', public_key = NULL, ssh_alias = NULL WHERE id = ? AND revoked_at IS NULL",
        )
        .run(manifest.move.target.device);
      if (source.changes !== 1 || target.changes !== 1)
        throw new DaemonError(
          "refused",
          "the bundle does not name this move's devices",
        );
      appendEvent(db, {
        type: "device",
        ref: manifest.source.device,
        createdAt: now,
      });
      appendEvent(db, {
        type: "device",
        ref: manifest.move.target.device,
        createdAt: now,
      });
      clearBackupSchedule(db);
    });
  } finally {
    db.close();
  }
}
