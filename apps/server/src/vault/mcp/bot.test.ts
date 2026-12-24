import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../../bots/bots.js";
import { callMethod } from "../../cli/client.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import type { Services } from "../../protocol/dispatch.js";
import { systemPath } from "../../test/system-path.test-util.js";
import { runTool } from "../../tools/run.js";

const NOW = "2026-01-02T03:04:05.000Z";
const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("a bot using the notes connector", () => {
  it("finds the document tools, reads a document, and writes when the run allows it", async () => {
    const { home, dataDir } = tempHome();
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeShim(bin);
    let services: Services | undefined;
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      home,
      platform: "linux",
      stderr: () => undefined,
      env: {
        ...process.env,
        HOME: home,
        MARU_HOME: dataDir,
        PATH: `${bin}${delimiter}${systemPath()}`,
      },
      ready(value) {
        services = value;
      },
    });
    running.push(daemon);
    if (services === undefined) throw new Error("the daemon did not open");

    await callMethod(daemon.socketPath, "vault.call", { tool: "write_document", arguments: { path: "Plan", body: "marigold grows here" } });
    await callMethod(daemon.socketPath, "connection.add", { id: "documents-main", connector: "documents", label: "main" });
    const tested = await callMethod(daemon.socketPath, "connection.test", { id: "documents-main" });
    expect(tested).toMatchObject({ outcome: "ok" });

    createBot(services.db, { id: "bot-1", name: "Bot" }, NOW);
    const conversation = listBots(services.db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const found = await turn(services, conversation.id, "connector_search", { query: "document" });
    expect(found.status, found.text).toBe("done");
    const searched = asObject(unwrap(found.text));
    const tools = arrayOf(searched.tools);
    const names = tools.map((tool) => stringField(asObject(tool), "tool"));
    expect(names).toEqual(expect.arrayContaining(["search_documents", "read_document", "write_document"]));
    expect(tools.map((tool) => stringField(asObject(tool), "effect"))).toEqual(
      expect.arrayContaining(["read", "write"]),
    );
    const readRule = tools.find((tool) => stringField(asObject(tool), "tool") === "read_document");
    const writeRule = tools.find((tool) => stringField(asObject(tool), "tool") === "write_document");
    expect(stringField(asObject(readRule), "effect")).toBe("read");
    expect(stringField(asObject(writeRule), "effect")).toBe("write");

    const read = await turn(services, conversation.id, "connector_call", {
      connection: "documents/main",
      tool: "read_document",
      arguments: { path: "Plan" },
    });
    expect(read.status, read.text).toBe("done");
    const readText = toolText(read.text);
    expect(readText).toContain("marigold grows here");
    const version = stringField(asObject(JSON.parse(readText)), "version");

    const wrote = await turn(services, conversation.id, "connector_call", {
      connection: "documents/main",
      tool: "write_document",
      arguments: { path: "Plan", body: "marigold was revised", version },
    });
    expect(wrote.status, wrote.text).toBe("done");
    const status = await callMethod(daemon.socketPath, "vault.status", {});
    expect(readFileSync(join(status.path, "Plan.md"), "utf8")).toBe("marigold was revised");
    const author = execFileSync("git", ["-C", status.path, "log", "-1", "--format=%an", "--", "Plan.md"], { encoding: "utf8" });
    expect(author.trim()).toBe("Bot");

    mkdirSync(join(status.path, ".maru"));
    writeFileSync(join(status.path, ".maru", "vault.json"), JSON.stringify({ private: { School: "Tutor" } }));
    await callMethod(daemon.socketPath, "vault.call", { tool: "write_document", arguments: { path: "School/Lesson", body: "zinnia lesson" } });
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-tutor", name: "Tutor" });
    const tutorChat = listBots(services.db).conversations.find((item) => item.bot === "bot-tutor");
    if (tutorChat === undefined) throw new Error("no conversation for the tutor");
    const lesson = { connection: "documents/main", tool: "read_document", arguments: { path: "School/Lesson" } };
    const hidden = await turn(services, conversation.id, "connector_call", lesson);
    expect(hidden.text).toContain("no note School/Lesson.md");
    const searchedByBot = await turn(services, conversation.id, "connector_call", { connection: "documents/main", tool: "search_documents", arguments: { query: "zinnia" } });
    expect(toolText(searchedByBot.text)).toBe(JSON.stringify({ documents: [] }));
    const owned = await turn(services, tutorChat.id, "connector_call", lesson, "bot-tutor");
    expect(owned.status, owned.text).toBe("done");
    expect(toolText(owned.text)).toContain("zinnia lesson");
    const byPerson = await callMethod(daemon.socketPath, "vault.call", { tool: "read_document", arguments: { path: "School/Lesson" } });
    expect(byPerson.result).toMatchObject({ path: "School/Lesson.md" });

    const deleted = await turn(services, conversation.id, "connector_call", {
      connection: "documents/main",
      tool: "delete_document",
      arguments: { path: "Plan" },
    });
    expect(deleted.text).toContain("needs approval");
    expect(existsSync(join(status.path, "Plan.md"))).toBe(true);
  }, 120_000);
});

let step = 0;

async function turn(
  services: Services,
  conversationId: string,
  name: string,
  args: Record<string, unknown>,
  botId = "bot-1",
): Promise<{ readonly status: string; readonly text: string }> {
  step += 1;
  const messageId = `step-${String(step)}`;
  services.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
    )
    .run(`turn-${messageId}`, conversationId, NOW);
  services.db
    .prepare(
      `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
       VALUES (?, ?, ?, 'step', ?, '', NULL, ?, ?)`,
    )
    .run(messageId, conversationId, step, botId, `turn-${messageId}`, NOW);
  return runTool(
    { db: services.db, dataDir: services.dataDir, secrets: services.secrets, mcp: services.mcp },
    {
      id: `call-${messageId}`,
      name,
      arguments: JSON.stringify(args),
      botId,
      conversationId,
      turnId: `turn-${messageId}`,
      messageId,
      signal: new AbortController().signal,
    },
  );
}

function writeShim(bin: string): void {
  const root = repoRoot();
  const bun = join(root, "node_modules", ".bin", "bun");
  const script = join(root, "apps", "server", "src", "cli", "bin.ts");
  const line = `#!/bin/sh\nexec ${quote(bun)} ${quote(script)} "$@"\n`;
  for (const name of ["classify", "maru"]) {
    const file = join(bin, name);
    writeFileSync(file, line);
    chmodSync(file, 0o755);
  }
}

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, "apps", "server", "src", "cli", "bin.ts"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("the workspace root is missing");
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function unwrap(text: string): unknown {
  const marks = [...text.matchAll(/<<classify-data:[0-9a-f]+>>/g)];
  const first = marks[0];
  const last = marks.at(-1);
  if (first?.index === undefined || last?.index === undefined) throw new Error("the connector result has no data markers");
  return JSON.parse(text.slice(first.index + first[0].length, last.index));
}

function toolText(text: string): string {
  const payload = asObject(unwrap(text));
  const result = asObject(payload.result);
  const content = result.content;
  if (!Array.isArray(content)) return "";
  const items = content as unknown[];
  const block = items[0];
  if (!isPlainObject(block) || typeof block.text !== "string") return "";
  return block.text;
}

function asObject(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new Error("expected an object");
  return value;
}

function arrayOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("expected an array");
  return value;
}

function stringField(value: Record<string, unknown> | undefined, key: string): string {
  const found = value?.[key];
  if (typeof found !== "string") throw new Error(`${key} is not a string`);
  return found;
}
