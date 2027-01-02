import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmod, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { array, base64url, id, integer, nullable, object, parse, parseJson, reach, string, type ConnectInfo, type Infer, type Reach } from "@chaeyn/classify-protocol";
import { fromBase64url, generateNoiseKeypair, noiseKeypairFromPrivate, type NoiseKeypair } from "@chaeyn/classify-protocol/connect";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { parseJoinReach } from "./primary.js";
import { FILE_MODE } from "../daemon/paths.js";

export const JOIN_FILENAME = "join.json";
export const DEVICE_KEY_FILENAME = "device.key";
export const DEVICE_NOISE_KEY_FILENAME = "device-noise.key";

const joinRecord = object(
  {
    primary: string({ min: 1, max: 2048 }),
    device: id,
    publicKey: base64url,
    lastSeq: nullable(integer({ min: 0 })),
  },
  { reach, reaches: array(reach, { max: 20 }), previousSignature: base64url },
);

export type JoinRecord = Infer<typeof joinRecord>;

export function joinReaches(record: JoinRecord): Reach[] {
  if (record.reaches !== undefined) return [...record.reaches];
  if (record.reach !== undefined) return [record.reach];
  try {
    return [parseJoinReach(record.primary)];
  } catch {
    return [];
  }
}

export function withKeyReach(record: JoinRecord, info: ConnectInfo): JoinRecord {
  const reaches = joinReaches(record);
  if (reaches.some((reach) => reach.kind === "key" && reach.server === info.server)) return record;
  const key: Reach = {
    kind: "key",
    server: info.server,
    publicKey: info.publicKey,
    relays: [...info.relays],
  };
  return {
    ...record,
    reaches: [...reaches.filter((reach) => reach.kind !== "key" || reach.server !== info.server), key],
  };
}

export interface DeviceKey {
  readonly publicKey: string;
  readonly privateKey: KeyObject;
}

export function joinFile(root: string): string {
  return join(root, JOIN_FILENAME);
}

function deviceKeyFile(root: string): string {
  return join(root, DEVICE_KEY_FILENAME);
}

export async function readJoin(root: string): Promise<JoinRecord | null> {
  let text: string;
  try {
    text = await readFile(joinFile(root), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  const json = parseJson(text);
  const parsed = json.ok ? parse(joinRecord, json.value) : null;
  if (parsed === null || !parsed.ok) throw new DaemonError("refused", `${JOIN_FILENAME} is not a valid join record`);
  return parsed.value;
}

export async function writeJoin(root: string, record: JoinRecord): Promise<void> {
  const onDisk = await readJoin(root);
  if (onDisk !== null && onDisk.publicKey !== record.publicKey) {
    throw new DaemonError("refused", `${JOIN_FILENAME} on disk names another device key; leaving it as it is`);
  }
  await replaceFile(joinFile(root), joinText(record));
}

export async function writeJoined(root: string, record: JoinRecord, key: KeyObject): Promise<void> {
  if ((await readJoin(root)) !== null) throw new DaemonError("refused", `${JOIN_FILENAME} already exists`);
  const keyTemporary = await writeTemporary(deviceKeyFile(root), key.export({ format: "pem", type: "pkcs8" }));
  const joinTemporary = await writeTemporary(joinFile(root), joinText(record));
  await rename(keyTemporary, deviceKeyFile(root));
  await rename(joinTemporary, joinFile(root));
  await readDeviceNoiseKey(root);
}

function joinText(record: JoinRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

async function writeTemporary(target: string, text: string | Buffer): Promise<string> {
  const temporary = `${target}.tmp`;
  await writeFile(temporary, text, { mode: FILE_MODE });
  await chmod(temporary, FILE_MODE);
  return temporary;
}

async function replaceFile(target: string, text: string): Promise<void> {
  await rename(await writeTemporary(target, text), target);
}

export function newDeviceKey(): DeviceKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new DaemonError("internal", "the device key has no public part");
  return { publicKey: jwk.x, privateKey };
}

export async function readDeviceKey(root: string, publicKey: string): Promise<KeyObject> {
  let pem: string;
  try {
    pem = await readFile(deviceKeyFile(root), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new DaemonError("refused", `${DEVICE_KEY_FILENAME} is missing; join again from a new data directory`);
    throw error;
  }
  const key = createPrivateKey(pem);
  const jwk = key.export({ format: "jwk" });
  if (key.asymmetricKeyType !== "ed25519" || jwk.x !== publicKey) {
    throw new DaemonError("refused", `${DEVICE_KEY_FILENAME} does not match ${JOIN_FILENAME}`);
  }
  return key;
}

export async function readDeviceNoiseKey(root: string): Promise<NoiseKeypair> {
  const path = join(root, DEVICE_NOISE_KEY_FILENAME);
  let pem: string;
  try {
    pem = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    const created = generateNoiseKeypair();
    await writeFile(path, created.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: FILE_MODE });
    await chmod(path, FILE_MODE);
    return created;
  }
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "x25519") {
    throw new DaemonError("refused", `${DEVICE_NOISE_KEY_FILENAME} is not an X25519 key`);
  }
  const jwk = key.export({ format: "jwk" });
  if (typeof jwk.d !== "string") throw new DaemonError("refused", `${DEVICE_NOISE_KEY_FILENAME} has no private part`);
  await chmod(path, FILE_MODE);
  return noiseKeypairFromPrivate(fromBase64url(jwk.d));
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}
