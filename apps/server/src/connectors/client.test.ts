import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { dataPaths } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { SecretStore } from "../secrets/store.js";
import {
  addConnection,
  addConnector,
  callConnection,
  definitionHash,
  nextConnectionState,
  readConnection,
  readConnector,
  replaceCachedTools,
  testConnection,
  updateConnector,
  type ConnectionSignal,
  type McpToolList,
} from "./connectors.js";
import { createMcpClient, STDIO_START_ERROR, type McpClock } from "./client.js";

const CANARY = "synthetic-key-do-not-log-0123456789";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const T0 = "2026-04-01T00:00:00.000Z";
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"]);

const databases: DatabaseSync[] = [];
const running: RunningDaemon[] = [];
const closers: (() => Promise<void>)[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
  removeTempHomes();
});

describe("connection state", () => {
  it("moves only through the reducer", () => {
    const signals: ConnectionSignal[] = ["disable", "enable", "attempt", "listed", "auth", "permission", "failed"];
    const fromDisabled: Record<ConnectionSignal, string> = {
      disable: "disabled",
      enable: "loading",
      attempt: "disabled",
      listed: "disabled",
      auth: "disabled",
      permission: "disabled",
      failed: "disabled",
    };
    const fromOther: Record<ConnectionSignal, string> = {
      disable: "disabled",
      enable: "connected",
      attempt: "loading",
      listed: "connected",
      auth: "needs_auth",
      permission: "needs_permission",
      failed: "error",
    };
    for (const signal of signals) {
      expect(nextConnectionState("disabled", signal)).toBe(fromDisabled[signal]);
      expect(nextConnectionState("connected", signal)).toBe(fromOther[signal]);
    }
  });

  it("lists the same tool over the current and legacy handshakes", async () => {
    const description = { text: "listed tool" };
    const fixture = await listenMcp((ctx) => {
      const server = new McpServer({ name: "fixture", version: "1.0.0" });
      if (description.text.length > 0) {
        server.registerTool(
          "echo",
          { title: "Echo", description: `${description.text} ${ctx.era}` },
          () => ({ content: [{ type: "text", text: "pong" }] }),
        );
      }
      return server;
    });
    const db = open();
    const secrets = memorySecrets();
    const auto = createMcpClient();
    const legacy = createMcpClient({ negotiation: "legacy" });
    closers.push(() => auto.close?.() ?? Promise.resolve(), () => legacy.close?.() ?? Promise.resolve());
    addConnector(db, httpTarget("notes", fixture.url), T0);
    await addConnection(db, secrets, { id: "auto-1", connector: "notes", label: "auto" }, T0);
    await addConnection(db, secrets, { id: "legacy-1", connector: "notes", label: "legacy" }, T0);

    const modern = await testConnection(db, secrets, auto, "auto-1", T0);
    const old = await testConnection(db, secrets, legacy, "legacy-1", T0);
    expect(modern).toEqual({ outcome: "ok", tools: 1 });
    expect(old).toEqual({ outcome: "ok", tools: 1 });
    const modernTool = readConnection(db, "auto-1")?.tools[0];
    const legacyTool = readConnection(db, "legacy-1")?.tools[0];
    expect(modernTool?.name).toBe("echo");
    expect(legacyTool?.name).toBe("echo");
    expect(modernTool?.description).toContain("modern");
    expect(legacyTool?.description).toContain("legacy");
    expect(modernTool?.effect).toBe("write");

    description.text = "";
    const empty = await testConnection(db, secrets, auto, "auto-1", T0);
    expect(empty).toEqual({ outcome: "ok", tools: 0 });
    expect(readConnection(db, "auto-1")?.tools).toEqual([]);

    description.text = "listed tool";
    await testConnection(db, secrets, auto, "auto-1", T0);
    const mark = lastSeq(db);
    description.text = "renamed tool";
    const changed = await testConnection(db, secrets, auto, "auto-1", T0);
    expect(changed).toEqual({ outcome: "ok", tools: 1 });
    const stored = readConnection(db, "auto-1");
    const tool = stored?.tools[0];
    if (tool === undefined) throw new Error("missing tool");
    expect(tool.definitionHash).toBe(
      definitionHash({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }),
    );
    expect(tool.description).toContain("renamed tool");
    expect(eventsAfter(db, mark)).toHaveLength(2);
    const fetchedAt = stored?.toolsFetchedAt;
    const again = lastSeq(db);
    await testConnection(db, secrets, auto, "auto-1", T0);
    expect(readConnection(db, "auto-1")?.toolsFetchedAt).toBe(fetchedAt);
    expect(eventsAfter(db, again)).toHaveLength(2);
  });

  it("stores the icon a custom connector's server declares, over the current and legacy handshakes", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    const fixture = await listenMcp(() => {
      const server = new McpServer({
        name: "fixture",
        version: "1.0.0",
        icons: [
          { src: "data:image/svg+xml,%3Csvg%2F%3E", theme: "dark" },
          { src: "data:image/jpeg;base64,iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/jpeg" },
        ],
      });
      server.registerTool("echo", { title: "Echo", description: "echo" }, () => ({ content: [{ type: "text", text: "pong" }] }));
      return server;
    });
    const db = open();
    const secrets = memorySecrets();
    const auto = createMcpClient();
    const legacy = createMcpClient({ negotiation: "legacy" });
    closers.push(() => auto.close?.() ?? Promise.resolve(), () => legacy.close?.() ?? Promise.resolve());
    addConnector(db, httpTarget("notes", fixture.url), T0);
    addConnector(db, httpTarget("notes-old", fixture.url), T0);
    await addConnection(db, secrets, { id: "auto-1", connector: "notes", label: "auto" }, T0);
    await addConnection(db, secrets, { id: "legacy-1", connector: "notes-old", label: "legacy" }, T0);

    expect(await testConnection(db, secrets, auto, "auto-1", T0)).toEqual({ outcome: "ok", tools: 1 });
    expect(await testConnection(db, secrets, legacy, "legacy-1", T0)).toEqual({ outcome: "ok", tools: 1 });

    expect(readConnector(db, "notes")?.icon).toBe(png);
    expect(readConnector(db, "notes-old")?.icon).toBe(png);
  });

  it("keeps the tools it can store and names each one it leaves out", async () => {
    const longKorean = "업무를 만든다. ".repeat(1_000);
    const flowSized = { type: "object", properties: { contents: { type: "string", description: "본".repeat(13_000) } } };
    const oversized = { type: "object", properties: { contents: { type: "string", description: "본".repeat(50_000) } } };
    const fixture = await listenMcp(() => {
      const server = new McpServer({ name: "fixture", version: "1.0.0" });
      const tool = (name: string, description: string, schema: object) => {
        server.registerTool(
          name,
          { title: "업".repeat(300), description, inputSchema: fromJsonSchema(schema) },
          () => ({ content: [{ type: "text", text: "pong" }] }),
        );
      };
      tool("flow_create_tasks", longKorean, flowSized);
      tool("flow_oversized", "short", oversized);
      tool("bad name", "short", { type: "object" });
      tool("echo", "echo", { type: "object" });
      return server;
    });
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, httpTarget("flow", fixture.url), T0);
    await addConnection(db, secrets, { id: "flow-1", connector: "flow", label: "primary" }, T0);

    expect(await testConnection(db, secrets, client, "flow-1", T0)).toEqual({ outcome: "ok", tools: 2 });
    const stored = readConnection(db, "flow-1");
    expect(stored?.state).toBe("connected");
    expect(stored?.tools.map((tool) => tool.name)).toEqual(["flow_create_tasks", "echo"]);
    const flow = stored?.tools[0];
    if (flow === undefined) throw new Error("missing tool");
    expect(flow.title).toBe("업".repeat(200));
    expect(flow.description).toBe(longKorean.slice(0, 8000));
    expect(flow.inputSchema).toMatchObject(flowSized);
    expect(flow.definitionHash).toBe(
      definitionHash({ name: flow.name, title: flow.title, description: flow.description, inputSchema: flow.inputSchema }),
    );
    expect(stored?.detail).toMatch(/^Left out 2 tools the server sent: /);
    expect(stored?.detail).toMatch(/flow_oversized: inputSchema must be at most 131072 UTF-8 bytes, not \d+/);
    expect(stored?.detail).toContain("bad name: name must be letters, digits, _ and -");
    expect(stored?.lastError).toBeNull();

    await testConnection(db, secrets, client, "flow-1", T0);
    expect(readConnection(db, "flow-1")?.tools).toEqual(stored?.tools);
  });

  it("reaches each connection state and keeps the previous tools after a failure", async () => {
    const gate = { current: "open" as Gate };
    const fixture = await listenMcp((ctx) => echoServer(`walk ${ctx.era}`), gate);
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, httpTarget("notes", fixture.url), T0);
    const added = await addConnection(db, secrets, { id: "walk", connector: "notes", label: "work" }, T0);
    expect(added.state).toBe("loading");
    const opened = lastSeq(db);

    const listed = await testConnection(db, secrets, client, "walk", T0);
    expect(listed).toEqual({ outcome: "ok", tools: 1 });
    expect(readConnection(db, "walk")?.state).toBe("connected");
    expect(eventsAfter(db, opened)).toHaveLength(1);
    const tools = JSON.stringify(readConnection(db, "walk")?.tools);
    expect(tools).not.toBe("[]");

    gate.current = "unauthorized";
    const denied = await testConnection(db, secrets, client, "walk", T0);
    expect(denied.outcome).toBe("failed");
    expect(readConnection(db, "walk")).toMatchObject({ state: "needs_auth", detail: null });
    expect(JSON.stringify(readConnection(db, "walk")?.tools)).toBe(tools);

    gate.current = "open";
    expect((await testConnection(db, secrets, client, "walk", T0)).outcome).toBe("ok");
    expect(readConnection(db, "walk")?.state).toBe("connected");

    gate.current = "scope";
    const limited = await testConnection(db, secrets, client, "walk", T0);
    expect(limited.outcome).toBe("failed");
    const permission = readConnection(db, "walk");
    expect(permission?.state).toBe("needs_permission");
    expect(permission?.detail).toBe("need files");
    expect(permission?.detail).toBe(permission?.lastError);
    expect(JSON.stringify(permission?.tools)).toBe(tools);

    gate.current = "open";
    expect((await testConnection(db, secrets, client, "walk", T0)).outcome).toBe("ok");
    expect(readConnection(db, "walk")).toMatchObject({ state: "connected", detail: null, lastError: null });

    gate.current = "forbidden";
    const forbidden = await testConnection(db, secrets, client, "walk", T0);
    expect(forbidden.outcome).toBe("failed");
    expect(readConnection(db, "walk")).toMatchObject({ state: "error", detail: null });
    expect(JSON.stringify(readConnection(db, "walk")?.tools)).toBe(tools);

    gate.current = "open";
    expect((await testConnection(db, secrets, client, "walk", T0)).outcome).toBe("ok");

    updateConnector(db, { id: "notes", key: "off", enabled: false }, T0, client);
    expect(readConnection(db, "walk")?.state).toBe("disabled");
    const whileOff = fixture.requests;
    const blocked = await testConnection(db, secrets, client, "walk", T0);
    expect(blocked).toEqual({ outcome: "failed", error: sentence("disabled") });
    expect(fixture.requests).toBe(whileOff);
    expect(readConnection(db, "walk")?.state).toBe("disabled");
    const beforeEnable = fixture.requests;
    updateConnector(db, { id: "notes", key: "on", enabled: true }, T0, client);
    expect(readConnection(db, "walk")?.state).toBe("loading");
    expect(fixture.requests).toBe(beforeEnable);
    expect((await testConnection(db, secrets, client, "walk", T0)).outcome).toBe("ok");
    expect(readConnection(db, "walk")?.state).toBe("connected");

    await fixture.close();
    const refused = await testConnection(db, secrets, client, "walk", T0);
    expect(refused.outcome).toBe("failed");
    expect(readConnection(db, "walk")?.state).toBe("error");
    expect(JSON.stringify(readConnection(db, "walk")?.tools)).toBe(tools);
    expect(JSON.stringify(readConnection(db, "walk")?.tools)).not.toBe("[]");
  });

  it("redacts a permission challenge that repeats a secret", async () => {
    const fixture = await listenMcp(() => echoServer("secret"), {
      current: "scope",
      scopeDescription: `need ${CANARY}`,
    });
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, keyTarget("notes", fixture.url), T0);
    await addConnection(db, secrets, keyFields("secret-1", "work"), T0);
    const tested = await testConnection(db, secrets, client, "secret-1", T0);
    expect(tested.outcome).toBe("failed");
    expect(JSON.stringify(tested)).not.toContain(CANARY);
    const row = readConnection(db, "secret-1");
    expect(row?.state).toBe("needs_permission");
    expect(row?.detail).toBe("need [redacted]");
    expect(row?.detail).toBe(row?.lastError);
    expect(JSON.stringify(row)).not.toContain(CANARY);
    expect(JSON.stringify(eventsAfter(db, 0))).not.toContain(CANARY);
  });
});

describe("stdio lifetime", () => {
  it("backs off after a crash and does not spawn during the wait", async () => {
    const clock = fakeClock();
    const dir = scratch();
    const log = join(dir, "spawns.txt");
    const script = join(dir, "crash.mjs");
    writeFileSync(script, "import { appendFileSync } from 'node:fs';\nappendFileSync(process.argv[2], 'x\\n');\nprocess.exit(1);\n");
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient({ clock, env: { KEEP: "yes" } });
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, stdioTarget("desk", [script, log]), T0);
    await addConnection(db, secrets, { id: "crash-1", connector: "desk", label: "work" }, T0);

    const first = await testConnection(db, secrets, client, "crash-1", T0);
    expect(first.outcome).toBe("failed");
    expect(readConnection(db, "crash-1")?.state).toBe("error");
    const grew = spawnCount(log);
    expect(grew).toBeGreaterThan(0);

    const changed = lastSeq(db);
    await testConnection(db, secrets, client, "crash-1", T0);
    expect(spawnCount(log)).toBe(grew);
    expect(readConnection(db, "crash-1")?.lastError).toBe(STDIO_START_ERROR);
    expect(eventsAfter(db, changed)).toHaveLength(1);
    const quiet = lastSeq(db);
    await testConnection(db, secrets, client, "crash-1", T0);
    expect(eventsAfter(db, quiet)).toEqual([]);
    expect(spawnCount(log)).toBe(grew);

    const skipped = await callConnection(db, secrets, client, "crash-1", "echo", {}, T0);
    expect(skipped).toEqual({ ok: false, state: "error", message: sentence("error") });
    expect(spawnCount(log)).toBe(grew);

    db.prepare("UPDATE connections SET state = 'connected' WHERE id = 'crash-1'").run();
    const deferred = await callConnection(db, secrets, client, "crash-1", "echo", {}, T0);
    expect(deferred).toEqual({ ok: false, state: "error", message: sentence("error") });
    expect(spawnCount(log)).toBe(grew);

    const delays = [30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000];
    for (const delay of delays) {
      const before = spawnCount(log);
      clock.advance(delay - 1);
      await testConnection(db, secrets, client, "crash-1", T0);
      expect(spawnCount(log)).toBe(before);
      clock.advance(1);
      await testConnection(db, secrets, client, "crash-1", T0);
      expect(spawnCount(log)).toBeGreaterThan(before);
    }
  }, 60_000);

  it("stops an idle child and starts a new one on the next test", async () => {
    const clock = fakeClock();
    const dir = scratch();
    const pidDir = join(dir, "pids");
    mkdirSync(pidDir);
    const script = join(dir, "serve.mjs");
    writeFileSync(script, serveScript(pidDir));
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient({ clock });
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, stdioTarget("desk", [script]), T0);
    await addConnection(db, secrets, { id: "idle-1", connector: "desk", label: "work" }, T0);

    expect((await testConnection(db, secrets, client, "idle-1", T0)).outcome).toBe("ok");
    const first = await waitForPid(pidDir);
    clock.advance(600_000);
    await waitFor(() => readdirSync(pidDir).length === 0);
    expect((await testConnection(db, secrets, client, "idle-1", T0)).outcome).toBe("ok");
    const second = await waitForPid(pidDir);
    expect(second).not.toBe(first);
  }, 60_000);

  it("starts a child with a relative cwd inside the data directory", async () => {
    const dataDir = scratch();
    const pluginDir = join(dataDir, "plugins", "notes");
    const pidDir = join(dataDir, "pids");
    const proof = join(dataDir, "cwd.txt");
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(pidDir);
    const script = join(dataDir, "serve.mjs");
    writeFileSync(script, `${serveScript(pidDir)}writeFileSync(${JSON.stringify(proof)}, process.cwd());\n`);
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient({ dataDir });
    closers.push(() => client.close?.() ?? Promise.resolve());
    const connector = stdioTarget("desk", [script]);
    addConnector(db, { ...connector, target: { ...connector.target, cwd: "plugins/notes" } }, T0);
    await addConnection(db, secrets, { id: "cwd-1", connector: "desk", label: "work" }, T0);
    expect((await testConnection(db, secrets, client, "cwd-1", T0)).outcome).toBe("ok");
    expect(readFileSync(proof, "utf8")).toBe(realpathSync(pluginDir));
  }, 60_000);

  it("gives the child the connection env and drops loader overrides", async () => {
    const dir = scratch();
    const pidDir = join(dir, "pids");
    const proof = join(dir, "env.json");
    mkdirSync(pidDir);
    const script = join(dir, "env.mjs");
    writeFileSync(script, envScript(proof, pidDir));
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient({
      env: {
        KEEP: "keep-me",
        WORKSPACE: "from-daemon",
        NODE_OPTIONS: "--inspect",
        LD_PRELOAD: "/tmp/libevil.so",
        DYLD_INSERT_LIBRARIES: "/tmp/libevil.dylib",
      },
    });
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, envTarget("desk", [script]), T0);
    await addConnection(db, secrets, envFields("env-1", "work"), T0);
    const tested = await testConnection(db, secrets, client, "env-1", T0);
    expect(tested.outcome).toBe("ok");
    const received = JSON.parse(readFileSync(proof, "utf8")) as Record<string, string | null>;
    expect(received.TOKEN).toBe(CANARY);
    expect(received.WORKSPACE).toBe("example");
    expect(received.KEEP).toBe("keep-me");
    expect(received.NODE_OPTIONS).toBeNull();
    expect(received.LD_PRELOAD).toBeNull();
    expect(received.DYLD_INSERT_LIBRARIES).toBeNull();
    expect(JSON.stringify(readConnection(db, "env-1"))).not.toContain(CANARY);
    expect(JSON.stringify(eventsAfter(db, 0))).not.toContain(CANARY);
  }, 60_000);
});

describe("calls and refresh", () => {
  it("refuses a call unless the connection is connected", async () => {
    const gate = { current: "open" as Gate };
    const fixture = await listenMcp(() => echoServer("call"), gate);
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, httpTarget("notes", fixture.url), T0);
    await addConnection(db, secrets, { id: "call-1", connector: "notes", label: "work" }, T0);
    const loadingHits = fixture.requests;
    const loading = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(loading).toEqual({ ok: false, state: "loading", message: sentence("loading") });
    expect(fixture.requests).toBe(loadingHits);

    expect((await testConnection(db, secrets, client, "call-1", T0)).outcome).toBe("ok");
    const mark = lastSeq(db);
    const called = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(called.ok).toBe(true);
    if (!called.ok) throw new Error("call failed");
    expect(JSON.stringify(called.result)).toContain("pong");
    expect(readConnection(db, "call-1")?.state).toBe("connected");
    expect(eventsAfter(db, mark)).toEqual([]);

    await expect(callConnection(db, secrets, client, "call-1", "echo", [], T0)).rejects.toThrow(
      "arguments must be an object",
    );
    expect(readConnection(db, "call-1")?.state).toBe("connected");

    gate.current = "unauthorized";
    const beforeDeny = fixture.requests;
    const denied = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(denied).toEqual({ ok: false, state: "needs_auth", message: sentence("needs_auth") });
    expect(fixture.requests).toBeGreaterThan(beforeDeny);
    expect(JSON.stringify(readConnection(db, "call-1")?.tools)).not.toBe("[]");
    const authHits = fixture.requests;
    const still = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(still).toEqual({ ok: false, state: "needs_auth", message: sentence("needs_auth") });
    expect(fixture.requests).toBe(authHits);

    gate.current = "open";
    await testConnection(db, secrets, client, "call-1", T0);
    gate.current = "forbidden";
    const brief = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(brief).toMatchObject({ ok: false, state: "connected" });
    await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    const broken = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(broken).toEqual({ ok: false, state: "error", message: sentence("error") });
    const errorHits = fixture.requests;
    expect(await callConnection(db, secrets, client, "call-1", "echo", {}, T0)).toEqual(broken);
    expect(fixture.requests).toBe(errorHits);

    updateConnector(db, { id: "notes", key: "off", enabled: false }, T0, client);
    const disabledHits = fixture.requests;
    const disabled = await callConnection(db, secrets, client, "call-1", "echo", {}, T0);
    expect(disabled).toEqual({ ok: false, state: "disabled", message: sentence("disabled") });
    expect(fixture.requests).toBe(disabledHits);
  });

  it("stores a changed tool list once when the child reports it", async () => {
    const dir = scratch();
    const flag = join(dir, "flag");
    const pidDir = join(dir, "pids");
    mkdirSync(pidDir);
    const script = join(dir, "notify.mjs");
    writeFileSync(script, notifyScript(flag, pidDir));
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient({
      onToolsChanged(session, tools) {
        const pending = replaceCachedTools(db, secrets, session, tools, T0);
        void pending.catch(() => undefined);
      },
    });
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, stdioTarget("desk", [script]), T0);
    await addConnection(db, secrets, { id: "note-1", connector: "desk", label: "work" }, T0);
    expect((await testConnection(db, secrets, client, "note-1", T0)).outcome).toBe("ok");
    expect(readConnection(db, "note-1")?.tools[0]?.description).toBe("first");
    const mark = lastSeq(db);
    writeFileSync(flag, "go");
    await waitFor(() => readConnection(db, "note-1")?.tools[0]?.description === "changed");
    const refreshed = readConnection(db, "note-1")?.tools[0];
    if (refreshed === undefined) throw new Error("missing refreshed tool");
    expect(refreshed.definitionHash).toBe(
      definitionHash({
        name: refreshed.name,
        title: refreshed.title,
        description: refreshed.description,
        inputSchema: refreshed.inputSchema,
      }),
    );
    expect(eventsAfter(db, mark)).toHaveLength(1);
    const quiet = lastSeq(db);
    await replaceCachedTools(db, secrets, "note-1", [listedTool(refreshed)], T0);
    expect(eventsAfter(db, quiet)).toEqual([]);

    const invalid: McpToolList = {
      name: "bad name",
      title: "Bad",
      description: "nope",
      inputSchema: {},
    };
    const beforeInvalid = lastSeq(db);
    await replaceCachedTools(db, secrets, "note-1", [listedTool(refreshed), invalid], T0);
    expect(readConnection(db, "note-1")).toMatchObject({
      state: "connected",
      detail: "Left out 1 tool the server sent: bad name: name must be letters, digits, _ and -",
    });
    expect(readConnection(db, "note-1")?.tools.map((tool) => tool.description)).toEqual(["changed"]);
    expect(eventsAfter(db, beforeInvalid)).toHaveLength(1);
    const again = lastSeq(db);
    await replaceCachedTools(db, secrets, "note-1", [listedTool(refreshed), invalid], T0);
    expect(eventsAfter(db, again)).toEqual([]);
  }, 60_000);

  it("refuses oauth and local before any request", async () => {
    let requests = 0;
    const server = createServer((_req, res) => {
      requests += 1;
      res.writeHead(200);
      res.end("no");
    });
    closers.push(() => closeHttp(server));
    await listen(server);
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const url = `http://127.0.0.1:${String(address.port)}/mcp`;
    const db = open();
    const secrets = memorySecrets();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    addConnector(db, { id: "cloud", title: "Cloud", auth: "oauth", target: { transport: "http", url } }, T0);
    addConnector(
      db,
      { id: "desk", title: "Desk", auth: "local", target: { transport: "stdio", command: process.execPath, args: ["-e", ""], cwd: null } },
      T0,
    );
    await expect(addConnection(db, secrets, { id: "cloud-1", connector: "cloud", label: "work" }, T0)).rejects.toThrow(
      "an oauth connection needs a credential",
    );
    await expect(addConnection(db, secrets, { id: "desk-1", connector: "desk", label: "work" }, T0)).rejects.toThrow(
      "local sign-in is not available yet",
    );
    db.prepare(
      `INSERT INTO connections (
        id, connector_id, label, state, detail, issuer, client_id, granted_scopes, settings, notes, tools, tools_fetched_at, last_error, created_at
      ) VALUES ('cloud-1', 'cloud', 'work', 'loading', NULL, NULL, NULL, '[]', '[]', '', '[]', NULL, NULL, ?)`,
    ).run(T0);
    await expect(testConnection(db, secrets, client, "cloud-1", T0)).rejects.toThrow("this connection has no credential");
    await expect(callConnection(db, secrets, client, "cloud-1", "echo", {}, T0)).resolves.toMatchObject({
      ok: false,
      state: "loading",
    });
    expect(requests).toBe(0);
  });
});

describe("daemon connector", () => {
  it("keeps a secret header out of the log and proves the server received it", async () => {
    const seen: string[] = [];
    const fixture = await listenMcp(() => echoServer("daemon"), { current: "open", capture: seen });
    const { home, dataDir } = tempHome();
    const lines: string[] = [];
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      env: {},
      platform: "linux",
      stderr: (line) => {
        lines.push(line);
      },
    });
    running.push(daemon);
    await run(["unlock"], { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE, platform: "linux" });
    await callMethod(daemon.socketPath, "connector.add", keyTarget("desk", fixture.url));
    await callMethod(daemon.socketPath, "connection.add", { ...keyFields("desk-work", "work"), connector: "desk" });
    const tested = await callMethod(daemon.socketPath, "connection.test", { id: "desk-work" });
    expect(tested).toEqual({ outcome: "ok", tools: 1 });
    expect(seen).toContain(CANARY);
    const reader = openDatabase(dataPaths(dataDir).databasePath);
    try {
      const rows = JSON.stringify(reader.prepare("SELECT state, detail, last_error, tools, settings FROM connections").all());
      const events = JSON.stringify(reader.prepare("SELECT type, ref FROM events").all());
      expect(rows).not.toContain(CANARY);
      expect(events).not.toContain(CANARY);
    } finally {
      reader.close();
    }
    const log = readFileSync(dataPaths(dataDir).logFile, "utf8");
    expect(log).not.toContain(CANARY);
    expect(lines.join("\n")).not.toContain(CANARY);
  });
});

type Gate = "open" | "unauthorized" | "scope" | "forbidden";

interface GateState {
  current: Gate;
  scopeDescription?: string;
  capture?: string[];
}

function echoServer(description: string): McpServer {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });
  server.registerTool("echo", { title: "Echo", description }, () => ({ content: [{ type: "text", text: "pong" }] }));
  return server;
}

async function listenMcp(
  factory: (ctx: { era: "legacy" | "modern" }) => McpServer,
  gate: GateState = { current: "open" },
): Promise<{ url: string; requests: number; close: () => Promise<void> }> {
  const handler = createMcpHandler(factory);
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    const authorization = req.headers.authorization;
    if (typeof authorization === "string") gate.capture?.push(authorization);
    void serveGated(req, res, handler, gate).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  closers.push(() => closeHttp(server));
  await listen(server);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${String(address.port)}/mcp`,
    get requests() {
      return requests;
    },
    close: () => closeHttp(server),
  };
}

async function serveGated(
  req: IncomingMessage,
  res: ServerResponse,
  handler: { fetch: (request: Request) => Promise<Response> },
  gate: GateState,
): Promise<void> {
  if (gate.current === "unauthorized") {
    res.writeHead(401, { "content-type": "text/plain" });
    res.end("unauthorized");
    return;
  }
  if (gate.current === "scope") {
    const description = gate.scopeDescription ?? "need files";
    res.writeHead(403, {
      "www-authenticate": `Bearer error="insufficient_scope", error_description="${description}", scope="files"`,
      "content-type": "text/plain",
    });
    res.end("scope");
    return;
  }
  if (gate.current === "forbidden") {
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("forbidden");
    return;
  }
  const response = await handler.fetch(await toWebRequest(req));
  await writeWebResponse(res, response);
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP.has(key)) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else headers.set(key, value);
  }
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers });
  const body = await readBody(req);
  if (body.length === 0) return new Request(url, { method, headers });
  return new Request(url, { method, headers, body });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    if (!HOP.has(key)) headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (response.body === null) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!res.write(Buffer.from(chunk.value))) {
        await new Promise((resolve) => {
          res.once("drain", resolve);
        });
      }
    }
    res.end();
  } catch {
    res.destroy();
  }
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
}

function closeHttp(server: Server): Promise<void> {
  server.closeAllConnections();
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function fakeClock(): McpClock & { advance(ms: number): void } {
  let now = 0;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  return {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    advance(ms) {
      now += ms;
      let fired = true;
      while (fired) {
        fired = false;
        for (const timer of timers) {
          if (timer.cancelled || timer.at > now) continue;
          timer.cancelled = true;
          timer.run();
          fired = true;
        }
      }
    },
  };
}

function serveScript(pidDir: string): string {
  const serverEntry = import.meta.resolve("@modelcontextprotocol/server");
  const stdioEntry = import.meta.resolve("@modelcontextprotocol/server/stdio");
  return [
    "import { unlinkSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    `import { McpServer } from ${JSON.stringify(serverEntry)};`,
    `import { serveStdio } from ${JSON.stringify(stdioEntry)};`,
    `const pidFile = join(${JSON.stringify(pidDir)}, String(process.pid));`,
    "const cleanup = () => { try { unlinkSync(pidFile); } catch { /* already gone */ } };",
    "process.on('exit', cleanup);",
    "process.on('SIGTERM', () => { cleanup(); process.exit(0); });",
    "writeFileSync(pidFile, 'up');",
    "serveStdio(() => {",
    "  const server = new McpServer({ name: 'child', version: '1.0.0' });",
    "  server.registerTool('echo', { title: 'Echo', description: 'child' }, async () => ({ content: [{ type: 'text', text: 'child' }] }));",
    "  return server;",
    "});",
    "",
  ].join("\n");
}

function envScript(proof: string, pidDir: string): string {
  const serverEntry = import.meta.resolve("@modelcontextprotocol/server");
  const stdioEntry = import.meta.resolve("@modelcontextprotocol/server/stdio");
  return [
    "import { unlinkSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    `import { McpServer } from ${JSON.stringify(serverEntry)};`,
    `import { serveStdio } from ${JSON.stringify(stdioEntry)};`,
    `writeFileSync(${JSON.stringify(proof)}, JSON.stringify({`,
    "  TOKEN: process.env.TOKEN ?? null,",
    "  WORKSPACE: process.env.WORKSPACE ?? null,",
    "  KEEP: process.env.KEEP ?? null,",
    "  NODE_OPTIONS: process.env.NODE_OPTIONS ?? null,",
    "  LD_PRELOAD: process.env.LD_PRELOAD ?? null,",
    "  DYLD_INSERT_LIBRARIES: process.env.DYLD_INSERT_LIBRARIES ?? null,",
    "}));",
    `const pidFile = join(${JSON.stringify(pidDir)}, String(process.pid));`,
    "const cleanup = () => { try { unlinkSync(pidFile); } catch { /* already gone */ } };",
    "process.on('exit', cleanup);",
    "process.on('SIGTERM', () => { cleanup(); process.exit(0); });",
    "writeFileSync(pidFile, 'up');",
    "serveStdio(() => {",
    "  const server = new McpServer({ name: 'child', version: '1.0.0' });",
    "  server.registerTool('echo', { title: 'Echo', description: 'child' }, async () => ({ content: [{ type: 'text', text: 'child' }] }));",
    "  return server;",
    "});",
    "",
  ].join("\n");
}

function notifyScript(flag: string, pidDir: string): string {
  const serverEntry = import.meta.resolve("@modelcontextprotocol/server");
  const stdioEntry = import.meta.resolve("@modelcontextprotocol/server/stdio");
  return [
    "import { existsSync, unlinkSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    `import { McpServer } from ${JSON.stringify(serverEntry)};`,
    `import { serveStdio } from ${JSON.stringify(stdioEntry)};`,
    `const pidFile = join(${JSON.stringify(pidDir)}, String(process.pid));`,
    "const cleanup = () => { try { unlinkSync(pidFile); } catch { /* already gone */ } };",
    "process.on('exit', cleanup);",
    "process.on('SIGTERM', () => { cleanup(); process.exit(0); });",
    "writeFileSync(pidFile, 'up');",
    "serveStdio(() => {",
    "  const server = new McpServer({ name: 'child', version: '1.0.0' });",
    "  const tool = server.registerTool('echo', { title: 'Echo', description: 'first' }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));",
    "  const timer = setInterval(() => {",
    `    if (existsSync(${JSON.stringify(flag)})) { tool.update({ description: 'changed' }); clearInterval(timer); }`,
    "  }, 20);",
    "  timer.unref();",
    "  return server;",
    "});",
    "",
  ].join("\n");
}

function listedTool(tool: { name: string; title: string; description: string; inputSchema: unknown }): McpToolList {
  return { name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema };
}

function spawnCount(log: string): number {
  try {
    return readFileSync(log, "utf8").length;
  } catch {
    return 0;
  }
}

async function waitForPid(pidDir: string): Promise<string> {
  let name = "";
  await waitFor(() => {
    const names = readdirSync(pidDir);
    const found = names[0];
    if (names.length !== 1 || found === undefined) return false;
    name = found;
    return true;
  });
  return name;
}

async function waitFor(check: () => boolean): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 5_000) throw new Error("timed out");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
}

function sentence(state: string): string {
  return `The connection is ${state}. Report that state to the user. Do not work around it.`;
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-mcp-"));
  dirs.push(dir);
  return dir;
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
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
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function httpTarget(id: string, url: string) {
  return { id, title: "Notes", auth: "none" as const, target: { transport: "http" as const, url } };
}

function keyTarget(id: string, url: string) {
  return {
    id,
    title: "Notes",
    auth: "key" as const,
    target: { transport: "http" as const, url },
    keyFields: [
      { id: "token", label: "token", where: "header" as const, name: "Authorization", secret: true },
      { id: "workspace", label: "workspace", where: "env" as const, name: "WORKSPACE", secret: false },
    ],
  };
}

function keyFields(id: string, label: string) {
  return {
    id,
    connector: "notes",
    label,
    fields: [
      { field: "token", value: CANARY },
      { field: "workspace", value: "example" },
    ],
  };
}

function stdioTarget(id: string, args: readonly string[]) {
  return {
    id,
    title: "Desk",
    auth: "none" as const,
    target: { transport: "stdio" as const, command: process.execPath, args: [...args], cwd: null },
  };
}

function envTarget(id: string, args: readonly string[]) {
  return {
    id,
    title: "Desk",
    auth: "key" as const,
    target: { transport: "stdio" as const, command: process.execPath, args: [...args], cwd: null },
    keyFields: [
      { id: "token", label: "token", where: "env" as const, name: "TOKEN", secret: true },
      { id: "workspace", label: "workspace", where: "env" as const, name: "WORKSPACE", secret: false },
    ],
  };
}

function envFields(id: string, label: string) {
  return {
    id,
    connector: "desk",
    label,
    fields: [
      { field: "token", value: CANARY },
      { field: "workspace", value: "example" },
    ],
  };
}

function lastSeq(db: DatabaseSync): number {
  return eventsAfter(db, 0).at(-1)?.seq ?? 0;
}
