import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { addConnection, callConnection, readConnection, testConnection, type McpClient } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { spawnRunner } from "../desktop/runner.js";
import { readDevice, readPrimary, registerPrimary } from "../devices/devices.js";
import type { DeviceAsks } from "../join/ask.js";
import type { DeviceRequestHandlers } from "../join/requests.js";
import { decide } from "../permissions/decide.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { installPlugin } from "../plugins/install.js";
import { readPlugin } from "../plugins/read.js";
import type { SecretStore } from "../secrets/store.js";
import { createIphoneDevice, IPH_VERSION, iphoneRequestHandlers } from "./device.js";
import { doctorReport, fakeIph, PNG, type IphRan } from "./fake-iph.test-util.js";
import { accessReport, offlineText, waitingText, withIphoneDevice } from "./route.js";
import { IPHONE_TOOLS, iphoneCallEffect, REFUSED_TEXT } from "./tools.js";

const NOW = "2026-12-01T03:04:05.000Z";
const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("iPhone: the device bridge", () => {
  it("sends the request to iph on stdin, never in the process arguments", async () => {
    const ran: IphRan[] = [];
    const device = createIphoneDevice({ dataDir: installed(), platform: "darwin", run: fakeIph(ran) });
    const answer = await device.call("iphone_type", { text: "a private note", clear: true, extra: "dropped" });
    expect(answer).toMatchObject({ ok: true, image: null });
    expect(JSON.parse(answer.text)).toEqual({ ok: true, outcome: "done", screen_changed: true, elements: [] });
    expect(ran).toHaveLength(1);
    expect(ran[0]?.args).toEqual(["mcp", "--tools", "type"]);
    expect(ran[0]?.command).toBe(join(directories[0] ?? "", "tools", "iph", IPH_VERSION, "iph"));
    expect(JSON.stringify(ran[0]?.args)).not.toContain("private");
    expect(ran[0]?.tool).toBe("iph_type");
    expect(ran[0]?.arguments).toEqual({ text: "a private note", clear: true });
  });

  it("refuses scripts, saved runs, and batches with a reason before iph starts", async () => {
    const ran: IphRan[] = [];
    const device = createIphoneDevice({ dataDir: installed(), platform: "darwin", run: fakeIph(ran) });
    for (const tool of ["iphone_script", "iphone_run", "iphone_batch"]) {
      expect(await device.call(tool, { code: "tap('Pay')" })).toEqual({ ok: false, text: REFUSED_TEXT, image: null });
    }
    expect(await device.call("iphone_syslog", {})).toMatchObject({ ok: false, text: "This connection has no tool with that name." });
    expect(ran).toEqual([]);
  });

  it("returns a screenshot as PNG parts that fit a join frame, and removes the file", async () => {
    const ran: IphRan[] = [];
    const dataDir = installed();
    const device = createIphoneDevice({ dataDir, platform: "darwin", run: fakeIph(ran) });
    const parts: string[] = [];
    const answer = await device.call("iphone_screenshot", {}, (data) => parts.push(data));
    expect(answer).toMatchObject({ ok: true, image: "image/png" });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 699_052)).toBe(true);
    expect(Buffer.from(parts.join(""), "base64").equals(PNG)).toBe(true);
    const shot = String(ran[0]?.arguments?.["path"]);
    expect(shot.startsWith(join(dataDir, "tmp", "iphone"))).toBe(true);
    expect(existsSync(shot)).toBe(false);
  });

  it("refuses on a device that is neither a Mac nor a Windows computer", async () => {
    const device = createIphoneDevice({ dataDir: installed(), platform: "linux", run: fakeIph([]) });
    await expect(device.call("iphone_read", {})).rejects.toThrow(/Mac or a Windows computer/);
    await expect(device.access()).rejects.toThrow(/Mac or a Windows computer/);
  });

  it("runs iph devices without a phone argument", async () => {
    const ran: IphRan[] = [];
    const device = createIphoneDevice({ dataDir: installed(), platform: "win32", run: fakeIph(ran), releases: { win32: { asset: "a.zip", sha256: "0", binary: "iph", extract: ["-xf"] } } });
    expect(JSON.parse((await device.call("iphone_devices", {})).text)).toMatchObject({ devices: [{ name: "Test iPhone" }] });
    expect(ran[0]?.args).toEqual(["devices"]);
  });
});

describe("iPhone: installing iph", () => {
  it("downloads the pinned release once, checks its SHA-256, and unpacks it", async () => {
    const archive = tarball();
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const dataDir = tempDir();
    const fetched: string[] = [];
    const ran: IphRan[] = [];
    const fake = fakeIph(ran);
    const device = createIphoneDevice({
      dataDir,
      platform: "darwin",
      releases: { darwin: { asset: "iph-macos-universal.tar.gz", sha256, binary: "iph", extract: ["-xzf"] } },
      fetch: (url) => {
        fetched.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
        return Promise.resolve(new Response(archive));
      },
      run: (command, args, stdin) => (command === "tar" ? spawnRunner(command, args, stdin) : fake(command, args, stdin)),
    });
    await device.call("iphone_read", {});
    await device.call("iphone_read", {});
    expect(fetched).toEqual([`https://github.com/HyunSeob/iphone-cli/releases/download/${IPH_VERSION}/iph-macos-universal.tar.gz`]);
    const binary = join(dataDir, "tools", "iph", IPH_VERSION, "iph");
    expect(readFileSync(binary, "utf8")).toBe("fake iph\n");
    expect(ran.map((entry) => entry.command)).toEqual([binary, binary]);
  });

  it("installs nothing when the download does not match the pinned checksum", async () => {
    const dataDir = tempDir();
    const device = createIphoneDevice({ dataDir, platform: "darwin", fetch: () => Promise.resolve(new Response("not the release")), run: fakeIph([]) });
    await expect(device.call("iphone_read", {})).rejects.toThrow(/did not match its checksum/);
    expect(existsSync(join(dataDir, "tools", "iph", IPH_VERSION, "iph"))).toBe(false);
  });
});

describe("iPhone: the connection test walks through iph doctor", () => {
  it("waits at a step only a person at the phone can do, then sets up Wi-Fi while USB is in", async () => {
    const ran: IphRan[] = [];
    const run = fakeIph(ran, { doctor: [doctorReport(["pairing", "connection"], null), doctorReport([], "usb", "warn"), doctorReport([], "usb", "ok")] });
    const waited: string[] = [];
    const device = createIphoneDevice({ dataDir: installed(), platform: "darwin", run, sleep: () => Promise.resolve() });
    const access = await device.access((check) => waited.push(check));
    expect(waited).toEqual(["pairing"]);
    expect(ran.map((entry) => entry.arguments)).toEqual([
      { no_touch_test: true, fix_wifi: false },
      { no_touch_test: true, fix_wifi: false },
      { no_touch_test: true, fix_wifi: true },
    ]);
    expect(access.ready).toBe(true);
    expect(access.connection).toBe("usb");
    expect(JSON.stringify(access)).not.toContain("00000000-TEST");
    expect(JSON.stringify(access)).not.toContain("raw detail");
  });

  it("stops waiting at the limit and names the step", async () => {
    let clock = 0;
    const device = createIphoneDevice({
      dataDir: installed(),
      platform: "darwin",
      run: fakeIph([], { doctor: [doctorReport(["developer_mode"], "usb")] }),
      waitMs: 10,
      sleep: () => {
        clock += 1;
        return new Promise((done) => setTimeout(done, 6));
      },
    });
    const access = await device.access();
    expect(clock).toBeGreaterThan(0);
    expect(access.ready).toBe(false);
    expect(accessReport("Test Mac", access)).toBe(
      "The iPhone on Test Mac is not ready. Turn on Developer Mode on the iPhone in Settings → Privacy & Security → Developer Mode, restart it, and confirm Turn On.",
    );
  });

  it("asks for USB when no iPhone is found at all", async () => {
    const device = createIphoneDevice({ dataDir: installed(), platform: "darwin", run: fakeIph([], { noDevice: true }), waitMs: 0 });
    const access = await device.access();
    expect(access).toMatchObject({ ready: false, connection: null, checks: [{ check: "connection", status: "fail", required: true }] });
    expect(accessReport("Test Mac", access)).toContain("Plug the iPhone into Test Mac by USB, or put it on the same Wi-Fi as Test Mac");
    expect(accessReport("Test Mac", access)).toContain("iph connect --ip");
  });
});

describe("iPhone: routed to a joined device", () => {
  it("tests and calls through the device, shows the waiting step, and returns a screenshot as an image", async () => {
    const { db, secrets } = await connected("dev-mac", "Test Mac");
    const ran: IphRan[] = [];
    const held: { release?: () => void } = {};
    const fake = fakeIph(ran, { doctor: [doctorReport(["screen_unlocked"], "wifi"), doctorReport([], "wifi")] });
    const device = createIphoneDevice({
      dataDir: installed(),
      platform: "darwin",
      run: fake,
      sleep: () =>
        new Promise((done) => {
          held.release = done;
        }),
    });
    const inner = refusingClient();
    const mcp = withIphoneDevice(inner, { db: () => db, asks: () => linkedAsks(iphoneRequestHandlers(device), true), local: null });
    const testing = testConnection(db, secrets, mcp, "iphone-here", NOW);
    await until(() => held.release !== undefined);
    expect(readConnection(db, "iphone-here")).toMatchObject({ state: "loading", detail: waitingText("Test Mac", "screen_unlocked") });
    expect(waitingText("Test Mac", "screen_unlocked")).toBe("Waiting for the iPhone on Test Mac. Unlock the iPhone.");
    held.release?.();
    expect(await testing).toEqual({ outcome: "ok", tools: IPHONE_TOOLS.length });
    const stored = readConnection(db, "iphone-here");
    expect(stored).toMatchObject({ state: "connected", detail: "The iPhone on Test Mac is ready over Wi-Fi." });
    const effects = Object.fromEntries((stored?.tools ?? []).map((tool) => [tool.name, tool.effect]));
    expect(effects).toMatchObject({ iphone_read: "read", iphone_screenshot: "read", iphone_tap: "write", iphone_type: "write" });

    const shot = await callConnection(db, secrets, mcp, "iphone-here", "iphone_screenshot", {}, NOW);
    expect(shot).toMatchObject({ ok: true, result: { content: [{ type: "text" }, { type: "image", mimeType: "image/png", data: PNG.toString("base64") }] } });
    const tapped = await callConnection(db, secrets, mcp, "iphone-here", "iphone_tap", { target: "General" }, NOW);
    expect(tapped).toMatchObject({ ok: true, result: { content: [{ type: "text" }] } });
    expect(JSON.stringify(tapped)).not.toContain("isError");
    const refused = await callConnection(db, secrets, mcp, "iphone-here", "iphone_batch", { steps: [] }, NOW);
    expect(refused).toEqual({ ok: true, result: { content: [{ type: "text", text: REFUSED_TEXT }], isError: true } });
    expect(inner.calls).toEqual([]);
  });

  it("needs permission while a step is left, with that step as the detail", async () => {
    const { db, secrets } = await connected("dev-mac", "Test Mac");
    const device = createIphoneDevice({ dataDir: installed(), platform: "darwin", run: fakeIph([], { doctor: [doctorReport(["pairing"], null)] }), waitMs: 0 });
    const mcp = withIphoneDevice(refusingClient(), { db: () => db, asks: () => linkedAsks(iphoneRequestHandlers(device), true), local: null });
    expect((await testConnection(db, secrets, mcp, "iphone-here", NOW)).outcome).toBe("failed");
    expect(readConnection(db, "iphone-here")).toMatchObject({
      state: "needs_permission",
      lastError: "The iPhone on Test Mac is not ready. Connect the iPhone to Test Mac by USB, unlock it, and tap Trust on it.",
    });
  });

  it("names an offline computer in a fixed sentence and stays connected", async () => {
    const { db, secrets } = await connected("dev-mac", "Test Mac");
    const device = createIphoneDevice({ dataDir: installed(), platform: "darwin", run: fakeIph([]) });
    let online = true;
    const mcp = withIphoneDevice(refusingClient(), { db: () => db, asks: () => linkedAsks(iphoneRequestHandlers(device), online), local: null });
    expect((await testConnection(db, secrets, mcp, "iphone-here", NOW)).outcome).toBe("ok");
    online = false;
    const offline = await callConnection(db, secrets, mcp, "iphone-here", "iphone_read", {}, NOW);
    expect(offline).toEqual({ ok: true, result: { content: [{ type: "text", text: offlineText("Test Mac") }], isError: true } });
    expect(offlineText("Test Mac")).toBe(
      "Test Mac is offline, and the iPhone on this connection is reached through that computer. Open Classify on Test Mac or wake it, then try again.",
    );
    expect(readConnection(db, "iphone-here")?.state).toBe("connected");
    db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(NOW, "dev-mac");
    const gone = await callConnection(db, secrets, mcp, "iphone-here", "iphone_read", {}, NOW);
    expect(JSON.stringify(gone)).toContain("no longer joined to Classify");
  });

  it("runs on the primary itself, and says when the primary cannot run iph", async () => {
    const db = open();
    registerPrimary(db, NOW);
    const primary = readPrimary(db) ?? "";
    installPlugin(db, tempDir(), { key: "k-iphone", catalog: "iphone" }, NOW, "local");
    const secrets = memorySecrets();
    await addConnection(db, secrets, { id: "iphone-here", connector: "iphone", label: "this-mac", fields: [{ field: "host", value: primary }] }, NOW);
    const name = readDevice(db, primary)?.name ?? "";
    const local = createIphoneDevice({ dataDir: installed(), platform: "darwin", run: fakeIph([]) });
    expect(await testConnection(db, secrets, withIphoneDevice(refusingClient(), { db: () => db, asks: () => null, local }), "iphone-here", NOW)).toEqual({
      outcome: "ok",
      tools: IPHONE_TOOLS.length,
    });
    const none = await testConnection(db, secrets, withIphoneDevice(refusingClient(), { db: () => db, asks: () => null, local: null }), "iphone-here", NOW);
    expect(JSON.stringify(none)).toContain(`${name} cannot reach an iPhone`);
  });
});

describe("iPhone: approval", () => {
  it("makes a submit or a Return a send, which asks in every mode", () => {
    expect(iphoneCallEffect("iphone_type", { text: "hi", submit: true })).toBe("send");
    expect(iphoneCallEffect("iphone_type", { text: "hi" })).toBeNull();
    expect(iphoneCallEffect("iphone_key", { key: "Return" })).toBe("send");
    expect(iphoneCallEffect("iphone_key", { key: "cmd+enter" })).toBe("send");
    expect(iphoneCallEffect("iphone_key", { key: "tab" })).toBeNull();
    expect(iphoneCallEffect("iphone_tap", { target: "Send" })).toBeNull();
    const connector = { connectorId: "iphone", tool: "iphone_type", address: "iphone/test-mac", arguments: { text: "hi", submit: true } };
    const request = { tool: "connector_call", contained: false, command: null, alwaysAsk: false, settingsChange: false, review: null, connector };
    const bot = { allowlist: ["connector_call"], orchestrator: true };
    expect(decide("full", { ...request, effect: "send" }, bot)).toBe("ask");
    expect(decide("full", { ...request, effect: "write" }, bot)).toBe("allow");
  });
});

describe("iPhone: the catalog", () => {
  it("lists every tool with its effect, and one plain field for the computer", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const entry = loadCatalog(root).find((item) => item.id === "iphone");
    if (entry === undefined) throw new Error("missing iphone");
    const connector = readPlugin(entry.dir).connectors.find((item) => item.id === "iphone");
    if (connector === undefined) throw new Error("missing connector");
    expect(Object.fromEntries(connector.toolRules.map((rule) => [rule.name, rule.effect]))).toEqual(
      Object.fromEntries(IPHONE_TOOLS.map((tool) => [tool.name, tool.effect])),
    );
    expect(connector.auth).toBe("key");
    expect(connector.keyFields).toEqual([{ id: "host", label: "Computer the iPhone plugs into", where: "env", name: "IPHONE_HOST_DEVICE", secret: false }]);
    expect(connector.guidelines).toContain("refused");
  });
});

async function connected(id: string, name: string): Promise<{ db: DatabaseSync; secrets: SecretStore }> {
  const db = open();
  registerPrimary(db, NOW);
  db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'joined', 'test-key', ?)").run(id, name, NOW);
  installPlugin(db, tempDir(), { key: "k-iphone", catalog: "iphone" }, NOW, "local");
  const secrets = memorySecrets();
  await addConnection(db, secrets, { id: "iphone-here", connector: "iphone", label: "test-mac", fields: [{ field: "host", value: id }] }, NOW);
  return { db, secrets };
}

function linkedAsks(handlers: DeviceRequestHandlers, online: boolean): DeviceAsks {
  const table = handlers as Record<string, (params: unknown, context: { signal: AbortSignal; part: (data: unknown) => void }) => unknown>;
  return {
    online: () => online,
    ask: (_device: string, name: string, params: unknown, options?: { onPart?: (part: never) => void }) => {
      const handler = table[name];
      if (handler === undefined) return Promise.reject(new Error(`no handler ${name}`));
      return Promise.resolve(handler(params, { signal: new AbortController().signal, part: (data) => options?.onPart?.(data as never) }));
    },
    advertise: () => undefined,
    onConnect: () => () => undefined,
    attach: () => undefined,
    detach: () => undefined,
    receive: () => undefined,
  } as unknown as DeviceAsks;
}

function refusingClient(): McpClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listTools() {
      calls.push("listTools");
      return Promise.resolve({ ok: false, error: "the inner client was used", kind: "error" });
    },
    callTool(input) {
      calls.push(input.name);
      return Promise.resolve({ ok: false, error: "the inner client was used", kind: "error" });
    },
  };
}

function installed(): string {
  const dir = tempDir();
  const folder = join(dir, "tools", "iph", IPH_VERSION);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "iph"), "fake iph\n");
  writeFileSync(join(folder, "iph.exe"), "fake iph\n");
  return dir;
}

function tarball(): Buffer {
  const dir = tempDir();
  mkdirSync(join(dir, "iph"));
  writeFileSync(join(dir, "iph", "iph"), "fake iph\n");
  const out = join(dir, "release.tar.gz");
  const result = spawnSync("tar", ["-czf", out, "-C", dir, "iph"]);
  if (result.status !== 0) throw new Error("tar failed");
  return readFileSync(out);
}

async function until(check: () => boolean): Promise<void> {
  for (let index = 0; index < 200 && !check(); index += 1) await new Promise((done) => setTimeout(done, 5));
  if (!check()) throw new Error("timed out");
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-iphone-"));
  directories.push(dir);
  return dir;
}

function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
  } as SecretStore;
}
