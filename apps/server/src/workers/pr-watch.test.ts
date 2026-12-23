import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { insertMessage } from "../conversations/messages.js";
import { bootCopilotWorld, closeCopilotWorlds, until, type CopilotWorld } from "./copilot-world.test-util.js";
import { settleWorker } from "./workers.js";
import { prsIn, wakeFor, watchWorkerPrs, PR_POLL_MS, type PrState } from "./pr-watch.js";

afterEach(async () => {
  await closeCopilotWorlds();
});

const PR = "https://github.com/example/repo/pull/7";

async function read(world: CopilotWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

async function startOpening(world: CopilotWorld, id: string, opened: string): Promise<Worker> {
  await callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Opens a PR",
    kind: "local-agent",
    prompt: `SLOW OPENED=${opened}`,
    bot: "bot-1",
    engine: "copilot",
    folder: world.work,
  });
  const worker = await read(world, id);
  const said = (): string[] =>
    world.services.db
      .prepare("SELECT partial_text FROM turns WHERE conversation_id = ? AND partial_text IS NOT NULL")
      .all(worker.transcript ?? "")
      .map((row) => String(row["partial_text"]));
  await until(() => Promise.resolve(said()), (parts) => parts.some((part) => part.includes(opened)), "the PR in the open reply");
  return read(world, id);
}

function wakes(world: CopilotWorld, worker: Worker): string[] {
  return world.services.db
    .prepare("SELECT prompt FROM turns WHERE conversation_id = ? AND trigger = 'worker' ORDER BY rowid")
    .all(worker.conversation)
    .map((row) => String(row["prompt"]))
    .filter((line) => line.startsWith(`Worker ${worker.id} `));
}

function fakeGithub(worker: Worker) {
  const created = new Date(Date.parse(worker.startedAt) + 1000).toISOString();
  const github = { calls: 0, state: { state: "open", checks: "pending", title: "Fix the build", createdAt: created } as PrState };
  return { github, readPr: (): Promise<PrState> => {
    github.calls += 1;
    return Promise.resolve(github.state);
  } };
}

describe("PR watch for a Worker that keeps running", () => {
  it("finds a PR URL only in what the Worker said, never in its prompt", () => {
    expect(prsIn(`see ${PR} and ${PR}/files and https://github.com/example/repo/pull/9`)).toEqual([
      { repo: "example/repo", number: 7 },
      { repo: "example/repo", number: 9 },
    ]);
    expect(prsIn("no link here")).toEqual([]);
  });

  it("maps a PR to one wake per state", () => {
    const base = { title: "t", createdAt: "" } as const;
    expect(wakeFor({ ...base, state: "open", checks: "pending" })).toBeNull();
    expect(wakeFor({ ...base, state: "open", checks: "none" })).toBeNull();
    expect(wakeFor({ ...base, state: "open", checks: "passed" })).toBe("checks-passed");
    expect(wakeFor({ ...base, state: "open", checks: "failed" })).toBe("checks-failed");
    expect(wakeFor({ ...base, state: "merged", checks: "passed" })).toBe("merged");
    expect(wakeFor({ ...base, state: "closed", checks: "failed" })).toBe("closed");
  });

  it("wakes the owner on checks passed and on merge, once each, while the Worker stays running", async () => {
    const world = await bootCopilotWorld();
    const worker = await startOpening(world, "wrk-pr", PR);
    const { github, readPr } = fakeGithub(worker);
    let at = Date.now() + PR_POLL_MS + 1;
    const host = { ...world.services, now: () => new Date(at), readPr };
    const tick = async (): Promise<void> => {
      at += PR_POLL_MS + 1;
      await watchWorkerPrs(host);
    };

    await watchWorkerPrs(host);
    expect((await read(world, "wrk-pr")).links?.prUrl).toBe(PR);
    expect(wakes(world, worker)).toEqual([]);
    await tick();
    expect(wakes(world, worker)).toEqual([]);

    github.state = { ...github.state, checks: "passed" };
    await tick();
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual(["Worker wrk-pr PR #7 checks passed. Fix the build"]);
    expect((await read(world, "wrk-pr")).status).toBe("running");

    github.state = { ...github.state, state: "merged" };
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual(["Worker wrk-pr PR #7 checks passed. Fix the build", "Worker wrk-pr PR #7 merged. Fix the build"]);
    const calls = github.calls;
    await tick();
    expect(github.calls).toBe(calls);
  }, 30_000);

  it("wakes on failed checks and on a closed PR", async () => {
    const world = await bootCopilotWorld();
    const worker = await startOpening(world, "wrk-close", PR);
    const { github, readPr } = fakeGithub(worker);
    let at = Date.now() + PR_POLL_MS + 1;
    const host = { ...world.services, now: () => new Date(at), readPr };
    const tick = async (): Promise<void> => {
      at += PR_POLL_MS + 1;
      await watchWorkerPrs(host);
    };
    github.state = { ...github.state, checks: "failed" };
    await tick();
    github.state = { ...github.state, state: "closed" };
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual(["Worker wrk-close PR #7 checks failed. Fix the build", "Worker wrk-close PR #7 closed. Fix the build"]);
  }, 30_000);

  it("keeps checks wakes but skips a merged wake when the owner bot handled the PR since tracking began", async () => {
    const world = await bootCopilotWorld();
    const worker = await startOpening(world, "wrk-handled", PR);
    const { github, readPr } = fakeGithub(worker);
    let at = Date.now() + PR_POLL_MS + 1;
    const host = { ...world.services, now: () => new Date(at), readPr };
    const tick = async (): Promise<void> => {
      at += PR_POLL_MS + 1;
      await watchWorkerPrs(host);
    };
    await watchWorkerPrs(host);
    expect((await read(world, "wrk-handled")).links?.prUrl).toBe(PR);
    insertMessage(world.services.db, {
      id: "handled-step",
      conversationId: worker.conversation,
      kind: "step",
      authorBotId: worker.bot,
      turnId: null,
      text: "Merged PR #7",
      data: {
        tool: "shell",
        status: "done",
        summary: "Merged PR #7",
        narration: null,
        callId: "call-handled",
        arguments: "{\"command\":\"gh pr merge 7\"}",
        batch: "batch-handled",
        result: "merged #7",
      },
      createdAt: new Date(at + 1).toISOString(),
      unread: false,
    });
    github.state = { ...github.state, checks: "failed" };
    await tick();
    expect(wakes(world, worker)).toEqual(["Worker wrk-handled PR #7 checks failed. Fix the build"]);
    github.state = { ...github.state, checks: "passed" };
    await tick();
    expect(wakes(world, worker)).toEqual([
      "Worker wrk-handled PR #7 checks failed. Fix the build",
      "Worker wrk-handled PR #7 checks passed. Fix the build",
    ]);
    github.state = { ...github.state, state: "merged" };
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual([
      "Worker wrk-handled PR #7 checks failed. Fix the build",
      "Worker wrk-handled PR #7 checks passed. Fix the build",
    ]);
  }, 30_000);

  it("skips a closed wake when the owner bot handled the PR since tracking began", async () => {
    const world = await bootCopilotWorld();
    const worker = await startOpening(world, "wrk-closed", PR);
    const { github, readPr } = fakeGithub(worker);
    let at = Date.now() + PR_POLL_MS + 1;
    const host = { ...world.services, now: () => new Date(at), readPr };
    const tick = async (): Promise<void> => {
      at += PR_POLL_MS + 1;
      await watchWorkerPrs(host);
    };
    await watchWorkerPrs(host);
    insertMessage(world.services.db, {
      id: "new-closed",
      conversationId: worker.conversation,
      kind: "assistant",
      authorBotId: worker.bot,
      turnId: null,
      text: "Closed #7",
      data: { post: "reply", attachments: [] },
      createdAt: new Date(at + 1).toISOString(),
      unread: false,
    });
    github.state = { ...github.state, state: "closed" };
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual([]);
  }, 30_000);

  it("wakes on a closed PR when the only message for it came before tracking began", async () => {
    const world = await bootCopilotWorld();
    const worker = await startOpening(world, "wrk-old", PR);
    const { github, readPr } = fakeGithub(worker);
    let at = Date.now() + PR_POLL_MS + 1;
    const host = { ...world.services, now: () => new Date(at), readPr };
    const tick = async (): Promise<void> => {
      at += PR_POLL_MS + 1;
      await watchWorkerPrs(host);
    };
    insertMessage(world.services.db, {
      id: "old-closed",
      conversationId: worker.conversation,
      kind: "assistant",
      authorBotId: worker.bot,
      turnId: null,
      text: "Closed #7",
      data: { post: "reply", attachments: [] },
      createdAt: new Date(at - 1_000_000).toISOString(),
      unread: false,
    });
    await watchWorkerPrs(host);
    github.state = { ...github.state, state: "closed" };
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual(["Worker wrk-old PR #7 closed. Fix the build"]);
  }, 30_000);

  it("sends no extra wake when the Worker also ends, and ignores a PR older than the Worker", async () => {
    const world = await bootCopilotWorld();
    const worker = await startOpening(world, "wrk-end", PR);
    const { github, readPr } = fakeGithub(worker);
    let at = Date.now() + PR_POLL_MS + 1;
    const host = { ...world.services, now: () => new Date(at), readPr };
    const tick = async (): Promise<void> => {
      at += PR_POLL_MS + 1;
      await watchWorkerPrs(host);
    };
    github.state = { ...github.state, checks: "passed" };
    await tick();
    expect(wakes(world, worker)).toHaveLength(1);
    settleWorker(host, "wrk-end", { status: "done" });
    expect(wakes(world, worker)).toHaveLength(2);
    await tick();
    await tick();
    expect(wakes(world, worker)).toEqual(["Worker wrk-end PR #7 checks passed. Fix the build", "Worker wrk-end done. Opens a PR"]);

    const other = await startOpening(world, "wrk-old", "https://github.com/example/repo/pull/3");
    github.state = { state: "merged", checks: "passed", title: "Old", createdAt: new Date(Date.parse(other.startedAt) - 86_400_000).toISOString() };
    await tick();
    await tick();
    expect(wakes(world, other)).toEqual([]);
  }, 30_000);
});
