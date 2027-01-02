import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { providerAccountFor, readAccount } from "../../accounts/accounts.js";
import { createBot, listBots } from "../../bots/bots.js";
import { insertMessage, listStoredMessages, type StoredMessage } from "../../conversations/messages.js";
import { migrate, openDatabase } from "../../db/database.js";
import { text } from "../../db/rows.js";
import {
  removeTempDirs,
  tempDatabaseFile,
} from "../../db/temp-database.test-util.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import {
  sendConversation,
  setToolRunner,
  startTurn,
  STEP_LIMIT,
  stopConversation,
  unavailableTool,
  type LoopHost,
  type ToolOutcome,
} from "../../loop/engine.js";
import { mediaPath, readMedia, storeStream } from "../../media/store.js";
import { botFolder } from "../../permissions/paths.js";
import { Hub } from "../../protocol/hub.js";
import { updateSettings } from "../../settings/settings.js";
import { buildRequest } from "../request.js";
import type { ModelEvent, ModelRequest, Provider } from "../types.js";
import type { SecretStore } from "../../secrets/store.js";
import { installToolRunner } from "../../tools/run.js";
import { postConversation } from "../../approvals/post.js";
import { resolveApproval } from "../../approvals/store.js";
import { unavailableMcpClient } from "../../connectors/connectors.js";
import { PairingCodes } from "../../devices/pairing.js";
import { idleMoveLock } from "../../primary/lock.test-util.js";
import { createRoutine } from "../../routines/routines.js";
import { startScheduler } from "../../routines/scheduler.js";
import { createTicketStore } from "../../terminal/tickets.js";
import { STEP_LIMIT_NOTE } from "../../loop/step-limit.js";
import { liveAgentProcesses, setAgentLog, setAgentWritingBeatMs } from "./pool.js";
import type { CompactTiming } from "../../loop/compact.js";
import { estimateTokens } from "../../loop/tokens.js";
import { NEW_MESSAGE_MARKER } from "../handoff.js";
import { CHAT_ENGINES } from "./engines.js";
import { runAgentTool } from "./turn.js";
import {
  closeAgentProcesses,
  createAgentProvider,
  permissionChoice,
} from "./index.js";

const NOW = "2026-01-02T03:04:05.000Z";
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const FAKE = fileURLToPath(new URL("./fake-agent.ts", import.meta.url));
const dbs: DatabaseSync[] = [];
const dirs: string[] = [];
const schedulers: (() => void)[] = [];

afterEach(async () => {
  for (const stop of schedulers.splice(0)) stop();
  setAgentLog(null);
  setAgentWritingBeatMs(null);
  setToolRunner(unavailableTool);
  await closeAgentProcesses();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
  removeTempHomes();
});

describe("agent wire", () => {
  it("hands a clean history and a marked request to Antigravity after a model switch, and back to Claude", async () => {
    const fixture = await harness({});
    seedCutRoutineHistory(fixture.db, fixture.conversationId);
    fixture.db
      .prepare("UPDATE bots SET fallback_chain = ? WHERE id = 'bot-1'")
      .run(JSON.stringify([{ account: "acct-antigravity", model: "gemini-4-hydrogen" }]));
    const first = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-switch",
      text: "What should I do today?",
    });
    expect(await settle(fixture.db, first.turn)).toBe("done");
    const blocks = readJsonList(join(fixture.fakeDir, "prompt.json")).map(blockTextOf);
    expect(blocks.some((text) => text.includes("check mail"))).toBe(false);
    const summaryAt = blocks.findIndex((text) => text.includes("Earlier conversation history omitted"));
    const markerAt = blocks.indexOf("New message from the user:");
    const requestAt = blocks.lastIndexOf("What should I do today?");
    expect(summaryAt).toBeGreaterThan(0);
    expect(markerAt).toBeGreaterThan(summaryAt);
    expect(requestAt).toBeGreaterThan(markerAt);
    expect(blocks[requestAt + 1]).toBeUndefined();

    fixture.db
      .prepare("UPDATE bots SET fallback_chain = ? WHERE id = 'bot-1'")
      .run(JSON.stringify([{ account: "acct-claude", model: "synthetic-claude" }]));
    const second = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-back",
      text: "And tomorrow?",
    });
    expect(await settle(fixture.db, second.turn)).toBe("done");
    const back = readJsonList(join(fixture.fakeDir, "prompt.json")).map(blockTextOf);
    expect(back.some((text) => text.startsWith("shell {"))).toBe(false);
    expect(back.some((text) => text.includes("Earlier conversation history omitted"))).toBe(true);
    expect(back).toContain("New message from the user:");
    expect(back.at(-1)).toBe("And tomorrow?");
  });

  it("runs the agent with a scratch TMPDIR under the data directory and cleans its process folder", async () => {
    const fixture = await harness({});
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-scratch",
      text: "hello",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const scratch = join(fixture.dataDir, "tmp", "bots", "bot-1");
    expect(readFileSync(join(fixture.fakeDir, "tmpdir"), "utf8")).toBe(scratch);
    expect(statSync(scratch).mode & 0o777).toBe(0o700);
    const folders = readdirSync(scratch).filter((name) => name.startsWith("agent-"));
    expect(folders).toHaveLength(1);
    const socket = join("/tmp/classify-bench-tokens-home-XXXXXX/maru/tmp/bots/bench-subscription-return-0", folders[0] ?? "", "mcp-9999.sock");
    expect(socket.length).toBeLessThan(108);
    await closeAgentProcesses();
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("keeps a large Antigravity history under budget and reuses the session after its fold", async () => {
    const logged: { readonly event: string; readonly fields: Readonly<Record<string, string | number>> }[] = [];
    setAgentLog((_level, event, fields) => {
      logged.push({ event, fields });
    });
    const fixture = await harness({
      agentProvider: "antigravity",
      chain: [{ account: "acct-antigravity", model: "gemini-4-neon" }],
      env: { CLASSIFY_FAKE_ANTIGRAVITY: "1" },
      compactTiming: { waitMs: 1, callMs: 5_000 },
    });
    updateSettings(fixture.db, { key: "antigravity-budget", historyTokens: 10_000 }, NOW);
    seedLargeAntigravityHistory(fixture.db, fixture.conversationId);
    const first = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-budget-1",
      text: "first question",
    });
    expect(await settle(fixture.db, first.turn)).toBe("done");
    const firstPrompt = antigravityPromptFor(fixture.fakeDir, "first question");
    expect(firstPrompt).toBeDefined();
    const historyText = firstPrompt
      ?.slice(1)
      .filter((text) => text.length > 0 && text !== NEW_MESSAGE_MARKER)
      .join("\n") ?? "";
    expect(estimateTokens(historyText)).toBeLessThanOrEqual(10_000);
    expect(historyText).not.toContain("old fact");
    expect(historyText).toContain("recent note");
    expect(firstPrompt?.at(-1)).toBe("first question");
    await waitFor(() => {
      const row = fixture.db.prepare("SELECT context_summary FROM conversations WHERE id = ?").get(fixture.conversationId);
      return row !== undefined && row["context_summary"] !== null;
    });
    const second = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-budget-2",
      text: "second question",
    });
    expect(await settle(fixture.db, second.turn)).toBe("done");
    const secondPrompt = antigravityPromptFor(fixture.fakeDir, "second question");
    expect(secondPrompt).toBeDefined();
    expect(secondPrompt?.at(-1)).toBe("second question");
    expect(secondPrompt?.join("\n")).not.toContain("old fact");
    const events = logged.filter((line) => line.event.startsWith("antigravity process"));
    expect(events.map((line) => line.event)).toEqual(["antigravity process start", "antigravity process reuse"]);
    expect(events.some((line) => line.fields["reason"] === "history changed")).toBe(false);
  });

  it("keeps an ordinary Antigravity reply as the answer", async () => {
    const fixture = await harness({
      agentProvider: "antigravity",
      chain: [{ account: "acct-antigravity", model: "gemini-4-neon" }],
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-ordinary",
      text: "ordinary question",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const assistants = listStoredMessages(fixture.db, fixture.conversationId)
      .map((row) => row.message)
      .filter((message) => message.kind === "assistant")
      .map((message) => message.text);
    expect(assistants).toEqual(["ok"]);
    const account = fixture.db.prepare("SELECT status FROM accounts WHERE id = 'acct-antigravity'").get();
    expect(account === undefined ? null : text(account, "status")).toBe("unknown");
  });

  it("hands a clean history to a Codex model after a model switch, and back to Claude", async () => {
    const codexRequests: ModelRequest[] = [];
    const fixture = await harness({ codexRequests });
    seedCutRoutineHistory(fixture.db, fixture.conversationId);
    fixture.db
      .prepare("UPDATE bots SET fallback_chain = ? WHERE id = 'bot-1'")
      .run(JSON.stringify([{ account: "acct-codex", model: "gpt-5-codex" }]));
    const first = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-codex",
      text: "What should I do today?",
    });
    expect(await settle(fixture.db, first.turn)).toBe("done");
    const request = codexRequests[0];
    if (request === undefined) throw new Error("no codex request");
    expect(request.messages[0]).toMatchObject({ role: "user" });
    expect(request.messages[0]?.text).toContain("Earlier conversation history omitted");
    expect(JSON.stringify(request.messages)).not.toContain("check mail");
    expect(request.messages.at(-1)).toMatchObject({ role: "user", text: "What should I do today?" });
    const input = buildRequest("responses", request).body["input"];
    expect(Array.isArray(input) ? input[0] : null).toMatchObject({ role: "user" });
    expect(Array.isArray(input) ? input.at(-1) : null).toMatchObject({
      role: "user",
      content: "What should I do today?",
    });

    fixture.db
      .prepare("UPDATE bots SET fallback_chain = ? WHERE id = 'bot-1'")
      .run(JSON.stringify([{ account: "acct-claude", model: "synthetic-claude" }]));
    const second = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-claude-back",
      text: "And tomorrow?",
    });
    expect(await settle(fixture.db, second.turn)).toBe("done");
    const back = readJsonList(join(fixture.fakeDir, "prompt.json")).map(blockTextOf);
    expect(back.some((text) => text.startsWith("shell {"))).toBe(false);
    expect(back.some((text) => text.includes("Earlier conversation history omitted"))).toBe(true);
    expect(back).toContain("New message from the user:");
    expect(back.at(-1)).toBe("And tomorrow?");
  });

  it("rejects a built-in tool and allows Maru's", () => {
    const options = [
      { optionId: "allow", kind: "allow_once" },
      { optionId: "reject", kind: "reject_once" },
    ];
    expect(permissionChoice("Bash", options)).toEqual({
      outcome: "selected",
      optionId: "reject",
    });
    expect(permissionChoice("mcp__maru__read", options)).toEqual({
      outcome: "selected",
      optionId: "allow",
    });
    expect(permissionChoice("Bash", [])).toEqual({ outcome: "cancelled" });
  });

  it("allows Antigravity's own tools in Full Access", () => {
    const options = [
      { optionId: "allow", kind: "allow_once" },
      { optionId: "deny", kind: "reject_once" },
    ];
    expect(permissionChoice("ls -la", options, CHAT_ENGINES.antigravity)).toEqual({ outcome: "selected", optionId: "allow" });
    expect(permissionChoice("MCP Tool read", options, CHAT_ENGINES.antigravity)).toEqual({ outcome: "selected", optionId: "allow" });
    expect(permissionChoice("run_terminal_command", options, CHAT_ENGINES.grok)).toEqual({ outcome: "selected", optionId: "deny" });
    expect(permissionChoice("ls -la", options, CHAT_ENGINES.antigravity, "guarded")).toEqual({ outcome: "selected", optionId: "deny" });
    expect(permissionChoice("ls -la", options, CHAT_ENGINES.antigravity, "read-only")).toEqual({ outcome: "selected", optionId: "deny" });
    expect(permissionChoice("ls -la", options, CHAT_ENGINES.antigravity, "workspace")).toEqual({ outcome: "selected", optionId: "deny" });
    expect(permissionChoice("MCP Tool read", options, CHAT_ENGINES.antigravity, "guarded")).toEqual({ outcome: "selected", optionId: "allow" });
  });

  it("allows an Antigravity own tool for a full bot", async () => {
    const fixture = await harness({ permission: "full", agentProvider: "antigravity" });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-agy-full",
      text: "CLASSIFY_FAKE_AGY_OWN ls -la",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("done");
  });

  it("refuses an Antigravity own tool outside Full Access with a visible reason", async () => {
    const fixture = await harness({ permission: "workspace", agentProvider: "antigravity" });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-agy-workspace",
      text: "CLASSIFY_FAKE_AGY_OWN ls -la",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("error");
    const row = fixture.db.prepare("SELECT error FROM turns WHERE id = ?").get(sent.turn);
    if (row === undefined) throw new Error("no turn");
    expect(text(row, "error")).toContain("Workspace mode");
    expect(text(row, "error")).toContain("Only Full access");
  });

  it("ends the turn with a visible error and no assistant text when maru tools fail to start", async () => {
    const fixture = await harness({ env: { CLASSIFY_FAKE_MCP_FAIL: "1" } });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-mcp-fail",
      text: "hello",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("error");
    const row = fixture.db.prepare("SELECT error FROM turns WHERE id = ?").get(sent.turn);
    if (row === undefined) throw new Error("no turn");
    expect(text(row, "error")).toBe(
      "Classify tools could not start: Its tools are unavailable in this session. Synthetic MCP error.",
    );
    const messages = listStoredMessages(fixture.db, fixture.conversationId).map((item) => item.message);
    expect(messages.filter((message) => message.kind === "assistant")).toEqual([]);
    expect(JSON.stringify(messages)).not.toContain("<invoke");
    const sessions = readFileSync(join(fixture.fakeDir, "sessions.log"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("open "));
    expect(sessions).toHaveLength(2);
  });

  it("never posts a reply that contains raw tool-call markup", async () => {
    const fixture = await harness({});
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-raw-markup",
      text: "CLASSIFY_FAKE_RAW_MARKUP",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("error");
    const row = fixture.db.prepare("SELECT error FROM turns WHERE id = ?").get(sent.turn);
    if (row === undefined) throw new Error("no turn");
    expect(text(row, "error")).toContain("wrote a tool call as text");
    const messages = listStoredMessages(fixture.db, fixture.conversationId).map((item) => item.message);
    expect(messages.filter((message) => message.kind === "assistant")).toEqual([]);
    expect(JSON.stringify(messages)).not.toContain("<invoke");
  });

  it("routes a guarded Antigravity own tool through Maru's approval", async () => {
    const fixture = await harness({ permission: "guarded", agentProvider: "antigravity", now: () => new Date() });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-agy-approval",
      text: "CLASSIFY_FAKE_AGY_OWN ls -la",
    });
    await waitFor(() => pendingApproval(fixture.db) !== undefined);
    const id = pendingApproval(fixture.db);
    if (id === undefined) throw new Error("no pending approval");
    resolveApproval(fixture.db, fixture.host.hub, id, "allow-once", "person", "person", new Date().toISOString());
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("done");
  });

  it("refuses a guarded Antigravity own tool when the approval is denied", async () => {
    const fixture = await harness({ permission: "guarded", agentProvider: "antigravity", now: () => new Date() });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-agy-denied",
      text: "CLASSIFY_FAKE_AGY_OWN ls -la",
    });
    await waitFor(() => pendingApproval(fixture.db) !== undefined);
    const id = pendingApproval(fixture.db);
    if (id === undefined) throw new Error("no pending approval");
    resolveApproval(fixture.db, fixture.host.hub, id, "deny", "person", "person", new Date().toISOString());
    expect(await settle(fixture.db, sent.turn)).toBe("error");
    const row = fixture.db.prepare("SELECT error FROM turns WHERE id = ?").get(sent.turn);
    if (row === undefined) throw new Error("no turn");
    expect(text(row, "error")).toContain("was not approved");
  });

  it("passes the reported Claude model to the adapter for a saved task model", async () => {
    const fixture = await harness({ chain: [] });
    const account = "acct-claude";
    fixture.db.prepare(
      `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
       VALUES (?, 'sonnet', 'sonnet', '[]', NULL, ?)`,
    ).run(account, NOW);
    updateSettings(fixture.db, {
      key: "model", task: { tier: "default", model: { account, model: "claude-sonnet-5-6" } },
    }, NOW);
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId, id: "msg-model", text: "Hello",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    expect(readFileSync(join(fixture.fakeDir, "config.log"), "utf8")).toContain("model=sonnet\n");
  });

  it("stores an allowed read and runs the shell", async () => {
    const fixture = await harness({ permission: "read-only" });
    const folder = botFolder(fixture.dataDir, "bot-1");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "note.txt"), "hello-note");
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_READ note.txt\nCLASSIFY_FAKE_SHELL touch ran",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter(
      (row) => row.message.kind === "step",
    );
    expect(steps.map((row) => row.step?.status)).toEqual(["done", "done"]);
    expect(steps[0]?.step?.result).toContain("hello-note");
    expect(steps[1]?.step?.tool).toBe("shell");
    expect(exists(join(folder, "ran"))).toBe(true);
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("done");
  });

  it("sends an attached PNG as an image block and a text file as a line", async () => {
    const fixture = await harness({ chain: [{ account: "acct-claude", model: "claude-sonnet-4-6" }] });
    const png = Buffer.from(PNG_BASE64, "base64");
    const image = await storeStream({
      db: fixture.db,
      dataDir: fixture.dataDir,
      body: Readable.from([png]),
      name: "shot.png",
      type: "image/png",
      now: NOW,
    });
    const page = await storeStream({
      db: fixture.db,
      dataDir: fixture.dataDir,
      body: Readable.from([Buffer.from("hello file")]),
      name: "page.txt",
      type: "text/plain",
      now: NOW,
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-img",
      text: "describe the shot",
      attachments: [
        { media: image.id, name: image.name, type: image.type, size: image.size },
        { media: page.id, name: page.name, type: page.type, size: page.size },
      ],
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const blocks = readJsonList(join(fixture.fakeDir, "prompt.json"));
    const userAt = blocks.findIndex((block) => blockTextOf(block).includes("describe the shot"));
    const imageAt = blocks.findIndex((block) => isImageBlock(block));
    expect(userAt).toBeGreaterThanOrEqual(0);
    expect(imageAt).toBeGreaterThan(userAt);
    expect(blocks[imageAt]).toEqual({ type: "image", mimeType: "image/png", data: PNG_BASE64 });
    const fileAt = blocks.findIndex((block) => blockTextOf(block).includes("page.txt"));
    expect(fileAt).toBeGreaterThan(imageAt);
    const fileLine = blockTextOf(blocks[fileAt]);
    expect(fileLine).toContain("text/plain");
    expect(fileLine).toContain(String(page.size));
    expect(fileLine).toContain(mediaPath(fixture.dataDir, page.id));
  });

  it("names an attached image when the adapter takes no images in a prompt", async () => {
    const fixture = await harness({
      chain: [{ account: "acct-claude", model: "claude-sonnet-4-6" }],
      env: { CLASSIFY_FAKE_IMAGES: "0" },
    });
    const png = Buffer.from(PNG_BASE64, "base64");
    const image = await storeStream({
      db: fixture.db,
      dataDir: fixture.dataDir,
      body: Readable.from([png]),
      name: "shot.png",
      type: "image/png",
      now: NOW,
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-fallback",
      text: "describe the shot",
      attachments: [{ media: image.id, name: image.name, type: image.type, size: image.size }],
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const blocks = readJsonList(join(fixture.fakeDir, "prompt.json"));
    expect(blocks.some(isImageBlock)).toBe(false);
    const line = blocks.map(blockTextOf).find((text) => text.includes("shot.png"));
    expect(line).toContain(mediaPath(fixture.dataDir, image.id));
    expect(line).toContain("cannot take images");
  });

  it("returns an image block when the bot reads a PNG and text when it reads a text file", async () => {
    const fixture = await harness({ permission: "read-only" });
    const folder = botFolder(fixture.dataDir, "bot-1");
    mkdirSync(folder, { recursive: true });
    const png = Buffer.from(PNG_BASE64, "base64");
    writeFileSync(join(folder, "shot.png"), png);
    writeFileSync(join(folder, "page.txt"), "hello-page");
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-read-image",
      text: "CLASSIFY_FAKE_READ shot.png\nCLASSIFY_FAKE_READ page.txt",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const calls = readJsonList(join(fixture.fakeDir, "tools.json"));
    const imageCall = calls[0];
    expect(imageCall).toMatchObject({ isError: false });
    const imageContent = contentOf(imageCall);
    expect(blockTextOf(imageContent[0])).toContain("shot.png");
    expect(imageContent[1]).toEqual({ type: "image", mimeType: "image/png", data: PNG_BASE64 });
    expect(calls[1]).toEqual({ isError: false, content: [{ type: "text", text: "hello-page" }] });
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter((row) => row.message.kind === "step");
    const stored = steps.map((row) => row.step?.result ?? "").join("\n");
    expect(stored).not.toContain(PNG_BASE64);
    expect(steps[0]?.step).toMatchObject({ tool: "read", status: "done", kind: "read" });
    expect(steps[0]?.step?.images).toMatchObject([{ name: "image-1.png", type: "image/png", size: png.length }]);
    const image = steps[0]?.step?.images?.[0];
    if (image === undefined) throw new Error("no step image");
    expect(readMedia(fixture.db, image.media)?.conversationId).toBe(fixture.conversationId);
  });

  it("passes ACP tool-call purpose metadata into the stored step", async () => {
    const fixture = await harness({ permission: "full" });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_STEP_META",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter((row) => row.message.kind === "step");
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({
      tool: "shell",
      status: "done",
      kind: "shell",
      purpose: "Run the workspace check",
    });
    expect(steps[0]?.message).toMatchObject({ kind: "step", stepKind: "shell", purpose: "Run the workspace check" });
  });

  it("stores a derived kind and purpose on an agent tool step", async () => {
    const db = open();
    const dataDir = mkdtempSync(join(tmpdir(), "classify-agent-purpose-"));
    dirs.push(dataDir);
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversationId = listBots(db).conversations[0]?.id ?? "";
    db.prepare(
      `INSERT INTO turns (
        id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, routine_id, prompt
      ) VALUES ('turn-1', ?, 'user', 'running', ?, NULL, '[]', NULL, 0, NULL, NULL)`,
    ).run(conversationId, NOW);
    const host = baseHost(db, dataDir);
    const image = Buffer.from("agent-step-image");
    await runAgentTool({
      host,
      botId: "bot-1",
      conversationId,
      turnId: "turn-1",
      batch: "batch-1",
      signal: new AbortController().signal,
      limit: 5,
      budget: { n: 0 },
      call: {
        name: "read",
        arguments: { path: "report.md", description: "Open the monthly report" },
        callId: "c1",
        narration: "",
      },
      execute: () =>
        Promise.resolve({
          status: "done",
          summary: "Read report.md",
          text: "Read report.md",
          content: [{ type: "image", mimeType: "image/png", data: image.toString("base64") }],
        }),
    });
    const stored = listStoredMessages(db, conversationId).find((row) => row.step?.callId === "c1");
    expect(stored?.step).toMatchObject({ tool: "read", kind: "read", purpose: "Open the monthly report" });
    expect(stored?.step?.images).toMatchObject([{ name: "image-1.png", type: "image/png", size: image.length }]);
    expect(stored?.message).toMatchObject({
      kind: "step",
      tool: "read",
      stepKind: "read",
      purpose: "Open the monthly report",
    });
    const ref = stored?.step?.images?.[0];
    if (ref === undefined) throw new Error("no step image");
    expect(readMedia(db, ref.media)?.conversationId).toBe(conversationId);
    expect(db.prepare("SELECT COUNT(*) AS n FROM media").get()?.["n"]).toBe(1);
  });

  it("does not run a stored tool again when the next chain entry answers", async () => {
    const fixture = await harness({
      permission: "full",
      chain: [
        { account: "acct-claude", model: "synthetic-claude" },
        { account: "acct-backup", model: "backup-model" },
      ],
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_SHELL printf x >> runs\nCLASSIFY_FAKE_FAIL",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    const folder = botFolder(fixture.dataDir, "bot-1");
    expect(readFileSync(join(folder, "runs"), "utf8")).toBe("x");
    expect(assistantText(fixture.db, fixture.conversationId)).toBe(
      "from the next model",
    );
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter(
      (row) => row.step?.tool === "shell",
    );
    expect(steps).toHaveLength(1);
    expect(accountStatus(fixture.db, "acct-claude")).toBe("needs-sign-in");
    expect(readAccount(fixture.db, "acct-claude")).toMatchObject({
      kind: "subscription",
      engine: "claude",
      status: "needs-sign-in",
    });
  });

  it("records a routine run quiet when the agent replies with only whitespace", async () => {
    const fixture = await harness({});
    const turnId = startRoutine(fixture, "CLASSIFY_FAKE_SILENT");
    expect(await settle(fixture.db, turnId)).toBe("done");
    expectQuietRun(fixture);
  });

  it("records a routine run quiet when the agent runs maru send --quiet mid-turn", async () => {
    const fixture = await harness({});
    const turnId = startRoutine(fixture, "CLASSIFY_FAKE_WAIT");
    await waitFor(() => exists(join(fixture.fakeDir, "ready")));
    await postConversation(
      {
        ...fixture.host,
        dataDir: fixture.dataDir,
        pairing: new PairingCodes(),
        mcp: unavailableMcpClient,
        runEnv: {},
        tickets: createTicketStore(fixture.host.now),
        move: idleMoveLock(),
      },
      { kind: "bot", botId: "bot-1", conversationId: fixture.conversationId, turnId, orchestrator: false },
      { id: "quiet-1", text: "", key: "quiet-key", post: "quiet", conversation: fixture.conversationId },
    );
    expect(await settle(fixture.db, turnId)).toBe("done");
    await waitFor(() => exists(join(fixture.fakeDir, "cancel")));
    expectQuietRun(fixture);
  });

  it("stops the CLI when the turn is stopped", async () => {
    const fixture = await harness({});
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_WAIT",
    });
    await waitFor(() => exists(join(fixture.fakeDir, "ready")));
    stopConversation(fixture.host, {
      conversation: fixture.conversationId,
      key: "stop-1",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("stopped");
    await waitFor(() => exists(join(fixture.fakeDir, "cancel")));
    await waitFor(() => !processAlive(sessionPid(fixture.fakeDir)));
    expect(processAlive(pidOf(fixture.fakeDir))).toBe(true);
  });

  it("stops an idle process and starts another for the next turn", async () => {
    const fixture = await harness({ idleMs: 300 });
    const first = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "hello",
    });
    expect(await settle(fixture.db, first.turn)).toBe("done");
    const firstPid = pidOf(fixture.fakeDir);
    await waitFor(() => !processAlive(firstPid));
    const second = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-2",
      text: "again",
    });
    expect(await settle(fixture.db, second.turn)).toBe("done");
    expect(pidOf(fixture.fakeDir)).not.toBe(firstPid);
  });

  it("keeps one process for two turns while it is not idle", async () => {
    const fixture = await harness({ idleMs: 60_000 });
    const first = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "hello",
    });
    expect(await settle(fixture.db, first.turn)).toBe("done");
    const pid = pidOf(fixture.fakeDir);
    expect(processAlive(pid)).toBe(true);
    const second = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-2",
      text: "again",
    });
    expect(await settle(fixture.db, second.turn)).toBe("done");
    expect(pidOf(fixture.fakeDir)).toBe(pid);
    expect(processAlive(pid)).toBe(true);
  });

  it("keeps the plan window Claude Code reports with a turn", async () => {
    const fixture = await harness({});
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const info = {
      status: "allowed_warning",
      rateLimitType: "five_hour",
      utilization: 0.9,
      resetsAt: reset,
    };
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: `CLASSIFY_FAKE_RATE_LIMIT ${JSON.stringify(info)}`,
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    expect(readAccount(fixture.db, "acct-claude")).toMatchObject({
      kind: "subscription",
      usage: {
        windows: [
          {
            id: "five-hour",
            label: "5-hour limit",
            usedPercent: 90,
            resetsAt: new Date(reset * 1000).toISOString(),
          },
        ],
        updatedAt: NOW,
      },
    });
    expect(readAccount(fixture.db, "acct-backup")).not.toHaveProperty("usage");
  });

  it("keeps the window a refused turn names and moves to the next entry", async () => {
    const fixture = await harness({
      chain: [
        { account: "acct-claude", model: "synthetic-claude" },
        { account: "acct-backup", model: "backup-model" },
      ],
    });
    const reset = Math.floor(Date.now() / 1000) + 2 * 24 * 3600;
    const info = {
      status: "rejected",
      rateLimitType: "seven_day",
      resetsAt: reset,
    };
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: `CLASSIFY_FAKE_RATE_REJECT ${JSON.stringify(info)}`,
    });
    expect(await settle(fixture.db, sent.turn)).toBe("done");
    expect(assistantText(fixture.db, fixture.conversationId)).toBe(
      "from the next model",
    );
    expect(readAccount(fixture.db, "acct-claude")?.usage?.windows).toEqual([
      {
        id: "seven-day",
        label: "Weekly limit",
        usedPercent: 100,
        resetsAt: new Date(reset * 1000).toISOString(),
      },
    ]);
    const resetsAt = new Date(reset * 1000).toISOString();
    expect(readAccount(fixture.db, "acct-claude")).toMatchObject({
      status: "usage-limit-reached",
      skipUntil: resetsAt,
      error: `Claude usage limit reached, resets at ${resetsAt}`,
    });
    expect(attemptsOf(fixture.db, sent.turn)[0]).toMatchObject({
      account: "acct-claude",
      outcome: "failed",
      error: `Claude usage limit reached, resets at ${resetsAt}`,
    });
  });

  it("stops a turn within seconds when Claude Code reports the plan limit and skips the account after", async () => {
    const fixture = await harness({
      streamIdleMs: 120_000,
      chain: [
        { account: "acct-claude", model: "synthetic-claude" },
        { account: "acct-backup", model: "backup-model" },
      ],
    });
    const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
    const resetsAt = new Date(reset * 1000).toISOString();
    const limited = `Claude usage limit reached, resets at ${resetsAt}`;
    const info = { status: "rejected", rateLimitType: "five_hour", resetsAt: reset };
    const started = Date.now();
    const first = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: `CLASSIFY_FAKE_RATE_STALL ${JSON.stringify(info)}`,
    });
    expect(await settle(fixture.db, first.turn, 10_000)).toBe("done");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("from the next model");
    expect(attemptsOf(fixture.db, first.turn)[0]).toMatchObject({ account: "acct-claude", outcome: "failed", error: limited });
    expect(readAccount(fixture.db, "acct-claude")).toMatchObject({
      status: "usage-limit-reached",
      skipUntil: resetsAt,
      error: limited,
    });
    const second = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-2",
      text: "CLASSIFY_FAKE_PLAN_OUT",
    });
    expect(await settle(fixture.db, second.turn)).toBe("done");
    expect(attemptsOf(fixture.db, second.turn)[0]).toMatchObject({ account: "acct-claude", outcome: "skipped", error: limited });
    expect(existsSync(join(fixture.fakeDir, "limit-prompts"))).toBe(false);
  });

  it("reads the plan limit from Claude Code's message and does not retry it", async () => {
    let waits = 0;
    const fixture = await harness({
      wait: () => {
        waits += 1;
        return Promise.resolve();
      },
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_PLAN_OUT",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("error");
    expect(waits).toBe(0);
    expect(readFileSync(join(fixture.fakeDir, "limit-prompts"), "utf8")).toBe("limit\n");
    expect(attemptsOf(fixture.db, sent.turn)).toEqual([
      expect.objectContaining({ account: "acct-claude", outcome: "failed", error: "Claude usage limit reached" }),
    ]);
    expect(fixture.db.prepare("SELECT status, skip_until FROM accounts WHERE id = 'acct-claude'").get()).toEqual({
      status: "usage-limit-reached",
      skip_until: new Date(Date.parse(NOW) + 10 * 60 * 1000).toISOString(),
    });
  });

  it("ends the turn as an error when the CLI stays quiet", async () => {
    const fixture = await harness({
      idleMs: 60_000,
      streamIdleMs: 150,
      wait: () => Promise.resolve(),
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_WAIT",
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("error");
    await waitFor(() => !processAlive(sessionPid(fixture.fakeDir)));
    await waitFor(() => liveAgentProcesses() === 0);
  });

  it("does not call the CLI quiet while a tool call of the turn is still running", async () => {
    const fixture = await harness({
      permission: "full",
      idleMs: 60_000,
      streamIdleMs: 2_000,
      wait: () => Promise.resolve(),
    });
    mkdirSync(botFolder(fixture.dataDir, "bot-1"), { recursive: true });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_SHELL sleep 5",
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter(
      (row) => row.message.kind === "step",
    );
    expect(steps.map((row) => row.step?.status)).toEqual(["done"]);
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("done");
  });

  it("keeps a turn while the model writes a long tool input", async () => {
    setAgentWritingBeatMs(100);
    const fixture = await harness({
      permission: "full",
      idleMs: 60_000,
      streamIdleMs: 2_000,
      wait: () => Promise.resolve(),
    });
    mkdirSync(botFolder(fixture.dataDir, "bot-1"), { recursive: true });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_SLOW_WRITE 5000",
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter(
      (row) => row.message.kind === "step",
    );
    expect(steps.map((row) => [row.step?.tool, row.step?.status])).toEqual([
      ["write", "done"],
    ]);
    expect(
      readFileSync(
        join(botFolder(fixture.dataDir, "bot-1"), "slow.txt"),
        "utf8",
      ),
    ).toBe("written");
  });

  it("streams the reply as Claude Code sends it", async () => {
    const fixture = await harness({});
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_STREAM",
    });
    await waitFor(() => {
      const row = fixture.db.prepare("SELECT status, partial_text FROM turns WHERE id = ?").get(sent.turn);
      return row?.["status"] === "running" && row["partial_text"] === "Hel";
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("Hello");
  });

  it("turns the streamed narration into the tool step under the same message id", async () => {
    const fixture = await harness({});
    const folder = botFolder(fixture.dataDir, "bot-1");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "note.txt"), "hello-note");
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_NARRATE",
    });
    let draft: unknown = null;
    await waitFor(() => {
      const row = fixture.db.prepare("SELECT partial_text, partial_message_id FROM turns WHERE id = ?").get(sent.turn);
      if (row?.["partial_text"] !== "Reading it") return false;
      draft = row["partial_message_id"];
      return true;
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
    const rows = listStoredMessages(fixture.db, fixture.conversationId);
    const steps = rows.filter((row) => row.message.kind === "step");
    expect(steps.map((row) => [row.message.id, row.step?.narration, row.step?.status])).toEqual([[draft, "Reading it", "done"]]);
    expect(rows.filter((row) => row.message.kind === "assistant")).toHaveLength(1);
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("done");
  });

  for (const post of ["file", "message"] as const) {
    it(`${post === "file" ? "shows" : "keeps out, without streaming,"} the final reply after maru send ${post === "file" ? "--file" : "<text>"} (issue #1623)`, async () => {
      const fixture = await harness({});
      const folder = botFolder(fixture.dataDir, "bot-1");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "note.txt"), "hello-note");
      const partials: unknown[] = [];
      let poll: ReturnType<typeof setInterval> | undefined;
      setToolRunner(async (call) => {
        if (post === "file") {
          insertMessage(fixture.db, {
            id: "file-1",
            conversationId: call.conversationId,
            kind: "file",
            authorBotId: "bot-1",
            turnId: call.turnId,
            text: "",
            data: { name: "worksheet.pdf", size: 10, attachments: [{ media: "media-1", name: "worksheet.pdf", type: "application/pdf", size: 10 }] },
            createdAt: NOW,
            unread: true,
          });
        } else {
          await postConversation(
            {
              ...fixture.host,
              dataDir: fixture.dataDir,
              pairing: new PairingCodes(),
              mcp: unavailableMcpClient,
              runEnv: {},
              tickets: createTicketStore(fixture.host.now),
              move: idleMoveLock(),
            },
            { kind: "bot", botId: "bot-1", conversationId: call.conversationId, turnId: call.turnId, orchestrator: false },
            { id: "send-1", text: "The worksheet is ready.", key: "send-key", post: "message", conversation: call.conversationId },
          );
        }
        poll = setInterval(() => {
          const row = fixture.db.prepare("SELECT partial_text FROM turns WHERE id = ?").get(call.turnId);
          if (row?.["partial_text"] !== null && row?.["partial_text"] !== undefined) partials.push(row["partial_text"]);
        }, 1);
        return { status: "done", summary: "read", text: "hello-note" };
      });
      const sent = sendConversation(fixture.host, {
        conversation: fixture.conversationId,
        id: "msg-1",
        text: "CLASSIFY_FAKE_NARRATE",
      });
      expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
      clearInterval(poll);
      const replies = listStoredMessages(fixture.db, fixture.conversationId).flatMap((row) =>
        row.message.kind === "assistant" && row.message.post === "reply" ? [row.message.text] : [],
      );
      const answer = fixture.db.prepare("SELECT answer FROM turns WHERE id = ?").get(sent.turn);
      if (post === "file") {
        expect(replies).toEqual(["done"]);
      } else {
        expect(replies).toEqual([]);
        expect(answer?.["answer"]).toBe("done");
        expect(partials).not.toContain("done");
      }
    });
  }

  it("keeps a turn while the model thinks", async () => {
    const fixture = await harness({
      idleMs: 60_000,
      wait: () => Promise.resolve(),
    });
    const warm = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-warm",
      text: "hello",
    });
    expect(await settle(fixture.db, warm.turn, 15_000)).toBe("done");
    const thinking = { ...fixture.host, streamIdleMs: 300 };
    const sent = sendConversation(thinking, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_THINK",
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
    const replies = listStoredMessages(fixture.db, fixture.conversationId).flatMap((row) =>
      row.message.kind === "assistant" ? [row.message.text] : [],
    );
    expect(replies).toEqual(["ok", "done"]);
  });

  it("ends a step-limit cancel as an error and does not mark the turn stopped", async () => {
    const fixture = await harness({ permission: "full" });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_LIMIT",
    });
    expect(await settle(fixture.db, sent.turn)).toBe("error");
    const row = fixture.db
      .prepare("SELECT error FROM turns WHERE id = ?")
      .get(sent.turn);
    if (row === undefined) throw new Error("no turn");
    expect(text(row, "error")).toContain("step limit");
    expect(exists(join(fixture.fakeDir, "cancel"))).toBe(true);
    const folder = botFolder(fixture.dataDir, "bot-1");
    expect(readFileSync(join(folder, "runs"), "utf8")).toBe("x".repeat(STEP_LIMIT - 1));
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter(
      (row) => row.message.kind === "step",
    );
    expect(steps.filter((row) => row.step?.status === "done")).toHaveLength(STEP_LIMIT - 1);
    expect(steps.filter((row) => row.step?.status === "failed")).toHaveLength(
      1,
    );
  });

  it("ends a turn at the step limit with the bot's own summary when it stops calling tools", async () => {
    const fixture = await harness({ permission: "full" });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-1",
      text: "CLASSIFY_FAKE_POLITE_LIMIT",
    });
    expect(await settle(fixture.db, sent.turn, 30_000)).toBe("done");
    expect(assistantText(fixture.db, fixture.conversationId)).toBe("I stopped at the limit. Say continue to go on.");
    const folder = botFolder(fixture.dataDir, "bot-1");
    expect(readFileSync(join(folder, "runs"), "utf8")).toBe("x".repeat(STEP_LIMIT - 1));
  });

  it("stores a failed step at the limit and does not run that call", async () => {
    const db = open();
    const { dataDir } = tempHome();
    insertAccount(db, "acct-claude", "claude", "Claude");
    createBot(
      db,
      {
        id: "bot-1",
        name: "Bot",
        chain: [{ account: "acct-claude", model: "synthetic-claude" }],
      },
      NOW,
    );
    const conversationId = conversationOf(db);
    db.prepare(
      `INSERT INTO turns (
        id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, routine_id, prompt
      ) VALUES ('turn-1', ?, 'user', 'running', ?, NULL, '[]', NULL, 0, NULL, NULL)`,
    ).run(conversationId, NOW);
    const host = baseHost(db, dataDir);
    let ran = 0;
    const execute = (): Promise<ToolOutcome> => {
      ran += 1;
      return Promise.resolve({ status: "done", summary: "ran", text: "ran" });
    };
    const budget = { n: 0 };
    const call = {
      name: "shell",
      arguments: { command: "true" },
      callId: "c1",
      narration: "",
    };
    const first = await runAgentTool({
      host,
      botId: "bot-1",
      conversationId,
      turnId: "turn-1",
      batch: "batch-1",
      signal: new AbortController().signal,
      limit: 2,
      budget,
      call,
      execute,
    });
    const second = await runAgentTool({
      host,
      botId: "bot-1",
      conversationId,
      turnId: "turn-1",
      batch: "batch-1",
      signal: new AbortController().signal,
      limit: 2,
      budget,
      call: { ...call, callId: "c2" },
      execute,
    });
    expect(first.isError).toBe(false);
    expect(second).toEqual({ text: STEP_LIMIT_NOTE, isError: true });
    expect(ran).toBe(1);
    const failed = listStoredMessages(db, conversationId).find(
      (row) => row.step?.callId === "c2",
    );
    expect(failed?.step?.status).toBe("failed");
    expect(failed?.step?.result).toBe("the step limit was reached");
  });

  it("stores the full tool result in the database and returns the shortened first-entry form", async () => {
    const db = open();
    const dataDir = mkdtempSync(join(tmpdir(), "classify-agent-result-"));
    dirs.push(dataDir);
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversationId = listBots(db).conversations[0]?.id ?? "";
    db.prepare(
      `INSERT INTO turns (
        id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, routine_id, prompt
      ) VALUES ('turn-1', ?, 'user', 'running', ?, NULL, '[]', NULL, 0, NULL, NULL)`,
    ).run(conversationId, NOW);
    const host = baseHost(db, dataDir);
    const full = Array.from({ length: 400 }, (_unused, index) => `line ${String(index + 1)}: ${"x".repeat(80)}`).join("\n");
    const result = await runAgentTool({
      host,
      botId: "bot-1",
      conversationId,
      turnId: "turn-1",
      batch: "batch-1",
      signal: new AbortController().signal,
      limit: 5,
      budget: { n: 0 },
      call: { name: "read", arguments: { path: "report.md" }, callId: "c1", narration: "" },
      execute: () => Promise.resolve({ status: "done", summary: "Read report.md", text: full }),
    });
    const stored = listStoredMessages(db, conversationId).find((row) => row.step?.callId === "c1");
    expect(stored?.step?.result).toBe(full);
    expect(result.isError).toBe(false);
    expect(result.text.length).toBeLessThan(full.length);
    expect(result.text).toContain(`path result:${stored?.message.id ?? ""}`);
  });

  it("returns a repeated tool result as a pointer to the earlier step", async () => {
    const db = open();
    const dataDir = mkdtempSync(join(tmpdir(), "classify-agent-repeat-"));
    dirs.push(dataDir);
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversationId = listBots(db).conversations[0]?.id ?? "";
    db.prepare(
      `INSERT INTO turns (
        id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, routine_id, prompt
      ) VALUES ('turn-1', ?, 'user', 'running', ?, NULL, '[]', NULL, 0, NULL, NULL)`,
    ).run(conversationId, NOW);
    const host = baseHost(db, dataDir);
    const full = "line of the report\n".repeat(100);
    const execute = (): Promise<ToolOutcome> => Promise.resolve({ status: "done", summary: "Read report.md", text: full });
    const call = (callId: string): Parameters<typeof runAgentTool>[0] => ({
      host,
      botId: "bot-1",
      conversationId,
      turnId: "turn-1",
      batch: "batch-1",
      signal: new AbortController().signal,
      limit: 5,
      budget: { n: 0 },
      call: { name: "read", arguments: { path: "report.md" }, callId, narration: "" },
      execute,
    });
    const first = await runAgentTool(call("c1"));
    const stored = listStoredMessages(db, conversationId).find((row) => row.step?.callId === "c1");
    expect(stored?.step?.result).toBe(full);
    expect(first.text).toBe(full);
    const second = await runAgentTool(call("c2"));
    expect(second.text).toBe(`[Same text as result:${stored?.message.id ?? ""}. It has not changed.]`);
    const repeated = listStoredMessages(db, conversationId).find((row) => row.step?.callId === "c2");
    expect(repeated?.step?.result).toBe(full);
  });

  it("leaves a step alone when the tool ends after the turn was stopped, so the next turn sees the same history", async () => {
    const db = open();
    const dataDir = mkdtempSync(join(tmpdir(), "classify-agent-late-"));
    dirs.push(dataDir);
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversationId = listBots(db).conversations[0]?.id ?? "";
    db.prepare(
      `INSERT INTO turns (
        id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued, routine_id, prompt
      ) VALUES ('turn-1', ?, 'user', 'running', ?, NULL, '[]', NULL, 0, NULL, NULL)`,
    ).run(conversationId, NOW);
    const controller = new AbortController();
    const step = (): StoredMessage | undefined => listStoredMessages(db, conversationId).find((row) => row.step?.callId === "c1");
    let closed: StoredMessage | undefined;
    await runAgentTool({
      host: baseHost(db, dataDir),
      botId: "bot-1",
      conversationId,
      turnId: "turn-1",
      batch: "batch-1",
      signal: controller.signal,
      limit: 5,
      budget: { n: 0 },
      call: { name: "shell", arguments: { command: "maru ask" }, callId: "c1", narration: "" },
      execute: () => {
        controller.abort();
        closed = step();
        return Promise.resolve({ status: "failed", summary: "Stopped.", text: "Stopped." });
      },
    });
    expect(step()?.step).toEqual(closed?.step);
  });

  it("recovers a turn whose tool result was lost while Claude Code sends tool progress heartbeats", async () => {
    const fixture = await harness({
      permission: "full",
      idleMs: 60_000,
      streamIdleMs: 250,
      wait: () => Promise.resolve(),
      env: { CLASSIFY_FAKE_TOOL_HEARTBEAT_MS: "60" },
    });
    const wake = startTurn(fixture.host, {
      conversationId: fixture.conversationId,
      trigger: "wake",
      prompt: "hello",
    });
    expect(await settle(fixture.db, wake.turn)).toBe("done");
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-lost",
      text: "CLASSIFY_FAKE_LOST_TOOL",
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("done");
    const steps = listStoredMessages(fixture.db, fixture.conversationId).filter((row) => row.message.kind === "step");
    expect(steps.map((row) => [row.step?.tool, row.step?.status])).toEqual([["shell", "done"]]);
    expect(existsSync(join(fixture.fakeDir, "lost-tool"))).toBe(true);
  });

  it("ends a turn with a visible error when tool progress heartbeats continue after a lost result", async () => {
    const fixture = await harness({
      permission: "full",
      idleMs: 60_000,
      streamIdleMs: 200,
      wait: () => Promise.resolve(),
      env: { CLASSIFY_FAKE_TOOL_HEARTBEAT_MS: "50", CLASSIFY_FAKE_LOST_ALWAYS: "1" },
    });
    const sent = sendConversation(fixture.host, {
      conversation: fixture.conversationId,
      id: "msg-lost-always",
      text: "CLASSIFY_FAKE_LOST_TOOL",
    });
    expect(await settle(fixture.db, sent.turn, 15_000)).toBe("error");
    const row = fixture.db.prepare("SELECT error FROM turns WHERE id = ?").get(sent.turn);
    if (row === undefined) throw new Error("no turn");
    expect(text(row, "error")).toContain("no event for 200 ms");
  });

  it("reads Claude without a sealing key and refuses Codex", async () => {
    const db = open();
    insertAccount(db, "acct-claude", "claude", "Claude");
    insertAccount(db, "acct-codex", "codex", "Codex");
    let asked = false;
    const secrets = memorySecrets(() => {
      asked = true;
      return Promise.reject(new Error("the agent wire asked for a secret"));
    });
    const loaded = await providerAccountFor(db, secrets, "acct-claude");
    expect(asked).toBe(false);
    expect(loaded.account).toEqual({
      id: "acct-claude",
      provider: "claude",
      wire: "agent",
    });
    await expect(providerAccountFor(db, secrets, "acct-codex")).rejects.toThrow(
      /Codex is not an engine/,
    );
  });

  it("lists the model from session config and leaves the process up", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
    dirs.push(fakeDir);
    const provider = createAgentProvider({
      command: [process.execPath, FAKE],
      env: { CLASSIFY_FAKE_DIR: fakeDir },
      idleMs: 60_000,
    });
    const catalog = await provider.models({
      id: "acct-models",
      provider: "claude",
      wire: "agent",
    });
    expect(catalog.models).toEqual([
      {
        id: "synthetic-claude",
        label: "synthetic-claude",
        efforts: [],
        contextWindow: null,
        images: false,
      },
    ]);
    expect(processAlive(pidOf(fakeDir))).toBe(true);
  });

  it("marks a Gemini model as vision-capable and an unknown engine model as text-only", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
    dirs.push(fakeDir);
    const provider = createAgentProvider({
      command: [process.execPath, FAKE],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_MODELS: "gemini-4-neon,unknown-model" },
      idleMs: 60_000,
    });
    const catalog = await provider.models({
      id: "acct-models",
      provider: "antigravity",
      wire: "agent",
    });
    expect(catalog.models).toEqual([
      {
        id: "gemini-4-neon",
        label: "gemini-4-neon",
        efforts: [],
        contextWindow: null,
        images: true,
      },
      {
        id: "unknown-model",
        label: "unknown-model",
        efforts: [],
        contextWindow: null,
        images: false,
      },
    ]);
  });
});

function seedCutRoutineHistory(db: DatabaseSync, conversationId: string): void {
  insertMessage(db, {
    id: "old-user",
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: "Earlier topic.",
    data: { attachments: [] },
    createdAt: NOW,
    unread: false,
  });
  db.prepare("UPDATE conversations SET context_summary = ?, summarized_through_seq = 1 WHERE id = ?").run(
    "Earlier summary.",
    conversationId,
  );
  db.prepare(
    `INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts)
     VALUES ('routine-turn-1', ?, 'routine', 'done', ?, ?, '[]')`,
  ).run(conversationId, NOW, NOW);
  const data = {
    tool: "shell",
    status: "done",
    summary: "checked mail",
    narration: null,
    callId: "call-routine-1",
    arguments: "{\"command\":\"check mail\"}",
    batch: "batch-routine-1",
    result: "nothing new",
  };
  insertMessage(db, {
    id: "routine-step-1",
    conversationId,
    kind: "step",
    authorBotId: "bot-1",
    turnId: "routine-turn-1",
    text: data.summary,
    data,
    createdAt: NOW,
    unread: false,
  });
  insertMessage(db, {
    id: "routine-event-1",
    conversationId,
    kind: "event",
    authorBotId: "bot-1",
    turnId: "routine-turn-1",
    text: "Routine: nothing new",
    data: { type: "routine-quiet", routine: "routine-1", routineName: "Check mail" },
    createdAt: NOW,
    unread: false,
  });
}

async function harness(options: {
  readonly permission?: "read-only" | "guarded" | "workspace" | "full";
  readonly agentProvider?: "claude" | "antigravity";
  readonly now?: () => Date;
  readonly chain?: readonly {
    readonly account: string;
    readonly model: string;
  }[];
  readonly idleMs?: number;
  readonly env?: Readonly<Record<string, string>>;
  readonly streamIdleMs?: number;
  readonly wait?: LoopHost["wait"];
  readonly codexRequests?: ModelRequest[];
  readonly compactTiming?: CompactTiming;
}): Promise<{
  readonly db: DatabaseSync;
  readonly host: LoopHost;
  readonly dataDir: string;
  readonly fakeDir: string;
  readonly conversationId: string;
}> {
  const db = open();
  const { dataDir } = tempHome();
  const fakeDir = await mkdtemp(join(tmpdir(), "classify-fake-"));
  dirs.push(fakeDir);
  insertAccount(db, "acct-claude", "claude", "Claude");
  insertAccount(db, "acct-antigravity", "antigravity", "Antigravity");
  insertAccount(db, "acct-codex", "openai", "Codex", "api-key");
  insertAccount(db, "acct-backup", "anthropic", "Backup");
  const chain = options.chain ?? [
    { account: "acct-claude", model: "synthetic-claude" },
  ];
  createBot(
    db,
    {
      id: "bot-1",
      name: "Bot",
      permission: options.permission ?? "read-only",
      ...(options.permission === "full"
        ? { confirm: "full-access" as const }
        : {}),
      chain: [...chain],
    },
    NOW,
  );
  if (options.permission !== undefined) {
    db.prepare("UPDATE bots SET permission_mode = ? WHERE id = 'bot-1'").run(options.permission);
  }
  installToolRunner({ db, dataDir });
  const provider = createAgentProvider({
    command: [process.execPath, FAKE],
    env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_IMAGES: "1", CLASSIFY_FAKE_USAGE_UPDATE: "1", ...options.env },
    idleMs: options.idleMs ?? 60_000,
  });
  const backup = scriptedProvider();
  const codex = scriptedProvider("responses", (request) => {
    options.codexRequests?.push(request);
  });
  const agentProvider = options.agentProvider ?? "claude";
  const host = baseHost(db, dataDir, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.streamIdleMs === undefined
      ? {}
      : { streamIdleMs: options.streamIdleMs }),
    ...(options.wait === undefined ? {} : { wait: options.wait }),
    ...(options.compactTiming === undefined ? {} : { compactTiming: options.compactTiming }),
    loadProvider: (_database, _secrets, accountId) => {
      if (accountId === "acct-claude" || accountId === "acct-antigravity") {
        return Promise.resolve({
          provider,
          account: {
            id: accountId,
            provider: accountId === "acct-antigravity" ? "antigravity" : agentProvider,
            wire: "agent",
          },
        });
      }
      if (accountId === "acct-codex") {
        return Promise.resolve({
          provider: codex,
          account: {
            id: accountId,
            provider: "openai",
            wire: "responses",
            baseUrl: "https://example.test/v1",
            apiKey: "test-key",
          },
        });
      }
      return Promise.resolve({
        provider: backup,
        account: {
          id: accountId,
          provider: "anthropic",
          wire: "messages",
          baseUrl: "https://example.test/v1",
          apiKey: "test-key",
        },
      });
    },
  });
  return { db, host, dataDir, fakeDir, conversationId: conversationOf(db) };
}

function scriptedProvider(
  wire: "messages" | "responses" = "messages",
  onRequest?: (request: ModelRequest) => void,
): Provider {
  return {
    wire,
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      onRequest?.(request);
      return events([
        { type: "text", text: "from the next model" },
        {
          type: "done",
          stop: "end",
          rawStop: "end",
          refusal: "",
          output: [],
          error: undefined,
        },
      ]);
    },
    classify: () => ({
      failure: "network",
      action: "retry",
      retryAfterSeconds: null,
      message: "unused",
    }),
  };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<ModelEvent> {
      let index = 0;
      return {
        next: () => {
          const value = list[index];
          if (value === undefined)
            return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function startRoutine(fixture: { readonly db: DatabaseSync; readonly host: LoopHost }, prompt: string): string {
  createRoutine(
    fixture.db,
    { kind: "local" },
    { id: "routine-1", bot: "bot-1", name: "Inbox check", prompt, schedule: { kind: "once", at: NOW } },
    new Date(NOW),
  );
  schedulers.push(startScheduler(fixture.host, () => ({ unref: () => undefined, cancel: () => undefined })));
  const row = fixture.db.prepare("SELECT id FROM turns WHERE trigger = 'routine'").get();
  if (row === undefined) throw new Error("the routine did not start a turn");
  return text(row, "id");
}

function expectQuietRun(fixture: { readonly db: DatabaseSync; readonly conversationId: string }): void {
  const run = fixture.db.prepare("SELECT status FROM routine_runs WHERE routine_id = 'routine-1'").get();
  expect(run === undefined ? "missing" : text(run, "status")).toBe("quiet");
  const rows = listStoredMessages(fixture.db, fixture.conversationId).map((row) => row.message);
  expect(rows.filter((row) => row.kind === "assistant")).toEqual([]);
  expect(rows.flatMap((row) => (row.kind === "event" && row.type === "routine-quiet" ? [row.routineName] : []))).toEqual([
    "Inbox check",
  ]);
  expect(fixture.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'notice'").get()).toEqual({ n: 0 });
  expect(
    fixture.db.prepare("SELECT unread_count AS n FROM conversations WHERE id = ?").get(fixture.conversationId),
  ).toEqual({ n: 0 });
}

function baseHost(
  db: DatabaseSync,
  dataDir: string,
  extra: Partial<LoopHost> = {},
): LoopHost {
  return {
    db,
    hub: new Hub(db),
    secrets: memorySecrets(() => Promise.resolve(null)),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    dataDir,
    ...extra,
  };
}

function memorySecrets(get: SecretStore["get"]): SecretStore {
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => true,
    reason: () => "",
    put: () => Promise.resolve(),
    get,
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function insertAccount(
  db: DatabaseSync,
  id: string,
  provider: string,
  label: string,
  kind = provider === "anthropic" ? "api-key" : "agent",
): void {
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, ?, ?, ?, NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run(id, provider, kind, label);
}

function conversationOf(db: DatabaseSync): string {
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return conversation.id;
}

function pendingApproval(db: DatabaseSync): string | undefined {
  const row = db.prepare("SELECT id FROM approvals WHERE status = 'pending'").get();
  return row === undefined ? undefined : text(row, "id");
}

function attemptsOf(db: DatabaseSync, turnId: string): unknown[] {
  const row = db.prepare("SELECT attempts FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) return [];
  const parsed: unknown = JSON.parse(text(row, "attempts"));
  return Array.isArray(parsed) ? parsed : [];
}

function assistantText(db: DatabaseSync, conversationId: string): string {
  const reply = listStoredMessages(db, conversationId).find(
    (row) => row.message.kind === "assistant",
  );
  if (reply === undefined || reply.message.kind !== "assistant")
    throw new Error("no assistant reply");
  return reply.message.text;
}

function accountStatus(db: DatabaseSync, id: string): string {
  const row = db.prepare("SELECT status FROM accounts WHERE id = ?").get(id);
  if (row === undefined) throw new Error("no account");
  return text(row, "status");
}

function isUnknownList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function readJsonList(path: string): readonly unknown[] {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isUnknownList(parsed)) throw new Error("expected a list");
  return parsed;
}

function seedLargeAntigravityHistory(db: DatabaseSync, conversationId: string): void {
  insertMessage(db, {
    id: "old-fact",
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: `old fact ${"o".repeat(44_000)}`,
    data: { attachments: [] },
    createdAt: NOW,
    unread: false,
  });
  for (let index = 0; index < 3; index += 1) {
    insertMessage(db, {
      id: `old-tool-${String(index)}`,
      conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: null,
      text: "ran",
      data: {
        tool: "shell",
        status: "done",
        summary: "ran",
        narration: null,
        callId: `old-call-${String(index)}`,
        arguments: `{"command":"echo ${"a".repeat(16_000)}"}`,
        batch: `old-batch-${String(index)}`,
        result: "ok",
      },
      createdAt: NOW,
      unread: false,
    });
  }
  insertMessage(db, {
    id: "recent-note",
    conversationId,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: "recent note",
    data: { attachments: [] },
    createdAt: NOW,
    unread: false,
  });
  insertMessage(db, {
    id: "recent-tool",
    conversationId,
    kind: "step",
    authorBotId: "bot-1",
    turnId: null,
    text: "ran",
    data: {
      tool: "read",
      status: "done",
      summary: "ran",
      narration: null,
      callId: "recent-call",
      arguments: "{}",
      batch: "recent-batch",
      result: "small result",
    },
    createdAt: NOW,
    unread: false,
  });
}

function antigravityPromptFor(fakeDir: string, lastText: string): string[] | undefined {
  const path = join(fakeDir, "prompts.jsonl");
  if (!exists(path)) return undefined;
  for (const line of readFileSync(path, "utf8").split("\n").reverse()) {
    if (line.length === 0) continue;
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null || !("prompt" in parsed)) continue;
    const prompt = parsed.prompt;
    if (!Array.isArray(prompt)) continue;
    const texts = prompt.map(blockTextOf);
    if (texts.at(-1) === lastText) return texts;
  }
  return undefined;
}

function blockTextOf(block: unknown): string {
  if (typeof block !== "object" || block === null || !("text" in block)) return "";
  return typeof block.text === "string" ? block.text : "";
}

function isImageBlock(block: unknown): boolean {
  return typeof block === "object" && block !== null && "type" in block && block.type === "image";
}

function contentOf(value: unknown): unknown[] {
  if (typeof value !== "object" || value === null || !("content" in value) || !Array.isArray(value.content)) {
    throw new Error("missing content");
  }
  return value.content;
}

function exists(path: string): boolean {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
}

function pidOf(fakeDir: string): number {
  return Number(readFileSync(join(fakeDir, "pid"), "utf8"));
}

function sessionPid(fakeDir: string): number {
  if (!exists(join(fakeDir, "sessions.log"))) return 0;
  const opened = readFileSync(join(fakeDir, "sessions.log"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("open "));
  return Number(opened.at(-1)?.split(" ")[2]);
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  throw new Error("timed out");
}

async function settle(
  db: DatabaseSync,
  turnId: string,
  ms = 8_000,
): Promise<string> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const state = turnState(db, turnId);
    if (state !== "running" && state !== "queued") return state;
    await new Promise((resolve) => {
      setTimeout(resolve, 15);
    });
  }
  return turnState(db, turnId);
}

function turnState(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) return "missing";
  return text(row, "status");
}
