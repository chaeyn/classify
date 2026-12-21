import { pbkdf2, randomBytes } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { FILE_MODE } from "../daemon/paths.js";
import {
  KEY_BYTES,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
  openSealed,
  readSealedHeader,
  sealBytes,
  type SealKdf,
  type SealedHeader,
} from "./format.js";
import { TEST_PLATFORM_ENV, keychainGuardActive, securityKeychain, type Keychain } from "./keychain.js";
import { CREDENTIAL_NAME, CREDENTIALS_DIRECTORY_ENV, isNotionSecretId, SECRETS_FILENAME } from "./names.js";

export {  SECRETS_FILENAME };

const NO_KEY_LINUX =
  "no sealing key. On Linux the daemon reads a 32-byte systemd credential named maru-sealing-key from $CREDENTIALS_DIRECTORY, which `classify service install` sets up. That directory is not set, and `classify unlock` has not given a passphrase. Classify does not write a plain-text key file.";

const SECRET_FIELDS = new Set([
  "secret",
  "secrets",
  "passphrase",
  "password",
  "key",
  "token",
  "ciphertext",
  "credential",
]);

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,138}$/;

function isSecretId(id: string): boolean {
  return ID_PATTERN.test(id) || isNotionSecretId(id);
}
const MAX_VALUE_CHARS = 65536;
const MAX_ENTRIES = 256;

type SealingSource = "systemd" | "keychain" | "unlock" | "none";

export type SecretLog = (
  level: "info" | "error",
  event: string,
  fields?: Readonly<Record<string, string | number>>,
) => void;

interface OpenSecretStoreOptions {
  readonly filePath: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly log?: SecretLog;
  readonly keychain?: Keychain;
}

function sealingPlatform(explicit: NodeJS.Platform | undefined, env: NodeJS.ProcessEnv): NodeJS.Platform {
  if (explicit !== undefined) return explicit;
  if (testForcesLinux(env) || testForcesLinux(process.env)) return "linux";
  return process.platform;
}

function testForcesLinux(env: NodeJS.ProcessEnv | undefined): boolean {
  if (env === undefined) return false;
  return keychainGuardActive(env) && env[TEST_PLATFORM_ENV] === "linux";
}

export interface SecretStore {
  readonly filePath: string;
  source(): SealingSource;
  locked(): boolean;
  reason(): string;
  put(id: string, value: string): Promise<void>;
  get(id: string): Promise<string | null>;
  delete(id: string): Promise<void>;
  ids(): Promise<readonly string[]>;
  unlock(passphrase: string): Promise<void>;
  close(): Promise<void>;
}

interface SealMaterial {
  readonly kdf: SealKdf;
  readonly salt: Buffer;
  readonly iterations: number;
}

interface State {
  closed: boolean;
  source: SealingSource;
  locked: boolean;
  reason: string;
  blockUnlock: boolean;
  createKeychain: boolean;
  key: Buffer | undefined;
  seal: SealMaterial | undefined;
}

export async function openSecretStore(options: OpenSecretStoreOptions): Promise<SecretStore> {
  const filePath = options.filePath;
  const env = options.env ?? process.env;
  const platform = sealingPlatform(options.platform, env);
  const log = options.log;
  const keychain = options.keychain ?? (platform === "darwin" ? securityKeychain() : undefined);
  const state: State = {
    closed: false,
    source: "none",
    locked: true,
    reason: "",
    blockUnlock: false,
    createKeychain: false,
    key: undefined,
    seal: undefined,
  };

  await resolveStartup(state, filePath, env, platform, keychain);
  writeLog(log, "info", "sealing-key", state.locked
    ? { source: "none", state: "locked", reason: state.reason }
    : { source: state.source, state: "ready" });

  let tail: Promise<void> = Promise.resolve();
  const exclusive = <T>(op: () => Promise<T>): Promise<T> => {
    const run = tail.then(op, op);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };

  const store: SecretStore = {
    filePath,
    source: () => state.source,
    locked: () => state.locked,
    reason: () => state.reason,
    put: (id, value) => exclusive(async () => {
      assertId(id);
      assertValue(value);
      assertOpen(state);
      const key = await requireKey(state, keychain, true);
      const entries = await loadEntries(filePath, key);
      if (entries.size >= MAX_ENTRIES && !entries.has(id)) {
        throw new DaemonError("invalid-secret", "the sealed store is full");
      }
      entries.set(id, value);
      await writeEntries(filePath, state, key, entries);
      writeLog(log, "info", "secrets.write", { id });
    }),
    get: (id) => exclusive(async () => {
      assertId(id);
      assertOpen(state);
      if (state.key === undefined) {
        if (!state.locked && state.createKeychain && !(await fileExists(filePath))) return null;
        throw noKey(state);
      }
      const entries = await loadEntries(filePath, state.key);
      return entries.get(id) ?? null;
    }),
    delete: (id) => exclusive(async () => {
      assertId(id);
      assertOpen(state);
      if (state.key === undefined) {
        if (!state.locked && state.createKeychain && !(await fileExists(filePath))) return;
        throw noKey(state);
      }
      const key = state.key;
      const entries = await loadEntries(filePath, key);
      if (!entries.has(id)) return;
      entries.delete(id);
      await writeEntries(filePath, state, key, entries);
      writeLog(log, "info", "secrets.delete", { id });
    }),
    ids: () => exclusive(async () => {
      assertOpen(state);
      if (state.key === undefined) {
        if (!state.locked && state.createKeychain && !(await fileExists(filePath))) return [];
        throw noKey(state);
      }
      const entries = await loadEntries(filePath, state.key);
      return [...entries.keys()].sort();
    }),
    unlock: (passphrase) => exclusive(async () => {
      assertOpen(state);
      if (passphrase.length < 8 || passphrase.length > 256) {
        throw new DaemonError("invalid-params", "a passphrase must be 8 to 256 characters");
      }
      if (state.blockUnlock) throw new DaemonError("refused", state.reason);
      if (state.source === "systemd" && state.key !== undefined) {
        throw new DaemonError("refused", "the daemon already has a systemd sealing key. classify unlock is not used.");
      }
      if (state.source === "keychain" && state.key !== undefined) {
        throw new DaemonError("refused", "the daemon already has a Keychain sealing key. classify unlock is not used.");
      }
      try {
        await acceptPassphrase(state, filePath, passphrase);
      } catch (error) {
        if (error instanceof DaemonError && error.code === "wrong-key") {
          writeLog(log, "error", "secrets.unlock-failed", { code: "wrong-key" });
        }
        throw error;
      }
      writeLog(log, "info", "secrets.unlock", { source: "unlock" });
    }),
    close: () => {
      const done = tail.then(() => {
        state.closed = true;
        zero(state);
      });
      tail = done.then(() => undefined, () => undefined);
      return done;
    },
  };
  return store;
}

export function secretsFile(dataDir: string): string {
  return join(dataDir, SECRETS_FILENAME);
}

async function resolveStartup(
  state: State,
  filePath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  keychain: Keychain | undefined,
): Promise<void> {
  const credential = await readCredential(env);
  if (credential.status === "invalid") {
    state.reason = credential.reason;
    state.blockUnlock = true;
    return;
  }
  if (credential.status === "ready") {
    await acceptDeviceKey(state, filePath, credential.key, "systemd");
    return;
  }
  if (platform === "darwin" && keychain !== undefined) {
    await resolveKeychain(state, filePath, keychain);
    return;
  }
  state.reason = platform === "linux"
    ? NO_KEY_LINUX
    : "no sealing key. This system has no systemd credential and no Keychain. Run `classify unlock` to give a passphrase. Classify does not write a plain-text key file.";
}

async function resolveKeychain(state: State, filePath: string, keychain: Keychain): Promise<void> {
  let key: Buffer | null;
  try {
    key = await keychain.get();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "the Keychain could not be read";
    const header = await headerOrThrow(filePath);
    if (header?.kdf === "raw") {
      state.blockUnlock = true;
      state.reason = `${detail} secrets.enc was sealed with a device key. Classify will not overwrite it and does not write a plain-text key file.`;
      return;
    }
    state.reason = `${detail} Run \`classify unlock\` to give a passphrase for this start. Classify does not write a plain-text key file.`;
    return;
  }
  if (key !== null) {
    await acceptDeviceKey(state, filePath, key, "keychain");
    return;
  }
  const header = await headerOrThrow(filePath);
  if (header === undefined) {
    state.createKeychain = true;
    state.locked = false;
    state.source = "keychain";
    state.reason = "";
    return;
  }
  if (header.kdf === "pbkdf2") {
    state.reason = "no sealing key. The Keychain has no maru-sealing-key item, and secrets.enc was sealed with a passphrase. Run `classify unlock`. Classify does not write a plain-text key file.";
    return;
  }
  state.blockUnlock = true;
  state.reason = "no sealing key. The Keychain has no maru-sealing-key item, and secrets.enc was sealed with a device key. Classify will not overwrite it and does not write a plain-text key file.";
}

async function acceptDeviceKey(
  state: State,
  filePath: string,
  key: Buffer,
  source: "systemd" | "keychain",
): Promise<void> {
  const opened = await tryOpen(filePath, key);
  if (opened === "mismatch") {
    key.fill(0);
    state.blockUnlock = true;
    state.reason = source === "systemd"
      ? "the systemd credential maru-sealing-key does not open secrets.enc. Classify will not overwrite it or fall back to another key while that credential is set."
      : "the Keychain item maru-sealing-key does not open secrets.enc. Classify will not overwrite it or fall back to another key.";
    return;
  }
  state.key = key;
  state.source = source;
  state.locked = false;
  state.reason = "";
  state.blockUnlock = false;
  state.createKeychain = false;
  if (opened !== "absent") {
    state.seal = { kdf: opened.kdf, salt: opened.salt, iterations: opened.iterations };
  }
}

async function acceptPassphrase(state: State, filePath: string, passphrase: string): Promise<void> {
  const header = await headerOrThrow(filePath);
  if (header?.kdf === "raw") {
    throw new DaemonError(
      "refused",
      "secrets.enc was sealed with a systemd or Keychain key. A passphrase cannot open it.",
    );
  }
  if (header?.kdf === "pbkdf2") {
    const key = await derive(passphrase, header.salt, header.iterations);
    try {
      await loadEntries(filePath, key);
    } catch (error) {
      key.fill(0);
      if (error instanceof DaemonError && error.code === "wrong-key") {
        throw new DaemonError("wrong-key", "wrong passphrase", { cause: error });
      }
      throw error;
    }
    hold(state, key, { kdf: "pbkdf2", salt: header.salt, iterations: header.iterations });
    return;
  }
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(passphrase, salt, PBKDF2_ITERATIONS);
  hold(state, key, { kdf: "pbkdf2", salt, iterations: PBKDF2_ITERATIONS });
}

function hold(state: State, key: Buffer, seal: SealMaterial): void {
  zero(state);
  state.key = key;
  state.seal = seal;
  state.source = "unlock";
  state.locked = false;
  state.reason = "";
  state.blockUnlock = false;
  state.createKeychain = false;
}

async function requireKey(state: State, keychain: Keychain | undefined, create: boolean): Promise<Buffer> {
  if (state.key !== undefined) return state.key;
  if (create && state.createKeychain) {
    if (keychain === undefined) throw noKey(state);
    const key = randomBytes(KEY_BYTES);
    try {
      await keychain.set(key);
    } catch (error) {
      key.fill(0);
      throw error;
    }
    state.key = key;
    state.source = "keychain";
    state.locked = false;
    state.createKeychain = false;
    return key;
  }
  throw noKey(state);
}

async function loadEntries(filePath: string, key: Buffer): Promise<Map<string, string>> {
  const opened = await tryOpen(filePath, key);
  if (opened === "absent") return new Map();
  if (opened === "mismatch") {
    throw new DaemonError("wrong-key", "the sealing key does not open secrets.enc");
  }
  return opened.entries;
}

async function writeEntries(filePath: string, state: State, key: Buffer, entries: Map<string, string>): Promise<void> {
  let seal = state.seal;
  if (seal === undefined) {
    seal = { kdf: "raw", salt: randomBytes(SALT_BYTES), iterations: 0 };
    state.seal = seal;
  }
  const payload = Buffer.from(JSON.stringify({ v: 1, entries: Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) }), "utf8");
  const bytes = sealBytes(payload, key, seal.kdf, seal.salt, seal.iterations);
  const temporary = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, bytes, { mode: FILE_MODE });
    await chmod(temporary, FILE_MODE);
    await rename(temporary, filePath);
    await chmod(filePath, FILE_MODE);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

type Opened =
  | "absent"
  | "mismatch"
  | (SealMaterial & { readonly entries: Map<string, string> });

async function tryOpen(filePath: string, key: Buffer): Promise<Opened> {
  const blob = await readBlob(filePath);
  if (blob === undefined) return "absent";
  const header = readSealedHeader(blob);
  try {
    const plaintext = openSealed(blob, key);
    return { ...header, entries: decodePayload(plaintext) };
  } catch (error) {
    if (error instanceof DaemonError && error.code === "wrong-key") return "mismatch";
    throw error;
  }
}

async function headerOrThrow(filePath: string): Promise<SealedHeader | undefined> {
  const blob = await readBlob(filePath);
  if (blob === undefined) return undefined;
  return readSealedHeader(blob);
}

async function readBlob(filePath: string): Promise<Buffer | undefined> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  return (await readBlob(filePath)) !== undefined;
}

function decodePayload(plaintext: Buffer): Map<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(plaintext.toString("utf8")) as unknown;
  } catch (error) {
    throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store", { cause: error });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
  }
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || typeof record.entries !== "object" || record.entries === null || Array.isArray(record.entries)) {
    throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
  }
  for (const key of Object.keys(record)) {
    if (key !== "v" && key !== "entries") {
      throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
    }
  }
  const entries = new Map<string, string>();
  for (const [id, secret] of Object.entries(record.entries as Record<string, unknown>)) {
    if (!isSecretId(id) || typeof secret !== "string") {
      throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
    }
    entries.set(id, secret);
  }
  return entries;
}

async function readCredential(env: NodeJS.ProcessEnv): Promise<
  | { readonly status: "absent" }
  | { readonly status: "ready"; readonly key: Buffer }
  | { readonly status: "invalid"; readonly reason: string }
> {
  const directory = env[CREDENTIALS_DIRECTORY_ENV]?.trim() ?? "";
  if (directory.length === 0) return { status: "absent" };
  const path = join(directory, CREDENTIAL_NAME);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return {
        status: "invalid",
        reason:
          "no sealing key. CREDENTIALS_DIRECTORY is set but does not contain maru-sealing-key. The systemd unit is supposed to load that credential. Classify will not fall back to a plain-text key file.",
      };
    }
    return {
      status: "invalid",
      reason:
        "no sealing key. The systemd credential maru-sealing-key could not be read. Classify will not fall back to a plain-text key file.",
    };
  }
  if (bytes.length !== KEY_BYTES) {
    return {
      status: "invalid",
      reason: `no sealing key. The systemd credential maru-sealing-key must be exactly ${String(KEY_BYTES)} bytes. Classify will not fall back to a plain-text key file.`,
    };
  }
  return { status: "ready", key: bytes };
}

function derive(passphrase: string, salt: Buffer, iterations: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    pbkdf2(passphrase, salt, iterations, KEY_BYTES, "sha256", (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

function assertId(id: string): void {
  if (!isSecretId(id)) {
    throw new DaemonError("invalid-secret", "a secret id must be 1 to 139 letters, digits, or . _ : - /");
  }
}

function assertValue(value: string): void {
  if (value.length < 1 || value.length > MAX_VALUE_CHARS || value.includes("\0")) {
    throw new DaemonError("invalid-secret", "a secret must be 1 to 65536 characters and must not contain a NUL");
  }
}

function assertOpen(state: State): void {
  if (state.closed) throw new DaemonError("closed", "the secret store is closed");
}

function noKey(state: State): DaemonError {
  return new DaemonError("no-key", state.reason.length > 0 ? state.reason : "no sealing key.");
}

function zero(state: State): void {
  if (state.key !== undefined) {
    state.key.fill(0);
    state.key = undefined;
  }
}

function writeLog(
  log: SecretLog | undefined,
  level: "info" | "error",
  event: string,
  fields?: Readonly<Record<string, string | number>>,
): void {
  if (log === undefined) return;
  if (fields !== undefined) {
    for (const name of Object.keys(fields)) {
      if (SECRET_FIELDS.has(name)) {
        throw new DaemonError("refused", "refusing to log a secret field");
      }
    }
    log(level, event, fields);
    return;
  }
  log(level, event);
}
