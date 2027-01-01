import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { followWorkerTranscript, transcriptActivity, transcriptOffset } from "./transcript.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

function line(entry: unknown): string {
  return `${JSON.stringify(entry)}\n`;
}

function claudeUser(content: unknown): string {
  return line({ type: "user", message: { role: "user", content } });
}

function claudeAssistant(text: string): string {
  return line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" } });
}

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

describe("a watched session file", () => {
  it("shows a new line within 500 ms of it being written", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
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
    const runId = launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1);
    const prompt = readFileSync(join(world.dataDir, "runs", runId, "prompt.txt"), "utf8");
    const project = join(world.home, ".claude", "projects", "synthetic");
    mkdirSync(project, { recursive: true });
    const session = join(project, "session.jsonl");
    writeFileSync(session, claudeUser(prompt));
    await followWorkerTranscript(world.services, launched, () => Promise.resolve({ id: runId, startedAt: 0 }));

    const started = Date.now();
    appendFileSync(session, claudeAssistant("Live line."));
    const rows = await until(
      () => transcript(world),
      (messages) => messages.some((message) => message.kind === "assistant" && message.text === "Live line."),
      "the watched assistant row",
      500,
    );
    expect(Date.now() - started).toBeLessThan(500);
    expect(rows.filter((message) => message.kind === "assistant")).toHaveLength(1);
  });

  it("treats metadata-only transcript growth as no new activity", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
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
    const runId = launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1);
    const prompt = readFileSync(join(world.dataDir, "runs", runId, "prompt.txt"), "utf8");
    const project = join(world.home, ".claude", "projects", "synthetic");
    mkdirSync(project, { recursive: true });
    const session = join(project, "session.jsonl");
    writeFileSync(session, claudeUser(prompt) + claudeAssistant("Done."));
    await followWorkerTranscript(world.services, launched, () => Promise.resolve({ id: runId, startedAt: 0 }));
    const before = transcriptActivity(world.services.db, "wrk-1");
    const offset = transcriptOffset(world.services.db, "wrk-1");
    appendFileSync(
      session,
      `${line({ type: "system", subtype: "turn_duration", durationMs: 10 })}
${line({ type: "progress", data: {} })}`,
    );
    await until(
      () => transcriptOffset(world.services.db, "wrk-1"),
      (value) => value > offset,
      "the metadata-only lines to be read",
    );
    expect(transcriptActivity(world.services.db, "wrk-1")).toBe(before);
    appendFileSync(
      session,
      `${line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "/tmp/a" } }], stop_reason: "tool_use" } })}
${line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1", content: "ok" }] } })}`,
    );
    await until(
      () => transcriptActivity(world.services.db, "wrk-1"),
      (value) => value !== before,
      "the new work to count as activity",
    );
  });
});
