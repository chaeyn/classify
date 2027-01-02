import { sign, type KeyObject } from "node:crypto";
import { helloSignedText, parseJson, PROTOCOL_VERSION, type KeyPairingLink } from "@chaeyn/classify-protocol";
import { generateNoiseKeypair } from "@chaeyn/classify-protocol/connect";
import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { ensureLayout, socketIsLive } from "../daemon/listen.js";
import { DATABASE_FILENAME, DIRECTORY_MODE, dataPaths } from "../daemon/paths.js";
import { replacementMessage } from "../devices/replacement.js";
import { dialReach, type DialReach } from "../primary/dial.js";
import { dialKeyReach } from "../connect/dial.js";
import { SECRETS_FILENAME } from "../secrets/names.js";
import {
  CLOUDFLARE_ACCESS_FILENAME,
  cloudflareAccessFromEnv,
  cloudflareAccessHeaders,
  readCloudflareAccessSync,
  writeCloudflareAccess,
  type CloudflareAccess,
} from "./cloudflare-access.js";
import { DEVICE_KEY_FILENAME, JOIN_FILENAME, newDeviceKey, readDeviceKey, readJoin, writeJoined, type JoinRecord } from "./files.js";
import { pairWithPrimary } from "./pair.js";
import { parseJoinReach, parsePrimary, reachText } from "./primary.js";

export const HOLDS_CONVERSATIONS = "This Mac holds conversations. Move the main device in Settings → Devices instead.";
export const SERVER_RUNNING = "Classify Server is running for this data directory. Stop it before you join again.";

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
  readonly env?: NodeJS.ProcessEnv;
  readonly link?: KeyPairingLink;
}

interface Entered {
  readonly record: JoinRecord;
  readonly movedTo: string | null;
}

export async function enterJoined(input: EnterInput): Promise<Entered> {
  const paths = dataPaths(input.dataDir);
  if (await socketIsLive(paths.socketPath)) throw new DaemonError("running", SERVER_RUNNING);
  if (holdsConversation(paths.databasePath)) throw new DaemonError("refused", HOLDS_CONVERSATIONS);
  const env = input.env ?? process.env;
  const fromEnv = cloudflareAccessFromEnv(env);
  const existing = await readJoin(paths.root).catch(() => null);
  const targetPrimary = targetPrimaryOf(input.join, input.link);
  const reuseDiskAccess =
    fromEnv.source === "none" &&
    (existing === null || (targetPrimary !== null && existing.primary === targetPrimary));
  const access =
    fromEnv.source === "env"
      ? fromEnv.access
      : reuseDiskAccess
        ? readCloudflareAccessSync(paths.root)
        : undefined;
  const paired = await pairJoined({
    join: input.join,
    code: input.code,
    fetch: input.fetch,
    ...(access === undefined ? {} : { access }),
    ...(input.link === undefined ? {} : { link: input.link }),
  });
  await ensureLayout(paths);
  const previous = existing === null ? null : await readDeviceKey(paths.root, existing.publicKey).catch(() => null);
  const record = previous === null ? paired.record : {
    ...paired.record,
    previousSignature: sign(null, replacementMessage(paired.record.device, paired.record.publicKey), previous).toString("base64url"),
  };
  const movedTo = await moveAside(paths.root, input.now, !reuseDiskAccess);
  await saveJoined(paths.root, { ...paired, record });
  if (fromEnv.source === "env" && fromEnv.access !== undefined) {
    await writeCloudflareAccess(paths.root, fromEnv.access);
  }
  return { record, movedTo };
}

function targetPrimaryOf(join: string, link?: KeyPairingLink): string | null {
  if (link !== undefined) return `maru://${link.server}`;
  try {
    const reach = parseJoinReach(join);
    return reach.kind === "ssh" ? reachText(reach) : parsePrimary(join).origin;
  } catch {
    return null;
  }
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

async function moveAside(root: string, now: string, includeAccess: boolean): Promise<string | null> {
  const candidates = includeAccess ? [...REPLACED, CLOUDFLARE_ACCESS_FILENAME] : [...REPLACED];
  const present = candidates.filter((name) => existsSync(join(root, name)));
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
  readonly link?: KeyPairingLink;
  readonly access?: CloudflareAccess;
}

interface Paired {
  readonly record: JoinRecord;
  readonly privateKey: KeyObject;
}

export async function pairJoined(input: PairJoinedInput): Promise<Paired> {
  if (input.link !== undefined) return pairJoinedByLink(input.link);
  const reach = parseJoinReach(input.join);
  const primary = reach.kind === "ssh" ? reachText(reach) : parsePrimary(input.join).origin;
  const dialed = await (input.dial ?? dialReach)(reach);
  try {
    const key = newDeviceKey();
    const target = parsePrimary(reach.kind === "ssh" ? dialed.url : input.join);
    const headers = cloudflareAccessHeaders(target.httpOrigin, input.access);
    const device = await pairWithPrimary({
      primary: target,
      code: input.code,
      publicKey: key.publicKey,
      name: deviceName(),
      fetch: input.fetch,
      ...(headers === undefined ? {} : { headers }),
    });
    return { record: { primary, device, publicKey: key.publicKey, lastSeq: null }, privateKey: key.privateKey };
  } finally {
    dialed.stop();
  }
}

async function pairJoinedByLink(link: KeyPairingLink): Promise<Paired> {
  const key = newDeviceKey();
  const noise = generateNoiseKeypair();
  const session = await dialKeyReach(
    { kind: "key", server: link.server, publicKey: link.publicKey, relays: [link.relay] },
    key.privateKey,
    noise,
  );
  const answer = new Promise<{ device?: string; error?: string }>((resolve, reject) => {
    let device: string | null = null;
    const timer = setTimeout(() => { reject(new DaemonError("unreachable", "the main device did not answer the pairing")); }, 30_000);
    session.onmessage = (channel, data) => {
      if (channel !== 0) return;
      const json = parseJson(new TextDecoder().decode(data));
      if (!json.ok) return;
      const body = json.value;
      if (typeof body !== "object" || body === null) return;
      if ("pair" in body) {
        const pair = body.pair;
        if (typeof pair !== "object" || pair === null) return;
        if ("device" in pair && typeof pair.device === "string") device = pair.device;
        else if ("error" in pair && typeof pair.error === "string") {
          clearTimeout(timer);
          resolve({ error: pair.error });
        }
        return;
      }
      if ("event" in body && body.event === "challenge" && device !== null) {
        const data = "data" in body ? body.data : null;
        const nonce =
          typeof data === "object" && data !== null && "nonce" in data && typeof data.nonce === "string"
            ? data.nonce
            : null;
        if (nonce === null) return;
        const signature = sign(null, Buffer.from(helloSignedText(nonce), "utf8"), key.privateKey).toString(
          "base64url",
        );
        session.send(
          0,
          new TextEncoder().encode(
            JSON.stringify({
              id: 1,
              method: "hello",
              params: { protocol: PROTOCOL_VERSION, device, signature, lastSeq: null },
            }),
          ),
        );
        return;
      }
      if ("id" in body && body.id === 1) {
        clearTimeout(timer);
        if ("ok" in body && body.ok === true && device !== null) resolve({ device });
        else resolve({ error: "the main device refused the hello" });
      }
    };
    session.onclose = (code, reason) => {
      clearTimeout(timer);
      reject(new DaemonError("unreachable", `the pairing session closed (${String(code)} ${reason})`));
    };
  });
  session.send(
    0,
    new TextEncoder().encode(
      JSON.stringify({
        pair: { code: link.code, publicKey: key.publicKey, name: deviceName(), kind: "joined" },
      }),
    ),
  );
  const result = await answer;
  session.close();
  if (result.device === undefined) {
    throw new DaemonError("refused", result.error ?? "the main device refused the pairing code");
  }
  return {
    record: {
      primary: `maru://${link.server}`,
      device: result.device,
      publicKey: key.publicKey,
      lastSeq: null,
      reaches: [{ kind: "key", server: link.server, publicKey: link.publicKey, relays: [link.relay] }],
    },
    privateKey: key.privateKey,
  };
}

export async function saveJoined(root: string, paired: Paired): Promise<void> {
  await writeJoined(root, paired.record, paired.privateKey);
}

function deviceName(): string {
  const name = hostname().trim().slice(0, 200);
  return name.length > 0 ? name : "joined device";
}
