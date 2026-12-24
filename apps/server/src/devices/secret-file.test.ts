import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { parseSecretTarget, writeSecret } from "../conversations/secret-target.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { localHost } from "../exec/host.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import type { Services } from "../protocol/dispatch.js";
import { systemPath } from "../test/system-path.test-util.js";
import { sshSecretScript, writeSecretFile, writeSecretFileOverSsh } from "./secret-file.js";

const VALUE = "sk-canary-9b2e-44d1-0a7c-value";
const quiet = () => undefined;
const running: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

function homeWith(...folders: string[]): string {
  const { home } = tempHome();
  for (const folder of folders) mkdirSync(join(home, folder), { recursive: true });
  return home;
}

describe("writeSecretFile", () => {
  it("writes the value with mode 0600 and leaves no temporary file", async () => {
    const home = homeWith(".config/test-tool");
    await writeSecretFile({ path: "~/.config/test-tool/key", value: VALUE }, { env: { HOME: home } });
    const file = join(home, ".config", "test-tool", "key");
    expect(readFileSync(file, "utf8")).toBe(VALUE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(home, ".config", "test-tool"))).toEqual(["key"]);
  });

  it("replaces a file that is open to others and tightens it to 0600", async () => {
    const home = homeWith("keys");
    const file = join(home, "keys", "token");
    writeFileSync(file, "old", { mode: 0o644 });
    await writeSecretFile({ path: "~/keys/token", value: VALUE }, { env: { HOME: home } });
    expect(readFileSync(file, "utf8")).toBe(VALUE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses a missing folder, a path outside the home folder, a relative path, and a folder target", async () => {
    const home = homeWith("keys/dir");
    const write = (path: string) => writeSecretFile({ path, value: VALUE }, { env: { HOME: home } });
    await expect(write("~/missing/key")).rejects.toMatchObject({ code: "not_found" });
    await expect(write("/tmp/classify-secret-file-test")).rejects.toMatchObject({ code: "forbidden" });
    await expect(write("key")).rejects.toMatchObject({ code: "invalid_params" });
    await expect(write("~/keys/../key")).rejects.toMatchObject({ code: "invalid_params" });
    await expect(write("~/keys/dir")).rejects.toMatchObject({ code: "invalid_params" });
  });
});

describe("writeSecretFileOverSsh", () => {
  it("writes through the shell script with the value on stdin only", async () => {
    const home = homeWith(".config/test-tool");
    const env = { HOME: home, PATH: systemPath() };
    const host = await localHost(env);
    expect(sshSecretScript("~/.config/test-tool/key")).not.toContain(VALUE);
    await writeSecretFileOverSsh(host, { path: "~/.config/test-tool/key", value: VALUE });
    const file = join(home, ".config", "test-tool", "key");
    expect(readFileSync(file, "utf8")).toBe(VALUE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(home, ".config", "test-tool"))).toEqual(["key"]);
  });

  it("refuses a missing folder, a folder that leaves home through a link, and a folder target", async () => {
    const home = homeWith("keys/dir");
    const outside = homeWith("elsewhere");
    symlinkSync(join(outside, "elsewhere"), join(home, "escape"));
    const host = await localHost({ HOME: home, PATH: systemPath() });
    await expect(writeSecretFileOverSsh(host, { path: "~/missing/key", value: VALUE })).rejects.toMatchObject({ code: "not_found" });
    await expect(writeSecretFileOverSsh(host, { path: "~/escape/key", value: VALUE })).rejects.toMatchObject({ code: "forbidden" });
    await expect(writeSecretFileOverSsh(host, { path: "~/keys/dir", value: VALUE })).rejects.toMatchObject({ code: "invalid_params" });
    expect(readdirSync(join(outside, "elsewhere"))).toEqual([]);
  });
});

interface Primary {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly url: string;
}

async function startPrimary(): Promise<Primary> {
  const { home, dataDir } = tempHome();
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: { HOME: home, SHELL: "/bin/sh", PATH: systemPath() },
    stderr: quiet,
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the primary did not start");
  return { daemon, services: held.services, url: `http://127.0.0.1:${String(daemon.port)}` };
}

async function startJoined(primary: Primary, home: string): Promise<{ daemon: JoinedDaemon; device: string }> {
  const { dataDir } = tempHome();
  const issued = await callMethod(primary.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    home,
    port: 0,
    join: primary.url,
    code: issued.code,
    retryMs: 20,
    stderr: quiet,
    runEnv: { HOME: home, SHELL: "/bin/sh", PATH: systemPath() },
  });
  running.push(daemon);
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  await until(() => deviceAsks(primary.services.db).online(device));
  return { daemon, device };
}

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("a device target over the join channel", () => {
  it("writes the file on the joined device and never on the primary", async () => {
    const primary = await startPrimary();
    const joinedHome = homeWith(".config/test-tool");
    const joined = await startJoined(primary, joinedHome);
    const target = parseSecretTarget(`device:${joined.device}:~/.config/test-tool/key`);
    await writeSecret(primary.services, target, "Tool key", VALUE, "bot-1");
    const file = join(joinedHome, ".config", "test-tool", "key");
    expect(readFileSync(file, "utf8")).toBe(VALUE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const dump = primary.services.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((table) => JSON.stringify(primary.services.db.prepare(`SELECT * FROM "${String(table["name"])}"`).all()))
      .join("\n");
    expect(dump).not.toContain(VALUE);
  });

  it("says the device needs an update when it does not list the request", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary, homeWith("keys"));
    deviceAsks(primary.services.db).advertise(joined.device, ["device.ping"]);
    const target = parseSecretTarget(`device:${joined.device}:~/keys/key`);
    const error: unknown = await writeSecret(primary.services, target, "Tool key", VALUE, "bot-1").then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({ code: "unavailable" });
    expect((error as Error).message).toMatch(/update/i);
    expect((error as Error).message).not.toContain(VALUE);
  });

  it("tells the person the device is offline", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary, homeWith("keys"));
    await joined.daemon.close();
    await until(() => !deviceAsks(primary.services.db).online(joined.device));
    const target = parseSecretTarget(`device:${joined.device}:~/keys/key`);
    await expect(writeSecret(primary.services, target, "Tool key", VALUE, "bot-1")).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("is offline") as unknown,
    });
  });
});
