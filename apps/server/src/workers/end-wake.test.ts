import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { applyRunFact } from "./apply.js";
import { bootTmuxWorld, closeTmuxWorlds, type TmuxWorld } from "./tmux-world.test-util.js";
import { readWorker, settleWorker, stopWorker } from "./workers.js";

const IDLE_WATCH_MS = 600_000;
const FIRST_RUN = "maru-runs:20261206-1200-first-run";
const SECOND_RUN = "maru-runs:20261206-1210-second-run";

afterEach(async () => {
  await closeTmuxWorlds();
});

describe("a Worker end reaches only the owner bot", () => {
  it("ends a stop that races a natural end as cancelled and wakes no one", async () => {
    const world = await bootTmuxWorld(["claude"], IDLE_WATCH_MS);
    await running(world, "wrk-race", FIRST_RUN);
    stopWorker(world.services, { kind: "local" }, { id: "wrk-race", key: "k-race-stop" });
    expect(read(world, "wrk-race")).toMatchObject({ status: "running", stopRequested: true });
    const ended = settleWorker(world.services, "wrk-race", { status: "done", run: FIRST_RUN });
    expect(ended).toMatchObject({ status: "cancelled", seen: true });
    applyRunFact(world.services, "wrk-race", { run: "failed", turnEnded: false }, false, FIRST_RUN);
    expect(read(world, "wrk-race")).toMatchObject({ status: "cancelled", seen: true });
    expect(wakes(world)).toEqual([]);
    expect(noticeEvents(world)).toBe(0);

    await running(world, "wrk-turn", FIRST_RUN);
    stopWorker(world.services, { kind: "local" }, { id: "wrk-turn", key: "k-turn-stop" });
    applyRunFact(world.services, "wrk-turn", { run: "running", turnEnded: true }, false, FIRST_RUN);
    expect(read(world, "wrk-turn")).toMatchObject({ status: "cancelled", seen: true });
    await callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-turn", key: "k-turn-fin", status: "done" });
    expect(read(world, "wrk-turn").status).toBe("cancelled");
    expect(wakes(world)).toEqual([]);
    expect(noticeEvents(world)).toBe(0);
  }, 60_000);

  it("ignores the end of a run that a rerun replaced", async () => {
    const world = await bootTmuxWorld(["claude"], IDLE_WATCH_MS);
    await running(world, "wrk-rerun", FIRST_RUN);
    const rerun = settleWorker(world.services, "wrk-rerun", { tmux: SECOND_RUN, stopRequested: false });
    applyRunFact(world.services, "wrk-rerun", { run: "failed", turnEnded: false, progress: "first-run prompt" }, false, FIRST_RUN);
    settleWorker(world.services, "wrk-rerun", { status: "failed", progress: "first-run prompt", run: FIRST_RUN });
    const after = read(world, "wrk-rerun");
    expect(after).toMatchObject({ status: "running", tmux: SECOND_RUN, progress: null });
    expect(after.updatedAt).toBe(rerun.updatedAt);
    expect(wakes(world)).toEqual([]);
    expect(noticeEvents(world)).toBe(0);

    applyRunFact(world.services, "wrk-rerun", { run: "succeeded", turnEnded: false }, false, SECOND_RUN);
    expect(read(world, "wrk-rerun").status).toBe("done");
    expect(wakes(world)).toEqual(["Worker wrk-rerun done. Hello"]);
  }, 60_000);

  it("wakes the owner bot once for an end and never again for the same end", async () => {
    const world = await bootTmuxWorld(["claude"], IDLE_WATCH_MS);
    await running(world, "wrk-end", FIRST_RUN);
    applyRunFact(world.services, "wrk-end", { run: "running", turnEnded: true }, false, FIRST_RUN);
    expect(read(world, "wrk-end")).toMatchObject({ status: "done", seen: false });
    expect(wakes(world)).toEqual(["Worker wrk-end done. Hello"]);
    expect(noticeEvents(world)).toBe(0);

    applyRunFact(world.services, "wrk-end", { run: "running", turnEnded: true }, false, FIRST_RUN);
    await callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-end", key: "k-end-fin", status: "done" });
    expect(wakes(world)).toHaveLength(1);

    settleWorker(world.services, "wrk-end", { status: "running", run: FIRST_RUN });
    applyRunFact(world.services, "wrk-end", { run: "running", turnEnded: true }, false, FIRST_RUN);
    expect(read(world, "wrk-end").status).toBe("done");
    expect(wakes(world)).toHaveLength(1);

    applyRunFact(world.services, "wrk-end", { run: "running", turnEnded: false }, true, FIRST_RUN);
    expect(read(world, "wrk-end").status).toBe("running");
    applyRunFact(world.services, "wrk-end", { run: "running", turnEnded: true }, false, FIRST_RUN);
    expect(wakes(world)).toEqual(["Worker wrk-end done. Hello", "Worker wrk-end done. Hello"]);
    expect(noticeEvents(world)).toBe(0);
  }, 60_000);

  it("sends no notice for a Worker that needs input", async () => {
    const world = await bootTmuxWorld(["claude"], IDLE_WATCH_MS);
    await running(world, "wrk-ask", FIRST_RUN);
    settleWorker(world.services, "wrk-ask", { status: "needs-input", progress: "Trust this folder?" });
    expect(noticeEvents(world)).toBe(0);
    expect(wakes(world)).toEqual([]);
  }, 60_000);
});

async function running(world: TmuxWorld, id: string, tmux: string): Promise<Worker> {
  await callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Hello",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "recorded-only",
    status: "queued",
  });
  return settleWorker(world.services, id, { status: "running", tmux, device: world.primary, folder: world.work });
}

function read(world: TmuxWorld, id: string): Worker {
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
