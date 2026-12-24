import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { featureMissingText } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { createBot, listBots } from "../bots/bots.js";
import type { McpClient } from "../connectors/connectors.js";
import { insertMessage } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import type { FetchLike } from "../providers/types.js";
import type { Services } from "../protocol/dispatch.js";
import { runConnectorTool } from "../tools/connector.js";
import { searchHistory } from "../tools/history.js";
import { EXA_REPLY } from "../websearch/replies.test-util.js";
import { runWebSearch } from "../websearch/search.js";
import { callMethod } from "./client.js";
import { parseConnectorArgs, runConnector } from "./connector.js";
import { parseHistoryArgs, runHistory } from "./history.js";
import { run } from "./run.js";
import { parseWebArgs, runWeb } from "./web.js";

const running: RunningDaemon[] = [];
const databases: DatabaseSync[] = [];
const turns: string[] = [];
const EXA_KEY = "exa-test-key-0001";

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const db of databases.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

function normalizeWrapped(text: string): string {
  return text.replace(/<<classify-data:[0-9a-f]+>>/gu, "<<classify-data:ID>>");
}

const fetchImpl = ((input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url).host === "api.exa.ai") return Promise.resolve(new Response(JSON.stringify(EXA_REPLY), { status: 200 }));
  return Promise.reject(new TypeError("fetch failed"));
}) as FetchLike;

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly main: string;
  readonly other: string;
  readonly env: NodeJS.ProcessEnv;
  readonly services: Services;
}

async function boot(): Promise<World> {
  const ready: { services: Services | null } = { services: null };
  const mcp: McpClient = {
    listTools() {
      return Promise.resolve({
        ok: true,
        tools: [{ name: "read_message", title: "Read", description: "Read one mail message", inputSchema: { type: "object", additionalProperties: true } }],
      });
    },
    callTool() {
      return Promise.resolve({ ok: true, result: { content: [{ type: "text", text: "mail body" }] } });
    },
  };
  const { home, dataDir } = tempHome();
  const credentials = join(home, "credentials");
  mkdirSync(credentials, { recursive: true });
  writeFileSync(join(credentials, "maru-sealing-key"), randomBytes(32), { mode: 0o600 });
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: { CREDENTIALS_DIRECTORY: credentials },
    stderr: () => undefined,
    mcp,
    fetch: fetchImpl,
    ready: (services) => {
      ready.services = services;
    },
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  databases.push(db);
  createBot(db, { id: "bot-2", name: "Other" }, "2026-01-01T00:00:00.000Z");
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
  await callMethod(daemon.socketPath, "websearch.set", { provider: "exa", apiKey: EXA_KEY });
  await callMethod(daemon.socketPath, "connector.add", {
    id: "mail",
    title: "Mail",
    auth: "none",
    target: { transport: "http", url: "https://example.com/mcp" },
    toolRules: [{ name: "read_message", effect: "read" }],
  });
  await callMethod(daemon.socketPath, "connection.add", { id: "mail-work", connector: "mail", label: "work" });
  expect((await callMethod(daemon.socketPath, "connection.test", { id: "mail-work" })).outcome).toBe("ok");
  const conversations = listBots(db).conversations;
  const main = conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
  const other = conversations.find((item) => item.bot === "bot-2" && item.kind === "main")?.id;
  if (main === undefined || other === undefined) throw new Error("no conversation");
  const turnId = randomUUID();
  turns.push(turnId);
  db.prepare(
    `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
     VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
  ).run(turnId, main, new Date().toISOString());
  const token = beginTurnToken({ turnId, botId: "bot-1", conversationId: main });
  const services = ready.services;
  if (services === null) throw new Error("no services");
  return { daemon, db, dataDir, main, other, env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: token }, services };
}

function insertUser(db: DatabaseSync, conversationId: string, text: string): void {
  insertMessage(db, {
    id: randomUUID(),
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text,
    data: {},
    createdAt: "2026-12-01T10:00:00.000Z",
    unread: false,
  });
}

describe("classify search commands", () => {
  it("parses the new commands and their options", () => {
    expect(parseWebArgs(["search", "node", "24", "--count", "3", "--recency=week", "--site", "example.com"])).toEqual({
      query: "node 24",
      count: 3,
      recency: "week",
      site: "example.com",
    });
    expect(() => parseWebArgs(["search"])).toThrow(/classify web search/);
    expect(() => parseWebArgs(["search", "q", "--count", "11"])).toThrow(/1 to 10/);
    expect(parseHistoryArgs(["launch", "review", "--limit", "10"])).toEqual({ query: "launch review", limit: 10 });
    expect(() => parseHistoryArgs([])).toThrow(/classify history/);
    expect(parseConnectorArgs(["search", "create", "page", "--connection", "notion/work", "--catalog"])).toEqual({
      action: "search",
      query: "create page",
      connection: "notion/work",
      catalog: true,
    });
    expect(() => parseConnectorArgs(["search"])).toThrow(/classify connector search/);
  });

  it("prints the same text as the web_search tool did", async () => {
    const world = await boot();
    const tool = await runWebSearch(world.services, { query: "test query", count: 3 });
    const result = await run(["web", "search", "test query", "--count", "3"], { env: world.env });
    expect(result.exitCode).toBe(0);
    expect(normalizeWrapped(result.stdout)).toBe(`${normalizeWrapped(tool.text)}\n`);
  });

  it("prints the same text as the connector_search tool did", async () => {
    const world = await boot();
    const tool = await runConnectorTool({ db: world.db }, "connector_search", { query: "message" });
    const result = await run(["connector", "search", "message"], { env: world.env });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(normalizeWrapped(result.stdout)).toBe(`${normalizeWrapped(tool.text)}\n`);
  });

  it("prints the same text as the history tool did and refuses without a bot turn", async () => {
    const world = await boot();
    insertUser(world.db, world.main, "east lighthouse-token");
    const tool = searchHistory(world.db, world.main, "lighthouse-token", 5);
    const result = await run(["history", "lighthouse-token"], { env: world.env });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${tool.text}\n`);
    const denied = await run(["history", "lighthouse-token"], { env: { MARU_HOME: world.dataDir } });
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toBe("classify: classify history needs a bot turn token. Run it through the classify MCP shell tool (the shell tool in the classify MCP server) instead.\n");
  });

  it("tells the user to update the server when an older server does not know a new method", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-search-old-"));
    const socketPath = join(dir, "daemon.sock");
    const server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: 1, ok: false, error: { code: "unknown_method", message: "unknown method" } }));
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const env = { [TURN_TOKEN_ENV]: "turn-token" };
      await expect(runWeb(parseWebArgs(["search", "maru"]), socketPath, { env })).rejects.toThrow(
        featureMissingText({ side: "server", feature: "web.search" }),
      );
      await expect(runHistory(parseHistoryArgs(["maru"]), socketPath, { env })).rejects.toThrow(
        featureMissingText({ side: "server", feature: "history.search" }),
      );
      await expect(runConnector(parseConnectorArgs(["search", "maru"]), socketPath, { env })).rejects.toThrow(
        featureMissingText({ side: "server", feature: "connector.search" }),
      );
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scopes classify history in a quick conversation to the bot's main conversation", async () => {
    const world = await boot();
    insertUser(world.db, world.main, "east lighthouse-token");
    insertUser(world.db, world.other, "west lighthouse-token");
    const opened = await callMethod(world.daemon.socketPath, "quick.open", { bot: "bot-1" });
    const quick = opened.conversation.id;
    const turnId = randomUUID();
    turns.push(turnId);
    world.db
      .prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
         VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
      )
      .run(turnId, quick, new Date().toISOString());
    const token = beginTurnToken({ turnId, botId: "bot-1", conversationId: quick });
    const result = await run(["history", "lighthouse-token"], {
      env: { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("east lighthouse-token");
    expect(result.stdout).not.toContain("west lighthouse-token");
  });
});
