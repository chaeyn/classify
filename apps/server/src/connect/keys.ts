import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { serverIdFromDigest, type ConnectInfo } from "@chaeyn/classify-protocol";
import {
  base64url,
  fromBase64url,
  generateNoiseKeypair,
  noiseKeypairFromPrivate,
  type NoiseKeypair,
} from "@chaeyn/classify-protocol/connect";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { FILE_MODE, SERVER_KEY_FILENAME, SERVER_NOISE_KEY_FILENAME } from "../daemon/paths.js";

export { SERVER_KEY_FILENAME, SERVER_NOISE_KEY_FILENAME };

export interface ServerIdentity {
  readonly serverId: string;
  readonly publicKey: string;
  readonly privateKey: KeyObject;
  readonly noise: NoiseKeypair;
}

export interface ConnectService {
  readonly identity: ServerIdentity;
  readonly relays: () => Promise<readonly string[]>;
}

function serverKeyFile(root: string): string {
  return join(root, SERVER_KEY_FILENAME);
}

function serverNoiseKeyFile(root: string): string {
  return join(root, SERVER_NOISE_KEY_FILENAME);
}

export function connectInfoOf(identity: ServerIdentity, relays: readonly string[] = []): ConnectInfo {
  return { server: identity.serverId, publicKey: identity.publicKey, relays: [...relays] };
}

export async function loadOrCreateServerIdentity(root: string): Promise<ServerIdentity> {
  const privateKey = await loadOrCreateEd25519(serverKeyFile(root));
  const noise = await loadOrCreateNoise(serverNoiseKeyFile(root));
  const publicKey = ed25519Public(privateKey);
  return {
    serverId: serverIdFromDigest(createHash("sha256").update(publicKey).digest()),
    publicKey: base64url(publicKey),
    privateKey,
    noise,
  };
}

async function loadOrCreateEd25519(path: string): Promise<KeyObject> {
  const existing = await readKey(path);
  if (existing !== null) {
    if (existing.asymmetricKeyType !== "ed25519") throw new DaemonError("refused", `${SERVER_KEY_FILENAME} is not an Ed25519 key`);
    return existing;
  }
  const { privateKey } = generateKeyPairSync("ed25519");
  await writeKey(path, privateKey);
  return privateKey;
}

async function loadOrCreateNoise(path: string): Promise<NoiseKeypair> {
  const existing = await readKey(path);
  if (existing !== null) {
    if (existing.asymmetricKeyType !== "x25519") throw new DaemonError("refused", `${SERVER_NOISE_KEY_FILENAME} is not an X25519 key`);
    const jwk = existing.export({ format: "jwk" });
    if (typeof jwk.d !== "string") throw new DaemonError("refused", `${SERVER_NOISE_KEY_FILENAME} has no private part`);
    return noiseKeypairFromPrivate(fromBase64url(jwk.d));
  }
  const noise = generateNoiseKeypair();
  await writeKey(path, noise.privateKey);
  return noise;
}

function ed25519Public(privateKey: KeyObject): Uint8Array {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    throw new DaemonError("refused", `${SERVER_KEY_FILENAME} has no Ed25519 public part`);
  }
  return fromBase64url(jwk.x);
}

async function readKey(path: string): Promise<KeyObject | null> {
  let pem: string;
  try {
    pem = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new DaemonError("refused", `${path} is not a readable private key`);
  }
  await chmod(path, FILE_MODE);
  return key;
}

async function writeKey(path: string, key: KeyObject): Promise<void> {
  const temporary = `${path}.tmp`;
  const pem = key.export({ format: "pem", type: "pkcs8" });
  await writeFile(temporary, pem, { mode: FILE_MODE });
  await chmod(temporary, FILE_MODE);
  await rename(temporary, path);
}