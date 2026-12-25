import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { openDatabase } from "../db/database.js";
import { dataPaths } from "../daemon/paths.js";
import { applyRunFact } from "./apply.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { transcriptPath } from "./transcript-paths.js";
import { reportWorkerUsage } from "./worker-usage.js";
import { readWorker } from "./workers.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

function line(entry: unknown): string {
  return `${JSON.stringify(entry)}\n`;
}

function assistant(id: string, model: string, usage: Record<string, number>): string {
  return line({
    type: "assistant",
    message: {
      id,
      role: "assistant",
      model,
      content: [{ type: "text", text: "Done." }],
      stop_reason: "end_turn",
      usage,
    },
  });
}

function costState(totalCostUSD: number, modelUsage: Record<string, Record<string, number>>): string {
  return line({ type: "cost-state", sessionId: "synthetic-session", totalCostUSD, modelUsage });
}

function transcript(world: TmuxWorld): number {
  const row = world.services.db
    .prepare("SELECT count(*) AS n FROM messages WHERE kind IN ('user', 'assistant')")
    .get();
  return row === undefined ? 0 : Number(row["n"]);
}

async function launchClaudeWorker(
  world: TmuxWorld,
  id: string,
): Promise<{ readonly launched: Worker; readonly tmux: string; readonly prompt: string; readonly project: string }> {
  await callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Count it",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "claude",
    status: "queued",
  });
  const launched = await launchWorker(world.services, id, { device: world.primary, folder: world.work });
  const tmux = launched.tmux;
  if (tmux === null) throw new Error("no tmux target");
  const runId = tmux.slice(tmux.lastIndexOf(":") + 1);
  const prompt = readFileSync(join(world.dataDir, "runs", runId, "prompt.txt"), "utf8");
  const project = join(world.home, ".claude", "projects", "synthetic");
  mkdirSync(project, { recursive: true });
  return { launched, tmux, prompt, project };
}

function storedTranscriptPath(world: TmuxWorld, id: string): string | null {
  const row = world.services.db.prepare("SELECT transcript_path FROM workers WHERE id = ?").get(id);
  return row === undefined || typeof row["transcript_path"] !== "string" ? null : row["transcript_path"];
}

async function followedPath(world: TmuxWorld, id: string): Promise<string> {
  const path = await until(() => storedTranscriptPath(world, id), (value) => value !== null, "the followed transcript path");
  if (path === null) throw new Error("no transcript path");
  return path;
}

function settle(world: TmuxWorld, id: string, tmux: string): void {
  applyRunFact(world.services, id, { run: "succeeded", turnEnded: false }, false, tmux);
}

function reopen(world: TmuxWorld, id: string, tmux: string): void {
  applyRunFact(world.services, id, { run: "running", turnEnded: false }, true, tmux);
}

function usageRows(world: TmuxWorld): unknown[] {
  return world.services.db
    .prepare(
      "SELECT kind, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd FROM model_usage ORDER BY id",
    )
    .all();
}

function row(conversation: string, model: string, input: number, cacheRead: number, cacheWrite: number, output: number, costUsd: number | null): Record<string, unknown> {
  return {
    kind: "worker",
    bot_id: "bot-1",
    conversation_id: conversation,
    account_id: "claude",
    model,
    wire: "agent",
    input,
    cache_read: cacheRead,
    cache_write: cacheWrite,
    output,
    cost_usd: costUsd,
  };
}

describe("Worker usage when a Worker ends", () => {
  it("writes one model_usage row from a Claude Code transcript's usage fields", async () => {
    const world = await bootTmuxWorld();
    const { launched, tmux, prompt, project } = await launchClaudeWorker(world, "wrk-usage");
    writeFileSync(
      join(project, "session.jsonl"),
      line({ type: "user", message: { role: "user", content: prompt } }) +
        assistant("msg-usage-1", "claude-sonnet-5-5", {
          input_tokens: 10,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 20,
          output_tokens: 3,
        }),
    );
    await until(() => transcript(world), (count) => count === 2, "the transcript rows");
    settle(world, "wrk-usage", tmux);
    applyRunFact(world.services, "wrk-usage", { run: "succeeded", turnEnded: false }, false, tmux);
    const rows = world.services.db
      .prepare("SELECT kind, bot_id, conversation_id, turn_id, account_id, model, wire, input, cache_read, cache_write, output FROM model_usage")
      .all();
    expect(rows).toEqual([
      {
        kind: "worker",
        bot_id: "bot-1",
        conversation_id: launched.conversation,
        turn_id: null,
        account_id: "claude",
        model: "claude-sonnet-5-5",
        wire: "agent",
        input: 35,
        cache_read: 20,
        cache_write: 5,
        output: 3,
      },
    ]);
  }, 30_000);

  it("records cost and the real model from the cost-state row and ignores synthetic messages", async () => {
    const world = await bootTmuxWorld();
    const { launched, tmux, prompt, project } = await launchClaudeWorker(world, "wrk-cost");
    writeFileSync(
      join(project, "session.jsonl"),
      line({ type: "user", message: { role: "user", content: prompt } }) +
        assistant("msg-real", "claude-opus-5-5", {
          input_tokens: 999,
          cache_creation_input_tokens: 888,
          cache_read_input_tokens: 777,
          output_tokens: 666,
        }) +
        assistant("msg-synthetic", "<synthetic>", {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 0,
        }) +
        costState(1.25, {
          "claude-opus-5-5": {
            inputTokens: 10,
            outputTokens: 3,
            thinkingTokens: 2,
            cacheReadInputTokens: 20,
            cacheCreationInputTokens: 5,
            costUSD: 1.25,
          },
        }),
    );
    await followedPath(world, "wrk-cost");
    settle(world, "wrk-cost", tmux);
    applyRunFact(world.services, "wrk-cost", { run: "succeeded", turnEnded: false }, false, tmux);
    expect(usageRows(world)).toEqual([row(launched.conversation, "claude-opus-5-5", 35, 20, 5, 3, 1.25)]);
  }, 30_000);

  it("writes one row per cost-state model and only the new delta after repeated settles", async () => {
    const world = await bootTmuxWorld();
    const { launched, tmux, prompt, project } = await launchClaudeWorker(world, "wrk-delta");
    const session = join(project, "session.jsonl");
    writeFileSync(
      session,
      line({ type: "user", message: { role: "user", content: prompt } }) +
        costState(1.25, {
          "claude-opus-5-5": {
            inputTokens: 10,
            outputTokens: 3,
            thinkingTokens: 2,
            cacheReadInputTokens: 20,
            cacheCreationInputTokens: 5,
            costUSD: 1,
          },
          "claude-haiku-5-5": {
            inputTokens: 100,
            outputTokens: 4,
            thinkingTokens: 0,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.25,
          },
        }),
    );
    await followedPath(world, "wrk-delta");
    settle(world, "wrk-delta", tmux);
    expect(usageRows(world)).toEqual([
      row(launched.conversation, "claude-opus-5-5", 35, 20, 5, 3, 1),
      row(launched.conversation, "claude-haiku-5-5", 100, 0, 0, 4, 0.25),
    ]);

    appendFileSync(
      session,
      costState(1.75, {
        "claude-opus-5-5": {
          inputTokens: 15,
          outputTokens: 5,
          thinkingTokens: 3,
          cacheReadInputTokens: 30,
          cacheCreationInputTokens: 5,
          costUSD: 1.5,
        },
        "claude-haiku-5-5": {
          inputTokens: 100,
          outputTokens: 4,
          thinkingTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD: 0.25,
        },
      }),
    );
    reopen(world, "wrk-delta", tmux);
    settle(world, "wrk-delta", tmux);
    expect(usageRows(world)).toEqual([
      row(launched.conversation, "claude-opus-5-5", 35, 20, 5, 3, 1),
      row(launched.conversation, "claude-haiku-5-5", 100, 0, 0, 4, 0.25),
      row(launched.conversation, "claude-opus-5-5", 15, 10, 0, 2, 0.5),
    ]);

    reopen(world, "wrk-delta", tmux);
    settle(world, "wrk-delta", tmux);
    expect(usageRows(world)).toHaveLength(3);
  }, 30_000);

  it("falls back to assistant sums with null cost and ignores a trailing synthetic model", async () => {
    const world = await bootTmuxWorld();
    const { launched, tmux, prompt, project } = await launchClaudeWorker(world, "wrk-fallback");
    writeFileSync(
      join(project, "session.jsonl"),
      line({ type: "user", message: { role: "user", content: prompt } }) +
        assistant("msg-1", "claude-sonnet-5-5", {
          input_tokens: 10,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 20,
          output_tokens: 3,
        }) +
        assistant("msg-2", "<synthetic>", {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 0,
        }),
    );
    await followedPath(world, "wrk-fallback");
    settle(world, "wrk-fallback", tmux);
    expect(usageRows(world)).toEqual([row(launched.conversation, "claude-sonnet-5-5", 35, 20, 5, 3, null)]);
  }, 30_000);

  it("reports usage after a restart through the saved transcript path", async () => {
    const world = await bootTmuxWorld();
    const { launched, prompt, project } = await launchClaudeWorker(world, "wrk-restart");
    const session = join(project, "session.jsonl");
    writeFileSync(
      session,
      line({ type: "user", message: { role: "user", content: prompt } }) +
        assistant("msg-restart", "claude-opus-5-5", {
          input_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 1,
        }) +
        costState(0.75, {
          "claude-opus-5-5": {
            inputTokens: 10,
            outputTokens: 3,
            thinkingTokens: 0,
            cacheReadInputTokens: 20,
            cacheCreationInputTokens: 5,
            costUSD: 0.75,
          },
        }),
    );
    const path = await followedPath(world, "wrk-restart");
    expect(path).toBe(session);
    const freshDb = openDatabase(dataPaths(world.dataDir).databasePath);
    try {
      expect(transcriptPath(freshDb, "wrk-restart")).toBe(session);
      const worker = readWorker(freshDb, "wrk-restart");
      if (worker === null) throw new Error("missing worker");
      reportWorkerUsage({ ...world.services, db: freshDb }, worker);
      const rows = freshDb
        .prepare(
          "SELECT kind, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd FROM model_usage ORDER BY id",
        )
        .all();
      expect(rows).toEqual([row(launched.conversation, "claude-opus-5-5", 35, 20, 5, 3, 0.75)]);
    } finally {
      freshDb.close();
    }
  }, 30_000);

  it("uses the followed session and not subagent files or a newer session", async () => {
    const world = await bootTmuxWorld();
    const { launched, tmux, prompt, project } = await launchClaudeWorker(world, "wrk-multi");
    const followed = join(project, "followed.jsonl");
    writeFileSync(
      followed,
      line({ type: "user", message: { role: "user", content: prompt } }) +
        assistant("msg-main", "claude-opus-5-5", {
          input_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 1,
        }) +
        costState(2, {
          "claude-opus-5-5": {
            inputTokens: 300,
            outputTokens: 50,
            thinkingTokens: 0,
            cacheReadInputTokens: 200,
            cacheCreationInputTokens: 0,
            costUSD: 2,
          },
        }),
    );
    const subagents = join(project, "followed", "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(
      join(subagents, "agent-1.jsonl"),
      assistant("msg-sub", "claude-haiku-5-5", {
        input_tokens: 9000,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 900,
      }),
    );
    writeFileSync(
      join(project, "newer.jsonl"),
      line({ type: "user", message: { role: "user", content: "Another task" } }) +
        costState(99, {
          "claude-haiku-5-5": {
            inputTokens: 90000,
            outputTokens: 9000,
            thinkingTokens: 0,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 99,
          },
        }),
    );
    expect(await followedPath(world, "wrk-multi")).toBe(followed);
    settle(world, "wrk-multi", tmux);
    expect(usageRows(world)).toEqual([row(launched.conversation, "claude-opus-5-5", 500, 200, 0, 50, 2)]);
  }, 30_000);
});
