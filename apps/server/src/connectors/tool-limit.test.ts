import type { DatabaseSync } from "node:sqlite";
import { CONNECTION_TOOLS_MAX, connection as connectionSchema, parse } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { SecretStore } from "../secrets/store.js";
import { addConnection, addConnector, readConnection, testConnection, type McpClient } from "./connectors.js";

const T0 = "2026-01-01T00:00:00.000Z";
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

const secrets: SecretStore = {
  filePath: "memory",
  source: () => "unlock",
  locked: () => false,
  reason: () => "",
  put: () => Promise.resolve(),
  get: () => Promise.resolve(null),
  delete: () => Promise.resolve(),
  ids: () => Promise.resolve([]),
  unlock: () => Promise.resolve(),
  close: () => Promise.resolve(),
};

function listing(count: number): McpClient {
  const tools = Array.from({ length: count }, (_, index) => ({
    name: `tool_${String(index)}`,
    title: `Tool ${String(index)}`,
    description: "",
    inputSchema: { type: "object" },
  }));
  return { listTools: () => Promise.resolve({ ok: true as const, tools }) };
}

async function connect(count: number) {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  addConnector(db, { id: "voice", title: "Voice", auth: "none", target: { transport: "http", url: "https://example.com/mcp" } }, T0);
  await addConnection(db, secrets, { id: "c1", connector: "voice", label: "a" }, T0);
  const outcome = await testConnection(db, secrets, listing(count), "c1", T0);
  return { outcome, stored: readConnection(db, "c1") };
}

describe("the tool count limit", () => {
  it("is above 200 so a large server such as ElevenLabs fits", () => {
    expect(CONNECTION_TOOLS_MAX).toBeGreaterThan(200);
  });

  it("connects a server that lists exactly the limit", async () => {
    const { outcome, stored } = await connect(CONNECTION_TOOLS_MAX);
    expect(outcome).toEqual({ outcome: "ok", tools: CONNECTION_TOOLS_MAX });
    expect(stored?.state).toBe("connected");
    expect(stored?.tools).toHaveLength(CONNECTION_TOOLS_MAX);
    expect(parse(connectionSchema, stored).ok).toBe(true);
  });

  it("refuses one tool over the limit and names the count and the limit", async () => {
    const over = CONNECTION_TOOLS_MAX + 1;
    const text = `the server returned ${String(over)} tools; Classify accepts up to ${String(CONNECTION_TOOLS_MAX)}`;
    const { outcome, stored } = await connect(over);
    expect(outcome).toMatchObject({ outcome: "failed" });
    expect(stored?.state).toBe("error");
    expect(stored?.tools).toEqual([]);
    expect(stored?.lastError).toBe(text);
  });
});
