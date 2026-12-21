import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonError } from "../daemon/errors.js";
import { FILE_MODE, permissionBits } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { KEY_BYTES } from "./format.js";
import { securityKeychain, type Keychain } from "./keychain.js";
import { CREDENTIAL_NAME } from "./names.js";
import { openSecretStore, secretsFile, type SecretLog } from "./store.js";
import type { CommandResult, CommandRunner } from "./command.js";

const CANARY = "sk-test-canary-7f3a9c2e1b84d0aa91";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const WRONG_PASSPHRASE = "wrong-passphrase-canary-44aa";

afterEach(() => {
  removeTempHomes();
});

describe("sealed store", () => {
  it("seals with a systemd credential and refuses a wrong key without rewriting", async () => {
    const { home, dataDir } = await layout();
    const lines: string[] = [];
    const key = randomBytes(KEY_BYTES);
    const creds = join(home, "credentials");
    await mkdir(creds, { recursive: true });
    await writeCredential(creds, key);

    const store = await open(dataDir, lines, { CREDENTIALS_DIRECTORY: creds });
    expect(store.source()).toBe("systemd");
    expect(store.locked()).toBe(false);
    await store.put("account", CANARY);
    await store.put("other", "second-value");
    expect(await store.ids()).toEqual(["account", "other"]);
    await store.delete("other");
    expect(await store.get("account")).toBe(CANARY);
    expect(await store.get("missing")).toBeNull();
    await store.close();

    const again = await open(dataDir, lines, { CREDENTIALS_DIRECTORY: creds });
    expect(await again.get("account")).toBe(CANARY);
    await expect(again.unlock(PASSPHRASE)).rejects.toThrow(/systemd sealing key/);
    await again.close();

    const wrongDir = join(home, "wrong-credentials");
    await mkdir(wrongDir, { recursive: true });
    await writeCredential(wrongDir, randomBytes(KEY_BYTES));
    const wrong = await open(dataDir, lines, { CREDENTIALS_DIRECTORY: wrongDir });
    expect(wrong.locked()).toBe(true);
    expect(wrong.reason()).toMatch(/does not open secrets\.enc/);
    expect(wrong.reason()).toMatch(/will not overwrite/);
    const before = await readFile(secretsFile(dataDir));
    await expect(wrong.put("account", CANARY)).rejects.toThrow(/does not open/);
    expect(await readFile(secretsFile(dataDir))).toEqual(before);
    await wrong.close();

    expect(permissionBits((await stat(secretsFile(dataDir))).mode)).toBe(FILE_MODE);
    await assertHidden(dataDir, lines, [CANARY, PASSPHRASE], key);
    expect(await readdir(dataDir)).not.toContain("sealing-key");
  });

  it("refuses to store a secret when no key source exists, and says why", async () => {
    const { dataDir } = await layout();
    const lines: string[] = [];
    const store = await open(dataDir, lines, {});
    expect(store.locked()).toBe(true);
    expect(store.source()).toBe("none");
    expect(store.reason()).toMatch(/systemd credential/);
    expect(store.reason()).toMatch(/classify unlock/);
    expect(store.reason()).toMatch(/plain-text/);
    await expect(store.put("account", CANARY)).rejects.toThrow(DaemonError);
    await expect(store.put("account", CANARY)).rejects.toThrow(/plain-text/);
    await expect(stat(secretsFile(dataDir))).rejects.toThrow();
    await store.close();

    const missing = join(dataDir, "missing-creds");
    await mkdir(missing, { recursive: true });
    const broken = await open(dataDir, lines, { CREDENTIALS_DIRECTORY: missing });
    expect(broken.reason()).toMatch(/does not contain maru-sealing-key/);
    expect(broken.reason()).toMatch(/plain-text/);
    await expect(broken.unlock(PASSPHRASE)).rejects.toThrow(/plain-text/);
    await broken.close();

    const short = join(dataDir, "short-creds");
    await mkdir(short, { recursive: true });
    await writeCredential(short, randomBytes(8));
    const sized = await open(dataDir, lines, { CREDENTIALS_DIRECTORY: short });
    expect(sized.reason()).toMatch(/32 bytes/);
    await sized.close();
    await assertHidden(dataDir, lines, [CANARY, PASSPHRASE]);
  });

  it("unlocks with a passphrase, rejects the wrong one, and keeps it out of the logs", async () => {
    const { dataDir } = await layout();
    const lines: string[] = [];
    const created = await open(dataDir, lines, {});
    await created.unlock(PASSPHRASE);
    expect(created.source()).toBe("unlock");
    await created.put("account", CANARY);
    await created.close();

    const opened = await open(dataDir, lines, {});
    expect(opened.locked()).toBe(true);
    await expect(opened.unlock(WRONG_PASSPHRASE)).rejects.toThrow(/wrong passphrase/);
    expect(opened.locked()).toBe(true);
    await expect(opened.get("account")).rejects.toThrow(/no sealing key|passphrase/);
    await opened.unlock(PASSPHRASE);
    expect(await opened.get("account")).toBe(CANARY);
    await opened.close();

    const device = await open(dataDir, lines, {});
    await expect(device.unlock("short")).rejects.toThrow(/8 to 256/);
    await device.close();
    await assertHidden(dataDir, lines, [CANARY, PASSPHRASE, WRONG_PASSPHRASE]);
    expect(lines.join("\n")).toContain('"event":"secrets.unlock-failed"');
    expect(lines.join("\n")).not.toContain("password");
  });

  it("seals with the Keychain and does not write a key file", async () => {
    const { dataDir } = await layout();
    const lines: string[] = [];
    const calls: { readonly command: string; readonly args: readonly string[] }[] = [];
    const keychain = memoryKeychain(calls);
    const store = await open(dataDir, lines, {}, { platform: "darwin", keychain });
    expect(store.source()).toBe("keychain");
    expect(store.locked()).toBe(false);
    await expect(stat(secretsFile(dataDir))).rejects.toThrow();
    await store.put("account", CANARY);
    await store.close();

    const flat = calls.flatMap((call) => [call.command, ...call.args]).join("\n");
    expect(flat).not.toContain(CANARY);
    expect(flat).toContain("add-generic-password");
    const again = await open(dataDir, lines, {}, { platform: "darwin", keychain });
    expect(await again.get("account")).toBe(CANARY);
    await again.close();

    const replaced = memoryKeychain(calls, randomBytes(KEY_BYTES));
    const mismatch = await open(dataDir, lines, {}, { platform: "darwin", keychain: replaced });
    expect(mismatch.locked()).toBe(true);
    expect(mismatch.reason()).toMatch(/Keychain item/);
    expect(mismatch.reason()).toMatch(/will not overwrite/);
    const before = await readFile(secretsFile(dataDir));
    await expect(mismatch.put("account", "next-value")).rejects.toThrow(/will not overwrite/);
    expect(await readFile(secretsFile(dataDir))).toEqual(before);
    await mismatch.close();
    await assertHidden(dataDir, lines, [CANARY]);
  });

  it("says why the Keychain cannot be read and still allows unlock when no device file exists", async () => {
    const { dataDir } = await layout();
    const lines: string[] = [];
    const keychain: Keychain = {
      get() {
        return Promise.reject(new DaemonError("keychain", "the Keychain could not be read (security: locked)"));
      },
      set() {
        return Promise.reject(new DaemonError("keychain", "the Keychain could not be read"));
      },
    };
    const store = await open(dataDir, lines, {}, { platform: "darwin", keychain });
    expect(store.locked()).toBe(true);
    expect(store.reason()).toMatch(/Keychain/);
    expect(store.reason()).toMatch(/classify unlock/);
    expect(store.reason()).toMatch(/plain-text/);
    await expect(store.put("account", CANARY)).rejects.toThrow(/Keychain/);
    await expect(stat(secretsFile(dataDir))).rejects.toThrow();
    await store.unlock(PASSPHRASE);
    await store.put("account", CANARY);
    await store.close();
    await assertHidden(dataDir, lines, [CANARY, PASSPHRASE]);
  });
});

async function layout(): Promise<{ readonly home: string; readonly dataDir: string }> {
  const dirs = tempHome();
  await mkdir(dirs.dataDir, { recursive: true });
  return dirs;
}

function open(
  dataDir: string,
  lines: string[],
  env: NodeJS.ProcessEnv,
  extra: { readonly platform?: NodeJS.Platform; readonly keychain?: Keychain } = {},
) {
  const log: SecretLog = (level, event, fields) => {
    lines.push(JSON.stringify(fields === undefined ? { level, event } : { level, event, ...fields }));
  };
  return openSecretStore({
    filePath: secretsFile(dataDir),
    env,
    platform: extra.platform ?? "linux",
    log,
    ...(extra.keychain === undefined ? {} : { keychain: extra.keychain }),
  });
}

function memoryKeychain(
  calls: { readonly command: string; readonly args: readonly string[] }[],
  existing?: Buffer,
): Keychain {
  let password = existing?.toString("base64");
  const run: CommandRunner = (command, args) => {
    calls.push({ command, args });
    if (args[0] === "find-generic-password") {
      if (password === undefined) {
        return Promise.resolve(result(44, Buffer.alloc(0), Buffer.from("The specified item could not be found.")));
      }
      return Promise.resolve(result(0, Buffer.from(`${password}\n`), Buffer.alloc(0)));
    }
    const index = args.indexOf("-w");
    const next = args[index + 1];
    if (next === undefined) return Promise.resolve(result(1, Buffer.alloc(0), Buffer.from("missing password")));
    password = next;
    return Promise.resolve(result(0, Buffer.alloc(0), Buffer.alloc(0)));
  };
  return securityKeychain(run);
}

function result(status: number, stdout: Buffer, stderr: Buffer): CommandResult {
  return { status, stdout, stderr };
}

async function writeCredential(directory: string, key: Buffer): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(directory, CREDENTIAL_NAME), key, { mode: 0o600 });
}

async function assertHidden(
  dataDir: string,
  lines: readonly string[],
  needles: readonly string[],
  key?: Buffer,
): Promise<void> {
  const blob = await readTree(dataDir);
  const text = `${lines.join("\n")}\n${blob.toString("latin1")}`;
  for (const needle of needles) expect(text).not.toContain(needle);
  if (key !== undefined) {
    expect(blob.includes(key)).toBe(false);
    expect(text).not.toContain(key.toString("base64"));
    expect(text).not.toContain(key.toString("hex"));
  }
}

async function readTree(dir: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) chunks.push(await readTree(path));
    else if (entry.isFile()) chunks.push(await readFile(path));
  }
  return Buffer.concat(chunks);
}
