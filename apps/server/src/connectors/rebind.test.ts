import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { MAC_CONNECTOR, withMacComputer } from "../computer/route.js";
import { seedMacConnection } from "../computer/seed.js";
import { startDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { eventsAfter, migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { registerPrimary, revokeDevice } from "../devices/devices.js";
import { recordMachineId } from "../devices/machines.js";
import { fakeOsascript, type Ran } from "../icloud-mac/fake-osascript.test-util.js";
import { startJoinedDaemon } from "../join/daemon.js";
import { installPlugin } from "../plugins/install.js";
import type { Services } from "../protocol/dispatch.js";
import type { SecretStore } from "../secrets/store.js";
import { systemPath } from "../test/system-path.test-util.js";
import {
  addConnection,
  addConnector,
  callConnection,
  listConnectors,
  readConnection,
  readConnector,
  updateConnection,
  updateConnector,
  type McpClient,
} from "./connectors.js";
import { rebindJoinedConnectors } from "./rebind.js";

const NOW = "2026-12-26T10:00:00.000Z";
const LATER = "2026-12-26T10:05:00.000Z";
const MAC_A = "a".repeat(64);
const MAC_B = "b".repeat(64);

const databases: DatabaseSync[] = [];
const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];
const quiet = () => undefined;

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
  removeTempHomes();
});

function openDb(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  databases.push(db);
  migrate(db);
  registerPrimary(db, NOW);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "maru-rebind-"));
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
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function addDevice(
  db: DatabaseSync,
  id: string,
  name: string,
  kind: "joined" | "client",
  options: { machine?: string; revoked?: boolean; pairedAt?: string } = {},
): void {
  db.prepare(
    "INSERT INTO devices (id, name, kind, public_key, paired_at, revoked_at, machine_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    name,
    kind,
    `key-${id}`,
    options.pairedAt ?? NOW,
    options.revoked === true ? LATER : null,
    options.machine ?? null,
  );
}

function recordingMcp(): {
  readonly mcp: McpClient;
  readonly listed: string[];
  readonly stopped: string[];
} {
  const listed: string[] = [];
  const stopped: string[] = [];
  const mcp: McpClient = {
    listTools(input) {
      if (input.session !== undefined) listed.push(input.session);
      return Promise.resolve({
        ok: true,
        tools: [{ name: "ping", title: "Ping", description: "Check host", inputSchema: { type: "object" } }],
      });
    },
    stop(session) {
      stopped.push(session);
    },
  };
  return { mcp, listed, stopped };
}

function macConnectionRows(db: DatabaseSync) {
  return listConnectors(db).connectors.find((item) => item.id === MAC_CONNECTOR)?.connections ?? [];
}

function auditRows(db: DatabaseSync): { actor: string; action: string; target: string | null }[] {
  return db
    .prepare("SELECT actor, action, target FROM audit ORDER BY id")
    .all() as { actor: string; action: string; target: string | null }[];
}

async function until(check: () => boolean, what: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("rebindJoinedConnectors", () => {
  it("rebinds iphone, icloud-mac, mac, and custom host-scoped connectors to the replacement joined device, logs audit entries, and reloads them", async () => {
    const db = openDb();
    const dataDir = tempDir();
    const secrets = memorySecrets();
    const { mcp, listed, stopped } = recordingMcp();
    const logs: { level: string; event: string; fields: Readonly<Record<string, string>> }[] = [];

    installPlugin(db, dataDir, { key: "k-iphone", catalog: "iphone" }, NOW, "local");
    installPlugin(db, dataDir, { key: "k-icloud", catalog: "icloud" }, NOW, "local");
    installPlugin(db, dataDir, { key: "k-mac", catalog: "mac" }, NOW, "local");
    addConnector(
      db,
      {
        id: "custom-host",
        title: "Custom Host",
        target: { transport: "stdio", command: "custom-host", args: [], cwd: null },
        auth: "key",
        keyFields: [{ id: "host", label: "Host", where: "env", name: "CUSTOM_HOST", secret: false }],
      },
      NOW,
    );

    addDevice(db, "dev-old", "My Mac", "joined", { machine: MAC_A });
    await addConnection(db, secrets, { id: "iphone-1", connector: "iphone", label: "my-mac", fields: [{ field: "host", value: "dev-old" }] }, NOW);
    await addConnection(db, secrets, { id: "icloud-mac-1", connector: "icloud-mac", label: "my-mac", fields: [{ field: "mac", value: "dev-old" }] }, NOW);
    await addConnection(db, secrets, { id: "mac-dev-old", connector: "mac", label: "my-mac", fields: [{ field: "host", value: "dev-old" }] }, NOW);
    await addConnection(db, secrets, { id: "custom-1", connector: "custom-host", label: "my-mac", fields: [{ field: "host", value: "dev-old" }] }, NOW);

    db.prepare("UPDATE connections SET state = 'error', last_error = 'device revoked' WHERE id IN ('iphone-1', 'icloud-mac-1', 'mac-dev-old', 'custom-1')").run();

    revokeDevice(db, "dev-old", "person", LATER);
    addDevice(db, "dev-new", "My Mac", "joined");
    recordMachineId(db, "dev-new", MAC_A, "20261226.0.0", LATER);

    const startSeq = newestSeq(db);
    const outcome = await rebindJoinedConnectors(
      {
        db,
        secrets,
        mcp,
        now: () => new Date(LATER),
        log: (level, event, fields) => {
          logs.push({ level, event, fields });
        },
      },
      "dev-new",
      MAC_A,
    );
    await outcome.reconnect;

    expect(outcome.rebound.map((item) => ({ id: item.id, field: item.field, from: item.from, to: item.to })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "custom-1", field: "host", from: "dev-old", to: "dev-new" },
      { id: "icloud-mac-1", field: "mac", from: "dev-old", to: "dev-new" },
      { id: "iphone-1", field: "host", from: "dev-old", to: "dev-new" },
      { id: "mac-dev-old", field: "host", from: "dev-old", to: "dev-new" },
    ]);
    expect(outcome.removed).toEqual([]);

    expect(readConnection(db, "iphone-1")).toMatchObject({ state: "connected", settings: [{ field: "host", value: "dev-new" }] });
    expect(readConnection(db, "icloud-mac-1")).toMatchObject({ state: "connected", settings: [{ field: "mac", value: "dev-new" }] });
    expect(readConnection(db, "mac-dev-old")).toMatchObject({ state: "connected", settings: [{ field: "host", value: "dev-new" }] });
    expect(readConnection(db, "custom-1")).toMatchObject({ state: "connected", settings: [{ field: "host", value: "dev-new" }] });

    expect(stopped.sort()).toEqual(["custom-1", "icloud-mac-1", "iphone-1", "mac-dev-old"]);
    expect(listed.sort()).toEqual(["custom-1", "icloud-mac-1", "iphone-1", "mac-dev-old"]);

    const events = eventsAfter(db, startSeq).filter((event) => event.type === "connection").map((event) => event.ref);
    expect(events).toEqual(expect.arrayContaining(["iphone-1", "icloud-mac-1", "mac-dev-old", "custom-1"]));

    const audits = auditRows(db).filter((row) => row.action === "connection.rebind");
    expect(audits).toHaveLength(4);
    expect(audits.map((row) => `${row.actor}|${row.target ?? ""}`).sort()).toEqual([
      "device:dev-new|custom-1 dev-old->dev-new",
      "device:dev-new|icloud-mac-1 dev-old->dev-new",
      "device:dev-new|iphone-1 dev-old->dev-new",
      "device:dev-new|mac-dev-old dev-old->dev-new",
    ]);

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ level: "info", event: "connector-rebind", fields: { device: "dev-new", machineId: MAC_A } });

    const second = await rebindJoinedConnectors({ db, secrets, mcp, now: () => new Date(LATER) }, "dev-new", MAC_A);
    await second.reconnect;
    expect(second.rebound).toEqual([]);
    expect(second.removed).toEqual([]);
    expect(listed).toHaveLength(4);
  });

  it("avoids numbered mac duplicates across repeated rejoins regardless of machine.report vs agent.report order", async () => {
    const db = openDb();
    const dataDir = tempDir();
    const secrets = memorySecrets();
    const inner = recordingMcp().mcp;
    const mcp = withMacComputer(inner, { db: () => db, asks: () => null, local: null });
    const host = { db, dataDir, secrets, mcp, now: () => new Date(NOW) };

    addDevice(db, "dev-1", "Test Mac", "joined");
    recordMachineId(db, "dev-1", MAC_A, "1.0.0", NOW);
    expect(await seedMacConnection(host, "dev-1", [{ name: "cua-driver" }])).toBe("mac-dev-1");
    expect(macConnectionRows(db).map((row) => ({ id: row.id, label: row.label, settings: row.settings }))).toEqual([
      { id: "mac-dev-1", label: "test-mac", settings: [{ field: "host", value: "dev-1" }] },
    ]);

    revokeDevice(db, "dev-1", "person", LATER);
    addDevice(db, "dev-2", "Test Mac", "joined");
    recordMachineId(db, "dev-2", MAC_A, "1.0.0", LATER);
    const r2 = await rebindJoinedConnectors(host, "dev-2", MAC_A);
    await r2.reconnect;
    expect(await seedMacConnection(host, "dev-2", [{ name: "cua-driver" }])).toBeNull();
    expect(macConnectionRows(db).map((row) => ({ id: row.id, label: row.label, settings: row.settings }))).toEqual([
      { id: "mac-dev-1", label: "test-mac", settings: [{ field: "host", value: "dev-2" }] },
    ]);

    revokeDevice(db, "dev-2", "person", LATER);
    addDevice(db, "dev-3", "Test Mac", "joined");
    expect(await seedMacConnection(host, "dev-3", [{ name: "cua-driver" }])).toBe("mac-dev-3");
    expect(macConnectionRows(db).map((row) => row.label)).toEqual(["test-mac", "test-mac-2"]);
    recordMachineId(db, "dev-3", MAC_A, "1.0.0", LATER);
    const r3 = await rebindJoinedConnectors(host, "dev-3", MAC_A);
    await r3.reconnect;
    expect(r3.removed.map((item) => item.id)).toEqual(["mac-dev-3"]);
    expect(macConnectionRows(db).map((row) => ({ id: row.id, label: row.label, settings: row.settings }))).toEqual([
      { id: "mac-dev-1", label: "test-mac", settings: [{ field: "host", value: "dev-3" }] },
    ]);
  });

  it("collapses accumulated stale mac duplicates while respecting default and custom live mac connections", async () => {
    const db = openDb();
    const dataDir = tempDir();
    const secrets = memorySecrets();
    const mcp = withMacComputer(recordingMcp().mcp, { db: () => db, asks: () => null, local: null });
    const host = { db, dataDir, secrets, mcp, now: () => new Date(LATER) };
    installPlugin(db, dataDir, { key: "k-mac", catalog: "mac" }, NOW, "local");

    addDevice(db, "dev-1", "Test Mac", "joined", { machine: MAC_A, revoked: true });
    addDevice(db, "dev-2", "Test Mac", "joined", { machine: MAC_A, revoked: true });
    addDevice(db, "dev-3", "Test Mac", "joined", { machine: MAC_A, revoked: true });
    addDevice(db, "dev-4", "Test Mac", "joined", { machine: MAC_A });

    await addConnection(db, secrets, { id: "mac-dev-1", connector: "mac", label: "test-mac", fields: [{ field: "host", value: "dev-1" }] }, "2026-12-26T08:00:00.000Z");
    await addConnection(db, secrets, { id: "mac-dev-2", connector: "mac", label: "test-mac-2", fields: [{ field: "host", value: "dev-2" }] }, "2026-12-26T08:10:00.000Z");
    await addConnection(db, secrets, { id: "mac-dev-3", connector: "mac", label: "test-mac-3", fields: [{ field: "host", value: "dev-3" }] }, "2026-12-26T08:20:00.000Z");
    await addConnection(db, secrets, { id: "mac-dev-4", connector: "mac", label: "test-mac-4", fields: [{ field: "host", value: "dev-4" }] }, "2026-12-26T08:30:00.000Z");
    updateConnection(db, { id: "mac-dev-2", key: "k-default", default: true }, NOW);

    const outcome = await rebindJoinedConnectors(host, "dev-4", MAC_A);
    await outcome.reconnect;

    expect(outcome.rebound.map((item) => item.id)).toEqual(["mac-dev-2"]);
    expect(outcome.removed.map((item) => item.id).sort()).toEqual(["mac-dev-1", "mac-dev-3", "mac-dev-4"]);
    expect(macConnectionRows(db).map((row) => ({ id: row.id, label: row.label, settings: row.settings }))).toEqual([
      { id: "mac-dev-2", label: "test-mac-2", settings: [{ field: "host", value: "dev-4" }] },
    ]);
    expect(readConnector(db, MAC_CONNECTOR)?.defaultConnection).toBe("mac-dev-2");
    expect(auditRows(db).filter((row) => row.action === "connection.prune")).toHaveLength(3);

    revokeDevice(db, "dev-4", "person", LATER);
    addDevice(db, "dev-5", "Test Mac", "joined", { machine: MAC_A });
    await addConnection(db, secrets, { id: "custom-mac", connector: "mac", label: "work-mac", fields: [{ field: "host", value: "dev-5" }] }, LATER);
    const second = await rebindJoinedConnectors(host, "dev-5", MAC_A);
    await second.reconnect;
    expect(second.rebound).toEqual([]);
    expect(second.removed.map((item) => item.id)).toEqual(["mac-dev-2"]);
    expect(macConnectionRows(db).map((row) => ({ id: row.id, label: row.label, settings: row.settings }))).toEqual([
      { id: "custom-mac", label: "work-mac", settings: [{ field: "host", value: "dev-5" }] },
    ]);
    expect(readConnector(db, MAC_CONNECTOR)?.defaultConnection).toBe("custom-mac");
  });

  it("never rebinds connectors across different machines, null machine_id devices, or client app reports", async () => {
    const db = openDb();
    const dataDir = tempDir();
    const secrets = memorySecrets();
    const { mcp, listed } = recordingMcp();
    const host = { db, secrets, mcp, now: () => new Date(LATER) };

    installPlugin(db, dataDir, { key: "k-iphone", catalog: "iphone" }, NOW, "local");
    installPlugin(db, dataDir, { key: "k-icloud", catalog: "icloud" }, NOW, "local");
    installPlugin(db, dataDir, { key: "k-mac", catalog: "mac" }, NOW, "local");

    addDevice(db, "dev-a-old", "Mac A", "joined", { machine: MAC_A, revoked: true });
    addDevice(db, "dev-b-old", "Mac B", "joined", { machine: MAC_B, revoked: true });
    addDevice(db, "dev-legacy", "Legacy Mac", "joined", { revoked: true });
    addDevice(db, "app-a", "Classify (desktop)", "client", { machine: MAC_A });

    await addConnection(db, secrets, { id: "iphone-a", connector: "iphone", label: "mac-a", fields: [{ field: "host", value: "dev-a-old" }] }, NOW);
    await addConnection(db, secrets, { id: "iphone-b", connector: "iphone", label: "mac-b", fields: [{ field: "host", value: "dev-b-old" }] }, NOW);
    await addConnection(db, secrets, { id: "icloud-b", connector: "icloud-mac", label: "mac-b", fields: [{ field: "mac", value: "dev-b-old" }] }, NOW);
    await addConnection(db, secrets, { id: "mac-b", connector: "mac", label: "mac-b", fields: [{ field: "host", value: "dev-b-old" }] }, NOW);
    await addConnection(db, secrets, { id: "iphone-legacy", connector: "iphone", label: "legacy", fields: [{ field: "host", value: "dev-legacy" }] }, NOW);

    const appOutcome = await rebindJoinedConnectors(host, "app-a", MAC_A);
    await appOutcome.reconnect;
    expect(appOutcome.rebound).toEqual([]);
    expect(readConnection(db, "iphone-a")?.settings).toEqual([{ field: "host", value: "dev-a-old" }]);

    addDevice(db, "dev-a-new", "Mac A", "joined", { machine: MAC_A });
    const joinedOutcome = await rebindJoinedConnectors(host, "dev-a-new", MAC_A);
    await joinedOutcome.reconnect;

    expect(joinedOutcome.rebound.map((item) => item.id)).toEqual(["iphone-a"]);
    expect(joinedOutcome.removed).toEqual([]);
    expect(readConnection(db, "iphone-a")?.settings).toEqual([{ field: "host", value: "dev-a-new" }]);
    expect(readConnection(db, "iphone-b")?.settings).toEqual([{ field: "host", value: "dev-b-old" }]);
    expect(readConnection(db, "icloud-b")?.settings).toEqual([{ field: "mac", value: "dev-b-old" }]);
    expect(readConnection(db, "mac-b")?.settings).toEqual([{ field: "host", value: "dev-b-old" }]);
    expect(readConnection(db, "iphone-legacy")?.settings).toEqual([{ field: "host", value: "dev-legacy" }]);
    expect(listed).toEqual(["iphone-a"]);
  });

  it("rebinds disabled connectors and connections without re-testing or enabling them", async () => {
    const db = openDb();
    const dataDir = tempDir();
    const secrets = memorySecrets();
    const { mcp, listed } = recordingMcp();

    installPlugin(db, dataDir, { key: "k-iphone", catalog: "iphone" }, NOW, "local");
    installPlugin(db, dataDir, { key: "k-icloud", catalog: "icloud" }, NOW, "local");

    addDevice(db, "dev-old", "My Mac", "joined", { machine: MAC_A, revoked: true });
    addDevice(db, "dev-new", "My Mac", "joined", { machine: MAC_A });

    await addConnection(db, secrets, { id: "iphone-1", connector: "iphone", label: "my-mac", fields: [{ field: "host", value: "dev-old" }] }, NOW);
    await addConnection(db, secrets, { id: "icloud-1", connector: "icloud-mac", label: "my-mac", fields: [{ field: "mac", value: "dev-old" }] }, NOW);
    updateConnector(db, { id: "iphone", key: "k-disable", enabled: false }, NOW, mcp);
    db.prepare("UPDATE connections SET state = 'disabled' WHERE id = 'icloud-1'").run();

    const outcome = await rebindJoinedConnectors({ db, secrets, mcp, now: () => new Date(LATER) }, "dev-new", MAC_A);
    await outcome.reconnect;

    expect(outcome.rebound.map((item) => item.id).sort()).toEqual(["icloud-1", "iphone-1"]);
    expect(readConnection(db, "iphone-1")).toMatchObject({ state: "disabled", settings: [{ field: "host", value: "dev-new" }] });
    expect(readConnection(db, "icloud-1")).toMatchObject({ state: "disabled", settings: [{ field: "mac", value: "dev-new" }] });
    expect(listed).toEqual([]);
  });

  it("automatically rebinds icloud-mac and mac end-to-end when a joined Mac rejoins with the same machine_id", async () => {
    const server = tempHome();
    const handed: { services?: Services } = {};
    const primary = await startDaemon({
      dataDir: server.dataDir,
      home: server.home,
      port: 0,
      platform: "linux",
      env: {},
      runEnv: { HOME: server.home, PATH: systemPath() },
      stderr: quiet,
      ready: (live) => {
        handed.services = live;
      },
    });
    closers.push(() => primary.close());

    const joinMac = async (name: string) => {
      const issued = await callMethod(primary.socketPath, "device.add", { name, kind: "joined", key: randomUUID() });
      if (issued.kind === "ssh") throw new Error("expected a pairing code");
      const home = tempHome();
      const ran: Ran[] = [];
      const mac = await startJoinedDaemon({
        dataDir: home.dataDir,
        home: home.home,
        port: 0,
        join: `http://127.0.0.1:${String(primary.port)}`,
        code: issued.code,
        retryMs: 20,
        stderr: quiet,
        runEnv: { HOME: home.home, PATH: systemPath() },
        platform: "darwin",
        readMachineId: () => Promise.resolve(MAC_A),
        icloudRun: fakeOsascript(ran, {
          access: { ok: true, result: { calendar: "granted", reminders: "granted", contacts: "granted", mail: "granted" } },
          calendars: { ok: true, result: { calendars: [{ id: "cal-rejoined", name: "Rejoined", writable: true }] } },
        }),
      });
      closers.push(() => mac.close());
      await until(() => mac.status().join?.state === "connected", `${name} to connect`);
      const { devices } = await callMethod(primary.socketPath, "device.list", {});
      const device = devices.find((item) => item.kind === "joined" && !item.revoked)?.id;
      if (device === undefined) throw new Error("joined device missing");
      await until(
        () => handed.services?.db.prepare("SELECT machine_id FROM devices WHERE id = ?").get(device)?.["machine_id"] === MAC_A,
        `${name} machine.report`,
      );
      return { mac, device, ran };
    };

    const first = await joinMac("test-mac");
    const services = handed.services;
    if (services === undefined) throw new Error("services missing");

    await callMethod(primary.socketPath, "plugin.install", { key: randomUUID(), catalog: "icloud" });
    await callMethod(primary.socketPath, "plugin.install", { key: randomUUID(), catalog: "mac" });
    await callMethod(primary.socketPath, "connection.add", {
      id: "icloud-mac-live",
      connector: "icloud-mac",
      label: "test-mac",
      fields: [{ field: "mac", value: first.device }],
    });
    await callMethod(primary.socketPath, "connection.add", {
      id: `mac-${first.device}`,
      connector: "mac",
      label: "test-mac",
      fields: [{ field: "host", value: first.device }],
    });
    expect(await callMethod(primary.socketPath, "connection.test", { id: "icloud-mac-live" })).toMatchObject({ outcome: "ok" });

    await callMethod(primary.socketPath, "device.revoke", { id: first.device, key: randomUUID() });
    await first.mac.close();
    expect(await callMethod(primary.socketPath, "connection.test", { id: "icloud-mac-live" })).toMatchObject({ outcome: "failed" });
    expect(readConnection(services.db, "icloud-mac-live")?.state).toBe("error");

    const second = await joinMac("test-mac");
    expect(second.device).not.toBe(first.device);

    await until(() => {
      const conn = readConnection(services.db, "icloud-mac-live");
      return conn?.state === "connected" && conn.settings.some((setting) => setting.field === "mac" && setting.value === second.device);
    }, "icloud-mac to rebind and reconnect");

    const { connectors } = await callMethod(primary.socketPath, "connector.list", {});
    const macConnections = connectors.find((item) => item.id === MAC_CONNECTOR)?.connections ?? [];
    expect(macConnections).toHaveLength(1);
    expect(macConnections[0]).toMatchObject({
      id: `mac-${first.device}`,
      label: "test-mac",
      state: "connected",
      settings: [{ field: "host", value: second.device }],
    });

    const calendars = await callConnection(
      services.db,
      services.secrets,
      services.mcp,
      "icloud-mac-live",
      "icloud_calendar_list_calendars",
      {},
      new Date().toISOString(),
    );
    expect(calendars).toEqual({
      ok: true,
      result: { content: [{ type: "text", text: JSON.stringify({ calendars: [{ id: "cal-rejoined", name: "Rejoined", writable: true }] }) }] },
    });
    expect(second.ran.length).toBeGreaterThan(0);
  });
});
