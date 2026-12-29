import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { followClaude, followCodex } from "../engines/index.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, restartDaemon, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { findTranscript, ownsTranscript, readAppended, recentTranscripts, storeTranscriptRows, transcriptMarker, wholeLines } from "./transcript.js";

const FAKE_TOKEN = `ghp_${"z9Y8".repeat(6)}`;
const boxes: string[] = [];

afterEach(async () => {
  await closeTmuxWorlds();
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

function box(): string {
  const dir = mkdtempSync(join(tmpdir(), "transcript-box-"));
  boxes.push(dir);
  return dir;
}

function line(entry: unknown): string {
  return `${JSON.stringify(entry)}\n`;
}

function claudeUser(content: unknown): string {
  return line({ type: "user", message: { role: "user", content } });
}

function claudeAssistant(content: unknown, stop: string): string {
  return line({ type: "assistant", message: { role: "assistant", content, stop_reason: stop } });
}

function codexUser(text: string): string {
  return line({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
}

describe("wholeLines", () => {
  it("keeps only the complete lines", () => {
    expect(wholeLines(Buffer.from("one\ntw"), false).toString()).toBe("one\n");
    expect(wholeLines(Buffer.from("partial"), false).toString()).toBe("");
    expect(wholeLines(Buffer.from("partial"), true).toString()).toBe("partial");
  });
});

describe("readAppended", () => {
  it("reads the complete lines after an offset and nothing when none arrived", async () => {
    const path = join(box(), "a.jsonl");
    writeFileSync(path, "one\ntwo\nthr");
    expect(await readAppended(path, 0)).toEqual({ text: "one\ntwo\n", offset: 8 });
    expect(await readAppended(path, 8)).toBeNull();
    appendFileSync(path, "ee\n");
    expect(await readAppended(path, 8)).toEqual({ text: "three\n", offset: 14 });
    expect(await readAppended(path, 14)).toBeNull();
    expect(await readAppended(join(box(), "missing.jsonl"), 0)).toBeNull();
  });

  it("never cuts a character that spans a read", async () => {
    const path = join(box(), "b.jsonl");
    writeFileSync(path, "가나\n다");
    expect(await readAppended(path, 0)).toEqual({ text: "가나\n", offset: 7 });
  });
});

describe("findTranscript", () => {
  it("picks the session whose first user message names the run", async () => {
    const root = box();
    const marker = transcriptMarker("20260101-0000-say-hello");
    mkdirSync(join(root, "one"));
    mkdirSync(join(root, "two", "nested"), { recursive: true });
    writeFileSync(join(root, "one", "other.jsonl"), claudeUser("Another task") + claudeAssistant([{ type: "text", text: `I saw ${marker}` }], "end_turn"));
    writeFileSync(join(root, "one", "old.jsonl"), claudeUser(`old ${marker}`));
    utimesSync(join(root, "one", "old.jsonl"), 1, 1);
    writeFileSync(join(root, "two", "mine.jsonl"), claudeUser(`Say hello\nwrite to /runs${marker}`));
    writeFileSync(join(root, "two", "nested", "deep.jsonl"), claudeUser(`deep ${marker}`));
    writeFileSync(join(root, "two", "notes.txt"), marker);
    const run = { id: "20260101-0000-say-hello", startedAt: 1_000_000 };
    expect(await findTranscript({ root, depth: 1 }, followClaude, run)).toBe(join(root, "two", "mine.jsonl"));
    expect(await findTranscript({ root, depth: 1 }, followClaude, { ...run, id: "20260101-0000-other" })).toBeNull();
    expect(await findTranscript({ root: join(root, "missing"), depth: 1 }, followClaude, run)).toBeNull();
    expect(await recentTranscripts(root, 2, 0)).toEqual([join(root, "two", "nested", "deep.jsonl")]);
  });

  it("matches a Claude Code first user message wrapped by a slash command", () => {
    const marker = transcriptMarker("20260101-0000-say-hello");
    const wrapped = claudeUser(
      `<command-message>pstack:poteto-mode</command-message>\n<command-name>/pstack:poteto-mode</command-name>\n<command-args>Say hello\nwrite to /runs${marker}</command-args>`,
    );
    const meta = line({ type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "skill text" }] } });
    expect(ownsTranscript(followClaude, wrapped + meta, marker)).toBe(true);
  });

  it("finds a codex rollout under its dated folders", async () => {
    const root = box();
    const day = join(root, "2026", "01", "01");
    mkdirSync(day, { recursive: true });
    const marker = transcriptMarker("20260101-0000-say-hello");
    const path = join(day, "rollout-synthetic.jsonl");
    writeFileSync(path, codexUser("<environment_context>\n</environment_context>") + codexUser(`Say hello ${marker}`));
    expect(ownsTranscript(followCodex, readFileSync(path, "utf8"), marker)).toBe(true);
    expect(await findTranscript({ root, depth: 3 }, followCodex, { id: "20260101-0000-say-hello", startedAt: 0 })).toBe(path);
  });
});

describe("the Worker transcript", () => {
  it("stores redacted rows in a worker conversation and does not repeat them after a restart", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-1",
      title: "Hello",
      kind: "local-agent",
      prompt: "Say hello",
      bot: "bot-1",
      engine: "claude",
      status: "queued",
    });
    const launched = await launchWorker(world.services, "wrk-1", { device: world.primary, folder: world.work });
    if (launched.tmux === null) throw new Error("no tmux target");
    const runDir = join(world.dataDir, "runs", launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1));
    const prompt = readFileSync(join(runDir, "prompt.txt"), "utf8");
    const project = join(world.home, ".claude", "projects", "synthetic");
    mkdirSync(project, { recursive: true });
    const session = join(project, "session.jsonl");
    writeFileSync(join(project, "other.jsonl"), claudeUser("An unrelated session") + claudeAssistant([{ type: "text", text: "unrelated answer" }], "end_turn"));
    writeFileSync(
      session,
      claudeUser(prompt) +
        claudeAssistant([{ type: "text", text: `The key is\n${FAKE_TOKEN}\nkeep it safe` }], "tool_use") +
        claudeAssistant([{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: `echo ${FAKE_TOKEN}` } }], "tool_use"),
    );

    const first = await until(() => transcript(world), (messages) => messages.length === 3, "the first transcript rows");
    expect(first.map((message) => message.kind)).toEqual(["user", "assistant", "step"]);
    expect(first[0]).toMatchObject({ kind: "user", text: prompt });
    expect(first[1]).toMatchObject({ kind: "assistant", text: "The key is\n[redacted]\nkeep it safe" });
    expect(first[2]).toMatchObject({
      kind: "step",
      tool: "Bash",
      status: "running",
      summary: "[redacted]",
      stepKind: "shell",
      arguments: "[redacted]",
    });
    expect(JSON.stringify(first)).not.toContain(FAKE_TOKEN);
    expect(stored(world)).not.toContain(FAKE_TOKEN);
    const worker = await read(world);
    expect(worker.status).toBe("running");
    expect(worker.transcript).not.toBeNull();
    expect(worker.conversation).not.toBe(worker.transcript);

    appendFileSync(session, claudeUser([{ type: "tool_result", tool_use_id: "tool-1", content: "ok" }]));
    const settled = await until(() => transcript(world), (messages) => messages[2]?.kind === "step" && messages[2].status === "done", "the step to settle");
    expect(settled[2]).toMatchObject({ kind: "step", tool: "Bash", status: "done", stepKind: "shell", result: "ok" });

    await restartDaemon(world);
    appendFileSync(session, claudeAssistant([{ type: "text", text: "All done." }], "end_turn"));
    const last = await until(() => transcript(world), (messages) => messages.length >= 4, "the row after the restart");
    expect(last.map((message) => message.kind)).toEqual(["user", "assistant", "step", "assistant"]);
    expect(last[3]).toMatchObject({ kind: "assistant", text: "All done." });
    expect((await read(world)).transcript).toBe(worker.transcript);
    expect((await read(world)).status).toBe("running");
  });

  it("writes transcript arguments, output, purpose, and kind into step data", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-1",
      title: "Read notes",
      kind: "local-agent",
      prompt: "Read the notes",
      bot: "bot-1",
      engine: "claude",
      status: "running",
    });
    storeTranscriptRows(
      world.services,
      "wrk-1",
      "run-meta",
      [],
      [
        {
          type: "insert",
          index: 0,
          row: {
            kind: "step",
            callId: "call-1",
            tool: "Read",
            summary: '{"file_path":"notes.md"}',
            status: "done",
            arguments: '{"file_path":"notes.md","description":"Read the notes"}',
            result: "The notes are here.",
            purpose: "Read the notes",
            stepKind: "read",
          },
        },
      ],
      false,
    );
    const messages = await transcript(world);
    expect(messages).toMatchObject([
      {
        kind: "step",
        tool: "Read",
        summary: '{"file_path":"notes.md"}',
        status: "done",
        stepKind: "read",
        purpose: "Read the notes",
        arguments: '{"file_path":"notes.md","description":"Read the notes"}',
        result: "The notes are here.",
      },
    ]);
  });
});

async function read(world: TmuxWorld): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === "wrk-1");
  if (worker === undefined) throw new Error("no worker");
  return worker;
}

async function transcript(world: TmuxWorld): Promise<readonly Message[]> {
  const worker = await read(world);
  if (worker.transcript === null) return [];
  return (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript })).messages;
}

function stored(world: TmuxWorld): string {
  return JSON.stringify(world.services.db.prepare("SELECT text, data FROM messages").all());
}
