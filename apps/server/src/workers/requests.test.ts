import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { insertMessage, readProtocolMessage } from "../conversations/messages.js";
import { text } from "../db/rows.js";
import { watchWorkerPrs, PR_POLL_MS, type PrState } from "./pr-watch.js";
import { reconcileRequests, trackDelegation, trackLaunch } from "./requests.js";
import { bootTmuxWorld, closeTmuxWorlds, restartDaemon, type TmuxWorld } from "./tmux-world.test-util.js";
import { settleWorker, startWorker } from "./workers.js";

afterEach(closeTmuxWorlds);

function main(world: TmuxWorld, bot = "bot-1"): string {
  return String(world.services.db.prepare("SELECT id FROM conversations WHERE kind='main' AND bot_id=?").get(bot)?.id);
}

function request(world: TmuxWorld, conversation: string, id: string): void {
  const { db, now } = world.services;
  const at = now().toISOString();
  db.prepare("INSERT INTO turns(id,conversation_id,trigger,status,started_at,input_message_id) VALUES(?,?,'user','done',?,?)")
    .run(id, conversation, at, id);
  insertMessage(db, {
    id, conversationId: conversation, kind: "user", authorBotId: null, turnId: id, text: "Check the build",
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
