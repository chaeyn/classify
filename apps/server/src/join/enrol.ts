import type { KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { ensureLayout, socketIsLive } from "../daemon/listen.js";
import { DATABASE_FILENAME, DIRECTORY_MODE, dataPaths } from "../daemon/paths.js";
import { dialReach, type DialReach } from "../primary/dial.js";
import { SECRETS_FILENAME } from "../secrets/names.js";
import { DEVICE_KEY_FILENAME, JOIN_FILENAME, newDeviceKey, writeJoined, type JoinRecord } from "./files.js";
import { pairWithPrimary } from "./pair.js";
import { parseJoinReach, parsePrimary, reachText } from "./primary.js";

export const HOLDS_CONVERSATIONS = "This Mac holds conversations. Move the main device in Settings → Devices instead.";
export const SERVER_RUNNING = "Maru Server is running for this data directory. Stop it before you join again.";

const REPLACED = [
  DATABASE_FILENAME,
  `${DATABASE_FILENAME}-wal`,
  `${DATABASE_FILENAME}-shm`,
  SECRETS_FILENAME,
  JOIN_FILENAME,
  DEVICE_KEY_FILENAME,
] as const;

interface EnterInput {
  readonly dataDir: string;
  readonly join: string;
  readonly code: string;
  readonly now: string;
  readonly fetch: typeof fetch;
}

interface Entered {
  readonly record: JoinRecord;
  readonly movedTo: string | null;
}

export async function enterJoined(input: EnterInput): Promise<Entered> {
  const paths = dataPaths(input.dataDir);
  if (await socketIsLive(paths.socketPath)) throw new DaemonError("running", SERVER_RUNNING);
  if (holdsConversation(paths.databasePath)) throw new DaemonError("refused", HOLDS_CONVERSATIONS);
  const paired = await pairJoined({ join: input.join, code: input.code, fetch: input.fetch });
  await ensureLayout(paths);
  const movedTo = await moveAside(paths.root, input.now);
  await saveJoined(paths.root, paired);
  return { record: paired.record, movedTo };
}

function holdsConversation(databasePath: string): boolean {
  if (!existsSync(databasePath)) return false;
  const db = new DatabaseSync(databasePath, { timeout: 5_000 });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversations'").get();
    return table !== undefined && db.prepare("SELECT 1 FROM conversations LIMIT 1").get() !== undefined;
  } finally {
    db.close();
  }
}

async function moveAside(root: string, now: string): Promise<string | null> {
  const present = REPLACED.filter((name) => existsSync(join(root, name)));
  if (present.length === 0) return null;
  const aside = join(root, `before-join-${now.replaceAll(/[-:]/g, "")}`);
  await mkdir(aside, { mode: DIRECTORY_MODE });
  for (const name of present) {
    try {
      await rename(join(root, name), join(aside, name));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
  return aside;
}

interface PairJoinedInput {
  readonly join: string;
  readonly code: string;
  readonly fetch: typeof fetch;
  readonly dial?: DialReach;
}

interface Paired {
  readonly record: JoinRecord;
  readonly privateKey: KeyObject;
}

export async function pairJoined(input: PairJoinedInput): Promise<Paired> {
  const reach = parseJoinReach(input.join);
  const primary = reach.kind === "ssh" ? reachText(reach) : parsePrimary(input.join).origin;
  const dialed = await (input.dial ?? dialReach)(reach);
  try {
    const key = newDeviceKey();
    const device = await pairWithPrimary({
      primary: parsePrimary(reach.kind === "ssh" ? dialed.url : input.join),
      code: input.code,
      publicKey: key.publicKey,
      name: deviceName(),
      fetch: input.fetch,
    });
    return { record: { primary, device, publicKey: key.publicKey, lastSeq: null }, privateKey: key.privateKey };
  } finally {
    dialed.stop();
  }
}

export async function saveJoined(root: string, paired: Paired): Promise<void> {
  await writeJoined(root, paired.record, paired.privateKey);
}

function deviceName(): string {
  const name = hostname().trim().slice(0, 200);
  return name.length > 0 ? name : "joined device";
}
