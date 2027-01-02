import { existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { launchWorker } from "./launch.js";
import { streamWorkerDraft } from "./stream.js";
import { STALL_MS } from "./stall.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { readWorker } from "./workers.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

function fakeClaude(world: TmuxWorld, source: string): void {
  const bin = (world.runEnv.PATH ?? "").split(delimiter)[0] ?? "";
  writeFileSync(join(bin, "claude"), `#!${process.execPath}\n${source}`, { mode: 0o755 });
}

const PRELUDE = `import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
const prompt = process.argv.at(-1) ?? "";
if (!prompt.includes("Classify run folder")) process.exit(0);
const dir = /^Classify run folder: (.+)$/m.exec(prompt)?.[1] ?? "";
const project = join(process.env.HOME ?? "", ".claude", "projects", "synthetic");
mkdirSync(project, { recursive: true });
const session = join(project, "session.jsonl");
const write = (entry) => appendFileSync(session, JSON.stringify(entry) + "\\n");
if (!existsSync(session)) write({ type: "user", message: { role: "user", content: prompt } });
`;

function startedWorker(world: TmuxWorld): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id: "wrk-1",
    title: "Hello",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "claude",
    status: "queued",
  }).then(async () => {
    const launched = await launchWorker(world.services, "wrk-1", { device: world.primary, folder: world.work });
    if (launched.tmux === null) throw new Error("no tmux target");
    return launched;
  });
}

function workerOf(world: TmuxWorld, id: string): Worker {
  const worker = readWorker(world.services.db, id);
  if (worker === null) throw new Error(`no worker ${id}`);
  return worker;
}

function wakes(world: TmuxWorld): string[] {
  return world.services.db
    .prepare("SELECT prompt FROM turns WHERE trigger = 'worker' ORDER BY rowid")
    .all()
    .map((row) => String(row["prompt"]));
}

function noticeEvents(world: TmuxWorld): number {
  return Number(world.services.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'worker-notice'").get()?.["n"]);
}

describe("a Claude Code Worker end signal", () => {
  it("ends a finished turn from the transcript and idle screen without result files, once", async () => {
    const world = await bootTmuxWorld(["claude"], 60);
    fakeClaude(
      world,
      `${PRELUDE}
const box = "\\n──────────\\n❯ \\n──────────\\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt";
process.stdout.write("\\u001b[2J\\u001b[H✻ Wrangling… (3s · ↓ 120 tokens)" + box);
setTimeout(() => {
  write({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "All done." }], stop_reason: "end_turn" } });
  write({ type: "system", subtype: "turn_duration", durationMs: 42 });
  process.stdout.write("\\u001b[2J\\u001b[H● All done.\\n\\n✻ Brewed for 3s" + box);
}, 1000);
setInterval(() => write({ type: "system", subtype: "api_metrics" }), 10);
process.stdin.resume();
`,
    );
    const launched = await startedWorker(world);
    if (launched.tmux === null) throw new Error("no tmux target");
    const runDir = join(world.dataDir, "runs", launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1));
    const session = join(world.home, ".claude", "projects", "synthetic", "session.jsonl");
    await until(() => existsSync(session), (found) => found, "the worker transcript");
    streamWorkerDraft(world.services, "wrk-1", "Half", "Half written");
    const done = await until(() => workerOf(world, "wrk-1"), (worker) => worker.status === "done", "the transcript turn end");
    expect(done).toMatchObject({ status: "done", seen: false });
    expect(existsSync(join(runDir, "result.md"))).toBe(false);
    expect(existsSync(join(runDir, ".done"))).toBe(false);
    expect(wakes(world)).toEqual(["Worker wrk-1 done. Hello"]);
    expect(noticeEvents(world)).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(workerOf(world, "wrk-1").status).toBe("done");
    expect(wakes(world)).toEqual(["Worker wrk-1 done. Hello"]);
    expect(noticeEvents(world)).toBe(0);
    const streamTurns = world.services.db
      .prepare("SELECT trigger, status FROM turns WHERE trigger = 'worker-stream' ORDER BY rowid")
      .all();
    expect(streamTurns).toEqual([{ trigger: "worker-stream", status: "done" }]);
  }, 30_000);

  it("marks a silent worker stale even while metadata-only transcript lines keep arriving", async () => {
    const base = Date.UTC(2027, 0, 1, 0, 0, 0);
    const started = Date.now();
    let offset = 0;
    const world = await bootTmuxWorld(["claude"], 40, () => new Date(base + (Date.now() - started) + offset));
    fakeClaude(
      world,
      `${PRELUDE}
const box = "\\n──────────\\n❯ \\n──────────\\n  ⏵⏵ auto mode on · esc to interrupt";
process.stdout.write("\\u001b[2J\\u001b[H● Waiting.\\n\\n❯ " + box);
setInterval(() => write({ type: "system", subtype: "api_metrics" }), 10);
process.stdin.resume();
`,
    );
    await startedWorker(world);
    const session = join(world.home, ".claude", "projects", "synthetic", "session.jsonl");
    await until(() => existsSync(session), (found) => found, "the worker transcript");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(workerOf(world, "wrk-1").status).toBe("running");
    const stale = await until(
      () => {
        offset += STALL_MS + 5_000;
        return workerOf(world, "wrk-1");
      },
      (worker) => worker.status === "stale",
      "the silent worker to turn stale",
    );
    expect(stale).toMatchObject({ status: "stale" });
    expect(wakes(world)).toEqual(["Worker wrk-1 has made no progress for a while and may be stuck. Hello"]);
  }, 30_000);
});
