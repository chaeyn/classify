import { appendFileSync } from "node:fs";
import { DaemonError } from "../daemon/errors.js";
import { redact, runCommand, type CommandRunner } from "./command.js";
import { KEY_BYTES } from "./format.js";
import { CREDENTIAL_NAME, KEYCHAIN_ACCOUNT } from "./names.js";

export const KEYCHAIN_GUARD_ENV = "CLASSIFY_KEYCHAIN_GUARD";

export const TEST_PLATFORM_ENV = "CLASSIFY_TEST_PLATFORM";

export const KEYCHAIN_RESOLUTION_ENV = "CLASSIFY_KEYCHAIN_RESOLUTION_FILE";

export const KEYCHAIN_EXPECT_ENV = "CLASSIFY_KEYCHAIN_GUARD_EXPECT";

export interface Keychain {
  get(): Promise<Buffer | null>;
  set(key: Buffer): Promise<void>;
}

const NOT_FOUND = 44;

let realResolutions = 0;

export function securityKeychainResolutions(): number {
  return realResolutions;
}

export function restoreSecurityKeychainResolutionsForTests(count: number): void {
  realResolutions = count;
}

export function keychainGuardActive(env: NodeJS.ProcessEnv | undefined): boolean {
  if (env === undefined) return false;
  if (env[KEYCHAIN_GUARD_ENV] !== "1") return false;
  return env.VITEST === "true" || env.NODE_ENV === "test";
}

export function refuseRealKeychainInTests(run: CommandRunner): void {
  if (run !== runCommand || !keychainGuardActive(process.env)) return;
  noteRealResolution();
  throw new DaemonError(
    "keychain",
    "tests must not resolve securityKeychain. Pass a fake keychain or platform linux.",
  );
}

export function securityKeychain(run: CommandRunner = runCommand): Keychain {
  refuseRealKeychainInTests(run);
  return {
    async get() {
      const result = await runSecurity(run, ["find-generic-password", "-s", CREDENTIAL_NAME, "-a", KEYCHAIN_ACCOUNT, "-w"]);
      if (result.status === NOT_FOUND || /could not be found/i.test(result.stderr.toString("utf8"))) {
        return null;
      }
      if (result.status !== 0) {
        throw unavailable(result.stderr, []);
      }
      const password = result.stdout.toString("utf8").replace(/\r?\n$/, "");
      const key = decodeKey(password);
      if (key === null) {
        throw new DaemonError(
          "keychain",
          "the Keychain item maru-sealing-key is not a 32-byte key. Classify will not replace it and does not write a plain-text key file.",
        );
      }
      return key;
    },
    async set(key: Buffer) {
      if (key.length !== KEY_BYTES) {
        throw new DaemonError("keychain", "a sealing key must be 32 bytes");
      }
      const password = key.toString("base64");
      const result = await runSecurity(run, [
        "add-generic-password",
        "-s",
        CREDENTIAL_NAME,
        "-a",
        KEYCHAIN_ACCOUNT,
        "-w",
        password,
        "-U",
      ]);
      if (result.status !== 0) throw unavailable(result.stderr, [key, Buffer.from(password)]);
    },
  };
}

function noteRealResolution(): void {
  realResolutions += 1;
  const file = process.env[KEYCHAIN_RESOLUTION_ENV];
  if (file === undefined || file.length === 0) return;
  const kind = process.env[KEYCHAIN_EXPECT_ENV] === "1" ? "expected" : "leak";
  const stack = new Error("securityKeychain").stack ?? "securityKeychain";
  appendFileSync(file, `${kind} ${stack.replaceAll("\n", "\\n")}\n`);
}

async function runSecurity(run: CommandRunner, args: readonly string[]): Promise<{ readonly status: number; readonly stdout: Buffer; readonly stderr: Buffer }> {
  try {
    return await run("security", args);
  } catch (error) {
    const message = error instanceof Error ? error.message : "security could not be started";
    throw new DaemonError("keychain", `the Keychain could not be read (${message})`, { cause: error });
  }
}

function unavailable(stderr: Buffer, secrets: readonly Buffer[]): DaemonError {
  const detail = redact(stderr.toString("utf8"), secrets);
  const suffix = detail.length > 0 ? `: ${detail}` : "";
  return new DaemonError("keychain", `the Keychain could not be read (security${suffix})`);
}

function decodeKey(password: string): Buffer | null {
  if (password.length === 0 || !/^[A-Za-z0-9+/]+=*$/.test(password)) return null;
  const key = Buffer.from(password, "base64");
  if (key.length !== KEY_BYTES || key.toString("base64") !== password) return null;
  return key;
}
