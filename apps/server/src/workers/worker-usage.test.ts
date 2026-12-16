import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { applyRunFact } from "./apply.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

function line(entry: unknown): string {
  return `${JSON.stringify(entry)}\n`;
}

function transcript(world: TmuxWorld): number {
  const row = world.services.db
    .prepare("SELECT count(*) AS n FROM messages WHERE kind IN ('user', 'assistant')")
    .get();
  return row === undefined ? 0 : Number(row["n"]);
}

describe("Worker usage when a Worker ends", () => {
  it("writes one model_usage row from a Claude Code transcript's usage fields", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-usage",
      title: "Count it",
      kind: "local-agent",
      prompt: "Say hello",
      bot: "bot-1",
      engine: "claude",
      status: "queued",
    });
    const launched = await launchWorker(world.services, "wrk-usage", { device: world.primary, folder: world.work });
    if (launched.tmux === null) throw new Error("no tmux target");
    const runId = launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1);
    const prompt = readFileSync(join(world.dataDir, "runs", runId, "prompt.txt"), "utf8");
    const project = join(world.home, ".claude", "projects", "synthetic");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, "session.jsonl"),
      line({ type: "user", message: { role: "user", content: prompt } }) +
        line({
          type: "assistant",
          message: {
            id: "msg-usage-1",
            role: "assistant",
            model: "claude-sonnet-5-5",
            content: [{ type: "text", text: "Done." }],
            stop_reason: "end_turn",
            usage: {
              input_tokens: 10,
              cache_creation_input_tokens: 5,
              cache_read_input_tokens: 20,
              output_tokens: 3,
            },
          },
        }),
    );
    await until(() => transcript(world), (count) => count === 2, "the transcript rows");
    applyRunFact(world.services, "wrk-usage", { run: "succeeded", turnEnded: false }, false, launched.tmux);
    applyRunFact(world.services, "wrk-usage", { run: "succeeded", turnEnded: false }, false, launched.tmux);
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
});
