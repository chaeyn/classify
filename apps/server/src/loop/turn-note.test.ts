import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { provisionBotFolder, writeMemoryText } from "../bots/files.js";
import { soulFile } from "../bots/soul.js";
import { insertMessage, listStoredMessages } from "../conversations/messages.js";
import { createTeam, seatOf } from "../conversations/teams.js";
import { migrate, openDatabase } from "../db/database.js";
import { teamMemoryFolder } from "../permissions/paths.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { Hub } from "../protocol/hub.js";
import { BotEndedTurn, type ModelEvent, type ModelRequest, type Provider, type ProviderAccount } from "../providers/index.js";
import { buildRequest } from "../providers/request.js";
import { BOT_TURN_NOTE, TEAM_ANSWER_GUIDE, TEAM_ANSWER_MARK, TEAM_ANSWER_NOTE, WORKER_TURN_NOTE } from "./context.js";
import { buildPlanRequest } from "../providers/responses.js";
import type { SecretStore } from "../secrets/store.js";
import { hushRoutineTurn, sendConversation, setToolRunner, startTurn, type LoopHost } from "./engine.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("the per-turn note", () => {
  it("checks stored assignments again when a post becomes part of a plan", async () => {
    const { host, teamId } = await setupTeam();
    const bound = withProvider(host, answering([]));
    const sent = sendConversation(
      bound,
      { conversation: teamId, id: "post", text: TEAM_ANSWER_MARK },
      { backend: "rules", roles: [{ bot: "bot-1", role: "answer" }] },
    );
    await settle(host.db, sent.turn);
    const post = () => listStoredMessages(host.db, teamId).find(({ message }) => message.id === "post");
    expect(post()?.answerPost).toBe(true);
    host.db.prepare("UPDATE turns SET plan_step = ? WHERE id = ?").run("step", sent.turn);
    expect(post()?.answerPost).toBeUndefined();
    host.db.prepare("UPDATE turns SET plan_step = NULL, team_post_id = NULL WHERE id = ?").run(sent.turn);
    expect(post()?.answerPost).toBeUndefined();
  });

  it("keeps the team answerer's full tool prefix when a bot takes over", async () => {
    const { host, teamId, dataDir } = await setupTeam();
    writeSoul(dataDir, "Checks inventory.", "Compare counts");
    const requests: ModelRequest[] = [];
    const bound = withProvider(host, searching(requests, 3));
    const saved = setToolRunner(({ id }) => Promise.resolve({ status: "done", summary: "looked", text: "quantity " + id }));
    try {
      const first = sendConversation(
        bound,
        { conversation: teamId, id: "post-count", text: "Check quantities" },
        { backend: "rules", roles: [{ bot: "bot-1", role: "answer" }] },
      );
      await settle(host.db, first.turn);
      const bot = startTurn(bound, { conversationId: teamId, trigger: "bot", prompt: "Report status" });
      await settle(host.db, bot.turn);
      const next = sendConversation(
        bound,
        { conversation: teamId, id: "post-next", text: "Check again" },
        { backend: "rules", roles: [{ bot: "bot-1", role: "answer" }] },
      );
      await settle(host.db, next.turn);
    } finally {
      setToolRunner(saved);
    }
    expect(requests).toHaveLength(6);
    let prefix: unknown[] = [];
    for (const [i, request] of requests.entries()) {
      const plan = { ...request, model: "gpt-6.3-astra" };
      const input = buildPlanRequest(plan).body.input as unknown[];
      if (i !== 5) expect(input.slice(0, prefix.length)).toEqual(prefix);
      if (i >= 1 && i <= 3) expect(input.at(-1)).toMatchObject({ type: "function_call_output", call_id: String(i) });
      if (i === 4) expect(input.at(-1)).toEqual({ role: "user", content: BOT_TURN_NOTE });
      if (i === 5) expect(input.at(-1)).toEqual({ role: "user", content: TEAM_ANSWER_MARK });
      expect(input.filter((item) => JSON.stringify(item).includes(TEAM_ANSWER_MARK))).toHaveLength(i === 5 ? 2 : 1);
      expect(input.filter((item) => JSON.stringify(item).includes(TEAM_ANSWER_GUIDE))).toHaveLength(1);
      expect(input.filter((item) => JSON.stringify(item).includes("Compare counts"))).toHaveLength(1);
      expect(JSON.stringify(input)).not.toContain(TEAM_ANSWER_NOTE);
      const api = buildRequest("responses", plan).body.input as unknown[];
      expect(api.at(-1)).toEqual({ role: "user", content: request.note });
      expect(JSON.stringify(api)).not.toContain(TEAM_ANSWER_MARK);
      expect(JSON.stringify(buildPlanRequest({ ...plan, model: "gpt-4.1" }).body)).not.toContain(TEAM_ANSWER_MARK);
      expect(JSON.stringify(buildPlanRequest({ ...plan, tools: [] }).body)).not.toContain(TEAM_ANSWER_MARK);
      prefix = input;
    }
  });

  it("keeps a team assignment and pending Worker updates in place while tools run", async () => {
    const { host, teamId, dataDir } = await setupTeam();
    writeSoul(dataDir, "Checks inventory.", "Verify quantities");
    const requests: ModelRequest[] = [];
    const bound = withProvider(host, searching(requests, 5));
    const ends = ["Worker wrk-1 done. First", "Worker wrk-2 done. Second"];
    let turn = "";
    let queued = "";
    const saved = setToolRunner(({ id }) => {
      if (requests.length === 2) {
        for (const prompt of ends) queued = startTurn(bound, { conversationId: teamId, trigger: "worker", prompt }).turn;
      }
      if (requests.length === 4) {
        insertMessage(host.db, {
          id: "ack", conversationId: teamId, kind: "progress", authorBotId: "bot-1", turnId: turn,
          text: "Worker wrk-1 done. Reported it.", data: {}, createdAt: NOW, unread: false,
        });
      }
      return Promise.resolve({ status: "done", summary: "looked", text: "quantity " + id });
    });
    try {
      turn = sendConversation(
        bound,
        { conversation: teamId, id: "check", text: "Compare counts" },
        { backend: "rules", roles: [{ bot: "bot-1", role: "answer" }] },
      ).turn;
      await settle(host.db, turn);
      await settle(host.db, queued);
    } finally {
      setToolRunner(saved);
    }
    expect(requests).toHaveLength(7);
    let prefix: unknown[] = [];
    for (const [i, request] of requests.entries()) {
      const plan = { ...request, model: "gpt-6.3-astra" };
      const input = buildPlanRequest(plan).body.input as unknown[];
      const body = JSON.stringify(input);
      if (i !== 4 && i !== 6) expect(input.slice(0, prefix.length)).toEqual(prefix);
      expect(input.filter((item) => JSON.stringify(item).includes(TEAM_ANSWER_MARK))).toHaveLength(1);
      expect(body.includes("Worker wrk-1 done. First")).toBe(i === 2 || i === 3);
      expect(body.includes("Worker wrk-2 done. Second")).toBe(i >= 2);
      expect(body.includes("Worker updates arrived")).toBe(i >= 2 && i < 6);
      if (i === 2 || i === 4) expect(JSON.stringify(input.at(-1))).toContain("Worker updates arrived");
      if (i === 3 || i === 5) expect(input.at(-1)).toMatchObject({ type: "function_call_output", call_id: String(i) });
      if (i === 6) expect(input.at(-1)).toEqual({ role: "user", content: WORKER_TURN_NOTE });
      const api = buildRequest("responses", plan).body.input as unknown[];
      expect(api.at(-1)).toEqual({ role: "user", content: request.note });
      expect(JSON.stringify(api)).not.toContain(TEAM_ANSWER_MARK);
      if (i === 3 || i === 5) {
        const legacy = buildPlanRequest({ ...plan, model: "gpt-4.1" }).body.input as unknown[];
        const noTools = buildPlanRequest({ ...plan, tools: [] }).body.input as unknown[];
        for (const unchanged of [api, legacy, noTools]) expect(JSON.stringify(unchanged.at(-2))).toContain("Worker updates arrived");
        expect(JSON.stringify(request.messages.at(-1))).toContain("Worker updates arrived");
        const replacement = { role: "user" as const, text: "A different update" };
        const messages = [...request.messages.slice(0, -1), replacement];
        const changed = buildPlanRequest({ ...plan, messages }).body.input as unknown[];
        expect(changed.at(-1)).toEqual({ role: "user", content: replacement.text });
        expect(JSON.stringify(changed)).not.toContain("Worker updates arrived");
      }
      prefix = input;
    }
  });

  it("reuses the current delivery instruction only across matching bot replies", async () => {
    const { host, teamId, seatId, dataDir } = await setupTeam();
    writeSoul(dataDir, "Plans releases.", "Draft outline");
    const requests: ModelRequest[] = [];
    const bound = withProvider(host, answering(requests));
    let previous: unknown[] = [];
    let wasPrivate: boolean | undefined;
    for (const privateReply of [true, true, false, false, true, true]) {
      const prompt = "Status " + String(requests.length);
      const team = { conversation: teamId, post: "post-" + String(requests.length) };
      const sent = startTurn(bound, { conversationId: seatId, trigger: "bot", prompt, team });
      if (privateReply) {
        insertMessage(host.db, {
          id: "inbound-" + String(requests.length),
          conversationId: seatId,
          kind: "event",
          authorBotId: null,
          turnId: sent.turn,
          text: prompt,
          data: { type: "bot-message", team, key: "reply:" + sent.turn, from: "bot-2", to: "bot-1" },
          createdAt: NOW,
          unread: false,
        });
      }
      await settle(host.db, sent.turn);
      const request = requests.at(-1);
      if (request === undefined) throw new Error("missing request");
      expect(request.teamAnswers).toBeUndefined();
      const plan = { ...request, model: "gpt-6.3-astra" };
      const input = buildPlanRequest(plan).body.input as { role: string; content: unknown }[];
      const delivery = input.filter(({ content }) => typeof content === "string" && content.includes("Your final text stays private."));
      expect(delivery).toHaveLength(privateReply ? 1 : 0);
      expect(input.filter(({ content }) => content === BOT_TURN_NOTE)).toHaveLength(privateReply ? 0 : 1);
      if (privateReply === wasPrivate) expect(input.slice(0, previous.length)).toEqual(previous);
      else expect(input.at(-1)).toEqual(privateReply ? delivery[0] : { role: "user", content: BOT_TURN_NOTE });
      expect(input).toContainEqual({ role: "user", content: prompt });
      expect((buildRequest("responses", plan).body.input as unknown[]).at(-1)).toEqual({ role: "user", content: request.note });
      previous = input;
      wasPrivate = privateReply;
    }
    expect(requests).toHaveLength(6);
  });

  it("holds work in place as a team switches between user, bot and Worker turns", async () => {
    const { host, seatId, dataDir } = await setupTeam();
    writeSoul(dataDir, "Plans releases.", "Draft outline");
    const requests: ModelRequest[] = [];
    const bound = withProvider(host, answering(requests));
    let previous: unknown[] = [];
    let history: unknown[] = [];
    let wasBot = false;
    for (const trigger of ["user", "bot", "bot", "bot", "worker", "user", "bot", "bot", "user"] as const) {
      const text = `Question ${String(requests.length)}`;
      const sent = trigger === "user"
        ? sendConversation(bound, { conversation: seatId, id: "msg-" + String(requests.length), text })
        : startTurn(bound, { conversationId: seatId, trigger, prompt: text });
      await settle(host.db, sent.turn);
      const request = requests.at(-1);
      if (request === undefined) throw new Error("missing request");
      expect(request.teamAnswers).toBeUndefined();
      const plan = { ...request, model: "gpt-6.3-astra" };
      const input = buildPlanRequest(plan).body.input as unknown[];
      const current = input.filter((item) => ![BOT_TURN_NOTE, WORKER_TURN_NOTE].includes((item as { content: string }).content));
      expect(current.slice(0, history.length)).toEqual(history);
      if (trigger === "bot") {
        if (wasBot) expect(input.slice(0, previous.length)).toEqual(previous);
        else expect(input.at(-1)).toEqual({ role: "user", content: BOT_TURN_NOTE });
        expect(input.filter((item) => (item as { content: string }).content === BOT_TURN_NOTE)).toHaveLength(1);
      }
      expect(input.filter((item) => JSON.stringify(item).includes("Draft outline"))).toHaveLength(1);
      expect(JSON.stringify(input).includes(BOT_TURN_NOTE.slice(0, 40))).toBe(trigger === "bot");
      expect(JSON.stringify(input).includes(WORKER_TURN_NOTE.slice(0, 40))).toBe(trigger === "worker");
      expect(input).toContainEqual({ role: "user", content: text });
      const api = buildRequest("responses", plan).body.input as unknown[];
      expect(api.at(-1)).toEqual({ role: "user", content: request.note });
      expect(api.filter((item) => JSON.stringify(item).includes("Draft outline"))).toHaveLength(1);
      wasBot = trigger === "bot";
      previous = input;
      history = current;
    }
    expect(requests).toHaveLength(9);
  });

  it("preserves a plan prefix across user turns and replaces changed work exactly once", async () => {
    const { host, conversationId, dataDir } = await setup();
    const requests: ModelRequest[] = [];
    const bound = withProvider(host, answering(requests));
    let previous: unknown[] = [];
    for (let index = 0; index < 12; index += 1) {
      const work = index < 6 ? "Draft outline" : "Review outline";
      writeSoul(dataDir, "Plans releases.", work);
      const sent = sendConversation(bound, { conversation: conversationId, id: "msg-" + String(index), text: "Question " + String(index) });
      await settle(host.db, sent.turn);
      const request = requests[index];
      if (request === undefined) throw new Error("missing request");
      const body = buildPlanRequest({ ...request, model: "gpt-6.3-astra" }).body;
      const input = body.input as unknown[];
      if (index !== 6) expect(input.slice(0, previous.length)).toEqual(previous);
      expect(input.filter((item) => JSON.stringify(item).includes(work))).toEqual([{ role: "user", content: request.note }]);
      if (index >= 6) expect(JSON.stringify(input)).not.toContain("Draft outline");
      expect(body).not.toHaveProperty("prompt_cache_options");
      previous = input;
    }
  });

  it("keeps the system prompt the same when the SOUL's ongoing work changes, and sends the ongoing work as the note", async () => {
    const { host, conversationId, dataDir } = await setup();
    writeSoul(dataDir, "Plans releases.", "- Draft the launch plan.");
    const requests: ModelRequest[] = [];
    const provider = answering(requests);

    const first = sendConversation(withProvider(host, provider), { conversation: conversationId, id: "msg-1", text: "hello" });
    await settle(host.db, first.turn);
    writeSoul(dataDir, "Plans releases.", "- Review the launch plan with the team.");
    const second = sendConversation(withProvider(host, provider), { conversation: conversationId, id: "msg-2", text: "again" });
    await settle(host.db, second.turn);

    const [one, two] = requests;
    expect(one?.system).toBeDefined();
    expect(two?.system).toBe(one?.system);
    expect(one?.system).toContain("Plans releases.");
    expect(one?.system).not.toContain("Draft the launch plan");
    expect(one?.note).toContain("Draft the launch plan");
    expect(two?.note).toContain("Review the launch plan with the team");
    expect(JSON.stringify(two?.messages)).not.toContain("Draft the launch plan");
  });
});

describe("team memory changes during a session", () => {
  it("keeps a changed rule together with an answerer's reminder", async () => {
    const { host, teamId, dataDir } = await setupTeam();
    const requests: ModelRequest[] = [];
    const bound = withProvider(host, answering(requests));
    for (const count of ["one", "three"]) {
      writeTeamRules(dataDir, teamId, `- List ${count} examples (as of 2026-11-20)\n`);
      const sent = sendConversation(
        bound,
        { conversation: teamId, id: count, text: "Report status" },
        { backend: "rules", roles: [{ bot: "bot-1", role: "answer" }] },
      );
      await settle(host.db, sent.turn);
    }
    expect(requests[0]?.teamAnswers?.replace?.text).toBe(TEAM_ANSWER_NOTE);
    expect(requests[1]?.note).toContain("# Team memory, changed");
    expect(requests[1]?.note).toContain("List three examples");
    expect(requests[1]?.note).toContain(TEAM_ANSWER_NOTE);
    expect(requests[1]?.teamAnswers?.replace).toBeUndefined();
    const changed = requests[1];
    if (changed === undefined) throw new Error("missing changed team rule");
    const input = buildPlanRequest({ ...changed, model: "gpt-6.3-astra" }).body.input as unknown[];
    expect(input.at(-1)).toEqual({ role: "user", content: changed.note });
    expect(input.filter((item) => JSON.stringify(item).includes(TEAM_ANSWER_MARK))).toHaveLength(1);
  });

  it("keeps the system prompt the same, sends the changed rule lines as the note, and ends the note after compaction", async () => {
    const { host, teamId, seatId, dataDir } = await setupTeam();
    writeTeamRules(dataDir, teamId, "- Keep standup notes to one line (as of 2026-11-20)\n");
    const requests: ModelRequest[] = [];
    const provider = answering(requests);

    const first = sendConversation(withProvider(host, provider), { conversation: seatId, id: "msg-1", text: "hello" });
    await settle(host.db, first.turn);
    expect(requests[0]?.system).toContain("# Team memory");
    expect(requests[0]?.system).toContain("Keep standup notes to one line");
    expect(requests[0]?.note ?? "").not.toContain("# Team memory, changed");

    writeTeamRules(dataDir, teamId, "- Keep standup notes to three lines (as of 2026-12-01)\n");
    const second = sendConversation(withProvider(host, provider), { conversation: seatId, id: "msg-2", text: "again" });
    await settle(host.db, second.turn);
    expect(requests[1]?.system).toBe(requests[0]?.system);
    expect(requests[1]?.system).not.toContain("three lines");
    expect(requests[1]?.note).toContain("# Team memory, changed");
    expect(requests[1]?.note).toContain("Removed:\n- Keep standup notes to one line (as of 2026-11-20)");
    expect(requests[1]?.note).toContain("Added:\n- Keep standup notes to three lines (as of 2026-12-01)");

    const newest = host.db.prepare("SELECT max(seq) AS seq FROM messages WHERE conversation_id = ?").get(seatId) as
      | { seq: number | null }
      | undefined;
    host.db.prepare("UPDATE conversations SET summarized_through_seq = ? WHERE id = ?").run(newest?.seq ?? 0, seatId);
    const third = sendConversation(withProvider(host, provider), { conversation: seatId, id: "msg-3", text: "third" });
    await settle(host.db, third.turn);
    expect(requests[2]?.system).toContain("Keep standup notes to three lines");
    expect(requests[2]?.note ?? "").not.toContain("# Team memory, changed");
  });
});

describe("a turn the bot ends itself", () => {
  it("stops the model call with a reason that tells the wire the bot ended the turn", async () => {
    const { host, conversationId } = await setup();
    const reasons: unknown[] = [];
    const calls: ModelRequest[] = [];
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        calls.push(request);
        return waitForAbort(request, reasons);
      },
      classify: () => ({ failure: "cancelled", action: "stop", retryAfterSeconds: null, message: "stopped" }),
    };
    const bound = withProvider(host, provider);
    const sent = sendConversation(bound, { conversation: conversationId, id: "msg-1", text: "hello" });
    await waitUntil(() => calls.length === 1);
    hushRoutineTurn(bound, sent.turn);
    await waitUntil(() => reasons.length === 1);
    expect(reasons[0]).toBeInstanceOf(BotEndedTurn);
  });
});

const ACCOUNT: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-key" };

function waitForAbort(request: ModelRequest, reasons: unknown[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          return new Promise((resolve) => {
            const signal = request.signal;
            const stop = (): void => {
              reasons.push(signal?.reason);
              resolve({ done: false, value: { type: "done", stop: "error", rawStop: "cancelled", refusal: "", output: [], error: undefined } });
            };
            if (signal?.aborted === true) stop();
            else signal?.addEventListener("abort", stop, { once: true });
          });
        },
      };
    },
  };
}

function withProvider(host: LoopHost, provider: Provider): LoopHost {
  return { ...host, loadProvider: () => Promise.resolve({ provider, account: ACCOUNT }) };
}

function searching(requests: ModelRequest[], count: number): Provider {
  const finish = answering(requests);
  return {
    ...finish,
    stream: async function* (request, account) {
      if (requests.length >= count) {
        yield* finish.stream(request, account);
        return;
      }
      requests.push(request);
      yield { type: "tool_call", call: { id: String(requests.length), name: "search", arguments: "{}" } };
      yield { type: "done", stop: "tool_use", rawStop: "tool_use", refusal: "", output: [], error: undefined };
    },
  };
}

function answering(requests: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      const list: ModelEvent[] = [
        { type: "text", text: "pong" },
        { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
      ];
      return {
        [Symbol.asyncIterator]() {
          let index = 0;
          return {
            next(): Promise<IteratorResult<ModelEvent>> {
              const value = list[index];
              index += 1;
              return Promise.resolve(value === undefined ? { done: true, value: undefined } : { done: false, value });
            },
          };
        },
      };
    },
    classify: () => ({ failure: "network", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

async function setupTeam(): Promise<{ host: LoopHost; teamId: string; seatId: string; dataDir: string }> {
  const { host, dataDir } = await setup();
  createBot(host.db, { id: "bot-2", name: "Other", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  createTeam(host.db, { id: "team-1", title: "Alpha", coordinator: "bot-1", members: ["bot-1", "bot-2"] }, NOW);
  return { host, teamId: "team-1", seatId: seatOf(host.db, "team-1", "bot-1", NOW), dataDir };
}

function writeTeamRules(dataDir: string, teamId: string, text: string): void {
  if (!writeMemoryText(teamMemoryFolder(dataDir, teamId), "facts.md", text)) throw new Error("team rules not written");
}

async function setup(): Promise<{ host: LoopHost; conversationId: string; dataDir: string }> {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
     VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, NOW);
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  const dataDir = mkdtempSync(join(tmpdir(), "classify-turn-note-"));
  dirs.push(dataDir);
  await provisionBotFolder(dataDir, "bot-1", "Bot", "Do chores.");
  const host: LoopHost = {
    db,
    hub: new Hub(db),
    secrets: memorySecrets(),
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    dataDir,
    tools: [{ name: "search", description: "Look things up", parameters: { type: "object" } }],
  };
  return { host, conversationId: conversation.id, dataDir };
}

function writeSoul(dataDir: string, role: string, ongoing: string): void {
  writeFileSync(soulFile(dataDir, "bot-1"), `## Role\n${role}\n\n## Ongoing work\n${ongoing}\n`);
}

async function settle(db: DatabaseSync, turnId: string): Promise<void> {
  await waitUntil(() => {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    return row !== undefined && row.status !== "running" && row.status !== "queued";
  });
}

async function waitUntil(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function memorySecrets(): SecretStore {
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: () => Promise.resolve(),
    get: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
