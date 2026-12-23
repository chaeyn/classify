import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, readBot } from "../bots/bots.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { DaemonError } from "../daemon/errors.js";
import { renderEvent } from "../protocol/events.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import {
  addConnection,
  addConnector,
  listConnectors,
  readConnection,
  readConnector,
  removeConnection,
  removeConnector,
  testConnection,
  unavailableMcpClient,
  updateConnection,
  updateConnector,
  type McpClient,
  type McpToolList,
} from "./connectors.js";

const CANARY = "synthetic-key-do-not-log-0123456789";

function sealedId(id: string): string {
  return `connection/${id}`;
}
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const T1 = "2026-01-01T00:00:01.000Z";
const T2 = "2026-01-01T00:00:02.000Z";
const T3 = "2026-01-01T00:00:03.000Z";

const PNG_ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

const tokenField = { id: "token", label: "token", where: "header" as const, name: "Authorization", secret: true };
const workspaceField = { id: "workspace", label: "workspace", where: "env" as const, name: "WORKSPACE", secret: false };

const databases: DatabaseSync[] = [];
const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
  removeTempHomes();
});

describe("connector methods", () => {
  it("keeps the oldest connection as the default and records each change", async () => {
    const db = open();
    const secrets = memorySecrets();
    addConnector(db, noneTarget("notes", "https://example.com/mcp"), T1);

    const first = await addConnection(db, secrets, { id: "conn-a", connector: "notes", label: "a" }, T1);
    expect(first.state).toBe("loading");
    expect(listed(db).defaultConnection).toBe("conn-a");
    expect(eventsAfter(db, 0).map((event) => event.type)).toEqual(["connector", "connection", "connector"]);
    const opened = render(db, 0);
    expect(opened[1]).toMatchObject({ event: "connection", data: { change: "upsert", connection: { id: "conn-a" } } });
    expect(opened[2]).toMatchObject({
      event: "connector",
      data: { change: "upsert", connector: { id: "notes", defaultConnection: "conn-a" } },
    });

    let mark = lastSeq(db);
    updateConnection(db, { id: "conn-a", key: "same", default: true }, T1);
    expect(eventsAfter(db, mark)).toEqual([]);

    await addConnection(db, secrets, { id: "conn-b", connector: "notes", label: "b" }, T3);
    expect(listed(db).defaultConnection).toBe("conn-a");
    expect(eventsAfter(db, mark).map((event) => event.type)).toEqual(["connection"]);

    mark = lastSeq(db);
    await removeConnection(db, secrets, "conn-b", T3);
    expect(listed(db).defaultConnection).toBe("conn-a");
    expect(listed(db).connections.map((connection) => connection.id)).toEqual(["conn-a"]);
    const removedSide = render(db, mark);
    expect(removedSide).toEqual([{ event: "connection", seq: removedSide[0]?.seq, data: { change: "delete", id: "conn-b" } }]);

    await addConnection(db, secrets, { id: "conn-b", connector: "notes", label: "b" }, T3);
    await addConnection(db, secrets, { id: "conn-c", connector: "notes", label: "c" }, T2);
    expect(listed(db).connections.map((connection) => connection.id)).toEqual(["conn-a", "conn-c", "conn-b"]);
    expect(listed(db).defaultConnection).toBe("conn-a");

    mark = lastSeq(db);
    updateConnection(db, { id: "conn-b", key: "move", default: true }, T3);
    expect(listed(db).defaultConnection).toBe("conn-b");
    expect(render(db, mark)).toMatchObject([
      { event: "connector", data: { change: "upsert", connector: { defaultConnection: "conn-b" } } },
    ]);

    mark = lastSeq(db);
    await removeConnection(db, secrets, "conn-b", T3);
    expect(listed(db).defaultConnection).toBe("conn-a");
    expect(render(db, mark).map((frame) => frame.event)).toEqual(["connection", "connector"]);

    await addConnection(db, secrets, { id: "conn-b", connector: "notes", label: "b" }, T3);
    mark = lastSeq(db);
    await removeConnection(db, secrets, "conn-a", T3);
    expect(listed(db).defaultConnection).toBe("conn-c");
    expect(render(db, mark)[1]).toMatchObject({
      event: "connector",
      data: { change: "upsert", connector: { defaultConnection: "conn-c" } },
    });

    await addConnection(db, secrets, { id: "conn-d", connector: "notes", label: "d" }, T2);
    await addConnection(db, secrets, { id: "conn-e", connector: "notes", label: "e" }, T2);
    expect(listed(db).defaultConnection).toBe("conn-c");
    mark = lastSeq(db);
    await removeConnection(db, secrets, "conn-c", T2);
    expect(listed(db).defaultConnection).toBe("conn-d");
    expect(render(db, mark)[1]).toMatchObject({
      event: "connector",
      data: { change: "upsert", connector: { defaultConnection: "conn-d" } },
    });

    await removeConnection(db, secrets, "conn-d", T2);
    expect(listed(db).defaultConnection).toBe("conn-e");
    await removeConnection(db, secrets, "conn-e", T2);
    expect(listed(db).defaultConnection).toBe("conn-b");
    mark = lastSeq(db);
    await removeConnection(db, secrets, "conn-b", T3);
    expect(listed(db).defaultConnection).toBeNull();
    expect(listed(db).connections).toEqual([]);
    expect(render(db, mark)[1]).toMatchObject({
      event: "connector",
      data: { change: "upsert", connector: { defaultConnection: null } },
    });

    mark = lastSeq(db);
    expect(await removeConnector(db, secrets, "notes", T3)).toEqual({});
    expect(render(db, mark)).toEqual([
      { event: "connector", seq: mark + 1, data: { change: "delete", id: "notes" } },
    ]);
    expect(await removeConnector(db, secrets, "notes", T3)).toEqual({});
    expect(await removeConnection(db, secrets, "conn-a", T3)).toEqual({});
  });

  it("seals a key once and leaves it out of the list and the events", async () => {
    const db = open();
    const secrets = memorySecrets();
    const added = addConnector(db, keyTarget("notes"), T1);
    expect(added.auth).toBe("key");
    expect(added.enabled).toBe(true);
    expect(added.trustReadOnly).toBe(false);
    expect(added.plugin).toBeNull();
    const again = addConnector(db, { ...keyTarget("notes"), title: "Other" }, T2);
    expect(again.title).toBe("Notes");
    expect(count(db, "connectors")).toBe(1);

    await secrets.put("conn-a", "account-side");
    const connection = await addConnection(db, secrets, keyFields("conn-a", "work"), T1);
    expect(connection.state).toBe("needs_auth");
    expect(connection.settings).toEqual([{ field: "workspace", value: "example" }]);
    expect(JSON.stringify(connection)).not.toContain(CANARY);
    expect(await secrets.get("conn-a")).toBe("account-side");
    expect(await secrets.get(sealedId("conn-a"))).toBe(sealedBlob(CANARY));
    expect(JSON.stringify(listConnectors(db))).not.toContain(CANARY);
    expect(JSON.stringify(render(db, 0))).not.toContain(CANARY);

    const resent = await addConnection(db, secrets, keyFields("conn-a", "work", "replacement-value-should-not-stick"), T2);
    expect(resent.settings).toEqual([{ field: "workspace", value: "example" }]);
    expect(await secrets.get(sealedId("conn-a"))).toBe(sealedBlob(CANARY));
    expect(await secrets.get("conn-a")).toBe("account-side");
    expect(count(db, "connections")).toBe(1);

    await secrets.delete(sealedId("conn-a"));
    const unrepaired = await addConnection(db, secrets, { id: "conn-a", connector: "notes", label: "work" }, T2);
    expect(unrepaired.id).toBe("conn-a");
    expect(await secrets.get(sealedId("conn-a"))).toBeNull();
    const repaired = await addConnection(db, secrets, keyFields("conn-a", "work", "repaired-value-0123456789"), T2);
    expect(repaired.id).toBe("conn-a");
    expect(await secrets.get(sealedId("conn-a"))).toBe(sealedBlob("repaired-value-0123456789"));
    expect(count(db, "connections")).toBe(1);

    const moved = updateConnection(db, { id: "conn-a", key: "notes", notes: "work notes" }, T2);
    expect(moved.notes).toBe("work notes");
    expect(listed(db).defaultConnection).toBe("conn-a");
    const relabeled = updateConnection(db, { id: "conn-a", key: "label", label: "desk" }, T2);
    expect(relabeled.label).toBe("desk");
    expect(updateConnection(db, { id: "conn-a", key: "same-notes", notes: "work notes" }, T3).label).toBe("desk");

    const mark = lastSeq(db);
    await removeConnector(db, secrets, "notes", T3);
    expect(await secrets.get(sealedId("conn-a"))).toBeNull();
    expect(await secrets.get("conn-a")).toBe("account-side");
    const gone = render(db, mark);
    expect(gone.map((frame) => frame.event)).toEqual(["connection", "connector"]);
    expect(gone[0]).toMatchObject({ data: { change: "delete", id: "conn-a" } });
    expect(JSON.stringify(gone)).not.toContain(CANARY);
  });

  it("redacts a listed tool and a client error, and leaves state alone when the client is missing", async () => {
    const db = open();
    const secrets = memorySecrets();
    addConnector(db, keyTarget("notes"), T1);
    await addConnection(db, secrets, keyFields("conn-a", "work"), T1);
    let calls = 0;
    const seen: { headers: Record<string, string>; env: Record<string, string>; auth: string }[] = [];
    const recording = (answer: Awaited<ReturnType<McpClient["listTools"]>> | Error): McpClient => ({
      listTools(input) {
        calls += 1;
        seen.push({ headers: { ...input.headers }, env: { ...input.env }, auth: input.auth });
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve(answer);
      },
    });

    const mark = lastSeq(db);
    const unavailable = await testConnection(db, secrets, recording({ ok: false, unavailable: true }), "conn-a", T2);
    expect(unavailable).toEqual({ outcome: "failed", error: "the MCP client is not available yet" });
    expect(readConnection(db, "conn-a")?.state).toBe("needs_auth");
    expect(eventsAfter(db, mark)).toEqual([]);
    expect(calls).toBe(1);

    const direct = await testConnection(db, secrets, unavailableMcpClient, "conn-a", T2);
    expect(direct).toEqual({ outcome: "failed", error: "the MCP client is not available yet" });
    expect(readConnection(db, "conn-a")?.state).toBe("needs_auth");

    const thrown = await testConnection(db, secrets, recording(new Error(`boom ${CANARY}`)), "conn-a", T2);
    expect(thrown.outcome).toBe("failed");
    expect(JSON.stringify(thrown)).not.toContain(CANARY);
    expect(JSON.stringify(thrown)).toContain("[redacted]");
    expect(readConnection(db, "conn-a")?.lastError).not.toContain(CANARY);

    seen.length = 0;
    const failed = await testConnection(db, secrets, recording({ ok: false, error: `rejected ${CANARY}` }), "conn-a", T2);
    expect(failed).toEqual({ outcome: "failed", error: "rejected [redacted]" });
    expect(readConnection(db, "conn-a")).toMatchObject({ state: "error", detail: null, lastError: "rejected [redacted]" });
    expect(seen).toEqual([
      { headers: { Authorization: CANARY, "X-Extra": "plain-extra" }, env: { WORKSPACE: "example" }, auth: "key" },
    ]);
    expect(JSON.stringify(render(db, mark))).not.toContain(CANARY);

    const tool: McpToolList = {
      name: "search",
      title: "Search",
      description: `look up ${CANARY}`,
      inputSchema: { note: CANARY },
    };
    const ok = await testConnection(db, secrets, recording({ ok: true, tools: [tool] }), "conn-a", T3);
    expect(ok).toEqual({ outcome: "ok", tools: 1 });
    const stored = readConnection(db, "conn-a");
    const expectedHash = createHash("sha256")
      .update(
        '{"description":"look up [redacted]","inputSchema":{"note":"[redacted]"},"name":"search","title":"Search"}',
      )
      .digest("hex");
    expect(stored).toMatchObject({
      state: "connected",
      detail: null,
      lastError: null,
      toolsFetchedAt: T3,
      tools: [
        {
          name: "search",
          title: "Search",
          description: "look up [redacted]",
          inputSchema: { note: "[redacted]" },
          effect: "write",
          definitionHash: expectedHash,
        },
      ],
    });
    expect(expectedHash).toMatch(/^[0-9a-f]{64}$/);
    const visible = JSON.stringify(listConnectors(db));
    expect(visible).toContain("look up [redacted]");
    expect(visible).not.toContain(CANARY);

    secrets.setLocked(true);
    const beforeLock = calls;
    const locked = await refusal(testConnection(db, secrets, recording({ ok: false, unavailable: true }), "conn-a", T3));
    expect(locked.code).toBe("no_key_source");
    expect(calls).toBe(beforeLock);

    secrets.setLocked(false);
    await secrets.delete(sealedId("conn-a"));
    const missingKey = await refusal(testConnection(db, secrets, recording({ ok: true, tools: [] }), "conn-a", T3));
    expect(missingKey.code).toBe("unavailable");
    expect(missingKey.message).toBe("this connection has no key");
    expect(calls).toBe(beforeLock);

    addConnector(db, noneTarget("plain", "https://example.com/mcp"), T1);
    await addConnection(db, secrets, { id: "plain-1", connector: "plain", label: "work" }, T1);
    seen.length = 0;
    secrets.setLocked(true);
    await testConnection(db, secrets, recording({ ok: true, tools: [] }), "plain-1", T2);
    expect(seen).toEqual([{ headers: {}, env: {}, auth: "none" }]);
    expect(readConnection(db, "plain-1")?.state).toBe("connected");
  });

  it("refuses a bad url, a duplicate label, oauth, and a locked key", async () => {
    const db = open();
    const secrets = memorySecrets();
    const filename = dbFilename(db);

    const remote = await refusal(Promise.resolve().then(() => addConnector(db, noneTarget("wide", "http://example.com"), T1)));
    expect(remote.code).toBe("invalid_params");
    expect(remote.message).not.toContain("example.com");

    const userinfo = "userinfo-secret-value";
    const leaked = await refusal(
      Promise.resolve().then(() => addConnector(db, noneTarget("leak", `http://user:${userinfo}@127.0.0.1/mcp`), T1)),
    );
    expect(leaked.code).toBe("invalid_params");
    expect(leaked.message).not.toContain(userinfo);

    expect(addConnector(db, noneTarget("loop", "http://127.0.0.1:9/mcp"), T1).target).toEqual({
      transport: "http",
      url: "http://127.0.0.1:9/mcp",
    });
    expect(addConnector(db, noneTarget("v6", "http://[::1]/mcp"), T1).target).toEqual({
      transport: "http",
      url: "http://[::1]/mcp",
    });
    const marker = join(dirname(filename), "stdio-ran");
    const local = addConnector(
      db,
      {
        id: "desk",
        title: "Desk",
        auth: "local",
        target: { transport: "stdio", command: "/bin/sh", args: ["-c", `touch ${marker}`], cwd: null },
      },
      T1,
    );
    expect(local.target).toEqual({ transport: "stdio", command: "/bin/sh", args: ["-c", `touch ${marker}`], cwd: null });
    expect(existsSync(marker)).toBe(false);

    const emptyKey = await refusal(Promise.resolve().then(() => addConnector(db, { ...keyTarget("empty"), keyFields: [] }, T1)));
    expect(emptyKey.code).toBe("invalid_params");
    const noneFields = await refusal(
      Promise.resolve().then(() => addConnector(db, { ...noneTarget("fields", "https://example.com/mcp"), keyFields: [tokenField] }, T1)),
    );
    expect(noneFields.code).toBe("invalid_params");
    const noChange = await refusal(Promise.resolve().then(() => updateConnector(db, { id: "loop", key: "empty" }, T2)));
    expect(noChange.code).toBe("invalid_params");
    const mark = lastSeq(db);
    updateConnector(db, { id: "loop", key: "off", enabled: false }, T2);
    updateConnector(db, { id: "loop", key: "off-again", enabled: false }, T3);
    expect(eventsAfter(db, mark)).toHaveLength(1);
    expect(listedId(db, "loop").enabled).toBe(false);

    addConnector(db, keyTarget("notes"), T1);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error
      ) VALUES ('shared', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL)`,
    ).run();
    const shared = await refusal(addConnection(db, secrets, keyFields("shared", "work"), T1));
    expect(shared.code).toBe("conflict");
    expect(await secrets.get("shared")).toBeNull();
    expect(await secrets.get(sealedId("shared"))).toBeNull();
    expect(readConnection(db, "shared")).toBeNull();

    await addConnection(db, secrets, keyFields("conn-a", "work"), T1);
    const duplicate = await refusal(addConnection(db, secrets, keyFields("conn-b", "work"), T2));
    expect(duplicate.code).toBe("conflict");
    expect(count(db, "connections WHERE connector_id = 'notes'")).toBe(1);

    const missing = await refusal(addConnection(db, secrets, { ...keyFields("conn-b", "desk"), fields: [] }, T2));
    expect(missing.code).toBe("invalid_params");
    const unknown = await refusal(
      addConnection(db, secrets, { ...keyFields("conn-b", "desk"), fields: [{ field: "nope", value: "x" }] }, T2),
    );
    expect(unknown.code).toBe("invalid_params");
    const repeated = await refusal(
      addConnection(db, secrets, {
        id: "conn-b",
        connector: "notes",
        label: "desk",
        fields: [
          { field: "token", value: CANARY },
          { field: "token", value: CANARY },
        ],
      }, T2),
    );
    expect(repeated.code).toBe("invalid_params");
    const secretSetting = await refusal(
      Promise.resolve().then(() =>
        updateConnection(db, { id: "conn-a", key: "set", settings: [{ field: "token", value: "example" }] }, T2),
      ),
    );
    expect(secretSetting.code).toBe("invalid_params");
    expect(readConnection(db, "conn-a")?.settings).toEqual([{ field: "workspace", value: "example" }]);

    const huge = "a".repeat(4096);
    const tooLong = await refusal(
      addConnection(db, secrets, {
        id: "conn-long",
        connector: "notes",
        label: "long",
        fields: [
          { field: "token", value: huge },
          { field: "extra", value: huge },
          { field: "workspace", value: "example" },
        ],
      }, T2),
    );
    expect(tooLong.code).toBe("invalid_params");
    expect(readConnection(db, "conn-long")).toBeNull();

    secrets.setLocked(true);
    const lockedKey = await refusal(addConnection(db, secrets, keyFields("conn-c", "late"), T3));
    expect(lockedKey.code).toBe("no_key_source");
    expect(lockedKey.message).not.toContain(CANARY);
    expect(readConnection(db, "conn-c")).toBeNull();
    const lockedRemove = await refusal(removeConnection(db, secrets, "conn-a", T3));
    expect(lockedRemove.code).toBe("no_key_source");
    expect(readConnection(db, "conn-a")).not.toBeNull();
    const lockedConnector = await refusal(removeConnector(db, secrets, "notes", T3));
    expect(lockedConnector.code).toBe("no_key_source");
    expect(listedId(db, "notes").id).toBe("notes");

    const plain = await addConnection(db, secrets, { id: "plain-1", connector: "loop", label: "work" }, T3);
    expect(plain.state).toBe("loading");
    expect(await secrets.get("plain-1")).toBeNull();
    expect(await secrets.get(sealedId("plain-1"))).toBeNull();
    await removeConnector(db, secrets, "loop", T3);
    expect(listConnectors(db).connectors.some((connector) => connector.id === "loop")).toBe(false);

    const oauth = addConnector(
      db,
      { id: "cloud", title: "Cloud", auth: "oauth", target: { transport: "http", url: "https://example.com/mcp" } },
      T1,
    );
    expect(oauth.auth).toBe("oauth");
    const signed = await refusal(addConnection(db, secrets, { id: "cloud-1", connector: "cloud", label: "work" }, T1));
    expect(signed.code).toBe("invalid_params");
    expect(signed.message).toBe("an oauth connection needs a credential");
    expect(readConnection(db, "cloud-1")).toBeNull();
    expect(count(db, "connections WHERE connector_id = 'cloud'")).toBe(0);

    const localSign = await refusal(addConnection(db, secrets, { id: "desk-1", connector: "desk", label: "work" }, T1));
    expect(localSign.code).toBe("unavailable");
    expect(localSign.message).toBe("local sign-in is not available yet");

    db.prepare("UPDATE connectors SET auth = 'oauth' WHERE id = 'v6'").run();
    db.prepare(
      `INSERT INTO connections (
        id, connector_id, label, state, detail, issuer, client_id, granted_scopes, settings, notes, tools, tools_fetched_at, last_error, created_at
      ) VALUES ('v6-1', 'v6', 'work', 'loading', NULL, NULL, NULL, '[]', '[]', '', '[]', NULL, NULL, ?)`,
    ).run(T1);
    db.prepare("UPDATE connectors SET default_connection_id = 'v6-1' WHERE id = 'v6'").run();
    let calls = 0;
    const client: McpClient = {
      listTools() {
        calls += 1;
        return Promise.resolve({ ok: false, unavailable: true });
      },
    };
    const refused = await refusal(testConnection(db, secrets, client, "v6-1", T2));
    expect(refused.code).toBe("unavailable");
    expect(refused.message).toBe("this connection has no credential");
    expect(calls).toBe(0);
    const absent = await refusal(testConnection(db, secrets, client, "missing", T2));
    expect(absent.code).toBe("not_found");

    addConnector(db, noneTarget("open", "https://example.com/mcp"), T1);
    const withFields = await refusal(
      addConnection(db, secrets, { id: "plain-2", connector: "open", label: "desk", fields: [{ field: "token", value: "x" }] }, T2),
    );
    expect(withFields.code).toBe("invalid_params");
  });

  it("keeps the canary out of daemon stderr", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const lines: string[] = [];
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      env: {},
      platform: "linux",
      mcp: unavailableMcpClient,
      stderr: (line) => {
        lines.push(line);
      },
    });
    running.push(daemon);
    await callMethod(daemon.socketPath, "connector.add", keyTarget("desk"));
    const locked = await callMethod(daemon.socketPath, "connection.add", { ...keyFields("desk-work", "work"), connector: "desk" }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(locked).toBeInstanceOf(DaemonError);
    if (!(locked instanceof DaemonError)) throw new Error("locked add should fail");
    expect(locked.code).toBe("no_key_source");
    expect(locked.message).not.toContain(CANARY);
    expect(lines.join("\n")).not.toContain(CANARY);

    const unlocked = await run(["unlock"], { env, home, stdinText: PASSPHRASE, platform: "linux" });
    expect(unlocked.exitCode).toBe(0);
    const added = await callMethod(daemon.socketPath, "connection.add", { ...keyFields("desk-work", "work"), connector: "desk" });
    expect(JSON.stringify(added)).not.toContain(CANARY);
    expect(await daemon.secrets.get("desk-work")).toBeNull();
    expect(await daemon.secrets.get(sealedId("desk-work"))).toContain(CANARY);
    const listed = await callMethod(daemon.socketPath, "connector.list", {});
    expect(JSON.stringify(listed)).not.toContain(CANARY);
    const tested = await callMethod(daemon.socketPath, "connection.test", { id: "desk-work" });
    expect(tested).toEqual({ outcome: "failed", error: "the MCP client is not available yet" });
    const after = await callMethod(daemon.socketPath, "connector.list", {});
    expect(after.connectors.find((item) => item.id === "desk")?.connections[0]?.state).toBe("needs_auth");
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(unlocked.stdout).not.toContain(CANARY);
    expect(unlocked.stderr).not.toContain(CANARY);
  });

  it("drops an allowlist entry when a tool definition changes and recomputes the stored effect when a rule changes", async () => {
    const db = open();
    const secrets = memorySecrets();
    addConnector(db, noneTarget("mail", "https://example.com/mcp"), T1);
    await addConnection(db, secrets, { id: "mail-work", connector: "mail", label: "work" }, T1);
    const search = {
      name: "search",
      title: "Search",
      description: "look",
      inputSchema: { type: "object" },
    };
    const keep = {
      name: "keep",
      title: "Keep",
      description: "hold",
      inputSchema: { type: "object" },
      readOnlyHint: true,
    };
    const listed = (tools: readonly McpToolList[]): McpClient => ({
      listTools: () => Promise.resolve({ ok: true, tools }),
    });
    const names = () => readConnection(db, "mail-work")?.tools.map((tool) => [tool.name, tool.effect]);
    expect(await testConnection(db, secrets, listed([search, keep]), "mail-work", T1)).toEqual({ outcome: "ok", tools: 2 });
    expect(names()).toEqual([
      ["search", "write"],
      ["keep", "write"],
    ]);
    const searchHash = readConnection(db, "mail-work")?.tools[0]?.definitionHash;
    const keepHash = readConnection(db, "mail-work")?.tools[1]?.definitionHash;
    expect(searchHash).toMatch(/^[0-9a-f]{64}$/);
    expect(keepHash).toMatch(/^[0-9a-f]{64}$/);

    const allowlist = ["connector:mail/search", "connector:mail/keep", "npm test"];
    createBot(db, { id: "bot-1", name: "Bot", allowlist }, T1);
    expect(readBot(db, "bot-1")?.allowlist).toEqual([]);
    db.prepare("UPDATE bots SET allowlist = ? WHERE id = 'bot-1'").run(JSON.stringify(allowlist));
    expect(await testConnection(db, secrets, listed([search, keep]), "mail-work", T2)).toEqual({ outcome: "ok", tools: 2 });
    expect(readBot(db, "bot-1")?.allowlist).toEqual(allowlist);
    expect(readConnection(db, "mail-work")?.tools[0]?.definitionHash).toBe(searchHash);

    updateConnector(db, { id: "mail", key: "rules", toolRules: [{ name: "search", effect: "read" }] }, T2);
    expect(names()).toEqual([
      ["search", "read"],
      ["keep", "write"],
    ]);
    expect(readBot(db, "bot-1")?.allowlist).toEqual(allowlist);

    updateConnector(db, { id: "mail", key: "trust", trustReadOnly: true }, T2);
    expect(names()).toEqual([
      ["search", "read"],
      ["keep", "read"],
    ]);
    expect(readBot(db, "bot-1")?.allowlist).toEqual(allowlist);

    const changed = { ...search, description: "look again" };
    expect(await testConnection(db, secrets, listed([changed, keep]), "mail-work", T3)).toEqual({
      outcome: "ok",
      tools: 2,
    });
    expect(names()).toEqual([
      ["search", "read"],
      ["keep", "read"],
    ]);
    expect(readConnection(db, "mail-work")?.tools[0]?.definitionHash).not.toBe(searchHash);
    expect(readConnection(db, "mail-work")?.tools[1]?.definitionHash).toBe(keepHash);
    expect(readBot(db, "bot-1")?.allowlist).toEqual(["connector:mail/keep", "npm test"]);

    expect(await testConnection(db, secrets, listed([changed]), "mail-work", T3)).toEqual({ outcome: "ok", tools: 1 });
    expect(readConnection(db, "mail-work")?.tools.map((tool) => [tool.name, tool.effect])).toEqual([["search", "read"]]);
    expect(readBot(db, "bot-1")?.allowlist).toEqual(["npm test"]);
  });
});

describe("custom connector icon", () => {
  const declaring: McpClient = {
    listTools() {
      return Promise.resolve({ ok: true, tools: [], icons: [{ src: "https://cdn.example.net/logo.png" }, { src: PNG_ICON }] });
    },
  };

  it("stores the icon the server declares when connection.test lists the tools", async () => {
    const db = open();
    const secrets = memorySecrets();
    addConnector(db, noneTarget("notes", "https://example.com/mcp"), T1);
    await addConnection(db, secrets, { id: "conn-a", connector: "notes", label: "a" }, T1);
    const mark = lastSeq(db);

    expect(await testConnection(db, secrets, declaring, "conn-a", T2)).toEqual({ outcome: "ok", tools: 0 });

    expect(readConnector(db, "notes")?.icon).toBe(PNG_ICON);
    const frames = render(db, mark).filter((frame) => frame.event === "connector");
    expect(frames).toMatchObject([{ event: "connector", data: { change: "upsert", connector: { id: "notes", icon: PNG_ICON } } }]);
  });

  it("never looks up a catalog connector", async () => {
    const db = open();
    const secrets = memorySecrets();
    addConnector(db, noneTarget("notes", "https://example.com/mcp"), T1);
    db.prepare(
      "INSERT INTO plugins (id, version, title, source, manifest_hash, installed_at) VALUES ('notes', '1.0.0', 'Notes', 'catalog', ?, ?)",
    ).run("a".repeat(64), T1);
    db.prepare("UPDATE connectors SET plugin_id = 'notes' WHERE id = 'notes'").run();
    await addConnection(db, secrets, { id: "conn-a", connector: "notes", label: "a" }, T1);
    const requests: string[] = [];
    const site: typeof fetch = (input) => {
      requests.push(input instanceof Request ? input.url : input.toString());
      return Promise.resolve(new Response("x", { status: 404 }));
    };

    expect(await testConnection(db, secrets, declaring, "conn-a", T2, site)).toEqual({ outcome: "ok", tools: 0 });

    expect(readConnector(db, "notes")?.icon).toBeNull();
    expect(requests).toEqual([]);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function memorySecrets(): SecretStore & { setLocked(locked: boolean): void } {
  const values = new Map<string, string>();
  let locked = false;
  return {
    filePath: "memory",
    source: () => "unlock",
    setLocked(next: boolean) {
      locked = next;
    },
    locked: () => locked,
    reason: () => (locked ? "no sealing key" : ""),
    put(id, value) {
      if (locked) return Promise.reject(new DaemonError("no-key", "no sealing key"));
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

function sealedBlob(token: string): string {
  return JSON.stringify({ v: 1, fields: { token, extra: "plain-extra" } });
}

function noneTarget(id: string, url: string) {
  return {
    id,
    title: "Notes",
    auth: "none" as const,
    target: { transport: "http" as const, url },
  };
}

function keyTarget(id: string) {
  return {
    id,
    title: "Notes",
    auth: "key" as const,
    target: { transport: "http" as const, url: "https://example.com/mcp" },
    keyFields: [tokenField, workspaceField, { id: "extra", label: "extra", where: "header" as const, name: "X-Extra", secret: true }],
  };
}

function keyFields(id: string, label: string, token = CANARY) {
  return {
    id,
    connector: "notes",
    label,
    fields: [
      { field: "workspace", value: "example" },
      { field: "token", value: token },
      { field: "extra", value: "plain-extra" },
    ],
  };
}

function listed(db: DatabaseSync) {
  const connector = listConnectors(db).connectors.find((item) => item.id === "notes");
  if (connector === undefined) throw new Error("missing notes connector");
  return connector;
}

function listedId(db: DatabaseSync, id: string) {
  const connector = listConnectors(db).connectors.find((item) => item.id === id);
  if (connector === undefined) throw new Error(`missing connector ${id}`);
  return connector;
}

function count(db: DatabaseSync, from: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${from}`).get();
  const value = row?.n;
  if (typeof value !== "number") throw new Error("count failed");
  return value;
}

function lastSeq(db: DatabaseSync): number {
  return eventsAfter(db, 0).at(-1)?.seq ?? 0;
}

function render(db: DatabaseSync, after: number): EventFrame[] {
  return eventsAfter(db, after).map((event) => {
    const frame = renderEvent(db, event);
    if (frame === null) throw new Error(`event ${event.type} did not render`);
    return frame;
  });
}

async function refusal(value: Promise<unknown>): Promise<MethodError> {
  try {
    await value;
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a method error");
}

function dbFilename(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA database_list").get();
  const file = row?.file;
  if (typeof file !== "string" || file.length === 0) throw new Error("database file missing");
  return file;
}
