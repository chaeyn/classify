import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { insertMessage, readProtocolMessage } from "../conversations/messages.js";
import { text } from "../db/rows.js";
import { startWorkerNow } from "./launch.js";
import { completionFor, independentTasks } from "./policy.js";
import { watchWorkerPrs, PR_POLL_MS, type PrState } from "./pr-watch.js";
import { reconcileRequests, trackDelegation, trackLaunch } from "./requests.js";
import { bootTmuxWorld, closeTmuxWorlds, restartDaemon, type TmuxWorld } from "./tmux-world.test-util.js";
import { settleWorker, startWorker } from "./workers.js";

afterEach(closeTmuxWorlds);

function main(world: TmuxWorld, bot = "bot-1"): string {
  return String(world.services.db.prepare("SELECT id FROM conversations WHERE kind='main' AND bot_id=?").get(bot)?.id);
}

function request(world: TmuxWorld, conversation: string, id: string, message = "Check the build"): void {
  const { db, now } = world.services;
  const at = now().toISOString();
  db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at,input_message_id) VALUES(?,?,'user','done',?,?)")
    .run(id, conversation, at, id);
  insertMessage(db, {
    id, conversationId: conversation, kind: "user", authorBotId: null, turnId: id, text: message,
    data: { attachments: [] }, createdAt: at, unread: false,
  });
}

function assign(world: TmuxWorld, turn: string, id: string, merge = false): void {
  const host = world.services;
  const worker = startWorker(host, {
    kind: "bot", botId: "bot-2", conversationId: main(world, "bot-2"), turnId: turn, orchestrator: false,
  }, {
    id, kind: "local-agent", engine: "claude", title: "Private work details", prompt: "private",
    ...(merge ? { links: { prUrl: "https://github.com/example/sample/pull/3" } } : {}),
  });
  trackLaunch(host.db, worker, host.now().toISOString());
  settleWorker(host, id, { tmux: `session:${id}` });
}

function reports(world: TmuxWorld, conversation: string): string[] {
  return world.services.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND kind='assistant'").all(conversation)
    .map((row) => text(row, "id"));
}

describe("requested outcomes", () => {
  it("delivers the final result once to the team across a restart, without copying the private wake", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
    const team = await callMethod(world.daemon.socketPath, "team.create", {
      id: "team", title: "Team", coordinator: "bot-1", members: ["bot-1", "bot-2"],
    });
    request(world, team.id, "post");
    const host = world.services;
    host.db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at) VALUES('recipient',?,'bot','done',?)")
      .run(main(world, "bot-2"), host.now().toISOString());
    trackDelegation(host.db, "post", "recipient", host.now().toISOString());
    assign(world, "recipient", "a");
    assign(world, "recipient", "b");
    host.db.prepare("UPDATE workers SET status='done' WHERE id='b'").run();
    reconcileRequests(host);
    expect(reports(world, team.id)).toEqual([]);
    host.db.prepare("UPDATE workers SET status='done' WHERE id='a'").run();
    await restartDaemon(world);
    reconcileRequests(world.services);
    reconcileRequests(world.services);
    const ids = reports(world, team.id);
    expect(ids).toHaveLength(1);
    const db = world.services.db;
    expect(readProtocolMessage(db, ids[0] ?? "")).toMatchObject({
      team: { conversation: team.id, post: "post" }, text: "- Worker a: done\n- Worker b: done",
    });
    expect(db.prepare("SELECT count(*) AS n FROM events WHERE type='notice' AND ref=?").get(ids[0] ?? "")?.n).toBe(1);
    expect(reports(world, main(world, "bot-2"))).toEqual([]);
  });

  it("keeps overlapping requests separate and requires both checks and merge for the linked PR", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
    const host = world.services;
    const origin = main(world);
    request(world, origin, "one");
    request(world, origin, "two");
    assign(world, "one", "first", true);
    assign(world, "two", "second");
    host.db.prepare("UPDATE workers SET status='done' WHERE id='first'").run();
    let now = Date.now() + PR_POLL_MS;
    const poll = async (state: PrState["state"], checks: PrState["checks"]) => {
      now += PR_POLL_MS + 1;
      await watchWorkerPrs({ ...host, now: () => new Date(now), readPr: () => Promise.resolve({
        state, checks, title: "Fix", createdAt: new Date(now).toISOString(),
      }) });
      reconcileRequests(host);
    };
    await poll("open", "failed");
    await poll("open", "failed");
    expect(reports(world, origin)).toHaveLength(1);
    await poll("open", "passed");
    expect(reports(world, origin)).toHaveLength(1);
    await poll("merged", "passed");
    expect(reports(world, origin)).toHaveLength(2);
    expect(host.db.prepare("SELECT delivered FROM work_requests WHERE id='two'").get()?.delivered).toBeNull();
  });

  it("keeps watching a required merge after the ordinary PR window and ignores a late result from the previous run", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
    const host = world.services;
    const origin = main(world);
    request(world, origin, "long");
    assign(world, "long", "retry", true);
    const createdAt = host.now().toISOString();
    let now = Date.parse(createdAt) + PR_POLL_MS;
    const poll = async (replace: boolean) => {
      await watchWorkerPrs({
        ...host,
        now: () => new Date(now),
        readPr: () => {
          if (replace) settleWorker(host, "retry", { tmux: "session:replacement" });
          return Promise.resolve({ state: "merged", checks: "passed", title: "Fix", createdAt });
        },
      });
      reconcileRequests(host);
    };
    await poll(true);
    host.db.prepare("UPDATE workers SET status='done' WHERE id='retry'").run();
    reconcileRequests(host);
    expect(reports(world, origin)).toHaveLength(0);
    now += 25 * 60 * 60_000;
    await poll(false);
    expect(reports(world, origin)).toHaveLength(1);
    expect(host.db.prepare("SELECT run,evidence FROM work_items WHERE worker='retry'").get())
      .toMatchObject({ run: "session:replacement", evidence: "merged" });
  });

  it("requires execution evidence after a recipient acknowledges a coding assignment", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
    const host = world.services;
    const origin = main(world);
    request(world, origin, "one");
    const at = host.now().toISOString();
    host.db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at,answer) VALUES('ack',?,'bot','done',?,'done')")
      .run(main(world, "bot-2"), at);
    trackDelegation(host.db, "one", "ack", at, "merge");
    reconcileRequests(host);
    const [id] = reports(world, origin);
    const report = readProtocolMessage(host.db, id ?? "");
    expect(report?.kind === "assistant" ? report.text : "").toContain("No Worker started");
  });

  it("warns once for a handoff that never starts", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
    const host = world.services;
    const origin = main(world);
    request(world, origin, "one");
    const at = new Date(Date.now() - 600_000).toISOString();
    host.db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at,queued) VALUES('waiting',?,'bot','running',?,1)")
      .run(main(world, "bot-2"), at);
    trackDelegation(host.db, "one", "waiting", at);
    reconcileRequests(host);
    reconcileRequests(host);
    expect(reports(world, origin)).toHaveLength(1);
    expect(host.db.prepare("SELECT delivered FROM work_requests WHERE id='one'").get()?.delivered).toBeNull();
  });
});

const coding = { title: "Changes", kind: "local-agent", engine: "claude", prompt: "Implement the fix" } as const;

async function project(message: string) {
  const world = await bootTmuxWorld(["claude"], 60_000);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: world.work, env: world.runEnv });
  git("init", "-q");
  git("-c", "user.name=Test Person", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base");
  const conversationId = main(world);
  request(world, conversationId, "origin", message);
  const caller = { kind: "bot", botId: "bot-1", conversationId, turnId: "origin", orchestrator: false } as const;
  return { world, host: world.services, caller, params: { ...coding, folder: world.work } };
}

describe("server scheduling without flags", () => {
  it("runs separate ordinary starts together and holds a merge report without a PR link", async () => {
    const { world, host, caller, params } = await project("두 작업을 해결하고 PR 올리고 머지해");
    const [a, b] = await Promise.all([
      startWorkerNow(host, caller, { ...params, id: "first" }),
      startWorkerNow(host, caller, { ...params, id: "second" }),
    ]);
    expect(a.tmux).toBeTruthy();
    expect(b.tmux).toBeTruthy();
    expect(a.folder).not.toBe(b.folder);
    expect(a.folder).not.toBe(world.work);
    expect(host.db.prepare("SELECT required FROM work_items ORDER BY worker").all()).toEqual([{ required: "merge" }, { required: "merge" }]);
    host.db.prepare("UPDATE workers SET status='done'").run();
    reconcileRequests(host);
    expect(reports(world, caller.conversationId)).toHaveLength(0);
  });

  it("splits a grouped issue start once and scopes each live prompt", async () => {
    const { host, caller, params } = await project("Fix #17 and #18 and merge");
    const start = { ...params, id: "group", prompt: "Fix #17 and #18 with tests" };
    await startWorkerNow(host, caller, start);
    await startWorkerNow(host, caller, start);
    const rows = host.db.prepare("SELECT prompt,tmux_target,status FROM workers ORDER BY rowid").all();
    expect(rows.map((row) => row.prompt)).toEqual(["Fix #17 with tests", "Fix #18 with tests"]);
    expect(rows.every((row) => row.tmux_target && row.status === "running")).toBe(true);
  });

  it("keeps serial tasks queued until the preceding outcome is verified", async () => {
    const { host, caller, params } = await project("Fix these one at a time and merge");
    await startWorkerNow(host, caller, { ...params, id: "first" });
    host.db.prepare("UPDATE workers SET status='done'").run();
    const second = await startWorkerNow(host, caller, { ...params, id: "second" });
    expect(second).toMatchObject({ status: "queued", tmux: null, progress: "Waiting for dependency" });
  });

  it("persists the original merge requirement through an unflagged handoff and ignores weaker options", async () => {
    const { world, host, params } = await project("Implement this and merge it");
    const now = host.now().toISOString();
    host.db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at) VALUES('delegate',?,'bot','done',?)")
      .run(main(world, "bot-2"), now);
    trackDelegation(host.db, "origin", "delegate", now);
    expect(host.db.prepare("SELECT required FROM work_delegations WHERE turn='delegate'").get()?.required).toBe("merge");
    await restartDaemon(world);
    const recipient = { kind: "bot", botId: "bot-2", conversationId: main(world, "bot-2"), turnId: "delegate", orchestrator: false } as const;
    await startWorkerNow(world.services, recipient, { ...params, id: "delegated", batch: { tasks: [], required: "run" } });
    expect(world.services.db.prepare("SELECT required FROM work_items WHERE worker='delegated'").get()?.required).toBe("merge");
  });

  it("detects a missing start even when no flags are supplied", async () => {
    const { world, host, caller } = await project("PR 올리고 머지까지 해줘");
    const now = host.now().toISOString();
    host.db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at) VALUES('idle',?,'bot','done',?)")
      .run(main(world, "bot-2"), now);
    trackDelegation(host.db, "origin", "idle", now);
    reconcileRequests(host);
    reconcileRequests(host);
    expect(reports(world, caller.conversationId)).toHaveLength(1);
  });

  it("uses the direct request for a generic prompt and respects a narrower delegation", () => {
    const start = { ...coding, id: "group" };
    const ask = "#31과 #32를 각각 해결하고 머지해";
    expect(independentTasks(ask, start, true).map((task) => task.prompt)).toEqual(["Scope: #31\nImplement the fix", "Scope: #32\nImplement the fix"]);
    expect(independentTasks(ask, start, false)).toEqual([]);
    const list = { ...start, prompt: "Independent changes:\n- Add docs\n- Fix tests" };
    expect(independentTasks("", list, true).map((task) => task.title)).toEqual(["Add docs", "Fix tests"]);
  });

  it("waits for the current linked PR rather than a bot or an open PR", async () => {
    const { host, caller, params, world } = await project("Fix the issue and merge it");
    const worker = await startWorkerNow(host, caller, { ...params, id: "late" });
    const prUrl = "https://github.com/example/sample/pull/19";
    settleWorker(host, worker.id, { links: { prUrl } });
    host.db.prepare("UPDATE workers SET status='done' WHERE id=?").run(worker.id);
    let now = host.now().getTime();
    const poll = async (state: PrState["state"], checks: PrState["checks"]) => {
      now += PR_POLL_MS + 1;
      await watchWorkerPrs({ ...host, now: () => new Date(now), readPr: () => Promise.resolve({
        state, checks, title: "Fix", createdAt: new Date(now).toISOString(),
      }) });
      reconcileRequests(host);
      return host.db.prepare("SELECT delivered FROM work_requests WHERE id='origin'").get()?.delivered;
    };
    expect(await poll("open", "failed")).toBeNull();
    expect(await poll("open", "passed")).toBeNull();
    expect(await poll("merged", "pending")).toBeNull();
    const delivered = await poll("merged", "passed");
    expect(delivered).toBeTruthy();
    expect(reports(world, caller.conversationId)).toContain(delivered);
  });

  it("does not promote review, status or negative instructions to a merge", () => {
    for (const ask of ["Review only", "Check merge status", "Fix this but do not merge", "머지하지 말고 검토만 해줘", "머지 상태 확인"]) {
      expect(completionFor(ask, "")).toBeUndefined();
    }
    expect(completionFor("CI 통과까지 확인해줘", "")).toBe("checks");
    expect(completionFor("Please take care of it", "Fix and merge", "run")).toBe("merge");
    expect(completionFor("머지해줘", "only run", "run")).toBe("merge");
    expect(completionFor("PR만 올려줘", "Fix and merge")).toBeUndefined();
    for (const prompt of ["Fix #1 and #2 in one PR", "Fix #1 then #2", "Compare #1 and #2", "Fix #1 and #2 except #3"]) {
      expect(independentTasks("", { ...coding, id: "a", prompt }, true)).toEqual([]);
    }
  });
});
