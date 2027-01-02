import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { AuthenticationError } from "@typesafe-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame, Message, MethodName, ResponseFrame, Result, TeamRoute } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { int, text } from "../db/rows.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { readTokenUsage } from "../usage/tokens.js";
import { TEAM_ANSWER_NOTE } from "../loop/context.js";
import { ruleMatches } from "../memory/routing-match.js";
import { routingLearned } from "../memory/team-routing.js";
import { choiceText } from "./choice.js";
import { TEAM_PLAN_PAUSED_TTL_MS, teamPlanExpiryJob } from "./team-plan.js";
import { finish, setTeamRouters, type TeamRouteInput } from "./team-route.js";
import type { LoopHost } from "../loop/engine.js";
import { TYPESAFE_SECRET, type JevAnswer, type JevClient } from "./typesafe.js";

interface PlanStepPick {
  readonly bot: string;
  readonly task: string;
  readonly after: readonly number[];
}

interface Pick {
  readonly answer: string | null;
  readonly sure?: boolean;
  readonly work?: readonly string[];
  readonly read?: readonly string[];
  readonly alert?: readonly string[];
  readonly inScope?: readonly string[];
  readonly readScore?: number;
  readonly alertScore?: number;
  readonly after?: Readonly<Record<string, string | null>>;
  readonly afterSure?: boolean;
}

interface Script {
  routes: Record<string, Pick | "fail">;
  reader: string;
  worker: string;
  held?: Map<string, Promise<void>>;
  heldBy?: Map<string, Promise<void>>;
  tools?: Readonly<Record<string, string>>;
  readScore?: number;
  alertScore?: number;
  usage?: { readonly input: number; readonly output: number };
  plans?: Record<string, readonly PlanStepPick[] | "fail">;
  failWorkers?: Set<string>;
  failAnswers?: Set<string>;
  routingAware?: boolean;
  replies?: Readonly<Record<string, string>>;
  pickFrom?: (context: { readonly state?: Record<string, unknown>; readonly prompt?: string }) => Pick | undefined;
}

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const turns: string[] = [];

afterEach(async () => {
  setTeamRouters({ jev: null, leader: null });
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

const CONTEXT_ROUTES: Record<string, Pick> = {
  "@ada can you check the plan?": { answer: "ada" },
  "and the budget?": { answer: "ada", read: ["lead"] },
  "@scout please draft the notes": { answer: "scout", read: ["ada"] },
  "why that number?": { answer: "ada" },
  "what is next for the launch?": { answer: "lead" },
};

describe("team routing", () => {
  for (const backend of ["jev", "leader"] as const) {
    it(`routes by thread context with ${backend === "jev" ? "a faked Jev client" : "the leader's team_route result"}`, async () => {
      const script: Script = { routes: { ...CONTEXT_ROUTES }, reader: "", worker: "ok" };
      const world = await boot(script);
      const seen: TeamRouteInput[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, seen) });
      }
      const teamId = await launchTeam(world);
      ok<"settings.update">(await world.a.call("settings.update", { key: "k-person", personName: "Test Person" }));

      await post(world, teamId, "p1", "@ada can you check the plan?");
      expect(routeOf(await teamPost(world, teamId, "p1"))).toEqual({ backend, roles: [{ bot: "ada", role: "answer" }], done: ["ada"] });

      await post(world, teamId, "p2", "and the budget?");
      const followUp = await teamPost(world, teamId, "p2");
      expect(routeOf(followUp)).toEqual({
        backend,
        roles: [
          { bot: "ada", role: "answer" },
          { bot: "lead", role: "read" },
        ],
        done: ["ada"],
      });
      expect(turnsIn(world.db, teamId)).toBe(0);
      const leadSeat = await seatId(world.a, teamId, "lead");
      expect(turnsIn(world.db, leadSeat)).toBe(0);
      const leadRows = (await read(world.a, leadSeat)).messages;
      expect(leadRows.find((row) => row.kind === "user")).toMatchObject({
        turn: null,
        team: { conversation: teamId, post: "p2", role: "read" },
      });
      expect(leadRows.some((row) => row.kind === "assistant")).toBe(false);
      if (backend === "jev") {
        const state = JSON.stringify(seen.at(-1));
        expect(state).toContain("@ada can you check the plan?");
        expect(state).toContain("answer from Ada");
      } else {
        const prompt = world.routerPrompts.at(-1) ?? "";
        expect(prompt).toContain("person: @ada can you check the plan?");
        expect(prompt).toContain("Ada: answer from Ada");
        expect(prompt).toContain("Named in the post: nobody");
      }

      await post(world, teamId, "p3", "@scout please draft the notes");
      expect(routeOf(await teamPost(world, teamId, "p3"))).toEqual({
        backend,
        roles: [
          { bot: "scout", role: "answer" },
          { bot: "ada", role: "read" },
        ],
        done: ["scout"],
      });

      const adaSeat = await seatId(world.a, teamId, "ada");
      const adaAnswer = (await read(world.a, adaSeat)).messages.find((row) => row.kind === "assistant");
      if (adaAnswer === undefined) throw new Error("no answer from ada");
      const beforeAdaTurn = world.turnRequests.length;
      await post(world, teamId, "p4", "why that number?", adaAnswer.id);
      expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "ada", role: "answer" }]);
      expect(routeOf(await teamPost(world, teamId, "p3")).done).toEqual(["scout", "ada"]);
      expect(userTexts(world.turnRequests[beforeAdaTurn])).toContain("[team] Test Person: @scout please draft the notes");
      expect(turnsIn(world.db, teamId)).toBe(0);
      if (backend === "leader") expect(world.routerPrompts.at(-1)).toContain("Replying to a message by: Ada");

      const beforeLeadTurn = world.turnRequests.length;
      await post(world, teamId, "p5", "what is next for the launch?");
      expect(turnsIn(world.db, teamId)).toBe(1);
      expect(userTexts(world.turnRequests[beforeLeadTurn])).toContain("[team] Test Person: and the budget?");
      expect(routeOf(await teamPost(world, teamId, "p2")).done).toEqual(["ada", "lead"]);
      const routing = world.db.prepare("SELECT bot_id, conversation_id, turn_id, input FROM model_usage WHERE kind = 'routing'").all();
      const calls = backend === "jev" ? 5 : world.routerPrompts.length;
      expect(routing).toEqual(
        Array.from({ length: calls }, () => ({
          bot_id: "lead",
          conversation_id: teamId,
          turn_id: null,
          input: backend === "jev" ? 12 : 500,
        })),
      );
      if (backend === "leader") expect(routing.length).toBeGreaterThan(0);
    });

    it(`routes an explicit mention only to the named members while the leader is busy (${backend})`, async () => {
      let release = (): void => undefined;
      const busy = new Promise<void>((resolve) => {
        release = resolve;
      });
      const script: Script = {
        routes: {
          "what is next for the launch?": { answer: "lead" },
          "@ada check the plan": { answer: "lead" },
          "@scout draft the notes": { answer: "lead", read: ["lead"] },
          "@ada @scout check both": { answer: "lead" },
        },
        reader: "",
        worker: "ok",
        held: new Map([["what is next for the launch?", busy]]),
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "what is next for the launch?" }));
      await until(() => world.turnRequests.length >= 1, "the leader did not start");

      ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "@ada check the plan" }));
      ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p3", text: "@scout draft the notes" }));
      ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p4", text: "@ada @scout check both" }));
      const adaSeat = await seatId(world.a, teamId, "ada");
      const scoutSeat = await seatId(world.a, teamId, "scout");
      const leadSeat = await seatId(world.a, teamId, "lead");
      await until(
        () =>
          assistantTextsIn(world.db, adaSeat) === 2 &&
          assistantTextsIn(world.db, scoutSeat) === 2,
        "the mentioned members did not answer",
      );

      expect(routeOf(await teamPost(world, teamId, "p2"))).toEqual({
        backend,
        roles: [{ bot: "ada", role: "answer" }],
        done: ["ada"],
      });
      expect(routeOf(await teamPost(world, teamId, "p3"))).toEqual({
        backend,
        roles: [
          { bot: "scout", role: "answer" },
          { bot: "lead", role: "read" },
        ],
        done: ["scout"],
      });
      const p4Route = routeOf(await teamPost(world, teamId, "p4"));
      expect(p4Route.backend).toBe(backend);
      expect(p4Route.roles).toEqual([
        { bot: "ada", role: "answer" },
        { bot: "scout", role: "answer" },
      ]);
      expect(p4Route.done).toEqual(expect.arrayContaining(["ada", "scout"]));

      expect(ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: teamId })).items).toEqual([]);
      expect(turnsIn(world.db, teamId)).toBe(1);
      expect(turnsIn(world.db, leadSeat)).toBe(0);
      expect((await read(world.a, leadSeat)).messages.find((row) => row.kind === "user")).toMatchObject({
        turn: null,
        team: { conversation: teamId, post: "p3", role: "read" },
      });

      release();
      await untilIdle(world.db);
      expect(turnsIn(world.db, teamId)).toBe(1);
      expect(turnsIn(world.db, leadSeat)).toBe(0);
      expect(assistantTexts(await read(world.a, teamId))).toHaveLength(1);
    });

    it(`runs only the member a post answers, replies to, or names (${backend})`, async () => {
      const others = { answer: "scout", work: ["scout"], read: ["lead"], alert: ["lead"] };
      const script: Script = {
        routes: {
          "@ada where should it go?": { answer: "ada" },
          "Maru account": others,
          "why there?": others,
          "@ada and the date?": { ...others, answer: "lead" },
        },
        reader: "[blocker] reader ran",
        worker: "worker ran",
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@ada where should it go?");
      const adaSeat = await seatId(world.a, teamId, "ada");
      const card = (await read(world.a, adaSeat)).messages.find((row) => row.kind === "assistant");
      if (card === undefined) throw new Error("no answer from ada");
      const choiceCard = { question: "Where should it go?", options: [{ key: "A", label: "Maru account" }, { key: "B", label: "Personal" }] };
      world.db.prepare("UPDATE messages SET data = json_set(data, '$.choice', json(?)) WHERE id = ?").run(JSON.stringify(choiceCard), card.id);

      const onlyAda = [
        { bot: "ada", role: "answer" },
        { bot: "lead", role: "read" },
      ];
      await post(world, teamId, "p2", "Maru account", card.id);
      expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual(onlyAda);
      const adaReply = (await read(world.a, adaSeat)).messages.filter((row) => row.kind === "assistant").at(-1);
      if (adaReply === undefined || adaReply.id === card.id) throw new Error("ada did not answer the card");
      await post(world, teamId, "p3", "why there?", adaReply.id);
      expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual(onlyAda);
      await post(world, teamId, "p4", "@ada and the date?");
      expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual(onlyAda);
      expect(turnsIn(world.db, adaSeat)).toBe(4);
      expect(seatTurns(world.db, teamId, "scout")).toBe(0);
      expect(seatTurns(world.db, teamId, "lead")).toBe(0);
      expect(turnsIn(world.db, teamId)).toBe(0);
      expect(world.db.prepare("SELECT count(*) AS n FROM turns WHERE queued = 1").get()).toEqual({ n: 0 });
    });
  }

  it("gives the leader route helper a 5-minute cache lifetime", async () => {
    const script: Script = { routes: { "build the launch page": { answer: "ada" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "build the launch page");
    const route = world.routerRequests.find((request) => request.tools?.some((tool) => tool.name === "team_route") === true);
    expect(route?.cacheTtl).toBe("5m");
  });

  it("gives the leader plan helper a 5-minute cache lifetime", async () => {
    const script: Script = {
      routes: { "build the launch page": { answer: "lead", work: ["ada"] } },
      reader: "",
      worker: "ok",
      plans: { "build the launch page": [{ bot: "ada", task: "work", after: [] }] },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "build the launch page");
    const plan = world.routerRequests.find((request) => request.tools?.some((tool) => tool.name === "team_plan") === true);
    expect(plan?.cacheTtl).toBe("5m");
  });

  for (const backend of ["jev", "leader"] as const) {
    it(`does not split work that is inside the answerer's scope (${backend})`, async () => {
      const script: Script = {
        routes: {
          "draft the issue": { answer: "ada", work: ["scout"], inScope: ["ada"] },
        },
        reader: "",
        worker: "ok",
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "draft the issue");
      expect(routeOf(await teamPost(world, teamId, "p1"))).toEqual({
        backend,
        roles: [{ bot: "ada", role: "answer" }],
        done: ["ada"],
      });
      const steps = world.db.prepare("SELECT count(*) AS n FROM turns WHERE plan_step IS NOT NULL").get();
      expect(steps).toEqual({ n: 0 });
      expect(seatTurns(world.db, teamId, "scout")).toBe(0);
      if (backend === "leader") expect(world.routerPrompts.at(-1)).toContain("answerer's own SOUL In scope");
    });

    it(`delivers the answerer at once with attribution and the recent team thread (${backend})`, async () => {
      const script: Script = {
        routes: {
          "build the launch page": { answer: "lead", work: ["ada"], inScope: [] },
        },
        reader: "",
        worker: "Drafted the notes.",
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "build the launch page");
      const leadSeat = await seatId(world.a, teamId, "lead");
      const rows = (await read(world.a, leadSeat)).messages;
      const assignment = rows.find((row) => row.kind === "user");
      expect(assignment).toMatchObject({
        team: { conversation: teamId, post: "p1" },
      });
      const assignmentText = assignment?.kind === "user" ? assignment.text : "";
      expect(assignmentText).toContain("Ada is doing");
      expect(assignmentText).toContain("You report");
      expect(assignmentText).toContain("Ada created #2001");
      expect(assignmentText).toContain("build the launch page");
      const reportRequest = world.turnRequests.find((request) =>
        userTexts(request).some((body) => body.includes("Results from the team")),
      );
      const reportInput = userTexts(reportRequest).join("\n");
      expect(reportInput).toContain("Ada: Drafted the notes.");
      expect(reportInput).toContain("Name each member who did the work");
      expect(reportInput).toContain("Ada created #2001");
      expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
    });
  }

  it("keeps a blocked worker's question out of the team when the leader is not the answerer", async () => {
    const script: Script = {
      routes: {
        "build the launch page": { answer: "scout", work: ["lead"], inScope: [] },
      },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Lead"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "build the launch page");
    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan).toMatchObject({ answerer: "scout", state: "paused", asked: true });
    expect(turnsIn(world.db, teamId)).toBe(0);
    expect(assistantTexts(await read(world.a, teamId))).toEqual([]);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["answer from Scout"]);
    const blocked = world.turnRequests.find((request) =>
      userTexts(request).some((body) => body.includes("A step in the team plan is blocked")),
    );
    expect(blocked?.system ?? "").toContain("# Scout");
  });

  it("includes other members' recent team posts in a seat delivery", async () => {
    const script: Script = {
      routes: {
        "@ada hello": { answer: "ada" },
        "@scout help": { answer: "scout" },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada hello");
    const before = world.turnRequests.length;
    await post(world, teamId, "p2", "@scout help");
    const scoutRequest = world.turnRequests
      .slice(before)
      .find((request) => (request.system ?? "").includes("# Scout"));
    const input = userTexts(scoutRequest).join("\n");
    expect(input).toContain("Recent team messages");
    expect(input).toContain("Ada: answer from Ada");
  });

  it("delivers a repeated post once and never interrupts a running turn for it", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "build the launch page": { answer: "lead", work: ["ada"], inScope: [] } },
      reader: "",
      worker: "ok",
      plans: { "build the launch page": [{ bot: "ada", task: "work", after: [] }] },
      held: new Map([["work\n\nbuild the launch page", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    const first = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    await until(() => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND status = 'running'").get();
      return row !== undefined && int(row, "n") === 1;
    }, "the step did not start");
    const adaSeat = await seatId(world.a, teamId, "ada");
    const again = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    expect(again.turn).toBe(first.turn);
    expect(turnsIn(world.db, adaSeat)).toBe(1);
    const userRows = world.db
      .prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND kind = 'user'")
      .get(adaSeat);
    expect(userRows).toEqual({ n: 1 });
    release();
    await untilIdle(world.db);
    const finalRows = world.db
      .prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND kind = 'user'")
      .get(adaSeat);
    expect(finalRows).toEqual({ n: 1 });
  });

  it("skips a member unless Jev's read score clears the raised threshold", async () => {
    const script: Script = {
      routes: {
        borderline: { answer: "ada", read: ["lead"], readScore: 0.6 },
        clear: { answer: "ada", read: ["lead"], readScore: 0.8 },
        "alert without a turn": { answer: "ada", read: ["lead"], alert: ["lead"], alertScore: 0.8 },
        "alert with a turn": { answer: "ada", read: ["lead"], alert: ["lead"], alertScore: 0.9 },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => fakeJev(script, []) });
    const teamId = await launchTeam(world);

    await post(world, teamId, "p1", "borderline");
    expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "ada", role: "answer" }]);

    await post(world, teamId, "p2", "clear");
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "lead", role: "read" },
    ]);
    const leadSeat = await seatId(world.a, teamId, "lead");
    expect(turnsIn(world.db, leadSeat)).toBe(0);

    await post(world, teamId, "p3", "alert without a turn");
    expect(turnsIn(world.db, leadSeat)).toBe(0);

    await post(world, teamId, "p4", "alert with a turn");
    expect(turnsIn(world.db, leadSeat)).toBe(1);
  });

  it("records router and member turn tokens against the team post", async () => {
    const script: Script = {
      routes: { "@ada can you check the plan?": { answer: "ada" } },
      reader: "",
      worker: "ok",
      usage: { input: 100, output: 10 },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada can you check the plan?");

    const turns = world.db.prepare("SELECT id, team_post_id FROM turns ORDER BY rowid").all();
    const turnId = text(turns[0] ?? {}, "id");
    expect(turns).toEqual([{ id: turnId, team_post_id: "p1" }]);
    const usage = world.db
      .prepare("SELECT kind, team_post_id, turn_id, input, output FROM model_usage ORDER BY id")
      .all();
    expect(usage).toEqual([
      { kind: "routing", team_post_id: "p1", turn_id: null, input: 500, output: 20 },
      { kind: "chat", team_post_id: "p1", turn_id: text(turns[0] ?? {}, "id"), input: 100, output: 10 },
    ]);

    const posts = readTokenUsage(world.db, "2000-01-01T00:00:00.000Z", new Date()).posts;
    expect(posts).toEqual([
      {
        post: "p1",
        conversation: teamId,
        text: "@ada can you check the plan?",
        turns: 1,
        calls: 2,
        input: 600,
        output: 30,
        cacheRead: null,
        cacheWrite: null,
        cacheInput: 0,
        costUsd: null,
      },
    ]);
  });

  it("records Jev router tokens against the team post", async () => {
    const script: Script = {
      routes: { "@ada can you check the plan?": { answer: "ada" } },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => fakeJev(script, []) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada can you check the plan?");
    expect(
      world.db
        .prepare(
          "SELECT kind, team_post_id, turn_id, account_id, model, wire, input, output FROM model_usage WHERE kind = 'routing'",
        )
        .all(),
    ).toEqual([
      {
        kind: "routing",
        team_post_id: "p1",
        turn_id: null,
        account_id: "typesafe",
        model: "jev-test",
        wire: "typesafe",
        input: 12,
        output: 3,
      },
    ]);
  });

  it("falls back to today's rules when Jev and the leader both fail", async () => {
    const script: Script = { routes: { "and the budget?": "fail", "@scout hi": "fail" }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({
      jev: () => ({
        ask: () => Promise.reject(new Error("TypeSafe is down")),
      }),
    });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toEqual({ backend: "rules", roles: [{ bot: "lead", role: "answer" }], done: ["lead"] });
    expect(turnsIn(world.db, teamId)).toBe(1);
    await post(world, teamId, "p2", "@scout hi");
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);
    expect(turnsIn(world.db, teamId)).toBe(1);
  });

  it("asks the leader when Jev is unsure, and keeps Jev when a post names members", async () => {
    const script: Script = {
      routes: {
        "and the budget?": { answer: "scout" },
        "@ada @scout handle both": { answer: "ada", sure: false, read: ["lead"] },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({
      jev: () =>
        fakeJev(
          {
            ...script,
            routes: {
              "and the budget?": { answer: "ada", sure: false },
              "@ada @scout handle both": { answer: "ada", sure: false, read: ["lead"] },
            },
          },
          [],
        ),
    });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({ backend: "leader", roles: [{ bot: "scout", role: "answer" }] });
    await post(world, teamId, "p2", "@ada @scout handle both");
    expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
      backend: "jev",
      roles: [
        { bot: "ada", role: "answer" },
        { bot: "scout", role: "answer" },
        { bot: "lead", role: "read" },
      ],
    });
  });

  it("falls back to rules when the leader returns only readers or an unknown member", async () => {
    const script: Script = {
      routes: {
        "only readers": { answer: null, read: ["ada"] },
        "unknown member": { answer: "ada", read: ["ghost"] },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "only readers");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({ backend: "rules", roles: [{ bot: "lead", role: "answer" }] });
    await post(world, teamId, "p2", "unknown member");
    expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({ backend: "rules", roles: [{ bot: "lead", role: "answer" }] });
  });

  it("keeps a reader silent unless it flags a blocker, and a worker silent when it only acknowledges", async () => {
    const script: Script = {
      routes: { "ship it": { answer: "ada", read: ["lead"], alert: ["lead"], work: ["scout"] } },
      reader: "Noted, nothing to add.",
      worker: "OK",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "ship it");
    const leadSeat = await seatId(world.a, teamId, "lead");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    expect((await read(world.a, leadSeat)).messages.map((row) => row.kind)).toEqual(["user"]);
    const scoutRows = (await read(world.a, scoutSeat)).messages;
    expect(scoutRows.map((row) => row.kind)).toEqual(["user", "assistant"]);
    expect(scoutRows.find((row) => row.kind === "assistant")).toMatchObject({
      planStep: expect.any(String) as string,
      text: "OK",
    });
    expect(world.systems.some((system) => system.includes("shared with you for context only"))).toBe(true);
    expect(world.systems.some((system) => system.includes("start or continue a task"))).toBe(true);
    expect(routeOf(await teamPost(world, teamId, "p1")).done).toEqual(expect.arrayContaining(["ada", "lead", "scout"]));

    script.routes["ship it again"] = { answer: "ada", read: ["lead"], alert: ["lead"], work: ["scout"] };
    script.reader = "[blocker] the budget is frozen until Monday";
    script.worker = "Drafted the release notes in notes.md.";
    await post(world, teamId, "p2", "ship it again");
    expect(assistantTexts(await read(world.a, leadSeat))).toEqual(["[blocker] the budget is frozen until Monday"]);
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["OK", "Drafted the release notes in notes.md."]);
  });

  it("lets another member answer instead and records the correction", async () => {
    const script: Script = { routes: { "and the budget?": { answer: "ada", read: ["lead"] } }, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");
    const route = ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-1" }));
    expect(route.roles).toEqual([
      { bot: "scout", role: "answer" },
      { bot: "ada", role: "read" },
      { bot: "lead", role: "read" },
    ]);
    expect(route.corrections).toEqual([{ bot: "scout", at: expect.any(String) as string }]);
    await untilIdle(world.db);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const scoutRows = (await read(world.a, scoutSeat)).messages;
    const scoutUser = scoutRows.find((row) => row.kind === "user");
    expect(scoutUser).toMatchObject({ team: { conversation: teamId, post: "p1" } });
    expect(scoutUser?.kind === "user" ? scoutUser.text : "").toContain("and the budget?");
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["answer from Scout"]);
    expect(routeOf(await teamPost(world, teamId, "p1")).done).toContain("scout");
    expect(routeOf(await teamPost(world, teamId, "p1")).corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string },
    ]);

    const again = ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-2" }));
    expect(again.corrections).toHaveLength(1);
    expect(codeOf(await world.a.call("team.reroute", { post: "p1", bot: "nobody", key: "k-3" }))).toBe("invalid_params");
    const firstLog = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(firstLog[0]?.corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string, source: "reroute", from: ["ada"] },
    ]);

    const cli = await run(["team", "reroute", "p1", "lead"], { env: { MARU_HOME: world.dataDir }, home: world.home });
    expect(cli.stdout).toBe("lead  answer\nscout  read\nada  read\n");
    await untilIdle(world.db);
    const secondLog = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(secondLog[0]?.corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string, source: "reroute", from: ["ada"] },
      { bot: "lead", at: expect.any(String) as string, source: "reroute", from: ["scout"] },
    ]);
    expect(routeOf(await teamPost(world, teamId, "p1")).corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string },
      { bot: "lead", at: expect.any(String) as string },
    ]);
  });
});

describe("team classifying status", () => {
  type ClassifyingFrame = Extract<EventFrame, { event: "team.classifying" }>;
  const classifyingEvents = (client: TestClient): ClassifyingFrame[] =>
    client.events.filter((frame): frame is ClassifyingFrame => frame.event === "team.classifying");

  it("emits no classifying events while Jev runs or when Jev decides directly", async () => {
    const script: Script = { routes: { "check the plan": { answer: "ada" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    let releaseJev = (): void => undefined;
    let jevStarted = false;
    const jevGate = new Promise<void>((resolve) => {
      releaseJev = resolve;
    });
    const inner = fakeJev(script, []);
    setTeamRouters({
      jev: () => ({
        ask: async (...args) => {
          jevStarted = true;
          await jevGate;
          return inner.ask(...args);
        },
      }),
    });
    const teamId = await launchTeam(world);
    const pending = world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "check the plan" });
    await until(() => jevStarted, "Jev router did not start");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(classifyingEvents(world.a)).toEqual([]);
    releaseJev();
    ok<"conversation.send">(await pending);
    await untilIdle(world.db);
    expect(routeOf(await teamPost(world, teamId, "p1")).backend).toBe("jev");
    expect(classifyingEvents(world.a)).toEqual([]);
  });

  it("emits classifying only after Jev falls through to the leader and clears without moving to another member", async () => {
    const script: Script = { routes: { "check the plan": { answer: "ada", sure: false } }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    let releaseJev = (): void => undefined;
    let jevStarted = false;
    const jevGate = new Promise<void>((resolve) => {
      releaseJev = resolve;
    });
    let releaseLeader = (): void => undefined;
    const leaderGate = new Promise<void>((resolve) => {
      releaseLeader = resolve;
    });
    const inner = fakeJev(script, []);
    setTeamRouters({
      jev: () => ({
        ask: async (...args) => {
          jevStarted = true;
          await jevGate;
          return inner.ask(...args);
        },
      }),
      leader: async () => {
        await leaderGate;
        return { picked: { answer: "ada", work: [], read: [] }, model: "test-model", response: null };
      },
    });
    const teamId = await launchTeam(world);
    const pending = world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "check the plan" });
    await until(() => jevStarted, "Jev router did not start");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(classifyingEvents(world.a)).toEqual([]);
    releaseJev();
    await until(() => classifyingEvents(world.a).length >= 1, "no classifying event after Jev fell through");
    expect(classifyingEvents(world.a)[0]?.data).toEqual({ conversation: teamId, post: "p1", bot: "lead" });
    releaseLeader();
    ok<"conversation.send">(await pending);
    await until(() => classifyingEvents(world.a).some((frame) => frame.data.bot === null), "no classifying clear");
    expect(classifyingEvents(world.a).map((frame) => frame.data.bot)).toEqual(["lead", null]);
    await untilIdle(world.db);
    expect(routeOf(await teamPost(world, teamId, "p1")).backend).toBe("leader");
  });

  it("shows only the leader while the leader router decides and clears without moving to the chosen member", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setTeamRouters({
      leader: async () => {
        await gate;
        return { picked: { answer: "ada", work: [], read: [] }, model: "test-model", response: null };
      },
    });
    const pending = world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "check the plan" });
    await until(() => classifyingEvents(world.a).length >= 1, "no classifying event while routing");
    expect(classifyingEvents(world.a)[0]?.data).toEqual({ conversation: teamId, post: "p1", bot: "lead" });
    release();
    ok<"conversation.send">(await pending);
    await until(() => classifyingEvents(world.a).some((frame) => frame.data.bot === null), "no classifying clear");
    expect(classifyingEvents(world.a).map((frame) => frame.data.bot)).toEqual(["lead", null]);
    await untilIdle(world.db);
  });

  it("keeps the leader row and clears when the leader answers", async () => {
    const world = await boot({ routes: { "say hello": { answer: "lead" } }, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "say hello");
    expect(classifyingEvents(world.a).map((frame) => frame.data.bot)).toEqual(["lead", null]);
  });

  it("clears the classifying row when the leader router fails", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    setTeamRouters({
      leader: () => Promise.reject(new Error("leader down")),
    });
    await post(world, teamId, "p-leader-fail", "check the plan");
    expect(classifyingEvents(world.a).map((frame) => frame.data.bot)).toEqual(["lead", null]);
  });

  it("clears the classifying row when storing the post fails after leader routing", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    world.db.exec(
      "CREATE TRIGGER post_fail BEFORE INSERT ON messages WHEN NEW.id = 'p-fail' BEGIN SELECT RAISE(ABORT, 'store down'); END;",
    );
    const response = await world.a.call("conversation.send", { conversation: teamId, id: "p-fail", text: "check the plan" });
    expect(response.ok).toBe(false);
    expect(classifyingEvents(world.a).map((frame) => frame.data.bot)).toEqual(["lead", null]);
  });

  it("emits no classifying events when storing the post fails after Jev decides", async () => {
    const script: Script = { routes: { "check the plan": { answer: "ada" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => fakeJev(script, []) });
    const teamId = await launchTeam(world);
    world.db.exec(
      "CREATE TRIGGER post_fail_jev BEFORE INSERT ON messages WHEN NEW.id = 'p-fail-jev' BEGIN SELECT RAISE(ABORT, 'store down'); END;",
    );
    const response = await world.a.call("conversation.send", { conversation: teamId, id: "p-fail-jev", text: "check the plan" });
    expect(response.ok).toBe(false);
    expect(classifyingEvents(world.a)).toEqual([]);
  });
});

describe("team plans", () => {
  it("runs ordered steps from Jev, keeps workers quiet, and posts one report", async () => {
    const script: Script = {
      routes: {
        "build the launch page": { answer: "lead", work: ["ada", "scout"], after: { ada: null, scout: "ada" } },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => fakeJev(script, []) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "build the launch page");

    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan).toBeDefined();
    if (plan === undefined) throw new Error("no plan");
    expect(plan).toMatchObject({ answerer: "lead", state: "done", source: "jev" });
    expect(plan.steps.map((step) => ({ bot: step.bot, after: step.after, state: step.state }))).toEqual([
      { bot: "ada", after: [], state: "done" },
      { bot: "scout", after: [plan.steps[0]?.id], state: "done" },
    ]);

    const stepTurns = world.db
      .prepare(
        `SELECT conversations.bot_id AS bot, turns.plan_step AS step FROM turns
         JOIN conversations ON conversations.id = turns.conversation_id
         WHERE turns.team_post_id = 'p1' AND turns.plan_step IS NOT NULL ORDER BY turns.rowid`,
      )
      .all();
    expect(stepTurns).toEqual([
      { bot: "ada", step: plan.steps[0]?.id },
      { bot: "scout", step: plan.steps[1]?.id },
    ]);

    const scoutRequest = world.turnRequests.find(
      (request) => request.note?.includes("start or continue a task") === true && (request.system ?? "").includes("# Scout"),
    );
    const scoutInput = userTexts(scoutRequest).join("\n");
    expect(scoutInput).toContain("build the launch page");
    expect(scoutInput).toContain("Ada: ok");
    expect(scoutInput).not.toContain("Scout: ok");

    const reportRequest = world.turnRequests.find((request) => userTexts(request).some((text) => text.includes("Results from the team")));
    expect(reportRequest).toBeDefined();
    expect(reportRequest?.cacheTtl).toBe("5m");
    const reportInput = userTexts(reportRequest).join("\n");
    expect(reportInput).toContain("Ada: ok");
    expect(reportInput).toContain("Scout: ok");

    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const scoutAnswer = (await read(world.a, scoutSeat)).messages.find((row) => row.kind === "assistant");
    expect(scoutAnswer).toMatchObject({ planStep: plan.steps[1]?.id, text: "ok" });
    expect(routeOf(stored).done).toEqual(expect.arrayContaining(["ada", "scout", "lead"]));
  });

  it("runs independent steps in parallel and still posts one report", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: {
        "build the launch page": { answer: "lead", work: ["ada", "scout"], after: { ada: null, scout: null } },
      },
      reader: "",
      worker: "ok",
      held: new Map([["build the launch page", gate]]),
    };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => fakeJev(script, []) });
    const teamId = await launchTeam(world);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    await until(() => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND plan_step IS NOT NULL").get();
      return row !== undefined && int(row, "n") === 2;
    }, "both steps did not start");
    const running = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND status = 'running'").get();
    expect(running).toEqual({ n: 2 });
    release();
    await untilIdle(world.db);

    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan?.steps.map((step) => step.state)).toEqual(["done", "done"]);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("uses the leader's team_plan when Jev is not available, with result-only hand-over", async () => {
    const script: Script = {
      routes: {
        "build the launch page": { answer: "lead", work: ["ada", "scout"] },
      },
      reader: "",
      worker: "ok",
      plans: {
        "build the launch page": [
          { bot: "ada", task: "write the issue", after: [] },
          { bot: "scout", task: "implement it", after: [0] },
        ],
      },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "build the launch page");

    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan).toMatchObject({ answerer: "lead", state: "done", source: "leader" });
    expect(plan?.steps.map((step) => ({ bot: step.bot, task: step.task, after: step.after }))).toEqual([
      { bot: "ada", task: "write the issue", after: [] },
      { bot: "scout", task: "implement it", after: [plan?.steps[0]?.id] },
    ]);

    const scoutRequest = world.turnRequests.find(
      (request) => request.note?.includes("start or continue a task") === true && (request.system ?? "").includes("# Scout"),
    );
    const scoutInput = userTexts(scoutRequest).join("\n");
    expect(scoutInput).toContain("implement it");
    expect(scoutInput).toContain("Ada: ok");
    expect(scoutInput).not.toContain("write the issue");
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("falls back to the leader's plan when Jev's order is a cycle or unsure", async () => {
    for (const afterSure of [true, false]) {
      const script: Script = {
        routes: {
          "build the launch page": {
            answer: "lead",
            work: ["ada", "scout"],
            after: afterSure ? { ada: "scout", scout: "ada" } : { ada: null, scout: "ada" },
            afterSure,
          },
        },
        reader: "",
        worker: "ok",
        plans: {
          "build the launch page": [
            { bot: "ada", task: "write the issue", after: [] },
            { bot: "scout", task: "implement it", after: [0] },
          ],
        },
      };
      const world = await boot(script);
      await storeKey(world);
      setTeamRouters({ jev: () => fakeJev(script, []) });
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "build the launch page");
      const stored = await teamPost(world, teamId, "p1");
      const plan = stored.kind === "user" ? stored.teamPlan : undefined;
      expect(plan?.source).toBe("leader");
      expect(plan?.steps.map((step) => step.bot)).toEqual(["ada", "scout"]);
      expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
    }
  });

  it("lets the leader plan two steps for one bot", async () => {
    const script: Script = {
      routes: {
        "write and polish": { answer: "lead", work: ["ada"] },
      },
      reader: "",
      worker: "ok",
      plans: {
        "write and polish": [
          { bot: "ada", task: "draft the post", after: [] },
          { bot: "ada", task: "polish the draft", after: [0] },
        ],
      },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "write and polish");
    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan?.steps.map((step) => ({ bot: step.bot, task: step.task, state: step.state }))).toEqual([
      { bot: "ada", task: "draft the post", state: "done" },
      { bot: "ada", task: "polish the draft", state: "done" },
    ]);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const turns = world.db.prepare("SELECT plan_step FROM turns WHERE conversation_id = ? AND plan_step IS NOT NULL ORDER BY rowid").all(adaSeat);
    expect(turns).toHaveLength(2);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("stops a running plan when the person says stop", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "build the launch page": { answer: "lead", work: ["ada"] } },
      reader: "",
      worker: "ok",
      plans: { "build the launch page": [{ bot: "ada", task: "work", after: [] }] },
      held: new Map([["work\n\nbuild the launch page", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    await until(() => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND plan_step IS NOT NULL").get();
      return row !== undefined && int(row, "n") === 1;
    }, "the step did not start");
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "stop" }));
    release();
    await untilIdle(world.db);
    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan?.state).toBe("stopped");
    expect(plan?.steps.map((step) => step.state)).toEqual(["blocked"]);
    expect((await teamPost(world, teamId, "p2")).kind).toBe("user");
  });

  it("moves a waiting step when the person names a replacement", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "build the launch page": { answer: "lead", work: ["ada", "scout"] } },
      reader: "",
      worker: "ok",
      plans: {
        "build the launch page": [
          { bot: "ada", task: "first", after: [] },
          { bot: "scout", task: "second", after: [0] },
        ],
      },
      held: new Map([["first\n\nbuild the launch page", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    await until(() => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND plan_step IS NOT NULL").get();
      return row !== undefined && int(row, "n") === 1;
    }, "the first step did not start");
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "use Lead instead of Scout" }),
    );
    release();
    await untilIdle(world.db);
    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan?.steps.map((step) => ({ bot: step.bot, state: step.state }))).toEqual([
      { bot: "ada", state: "done" },
      { bot: "lead", state: "done" },
    ]);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("moves a running step to another member and continues the plan", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "build the launch page": { answer: "lead", work: ["ada", "scout"] } },
      reader: "",
      worker: "ok",
      plans: {
        "build the launch page": [
          { bot: "ada", task: "first", after: [] },
          { bot: "scout", task: "second", after: [0] },
        ],
      },
      held: new Map([["first\n\nbuild the launch page", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    await until(() => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND plan_step IS NOT NULL").get();
      return row !== undefined && int(row, "n") === 1;
    }, "the first step did not start");
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "use Lead instead of Ada" }),
    );
    release();
    await untilIdle(world.db);
    const stored = await teamPost(world, teamId, "p1");
    const plan = stored.kind === "user" ? stored.teamPlan : undefined;
    expect(plan?.steps.map((step) => ({ bot: step.bot, state: step.state }))).toEqual([
      { bot: "lead", state: "done" },
      { bot: "scout", state: "done" },
    ]);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("pauses when a step fails, asks once, and resumes on the person's answer", async () => {
    const script: Script = {
      routes: {
        "ship it": { answer: "lead", work: ["ada"] },
        "use the staging database": { answer: "lead" },
      },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "ship it");

    const paused = await teamPost(world, teamId, "p1");
    const pausedPlan = paused.kind === "user" ? paused.teamPlan : undefined;
    expect(pausedPlan).toMatchObject({ state: "paused", asked: true });
    expect(pausedPlan?.steps.map((step) => step.state)).toEqual(["blocked"]);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);

    script.failWorkers?.clear();
    await post(world, teamId, "p2", "use the staging database");
    const resumed = await teamPost(world, teamId, "p1");
    const resumedPlan = resumed.kind === "user" ? resumed.teamPlan : undefined;
    expect(resumedPlan).toMatchObject({ state: "done" });
    expect(resumedPlan?.steps.map((step) => step.state)).toEqual(["done"]);
    expect(resumedPlan?.steps[0]?.resume).toContain("use the staging database");
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead", "answer from Lead"]);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaRows = (await read(world.a, adaSeat)).messages.filter((row) => row.kind === "user");
    expect(adaRows).toHaveLength(2);
    const resumedInput = adaRows[1]?.kind === "user" ? adaRows[1].text : "";
    expect(resumedInput).toContain("The person's answer");
    expect(resumedInput).toContain("use the staging database");
    expect(resumedInput).not.toContain("ship it");
    const turnsBefore = turnsIn(world.db, adaSeat);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "use the staging database" }),
    );
    await untilIdle(world.db);
    expect(turnsIn(world.db, adaSeat)).toBe(turnsBefore);
    expect((await read(world.a, adaSeat)).messages.filter((row) => row.kind === "user")).toHaveLength(2);
  });

  it("routes an explicit @mention normally instead of resuming a paused team plan", async () => {
    const script: Script = {
      routes: {
        "ship it": { answer: "scout", work: ["ada"], inScope: [] },
        "@lead check the roadmap": { answer: "lead" },
        "use the staging database": { answer: "lead" },
      },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "ship it");

    const paused = await teamPost(world, teamId, "p1");
    expect(paused.kind === "user" ? paused.teamPlan : undefined).toMatchObject({ state: "paused", asked: true });
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaTurnsBefore = turnsIn(world.db, adaSeat);

    await post(world, teamId, "p2", "@lead check the roadmap");
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "lead", role: "answer" }]);
    expect(turnsIn(world.db, adaSeat)).toBe(adaTurnsBefore);
    const leadSeat = await seatId(world.a, teamId, "lead");
    expect(assistantTexts(await read(world.a, leadSeat))).toEqual(["answer from Lead"]);
    const stillPaused = await teamPost(world, teamId, "p1");
    expect(stillPaused.kind === "user" ? stillPaused.teamPlan : undefined).toMatchObject({ state: "paused", asked: true });

    script.failWorkers?.clear();
    await post(world, teamId, "p3", "use the staging database");
    const resumed = await teamPost(world, teamId, "p1");
    expect(resumed.kind === "user" ? resumed.teamPlan : undefined).toMatchObject({ state: "done" });
  });

  it("routes a quoted reply to an unrelated bot message instead of resuming a paused team plan", async () => {
    const script: Script = {
      routes: {
        "@scout give status": { answer: "scout" },
        "ship it": { answer: "lead", work: ["ada"], inScope: [] },
        "can you expand on that?": { answer: "scout" },
      },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p0", "@scout give status");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const scoutReply = (await read(world.a, scoutSeat)).messages.find((row) => row.kind === "assistant");
    expect(scoutReply).toBeDefined();

    await post(world, teamId, "p1", "ship it");
    const paused = await teamPost(world, teamId, "p1");
    expect(paused.kind === "user" ? paused.teamPlan : undefined).toMatchObject({
      state: "paused",
      asked: true,
    });
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaTurnsBefore = turnsIn(world.db, adaSeat);

    await post(world, teamId, "p2", "can you expand on that?", scoutReply?.id);
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);
    expect(turnsIn(world.db, adaSeat)).toBe(adaTurnsBefore);
    const stillPaused = await teamPost(world, teamId, "p1");
    expect(stillPaused.kind === "user" ? stillPaused.teamPlan : undefined).toMatchObject({ state: "paused", asked: true });
  });
});

describe("team plan pause gate and expiry", () => {
  async function pausedWorld(): Promise<{ world: World; teamId: string; script: Script }> {
    const script: Script = {
      routes: {
        "ship it": { answer: "lead", work: ["ada"], inScope: [] },
        "new topic": { answer: "scout" },
        "use the staging database": { answer: "lead" },
      },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "ship it");
    const paused = await teamPost(world, teamId, "p1");
    expect(paused.kind === "user" ? paused.teamPlan : undefined).toMatchObject({ state: "paused", asked: true });
    return { world, teamId, script };
  }

  it("sets pausedAt on pause and clears it on resume", async () => {
    const { world, teamId, script } = await pausedWorld();
    const paused = await teamPost(world, teamId, "p1");
    const pausedPlan = paused.kind === "user" ? paused.teamPlan : undefined;
    expect(pausedPlan?.pausedAt).toEqual(expect.any(String));
    expect(Number.isFinite(Date.parse(pausedPlan?.pausedAt ?? ""))).toBe(true);
    script.failWorkers?.clear();
    await post(world, teamId, "p2", "use the staging database");
    const resumed = await teamPost(world, teamId, "p1");
    const resumedPlan = resumed.kind === "user" ? resumed.teamPlan : undefined;
    expect(resumedPlan).toMatchObject({ state: "done" });
    expect(resumedPlan?.pausedAt).toBeUndefined();
  });

  it("resumes on a direct reply to the ask turn message", async () => {
    const { world, teamId, script } = await pausedWorld();
    const paused = await teamPost(world, teamId, "p1");
    const plan = paused.kind === "user" ? paused.teamPlan : undefined;
    expect(plan?.askTurn).toEqual(expect.any(String));
    const askMessage = (await read(world.a, teamId)).messages.find(
      (message) => message.kind === "assistant" && message.turn === plan?.askTurn,
    );
    expect(askMessage).toBeDefined();
    if (askMessage === undefined) throw new Error("no ask message");
    script.failWorkers?.clear();
    await post(world, teamId, "p2", "use the staging database", askMessage.id);
    const resumed = await teamPost(world, teamId, "p1");
    expect(resumed.kind === "user" ? resumed.teamPlan?.state : undefined).toBe("done");
  });

  it("resumes on a direct reply to a blocked step's turn", async () => {
    const { world, teamId, script } = await pausedWorld();
    const paused = await teamPost(world, teamId, "p1");
    const plan = paused.kind === "user" ? paused.teamPlan : undefined;
    const stepTurn = plan?.steps[0]?.turn;
    expect(stepTurn).toEqual(expect.any(String));
    if (stepTurn === undefined) throw new Error("no blocked step turn");
    const stepMessage = world.db
      .prepare("SELECT id FROM messages WHERE turn_id = ? AND kind = 'user' ORDER BY rowid LIMIT 1")
      .get(stepTurn);
    expect(stepMessage).toBeDefined();
    if (stepMessage === undefined) throw new Error("no blocked step message");
    script.failWorkers?.clear();
    await post(world, teamId, "p2", "use the staging database", text(stepMessage, "id"));
    const resumed = await teamPost(world, teamId, "p1");
    expect(resumed.kind === "user" ? resumed.teamPlan?.state : undefined).toBe("done");
  });

  it("expires a paused plan after the TTL, clears pausedAt, and routes the post normally", async () => {
    const { world, teamId } = await pausedWorld();
    const old = new Date(Date.now() - TEAM_PLAN_PAUSED_TTL_MS - 1000).toISOString();
    world.db.prepare("UPDATE messages SET data = json_set(data, '$.teamPlan.pausedAt', ?) WHERE id = 'p1'").run(old);
    await post(world, teamId, "p2", "new topic");
    const stopped = await teamPost(world, teamId, "p1");
    const plan = stopped.kind === "user" ? stopped.teamPlan : undefined;
    expect(plan?.state).toBe("stopped");
    expect(plan?.pausedAt).toBeUndefined();
    expect(plan?.steps.map((step) => step.state)).toEqual(["blocked"]);
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);
  });

  it("treats a paused plan without pausedAt as expired and routes normally", async () => {
    const { world, teamId } = await pausedWorld();
    world.db.prepare("UPDATE messages SET data = json_remove(data, '$.teamPlan.pausedAt') WHERE id = 'p1'").run();
    await post(world, teamId, "p2", "new topic");
    const stopped = await teamPost(world, teamId, "p1");
    expect(stopped.kind === "user" ? stopped.teamPlan?.state : undefined).toBe("stopped");
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);
  });

  it("expires a paused plan when the new post has an attachment and routes normally", async () => {
    const { world, teamId } = await pausedWorld();
    const file = screenshot(world, teamId);
    ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "p2",
        text: "use the staging database",
        attachments: [file],
      }),
    );
    await untilIdle(world.db);
    const stopped = await teamPost(world, teamId, "p1");
    const plan = stopped.kind === "user" ? stopped.teamPlan : undefined;
    expect(plan?.state).toBe("stopped");
    expect(plan?.pausedAt).toBeUndefined();
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "lead", role: "answer" }]);
  });

  it("expires a paused plan from the scheduler at the deadline and not before", async () => {
    const { world, teamId } = await pausedWorld();
    const paused = await teamPost(world, teamId, "p1");
    const plan = paused.kind === "user" ? paused.teamPlan : undefined;
    const deadline = Date.parse(plan?.pausedAt ?? "") + TEAM_PLAN_PAUSED_TTL_MS;
    let nowMs = deadline;
    const host = { db: world.db, now: () => new Date(nowMs), hub: { flush: () => undefined } } as unknown as LoopHost;
    const job = teamPlanExpiryJob(host);
    expect(job.next()?.getTime()).toBe(deadline);
    nowMs = deadline - 1;
    job.run();
    const before = await teamPost(world, teamId, "p1");
    expect(before.kind === "user" ? before.teamPlan?.state : undefined).toBe("paused");
    nowMs = deadline;
    job.run();
    const after = await teamPost(world, teamId, "p1");
    expect(after.kind === "user" ? after.teamPlan?.state : undefined).toBe("stopped");
    expect(job.next()).toBeNull();
  });
});

describe("team plan cancel", () => {
  it("stops a paused plan and is idempotent", async () => {
    const script: Script = {
      routes: { "ship it": { answer: "lead", work: ["ada"], inScope: [] } },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "ship it");
    const paused = await teamPost(world, teamId, "p1");
    expect(paused.kind === "user" ? paused.teamPlan?.state : undefined).toBe("paused");
    const first = ok<"team.plan.cancel">(await world.a.call("team.plan.cancel", { post: "p1", key: "k-cancel-1" }));
    expect(first).toEqual({});
    const stopped = await teamPost(world, teamId, "p1");
    const plan = stopped.kind === "user" ? stopped.teamPlan : undefined;
    expect(plan?.state).toBe("stopped");
    expect(plan?.pausedAt).toBeUndefined();
    expect(plan?.steps.map((step) => step.state)).toEqual(["blocked"]);
    const again = ok<"team.plan.cancel">(await world.a.call("team.plan.cancel", { post: "p1", key: "k-cancel-2" }));
    expect(again).toEqual({});
    const unchanged = await teamPost(world, teamId, "p1");
    expect(unchanged.kind === "user" ? unchanged.teamPlan?.state : undefined).toBe("stopped");
  });

  it("stops a running plan and withdraws its running step", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "build the launch page": { answer: "lead", work: ["ada"] } },
      reader: "",
      worker: "ok",
      plans: { "build the launch page": [{ bot: "ada", task: "work", after: [] }] },
      held: new Map([["work\n\nbuild the launch page", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "build the launch page" }),
    );
    await until(() => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE team_post_id = 'p1' AND plan_step IS NOT NULL").get();
      return row !== undefined && int(row, "n") === 1;
    }, "the step did not start");
    ok<"team.plan.cancel">(await world.a.call("team.plan.cancel", { post: "p1", key: "k-cancel-run" }));
    release();
    await untilIdle(world.db);
    const stopped = await teamPost(world, teamId, "p1");
    const plan = stopped.kind === "user" ? stopped.teamPlan : undefined;
    expect(plan?.state).toBe("stopped");
    expect(plan?.steps.map((step) => step.state)).toEqual(["blocked"]);
    expect(plan?.steps[0]?.error).toBe("stopped");
    const stepTurn = world.db
      .prepare("SELECT status FROM turns WHERE team_post_id = 'p1' AND plan_step IS NOT NULL")
      .get();
    expect(stepTurn).toEqual({ status: "stopped" });
  });

  it("rejects unknown posts and posts outside a team conversation", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    await launchTeam(world);
    const missing = await world.a.call("team.plan.cancel", { post: "missing", key: "k-cancel-missing" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");
    const conversations = world.db
      .prepare("SELECT id FROM conversations WHERE kind = 'main' ORDER BY created_at, id LIMIT 1")
      .get();
    if (conversations === undefined) throw new Error("no main conversation");
    const main = text(conversations, "id");
    insertMessageRow(world, {
      id: "main-msg",
      conversation: main,
      kind: "user",
      text: "hello",
      at: new Date().toISOString(),
    });
    const notTeam = await world.a.call("team.plan.cancel", { post: "main-msg", key: "k-cancel-main" });
    expect(notTeam.ok).toBe(false);
    if (!notTeam.ok) expect(notTeam.error.code).toBe("not_found");
  });
});

describe("unhandled team answer recovery", () => {
  it("wakes the leader once after a member answer turn errors", async () => {
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      failAnswers: new Set(["Ada"]),
      usage: { input: 10, output: 5 },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada check");
    const adaTurn = turnFor(world.db, "p1", "ada");
    const recovery = recoveryOf(world, "p1");
    expect(recovery).toMatchObject({ turn: adaTurn.id, bot: "ada" });
    expect((recovery?.reason ?? "").length).toBeGreaterThan(0);
    expect(recovery?.wakeTurn).toEqual(expect.any(String));
    const wake = world.db
      .prepare("SELECT conversation_id, trigger, team_post_id FROM turns WHERE id = ?")
      .get(recovery?.wakeTurn ?? "");
    expect(wake).toEqual({ conversation_id: teamId, trigger: "wake", team_post_id: "p1" });
    const prompts = recoveryRequests(world);
    expect(prompts).toHaveLength(1);
    const prompt = userTexts(prompts[0]).join("\n");
    expect(prompt).toContain("@ada check");
    expect(prompt).toContain("Ada");
    expect(prompt).toContain(recovery?.reason ?? "");
    expect(prompt).toContain("one reply");
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
    const usage = world.db
      .prepare("SELECT count(*) AS n FROM model_usage WHERE team_post_id = 'p1' AND turn_id = ?")
      .get(recovery?.wakeTurn ?? "");
    expect(usage).toEqual({ n: 1 });
  });

  it("wakes the leader after an explicitly mentioned member answers out of scope and hides the marker reply", async () => {
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      replies: { Ada: "[out-of-scope] Scout owns this." },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada check");
    const adaSeat = await seatId(world.a, teamId, "ada");
    expect(assistantTexts(await read(world.a, adaSeat))).toEqual([]);
    const adaTurn = turnFor(world.db, "p1", "ada");
    const adaAnswer = world.db.prepare("SELECT answer FROM turns WHERE id = ?").get(adaTurn.id);
    expect(adaAnswer).toEqual({ answer: "[out-of-scope] Scout owns this." });
    const recovery = recoveryOf(world, "p1");
    expect(recovery).toMatchObject({ turn: adaTurn.id, bot: "ada" });
    expect(recovery?.reason ?? "").toContain("[out-of-scope] Scout owns this.");
    const prompt = userTexts(recoveryRequests(world)[0]).join("\n");
    expect(prompt).toContain("@ada check");
    expect(prompt).toContain("[out-of-scope] Scout owns this.");
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
    expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "ada", role: "answer" }]);
    expect(
      ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1")?.corrections,
    ).toEqual([]);
  });

  it("wakes the leader after a member answer turn is stopped", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      held: new Map([["@ada check", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "@ada check" }));
    await until(() => world.turnRequests.some((request) => userTexts(request).at(-1) === "@ada check"), "ada turn did not start");
    const adaSeat = await seatId(world.a, teamId, "ada");
    ok<"conversation.stop">(await world.a.call("conversation.stop", { conversation: adaSeat, key: "k-stop" }));
    release();
    await untilIdle(world.db);
    const recovery = recoveryOf(world, "p1");
    expect(recovery).toMatchObject({ bot: "ada" });
    expect(recovery?.reason ?? "").toContain("Stopped");
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("wakes the leader after a member answer turn is interrupted", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      held: new Map([["@ada check", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "@ada check" }));
    await until(() => world.turnRequests.some((request) => userTexts(request).at(-1) === "@ada check"), "ada turn did not start");
    const adaSeat = await seatId(world.a, teamId, "ada");
    ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaSeat,
        id: "ada-next",
        text: "new message",
        interrupt: true,
      }),
    );
    release();
    await untilIdle(world.db);
    const recovery = recoveryOf(world, "p1");
    expect(recovery).toMatchObject({ bot: "ada" });
    expect(recovery?.reason ?? "").toContain("Interrupted");
    expect(assistantTexts(await read(world.a, teamId))).toContain("answer from Lead");
  });

  it("skips recovery for the leader's own answer", async () => {
    const script: Script = {
      routes: { "@lead check": { answer: "lead" } },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@lead check");
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
    const leadSeat = await seatId(world.a, teamId, "lead");
    expect(assistantTexts(await read(world.a, leadSeat))).toEqual(["answer from Lead"]);
  });

  it("skips recovery when the member handed the post off", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      held: new Map([["@ada check", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "@ada check" }));
    await until(() => world.turnRequests.some((request) => userTexts(request).at(-1) === "@ada check"), "ada turn did not start");
    const adaTurn = turnFor(world.db, "p1", "ada");
    const env = turnToken(adaTurn.id, "ada", adaTurn.conversation);
    await callMethod(world.daemon.socketPath, "team.handoff", { bot: "Scout", key: "k-handoff-recovery" }, undefined, env);
    release();
    await untilIdle(world.db);
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
  });

  it("skips recovery for a plan step", async () => {
    const script: Script = {
      routes: { "ship it": { answer: "lead", work: ["ada"], inScope: [] } },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "ship it");
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
  });

  it("sends at most one recovery notice per post", async () => {
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      failAnswers: new Set(["Ada", "Scout"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada check");
    const first = recoveryOf(world, "p1");
    expect(first).toMatchObject({ bot: "ada" });
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-reroute-recovery" }));
    await untilIdle(world.db);
    const second = recoveryOf(world, "p1");
    expect(second).toEqual(first);
    expect(recoveryRequests(world)).toHaveLength(1);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("skips recovery when another member already replied to the post", async () => {
    const script: Script = {
      routes: { "@ada check": { answer: "ada" } },
      reader: "",
      worker: "ok",
      failAnswers: new Set(["Ada"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    insertTurn(world, { id: "turn-scout-answer", conversation: scoutSeat, trigger: "user", teamPost: "p1", role: "answer" });
    insertMessageRow(world, {
      id: "scout-answer-msg",
      conversation: scoutSeat,
      kind: "assistant",
      bot: "scout",
      text: "Scout already answered.",
      data: { post: "reply", attachments: [], model: null },
      turn: "turn-scout-answer",
      at: new Date().toISOString(),
    });
    await post(world, teamId, "p1", "@ada check");
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
  });
});

describe("automatic team handoff after an out-of-scope answer", () => {
  it("hands an automatically routed post to the named eligible member at once with its context", async () => {
    const script: Script = {
      routes: { "prepare the launch budget": { answer: "ada", read: ["lead"] } },
      reader: "",
      worker: "ok",
      replies: { Ada: "[out-of-scope] Scout owns this." },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "p0",
      conversation: teamId,
      kind: "user",
      text: "Earlier note",
      data: { attachments: [] },
      at: new Date(Date.now() - 1000).toISOString(),
    });
    const file = screenshot(world, teamId);
    ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "p1",
        text: "prepare the launch budget",
        attachments: [file],
        comments: [{ source: "p0", quote: "Earlier note", comment: "check the appendix too" }],
      }),
    );
    await untilIdle(world.db);
    const stored = await teamPost(world, teamId, "p1");
    expect(routeOf(stored)).toMatchObject({
      roles: [
        { bot: "scout", role: "answer" },
        { bot: "ada", role: "read" },
        { bot: "lead", role: "read" },
      ],
    });
    expect(
      ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1")?.corrections,
    ).toEqual([{ bot: "scout", at: expect.any(String) as string, source: "handoff", from: ["ada"] }]);
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["answer from Scout"]);
    const scoutRequest = world.turnRequests.find(
      (request) =>
        (request.system ?? "").includes("# Scout") &&
        userTexts(request).some((body) => body.includes("prepare the launch budget")),
    );
    const input = userTexts(scoutRequest).join("\n");
    expect(input).toContain("Earlier note");
    expect(input).toContain("check the appendix too");
    expect(input).not.toContain("[out-of-scope]");
    expect(input).not.toContain("Scout owns this");
    const scoutRow = world.db
      .prepare("SELECT data FROM messages WHERE conversation_id = ? AND kind = 'user' ORDER BY seq DESC LIMIT 1")
      .get(scoutSeat);
    const scoutData = JSON.parse(text(scoutRow ?? {}, "data")) as { attachments?: unknown };
    expect(scoutData.attachments).toEqual([file]);
  });

  it("hands off an out-of-scope answer from the leader to the named member", async () => {
    const script: Script = {
      routes: { "check the taxes": { answer: "lead" } },
      reader: "",
      worker: "ok",
      replies: { Lead: "[out-of-scope] Scout owns this." },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "check the taxes");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      roles: [
        { bot: "scout", role: "answer" },
        { bot: "lead", role: "read" },
      ],
    });
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["answer from Scout"]);
  });

  for (const line of ["[out-of-scope] I am not sure who owns this.", "[out-of-scope] Scout or Lead can take this."]) {
    it(`falls back to leader recovery when the owner is uncertain (${line})`, async () => {
      const script: Script = {
        routes: { "check the taxes": { answer: "ada" } },
        reader: "",
        worker: "ok",
        replies: { Ada: line },
      };
      const world = await boot(script);
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "check the taxes");
      const recovery = recoveryOf(world, "p1");
      expect(recovery).toMatchObject({ bot: "ada" });
      expect(recovery?.wakeTurn).toEqual(expect.any(String));
      expect(recovery?.reason ?? "").toContain(line);
      expect(recoveryRequests(world)).toHaveLength(1);
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "ada", role: "answer" }]);
      expect(
        ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1")?.corrections,
      ).toEqual([]);
      expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
    });
  }

  it("falls back to the leader instead of cycling a post back to a member that already had it", async () => {
    const script: Script = {
      routes: { "check the taxes": { answer: "ada" } },
      reader: "",
      worker: "ok",
      replies: {
        Ada: "[out-of-scope] Scout owns this.",
        Scout: "[out-of-scope] Ada owns this.",
      },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "check the taxes");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      roles: [
        { bot: "scout", role: "answer" },
        { bot: "ada", role: "read" },
      ],
    });
    expect(
      ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1")?.corrections,
    ).toHaveLength(1);
    const recovery = recoveryOf(world, "p1");
    expect(recovery).toMatchObject({ bot: "scout" });
    expect(recovery?.reason ?? "").toContain("[out-of-scope] Ada owns this.");
    expect(recoveryRequests(world)).toHaveLength(1);
    expect(seatTurns(world.db, teamId, "ada")).toBe(1);
    expect(seatTurns(world.db, teamId, "scout")).toBe(1);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });

  it("chains to another eligible member without giving the post to a member twice", async () => {
    const script: Script = {
      routes: { "audit the invoices": { answer: "ada" } },
      reader: "",
      worker: "ok",
      replies: {
        Ada: "[out-of-scope] Scout owns this.",
        Scout: "[out-of-scope] Lead owns this.",
      },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "audit the invoices");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      roles: [
        { bot: "lead", role: "answer" },
        { bot: "scout", role: "read" },
        { bot: "ada", role: "read" },
      ],
    });
    const corrections = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find(
      (entry) => entry.post === "p1",
    )?.corrections;
    expect(corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string, source: "handoff", from: ["ada"] },
      { bot: "lead", at: expect.any(String) as string, source: "handoff", from: ["scout"] },
    ]);
    expect(recoveryOf(world, "p1")).toBeNull();
    expect(recoveryRequests(world)).toHaveLength(0);
    expect(seatTurns(world.db, teamId, "ada")).toBe(1);
    expect(seatTurns(world.db, teamId, "scout")).toBe(1);
    expect(seatTurns(world.db, teamId, "lead")).toBe(1);
    const leadSeat = await seatId(world.a, teamId, "lead");
    expect(assistantTexts(await read(world.a, leadSeat))).toEqual(["answer from Lead"]);
  });

  it("keeps a manual reroute and does not auto hand off a stale out-of-scope answer", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "check the taxes": { answer: "ada" } },
      reader: "",
      worker: "ok",
      replies: {
        Ada: "[out-of-scope] Scout owns this.",
        Scout: "[out-of-scope] Lead owns this.",
      },
      heldBy: new Map([["Ada", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "check the taxes" }));
    await until(
      () =>
        world.turnRequests.some(
          (request) => (request.system ?? "").includes("# Ada") && userTexts(request).some((body) => body.includes("check the taxes")),
        ),
      "ada turn did not start",
    );
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-manual" }));
    await until(() => recoveryRequests(world).length > 0, "leader recovery did not start");
    release();
    await untilIdle(world.db);
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      roles: [
        { bot: "scout", role: "answer" },
        { bot: "ada", role: "read" },
      ],
    });
    expect(
      ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1")?.corrections,
    ).toEqual([{ bot: "scout", at: expect.any(String) as string, source: "reroute", from: ["ada"] }]);
    expect(recoveryOf(world, "p1")).toMatchObject({ bot: "scout" });
    expect(recoveryRequests(world)).toHaveLength(1);
    expect(seatTurns(world.db, teamId, "ada")).toBe(1);
    expect(seatTurns(world.db, teamId, "scout")).toBe(1);
    expect(assistantTexts(await read(world.a, teamId))).toEqual(["answer from Lead"]);
  });
});

describe("TypeSafe key", () => {
  const KEY = "test-typesafe-key-0042abcd";
  const BAD = "test-typesafe-key-refused9";

  function keyedJev(script: Script, refused: Set<string>, keys: string[]): (key: string) => JevClient {
    return (key) => {
      keys.push(key);
      if (refused.has(key)) {
        return { ask: () => Promise.reject(new AuthenticationError(401, {}, new Headers(), `401 invalid api key ${key}`)) };
      }
      return {
        ask: (state, questions, signal) =>
          "check" in questions
            ? Promise.resolve({ answers: { check: { noul: 0.9 } }, model: "jev-test", usage: { input: 1, output: 1 } })
            : fakeJev(script, []).ask(state, questions, signal),
      };
    };
  }

  it("routes the next post with Jev after typesafe.set and with the leader after typesafe.remove", async () => {
    const script: Script = { routes: { ...CONTEXT_ROUTES }, reader: "", worker: "ok" };
    const world = await boot(script);
    await unlock(world);
    const keys: string[] = [];
    setTeamRouters({ jev: keyedJev(script, new Set(), keys) });
    const teamId = await launchTeam(world);
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toEqual({ status: "none" });

    const saved = ok<"typesafe.set">(await world.a.call("typesafe.set", { apiKey: KEY }));
    expect(saved).toMatchObject({ status: "set", last4: "abcd" });
    expect(typeof saved.checkedAt).toBe("string");
    expect(keys).toEqual([KEY]);
    await post(world, teamId, "p1", "@ada can you check the plan?");
    expect(routeOf(await teamPost(world, teamId, "p1")).backend).toBe("jev");
    expect(keys).toEqual([KEY, KEY]);

    expect(ok<"typesafe.remove">(await world.a.call("typesafe.remove", {}))).toEqual({ status: "none" });
    await post(world, teamId, "p2", "what is next for the launch?");
    expect(routeOf(await teamPost(world, teamId, "p2")).backend).toBe("leader");
    expect(keys).toHaveLength(2);
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toEqual({ status: "none" });
    expect(stored(world, KEY)).toBe(false);
  });

  it("saves nothing for a refused key, and marks a stored key invalid when a check or a route is refused", async () => {
    const script: Script = { routes: { ...CONTEXT_ROUTES }, reader: "", worker: "ok" };
    const world = await boot(script);
    await unlock(world);
    const refused = new Set([BAD]);
    setTeamRouters({ jev: keyedJev(script, refused, []) });
    const teamId = await launchTeam(world);

    const rejected = await world.a.call("typesafe.set", { apiKey: BAD });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) throw new Error("set should fail");
    expect(rejected.error.code).toBe("invalid_params");
    expect(rejected.error.message).toMatch(/^TypeSafe refused the key: .*Nothing was saved\.$/);
    expect(rejected.error.message).not.toContain(BAD);
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toEqual({ status: "none" });
    const noKey = await world.a.call("typesafe.test", {});
    expect(noKey.ok ? null : noKey.error.code).toBe("invalid_params");

    ok<"typesafe.set">(await world.a.call("typesafe.set", { apiKey: KEY }));
    refused.add(KEY);
    expect(ok<"typesafe.test">(await world.a.call("typesafe.test", {}))).toEqual({ status: "invalid", last4: "abcd" });
    refused.delete(KEY);
    expect(ok<"typesafe.test">(await world.a.call("typesafe.test", {}))).toMatchObject({ status: "set", last4: "abcd" });

    refused.add(KEY);
    await post(world, teamId, "p1", "@ada can you check the plan?");
    expect(routeOf(await teamPost(world, teamId, "p1")).backend).toBe("leader");
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toEqual({ status: "invalid", last4: "abcd" });
    refused.delete(KEY);
    await post(world, teamId, "p2", "and the budget?");
    expect(routeOf(await teamPost(world, teamId, "p2")).backend).toBe("jev");
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toMatchObject({ status: "set" });

    expect(stored(world, KEY)).toBe(false);
    expect(stored(world, BAD)).toBe(false);
  });

  it("fails as unavailable without saving when TypeSafe cannot be reached", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    await unlock(world);
    setTeamRouters({ jev: (key) => ({ ask: () => Promise.reject(new Error(`connect ECONNREFUSED with ${key}`)) }) });
    const failed = await world.a.call("typesafe.set", { apiKey: KEY });
    expect(failed.ok ? null : failed.error).toEqual({ code: "unavailable", message: "TypeSafe could not be reached: connect ECONNREFUSED with ••••" });
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toEqual({ status: "none" });
  });

  it("refuses every TypeSafe method to a bot", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const conversation = ok<"bot.list">(await world.a.call("bot.list", {})).conversations.find((item) => item.bot === "ada")?.id;
    if (conversation === undefined) throw new Error("no conversation for ada");
    const turnId = randomUUID();
    turns.push(turnId);
    const env = { [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "ada", conversationId: conversation }) };
    for (const [method, params] of [
      ["typesafe.get", {}],
      ["typesafe.set", { apiKey: KEY }],
      ["typesafe.test", {}],
      ["typesafe.remove", {}],
    ] as const) {
      await expect(callMethod(world.daemon.socketPath, method, params, undefined, env)).rejects.toMatchObject({ message: "a bot cannot call this" });
    }
  });
});

describe("team route rules", () => {
  const input: TeamRouteInput = {
    post: "hi",
    leader: "lead",
    members: ["lead", "ada", "scout", "mia", "noa"].map((id) => ({ id, name: id, scope: id })),
    named: [],
    quotedAuthor: null,
    quotedAuthorName: null,
    quotedText: null,
    comments: [],
    recent: [],
  };

  it("gives one role each and caps workers at 3 and readers at 2 in router order", () => {
    expect(
      finish(
        { answer: "ada", work: ["ada", "scout"], read: ["mia", "lead", "noa"], alert: ["lead"] },
        input,
      ),
    ).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "scout", role: "work" },
      { bot: "mia", role: "read", turn: false },
      { bot: "lead", role: "read", turn: true },
    ]);
    expect(
      finish({ answer: "ada", work: [], read: ["noa", "mia", "scout", "lead"] }, input),
    ).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "noa", role: "read", turn: false },
      { bot: "mia", role: "read", turn: false },
    ]);
    expect(
      finish({ answer: null, work: ["noa", "mia", "scout", "lead"], read: [] }, input),
    ).toEqual([
      { bot: "lead", role: "work" },
      { bot: "scout", role: "work" },
      { bot: "mia", role: "work" },
    ]);
  });

  it("lets only the named members, else the quoted author, answer, and gives others no turn", () => {
    expect(
      finish(
        { answer: "lead", work: ["scout"], read: ["mia", "lead", "noa"], alert: ["lead"] },
        { ...input, named: ["noa"] },
      ),
    ).toEqual([
      { bot: "noa", role: "answer" },
      { bot: "mia", role: "read", turn: false },
      { bot: "lead", role: "read", turn: false },
    ]);
    expect(
      finish(
        { answer: "scout", work: ["scout", "ada"], read: ["lead"], alert: ["lead"] },
        { ...input, quotedAuthor: "ada" },
      ),
    ).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "lead", role: "read", turn: false },
    ]);
    expect(
      finish({ answer: "ada", work: ["ada"], read: [] }, { ...input, quotedAuthor: "ada", named: ["noa"] }),
    ).toEqual([{ bot: "noa", role: "answer" }]);
    expect(
      finish(
        { answer: "lead", work: [], read: [] },
        { ...input, named: ["ada", "scout"] },
      ),
    ).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "scout", role: "answer" },
    ]);
  });

  it("treats member bots referenced in comments as quoted authors until named members override", () => {
    const comment = (author: string, authorName: string) => ({
      author,
      authorName,
      quote: "quoted part",
      comment: "change this",
    });
    expect(
      finish({ answer: null, work: [], read: [] }, { ...input, comments: [comment("ada", "Ada")] }),
    ).toEqual([{ bot: "ada", role: "answer" }]);
    expect(
      finish(
        { answer: "lead", work: ["scout"], read: [] },
        { ...input, comments: [comment("ada", "Ada"), comment("scout", "Scout")] },
      ),
    ).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "scout", role: "answer" },
    ]);
    expect(
      finish(
        { answer: "lead", work: ["scout"], read: [] },
        { ...input, named: ["noa"], comments: [comment("ada", "Ada")] },
      ),
    ).toEqual([{ bot: "noa", role: "answer" }]);
  });

  it("folds work into the answerer when the task is inside its scope", () => {
    expect(
      finish({ answer: "ada", work: ["scout"], read: [], inScope: ["ada"] }, input),
    ).toEqual([{ bot: "ada", role: "answer" }]);
    expect(
      finish({ answer: "ada", work: ["scout"], read: [], inScope: ["scout"] }, input),
    ).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "scout", role: "work" },
    ]);
  });

  it("treats a decision with nobody, only readers, or only unknown ids as a failure", () => {
    expect(finish({ answer: null, work: [], read: [] }, input)).toBeNull();
    expect(finish({ answer: null, work: [], read: ["lead", "ada"] }, input)).toBeNull();
    expect(finish({ answer: "ghost", work: ["ghost"], read: [] }, input)).toBeNull();
  });

  it("keeps a post another member answered out of the queue and above that answer while the leader is busy", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: {
        "what is next for the launch?": { answer: "lead" },
        "start the plan and update us": { answer: "lead", work: ["ada"] },
        "draft the notes and update us": { answer: "lead", work: ["scout"] },
        "and the budget?": { answer: "lead" },
      },
      reader: "",
      worker: "Report from worker.",
      held: new Map([["what is next for the launch?", busy]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "what is next for the launch?" }));
    await until(() => world.turnRequests.length >= 1, "the leader did not start");

    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "start the plan and update us" }));
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p3", text: "draft the notes and update us" }));
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p4", text: "and the budget?" }));
    const adaSeat = await seatId(world.a, teamId, "ada");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    await until(() => turnsIn(world.db, teamId) >= 2 && answered(world.db, adaSeat) && answered(world.db, scoutSeat), "the members did not answer");

    const thread = (await read(world.a, teamId)).messages.map((row) => row.id);
    expect(thread).toEqual(expect.arrayContaining(["p2", "p3"]));
    expect(thread).not.toContain("p4");

    const queue = ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: teamId })).items;
    expect(queue.map((item) => [item.message, item.waitingFor])).toEqual([["p4", undefined]]);

    const sentAt = (await teamPost(world, teamId, "p2")).createdAt;
    const sentAlone = text(world.db.prepare("SELECT created_at FROM messages WHERE id = 'p4'").get() ?? {}, "created_at");
    release();
    await untilIdle(world.db);
    const p2After = await teamPost(world, teamId, "p2");
    expect(p2After.createdAt).toBe(sentAt);
    const adaAnswer = (await read(world.a, adaSeat)).messages.find((row) => row.kind === "assistant");
    if (adaAnswer === undefined) throw new Error("no answer from ada");
    expect(p2After.createdAt <= adaAnswer.createdAt).toBe(true);
    expect((await teamPost(world, teamId, "p4")).createdAt > sentAlone).toBe(true);
    expect(assistantTexts(await read(world.a, teamId))).toHaveLength(4);
  });

  it("keeps a queued team post out of the running seat turn and runs it once", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: {
        "@ada first post": { answer: "ada" },
        "@ada second post": { answer: "ada" },
        "@ada third post": { answer: "ada" },
      },
      reader: "",
      worker: "ok",
      held: new Map([["@ada first post", busy]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "@ada first post" }));
    await until(() => world.turnRequests.length >= 1, "ada did not start");
    const adaSeat = await seatId(world.a, teamId, "ada");
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "@ada second post" }));
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p3", text: "@ada third post" }));
    const queuedTurns = (): number => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ? AND status = 'running' AND queued = 1").get(adaSeat);
      return row === undefined ? 0 : int(row, "n");
    };
    expect(queuedTurns()).toBe(2);
    release();
    await untilIdle(world.db);
    expect(world.turnRequests).toHaveLength(3);
    const secondPrompt = JSON.stringify(world.turnRequests[1]?.messages);
    expect(secondPrompt).toContain("@ada second post");
    expect(secondPrompt).not.toContain("@ada third post");
    const thirdPrompt = JSON.stringify(world.turnRequests[2]?.messages);
    expect(thirdPrompt).toContain("@ada third post");
    const rows = world.db.prepare("SELECT status, queued FROM turns WHERE conversation_id = ? ORDER BY rowid").all(adaSeat);
    expect(rows.map((row) => [text(row, "status"), int(row, "queued")])).toEqual([
      ["done", 0],
      ["done", 0],
      ["done", 0],
    ]);
    expect(ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: adaSeat })).items).toEqual([]);
    expect(assistantTexts(await read(world.a, adaSeat))).toHaveLength(3);
  });

  it("keeps a queued team post out of the running leader turn and runs it once", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: {
        "first post": { answer: "lead" },
        "second post": { answer: "lead" },
        "third post": { answer: "lead" },
      },
      reader: "",
      worker: "ok",
      held: new Map([["first post", busy]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "first post" }));
    await until(() => world.turnRequests.length >= 1, "the leader did not start");
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "second post" }));
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p3", text: "third post" }));
    const queuedTurns = (): number => {
      const row = world.db.prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ? AND status = 'running' AND queued = 1").get(teamId);
      return row === undefined ? 0 : int(row, "n");
    };
    expect(queuedTurns()).toBe(2);
    release();
    await untilIdle(world.db);
    expect(world.turnRequests).toHaveLength(3);
    const secondPrompt = JSON.stringify(world.turnRequests[1]?.messages);
    expect(secondPrompt).toContain("second post");
    expect(secondPrompt).not.toContain("third post");
    const thirdPrompt = JSON.stringify(world.turnRequests[2]?.messages);
    expect(thirdPrompt).toContain("third post");
    const rows = world.db.prepare("SELECT status, queued FROM turns WHERE conversation_id = ? ORDER BY rowid").all(teamId);
    expect(rows.map((row) => [text(row, "status"), int(row, "queued")])).toEqual([
      ["done", 0],
      ["done", 0],
      ["done", 0],
    ]);
    expect(ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: teamId })).items).toEqual([]);
    expect(assistantTexts(await read(world.a, teamId))).toHaveLength(3);
  });

  it("keeps a team post queued between two model calls of the running seat turn out of its next call", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: {
        "@ada first post": { answer: "ada" },
        "@ada second post": { answer: "ada" },
      },
      reader: "",
      worker: "ok",
      held: new Map([["@ada first post", busy]]),
      tools: { "@ada first post": "search" },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "@ada first post" }));
    await until(() => world.turnRequests.length >= 1, "ada did not start");
    const adaSeat = await seatId(world.a, teamId, "ada");
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "@ada second post" }));
    const queued = world.db
      .prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ? AND status = 'running' AND queued = 1")
      .get(adaSeat);
    expect(queued === undefined ? 0 : int(queued, "n")).toBe(1);
    release();
    await untilIdle(world.db);
    const secondCall = world.turnRequests.find(
      (request) => userTexts(request).at(-1) === "@ada first post" && request.messages.some((message) => message.role === "tool"),
    );
    expect(secondCall).toBeDefined();
    expect(JSON.stringify(secondCall?.messages)).not.toContain("@ada second post");
    const withSecond = world.turnRequests.filter((request) => JSON.stringify(request.messages).includes("@ada second post"));
    expect(withSecond).toHaveLength(1);
    const rows = world.db.prepare("SELECT status, queued FROM turns WHERE conversation_id = ? ORDER BY rowid").all(adaSeat);
    expect(rows.map((row) => [text(row, "status"), int(row, "queued")])).toEqual([
      ["done", 0],
      ["done", 0],
    ]);
    expect(ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: adaSeat })).items).toEqual([]);
    expect(assistantTexts(await read(world.a, adaSeat))).toHaveLength(2);
  });

  it("keeps a team post queued between two model calls of the running leader turn out of its next call", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: {
        "first post": { answer: "lead" },
        "second post": { answer: "lead" },
      },
      reader: "",
      worker: "ok",
      held: new Map([["first post", busy]]),
      tools: { "first post": "search" },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "first post" }));
    await until(() => world.turnRequests.length >= 1, "the leader did not start");
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "second post" }));
    const queued = world.db
      .prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ? AND status = 'running' AND queued = 1")
      .get(teamId);
    expect(queued === undefined ? 0 : int(queued, "n")).toBe(1);
    release();
    await untilIdle(world.db);
    const secondCall = world.turnRequests.find(
      (request) => userTexts(request).at(-1) === "first post" && request.messages.some((message) => message.role === "tool"),
    );
    expect(secondCall).toBeDefined();
    expect(JSON.stringify(secondCall?.messages)).not.toContain("second post");
    const withSecond = world.turnRequests.filter((request) => JSON.stringify(request.messages).includes("second post"));
    expect(withSecond).toHaveLength(1);
    const rows = world.db.prepare("SELECT status, queued FROM turns WHERE conversation_id = ? ORDER BY rowid").all(teamId);
    expect(rows.map((row) => [text(row, "status"), int(row, "queued")])).toEqual([
      ["done", 0],
      ["done", 0],
    ]);
    expect(ok<"conversation.queue.list">(await world.a.call("conversation.queue.list", { conversation: teamId })).items).toEqual([]);
    expect(assistantTexts(await read(world.a, teamId))).toHaveLength(2);
  });
});

describe("team route log", () => {
  it("records a Jev-decided post with context, raw response, model, latency, and final roles, and stores no key", async () => {
    const script: Script = {
      routes: {
        "@ada can you check the plan?": { answer: "ada", read: ["lead"] },
        "and the budget?": { answer: "ada" },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => fakeJev(script, []) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada can you check the plan?");
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaAnswer = (await read(world.a, adaSeat)).messages.find((row) => row.kind === "assistant");
    if (adaAnswer === undefined) throw new Error("no answer from ada");
    await post(world, teamId, "p2", "and the budget?", adaAnswer.id);

    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(rows).toHaveLength(2);
    const first = rows.find((row) => row.post === "p1");
    const second = rows.find((row) => row.post === "p2");
    if (first === undefined || second === undefined) throw new Error("missing route log rows");
    expect(first).toMatchObject({
      post: "p1",
      conversation: teamId,
      backend: "jev",
      roles: [
        { bot: "ada", role: "answer" },
        { bot: "lead", role: "read" },
      ],
      corrections: [],
    });
    expect(first.updatedAt).toBe(first.createdAt);
    expect(first.context).toMatchObject({
      post: "@ada can you check the plan?",
      leader: "lead",
      named: ["ada"],
      quotedAuthor: null,
    });
    expect(first.context.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "lead", name: "Lead" }),
        expect.objectContaining({ id: "ada", name: "Ada" }),
        expect.objectContaining({ id: "scout", name: "Scout" }),
      ]),
    );
    expect(first.context.members.find((member) => member.id === "ada")?.scope.length).toBeGreaterThan(0);
    expect(first.attempts).toHaveLength(1);
    expect(first.attempts[0]).toMatchObject({ backend: "jev", model: "typesafe/jev-test", outcome: "used" });
    expect(typeof first.attempts[0]?.latencyMs).toBe("number");
    expect(typeof first.attempts[0]?.at).toBe("string");
    expect(first.attempts[0]?.response).toMatchObject({ answerer: { choice: "m1", probabilities: { m1: 0.9 } } });

    expect(second.context.quotedAuthor).toBe("ada");
    expect(second.context.recent).toEqual(
      expect.arrayContaining([expect.objectContaining({ author: "person", text: "@ada can you check the plan?" })]),
    );
    expect(stored(world, "test-not-a-key")).toBe(false);
  });

  it("records a Jev-unsure post that the leader decides", async () => {
    const script: Script = { routes: { "and the budget?": { answer: "scout" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({
      jev: () =>
        fakeJev(
          { ...script, routes: { "and the budget?": { answer: "ada", sure: false } } },
          [],
        ),
    });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");

    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row === undefined) throw new Error("no route log row");
    expect(row.backend).toBe("leader");
    expect(row.roles).toEqual([{ bot: "scout", role: "answer" }]);
    expect(row.attempts.map((attempt) => [attempt.backend, attempt.outcome])).toEqual([
      ["jev", "unsure"],
      ["leader", "used"],
    ]);
    expect(row.attempts[0]).toMatchObject({ model: "typesafe/jev-test", response: { answerer: { probabilities: { m1: 0.4 } } } });
    expect(row.attempts[1]).toMatchObject({
      model: "anthropic/model-a",
      response: { answer: "scout", answererInScope: false, work: [], read: [], alert: [] },
    });
  });

  it("records the rules fallback after both routers fail", async () => {
    const script: Script = { routes: { "and the budget?": "fail" }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => ({ ask: () => Promise.reject(new Error("TypeSafe is down")) }) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");

    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row === undefined) throw new Error("no route log row");
    expect(row.backend).toBe("rules");
    expect(row.roles).toEqual([{ bot: "lead", role: "answer" }]);
    expect(row.attempts.map((attempt) => [attempt.backend, attempt.outcome])).toEqual([
      ["jev", "failed"],
      ["leader", "failed"],
      ["rules", "used"],
    ]);
    expect(row.attempts[0]?.response).toBeNull();
    expect(row.attempts[1]?.model).toBe("anthropic/model-a");
    expect(row.attempts[2]).toMatchObject({ model: null, response: null });
  });

  it("links a reroute correction to the same row and deletes rows with the team", async () => {
    const script: Script = { routes: { "and the budget?": { answer: "ada", read: ["lead"] } }, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");
    const before = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(before).toHaveLength(1);
    const id = before[0]?.id;
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-1" }));

    const after = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id, post: "p1", conversation: teamId });
    expect(after[0]?.corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string, source: "reroute", from: ["ada"] },
    ]);
    expect(after[0]?.roles).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "lead", role: "read" },
    ]);
    expect(after[0]?.updatedAt).toBe(after[0]?.corrections[0]?.at);

    ok<"team.delete">(await world.a.call("team.delete", { id: teamId, key: "k-delete" }));
    expect(ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows).toEqual([]);
    expect(world.db.prepare("SELECT count(*) AS n FROM team_route_log").get()).toEqual({ n: 0 });
  });

  it("still routes the post when the route-log write fails", async () => {
    const script: Script = { routes: { "and the budget?": { answer: "ada" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    world.db.exec("CREATE TRIGGER route_log_fail BEFORE INSERT ON team_route_log BEGIN SELECT RAISE(ABORT, 'log down'); END;");
    await post(world, teamId, "p1", "and the budget?");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toEqual({
      backend: "leader",
      roles: [{ bot: "ada", role: "answer" }],
      done: ["ada"],
    });
    expect(world.db.prepare("SELECT count(*) AS n FROM team_route_log").get()).toEqual({ n: 0 });
  });

  it("exports rows by since as JSON, JSONL, text, and to a bot", async () => {
    const script: Script = {
      routes: { "first post": { answer: "ada" }, "second post": { answer: "scout" } },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "first post");
    await post(world, teamId, "p2", "second post");
    world.db.prepare("UPDATE team_route_log SET created_at = '2026-12-01T00:00:00.000Z', updated_at = '2026-12-01T00:00:00.000Z' WHERE post_id = 'p1'").run();
    world.db.prepare("UPDATE team_route_log SET created_at = '2026-12-10T00:00:00.000Z', updated_at = '2026-12-10T00:00:00.000Z' WHERE post_id = 'p2'").run();

    const all = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(all.map((row) => row.post)).toEqual(["p1", "p2"]);
    const filtered = ok<"team.routeLog">(
      await world.a.call("team.routeLog", { since: "2026-12-05T00:00:00.000Z" }),
    ).rows;
    expect(filtered.map((row) => row.post)).toEqual(["p2"]);

    const env = { MARU_HOME: world.dataDir };
    const json = await run(["team", "route-log", "--json"], { env, home: world.home });
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual(all);
    const jsonl = await run(["team", "route-log", "--jsonl"], { env, home: world.home });
    expect(jsonl.exitCode).toBe(0);
    expect(jsonl.stdout.trim().split("\n").map((line) => JSON.parse(line) as unknown)).toEqual(all);
    const textOut = await run(["team", "route-log"], { env, home: world.home });
    expect(textOut.exitCode).toBe(0);
    expect(textOut.stdout).toContain("p1");
    expect(textOut.stdout).toContain("p2");
    expect(textOut.stdout).toContain("leader");
    const sinceOut = await run(["team", "route-log", "--since", "2026-12-05", "--json"], { env, home: world.home });
    expect(sinceOut.exitCode).toBe(0);
    expect((JSON.parse(sinceOut.stdout) as { post: string }[]).map((row) => row.post)).toEqual(["p2"]);
    expect((await run(["team", "route-log", "--json", "--jsonl"], { env, home: world.home })).exitCode).toBe(2);
    expect((await run(["team", "route-log", "--since", "nope"], { env, home: world.home })).exitCode).toBe(2);

    const conversation = ok<"bot.list">(await world.a.call("bot.list", {})).conversations.find((item) => item.bot === "ada")?.id;
    if (conversation === undefined) throw new Error("no conversation for ada");
    const turnId = randomUUID();
    turns.push(turnId);
    const turnEnv = { [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "ada", conversationId: conversation }) };
    const botRows = (await callMethod(world.daemon.socketPath, "team.routeLog", {}, undefined, turnEnv)).rows;
    expect(botRows.map((row) => row.post)).toEqual(["p1", "p2"]);
  });
});

interface ReMentionCase {
  readonly name: string;
  readonly p1?: string;
  readonly p2: string;
  readonly afterMs: number;
  readonly replyTo?: "p1" | "lead-answer";
  readonly attachment?: boolean;
  readonly between?: boolean;
  readonly expected: boolean;
}

const RE_MENTION_CASES: readonly ReMentionCase[] = [
  { name: "@Ada upload a beta after 10 s", p2: "@Ada upload a beta", afterMs: 10_000, expected: true },
  { name: "Ada, please upload a beta after 1 min", p2: "Ada, please upload a beta", afterMs: 60_000, expected: true },
  { name: "@Ada after 20 s", p2: "@Ada", afterMs: 20_000, expected: true },
  { name: "@Ada do this replying to P1 after 20 min", p2: "@Ada do this", replyTo: "p1", afterMs: 20 * 60_000, expected: true },
  {
    name: "@Ada do this replying to Lead's answer after 20 min",
    p2: "@Ada do this",
    replyTo: "lead-answer",
    afterMs: 20 * 60_000,
    expected: true,
  },
  { name: "@Ada the sidebar flickers after 1 min", p2: "@Ada the sidebar flickers", afterMs: 60_000, expected: false },
  { name: "@Ada do this with no reply after 10 s", p2: "@Ada do this", afterMs: 10_000, expected: false },
  { name: "@Ada with a screenshot after 20 s", p2: "@Ada", attachment: true, afterMs: 20_000, expected: false },
  { name: "@Ada also test this replying to P1", p2: "@Ada also test this", replyTo: "p1", afterMs: 60_000, expected: false },
  {
    name: "@Ada what do you think replying to Lead's answer",
    p2: "@Ada what do you think of this plan?",
    replyTo: "lead-answer",
    afterMs: 60_000,
    expected: false,
  },
  { name: "@Ada @Scout upload a beta after 10 s", p2: "@Ada @Scout upload a beta", afterMs: 10_000, expected: false },
  { name: "upload a beta after 10 s", p2: "upload a beta", afterMs: 10_000, expected: false },
  { name: "@Lead upload a beta after 10 s", p2: "@Lead upload a beta", afterMs: 10_000, expected: false },
  { name: "@Ada upload a beta after P1 named Lead", p1: "@Lead upload a beta", p2: "@Ada upload a beta", afterMs: 10_000, expected: false },
  { name: "@Ada upload a beta after 6 min", p2: "@Ada upload a beta", afterMs: 6 * 60_000, expected: false },
  { name: "@Ada upload a beta with another post between", p2: "@Ada upload a beta", afterMs: 60_000, between: true, expected: false },
];

describe("routing corrections", () => {
  it.each(RE_MENTION_CASES)("records a re-mention: $name", async (item) => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", item.p1 ?? "upload a beta");
    agePost(world, "p1", item.afterMs);
    if (item.between === true) await post(world, teamId, "mid", "a different post");
    let replyTo: string | undefined;
    if (item.replyTo === "p1") {
      replyTo = "p1";
    } else if (item.replyTo === "lead-answer") {
      const leadAnswer = (await read(world.a, teamId)).messages.find((message) => message.kind === "assistant");
      if (leadAnswer === undefined) throw new Error("no answer to p1");
      replyTo = leadAnswer.id;
    }
    const attachments = item.attachment === true ? [screenshot(world, teamId)] : undefined;
    ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "p2",
        text: item.p2,
        ...(replyTo === undefined ? {} : { replyTo }),
        ...(attachments === undefined ? {} : { attachments }),
      }),
    );
    await untilIdle(world.db);
    const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1");
    if (row === undefined) throw new Error("no route log row for p1");
    if (item.expected) {
      expect(row.corrections).toEqual([
        { bot: "ada", at: expect.any(String) as string, source: "re-mention", from: ["lead"], post: "p2" },
      ]);
    } else {
      expect(row.corrections).toEqual([]);
    }
  });

  it("records one re-mention when the second post is sent twice with the same id", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "upload a beta");
    await post(world, teamId, "p2", "@Ada upload a beta");
    const again = await world.a.call("conversation.send", { conversation: teamId, id: "p2", text: "@Ada upload a beta" });
    expect(again.ok).toBe(true);
    await untilIdle(world.db);
    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(rows.find((entry) => entry.post === "p1")?.corrections).toEqual([
      { bot: "ada", at: expect.any(String) as string, source: "re-mention", from: ["lead"], post: "p2" },
    ]);
  });

  it("hands a team post over from the answering bot's turn and returns the first result for a repeated key", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = { routes: {}, reader: "", worker: "ok", held: new Map([["upload a beta", gate]]) };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "upload a beta" }));
    await until(() => world.turnRequests.some((request) => userTexts(request).at(-1) === "upload a beta"), "lead turn did not start");
    const leadTurn = turnFor(world.db, "p1", "lead");
    expect(leadTurn.conversation).toBe(teamId);
    const env = turnToken(leadTurn.id, "lead", leadTurn.conversation);
    const route = await callMethod(world.daemon.socketPath, "team.handoff", { bot: "Scout", key: "k-1" }, undefined, env);
    expect(route.roles).toEqual([
      { bot: "scout", role: "answer" },
      { bot: "lead", role: "read" },
    ]);
    expect(route.corrections).toEqual([{ bot: "scout", at: expect.any(String) as string }]);
    expect(world.db.prepare("SELECT status FROM turns WHERE id = ?").get(leadTurn.id)).toEqual({ status: "running" });
    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(rows.find((entry) => entry.post === "p1")?.corrections).toEqual([
      { bot: "scout", at: expect.any(String) as string, source: "handoff", from: ["lead"] },
    ]);
    const repeated = ok<"team.handoff">(
      await world.a.call("team.handoff", { bot: "nobody", key: "k-1" }),
    );
    expect(repeated).toEqual(route);

    release();
    await untilIdle(world.db);
    expect(assistantTexts(await read(world.a, teamId))).toEqual([]);
    const leadAnswerRow = world.db.prepare("SELECT answer FROM turns WHERE id = ?").get(leadTurn.id);
    expect(leadAnswerRow === undefined ? null : text(leadAnswerRow, "answer")).toBe("answer from Lead");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["answer from Scout"]);
    const stored = routeOf(await teamPost(world, teamId, "p1"));
    expect(stored.roles).toEqual([
      { bot: "scout", role: "answer" },
      { bot: "lead", role: "read" },
    ]);
    expect(stored.corrections).toEqual([{ bot: "scout", at: expect.any(String) as string }]);
    expect(ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1")?.corrections).toHaveLength(1);
  });

  it("keeps a handed off member's turn reply out of the team thread", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const script: Script = {
      routes: { "upload a beta": { answer: "ada" } },
      reader: "",
      worker: "ok",
      held: new Map([["upload a beta", gate]]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p1", text: "upload a beta" }));
    await until(() => world.turnRequests.some((request) => userTexts(request).at(-1) === "upload a beta"), "ada turn did not start");
    const adaTurn = turnFor(world.db, "p1", "ada");
    const env = turnToken(adaTurn.id, "ada", adaTurn.conversation);
    await callMethod(world.daemon.socketPath, "team.handoff", { bot: "Scout", key: "k-1" }, undefined, env);
    release();
    await untilIdle(world.db);
    const adaSeat = await seatId(world.a, teamId, "ada");
    expect(assistantTexts(await read(world.a, adaSeat))).toEqual([]);
    expect(assistantTexts(await read(world.a, teamId))).toEqual([]);
    const adaAnswerRow = world.db.prepare("SELECT answer FROM turns WHERE id = ?").get(adaTurn.id);
    expect(adaAnswerRow === undefined ? null : text(adaAnswerRow, "answer")).toBe("answer from Ada");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    expect(assistantTexts(await read(world.a, scoutSeat))).toEqual(["answer from Scout"]);
  });

  it("refuses team.handoff from other callers and turns, and still refuses team.reroute for bots", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "upload a beta");
    const local = await world.a.call("team.handoff", { bot: "scout", key: "k-local" });
    expect(local.ok ? null : local.error).toEqual({ code: "forbidden", message: "Use classify team reroute." });

    const leadSeat = await seatId(world.a, teamId, "lead");
    const main = ok<"bot.list">(await world.a.call("bot.list", {})).conversations.find((item) => item.bot === "lead")?.id;
    if (main === undefined) throw new Error("no main conversation for lead");
    insertTurn(world, { id: "t-plan", conversation: leadSeat, trigger: "user", teamPost: "p1", role: "answer", planStep: "s1" });
    insertTurn(world, { id: "t-read", conversation: leadSeat, trigger: "user", teamPost: "p1", role: "read" });
    insertTurn(world, { id: "t-routine", conversation: leadSeat, trigger: "routine", teamPost: "p1" });
    insertTurn(world, { id: "t-wake", conversation: leadSeat, trigger: "wake", teamPost: "p1" });
    insertTurn(world, { id: "t-main", conversation: main, trigger: "user" });
    for (const [id, conversation] of [
      ["t-plan", leadSeat],
      ["t-read", leadSeat],
      ["t-routine", leadSeat],
      ["t-wake", leadSeat],
      ["t-main", main],
    ] as const) {
      await expect(
        callMethod(world.daemon.socketPath, "team.handoff", { bot: "scout", key: `k-${id}` }, undefined, turnToken(id, "lead", conversation)),
      ).rejects.toMatchObject({ code: "forbidden", message: "Only the bot that answers a team post can hand it over." });
    }

    const leadTurn = turnFor(world.db, "p1", "lead");
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.reroute",
        { post: "p1", bot: "scout", key: "k-reroute" },
        undefined,
        turnToken(leadTurn.id, "lead", leadTurn.conversation),
      ),
    ).rejects.toMatchObject({ message: "a bot cannot call this" });

    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "ada", key: "k-ada" }));
    await untilIdle(world.db);
    const adaTurn = turnFor(world.db, "p1", "ada");
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.handoff",
        { bot: "lead", key: "k-conflict" },
        undefined,
        turnToken(adaTurn.id, "ada", adaTurn.conversation),
      ),
    ).rejects.toMatchObject({ code: "conflict", message: "Lead already had this post." });
  });

  it("refuses handing a post to the old coordinator after the coordinator changes", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "upload a beta");
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-reroute" }));
    await untilIdle(world.db);
    ok<"team.update">(await world.a.call("team.update", { id: teamId, key: "k-coord", coordinator: "ada" }));
    const scoutTurn = turnFor(world.db, "p1", "scout");
    await expect(
      callMethod(
        world.daemon.socketPath,
        "team.handoff",
        { bot: "lead", key: "k-old" },
        undefined,
        turnToken(scoutTurn.id, "scout", scoutTurn.conversation),
      ),
    ).rejects.toMatchObject({ code: "conflict", message: "Lead already had this post." });
    const moved = await callMethod(
      world.daemon.socketPath,
      "team.handoff",
      { bot: "ada", key: "k-new" },
      undefined,
      turnToken(scoutTurn.id, "scout", scoutTurn.conversation),
    );
    expect(moved.roles[0]).toEqual({ bot: "ada", role: "answer" });
    await untilIdle(world.db);
  });

  it("still posts, reroutes, and hands off when the route-log update fails", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    world.db.exec("CREATE TRIGGER route_log_update_fail BEFORE UPDATE ON team_route_log BEGIN SELECT RAISE(ABORT, 'log down'); END;");
    await post(world, teamId, "p1", "upload a beta");
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-reroute" }));
    await untilIdle(world.db);
    expect(routeOf(await teamPost(world, teamId, "p1")).roles[0]).toEqual({ bot: "scout", role: "answer" });
    await post(world, teamId, "p2", "second task");
    const leadTurn = turnFor(world.db, "p2", "lead");
    const handed = await callMethod(
      world.daemon.socketPath,
      "team.handoff",
      { bot: "ada", key: "k-handoff" },
      undefined,
      turnToken(leadTurn.id, "lead", leadTurn.conversation),
    );
    expect(handed.roles).toEqual([
      { bot: "ada", role: "answer" },
      { bot: "lead", role: "read" },
    ]);
    await untilIdle(world.db);
    await post(world, teamId, "p3", "upload a beta");
    await post(world, teamId, "p4", "@Ada upload a beta");
    expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "ada", role: "answer" }]);
    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    expect(rows.map((row) => row.post)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(rows.every((row) => row.corrections.length === 0)).toBe(true);
  });

  it("shows the handoff note only on answering turns", async () => {
    const script: Script = {
      routes: {
        "upload a beta": { answer: "lead" },
        "@ada check": { answer: "ada" },
        "ship it": { answer: "ada", read: ["lead"], alert: ["lead"], work: ["scout"] },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "upload a beta");
    await post(world, teamId, "p2", "@ada check");
    await post(world, teamId, "p3", "ship it");
    const handoffNotes = world.turnRequests.filter((request) => request.note?.includes(TEAM_ANSWER_NOTE) === true);
    expect(handoffNotes.length).toBeGreaterThanOrEqual(2);
    const readRequest = world.turnRequests.find((request) => request.note?.includes("shared with you for context only") === true);
    expect(readRequest?.note).not.toContain("classify team handoff");
    const workRequest = world.turnRequests.find((request) => request.note?.includes("start or continue a task") === true);
    expect(workRequest?.note).not.toContain("classify team handoff");
  });
});

describe("routing rules input", () => {
  const BASE_ANSWER_QUESTION =
    "Which member should answer this post in the thread? A follow-up goes to the member the person has been talking to. A post about one member's area goes to that member. Small talk, greetings and general questions go to the leader, Lead. When the post chooses an option from a pending choice card (a thread line marked (choice)), choose the member named in that option or whose SOUL In scope covers the option's action, never the member who posted the choice card. When the post asks to build, release, deploy, or implement or change UI or app behavior, choose the specialist whose SOUL In scope covers that work, not the leader; the leader's overlapping scope does not make it the specialist. The member who answers also does the work when the task is inside its SOUL In scope; only split work to another member when the task is outside the answerer's scope.";
  const RULES_SENTENCE =
    " routingRules are this team's rules: a post like postsLike goes to answeredBy, even when another member's scope fits or another member spoke last, unless the post only continues the current exchange.";
  const CORRECTIONS_SENTENCE =
    " corrections are recent posts that went to the wrong member, routedTo, and should have gone to shouldBe. Treat a similar post the same way.";
  const ACTIVITY_SENTENCE =
    " Use currentWork and lastMessage to pick the member whose work or last message a post continues; named members, a quoted reply and routing rules win in that order.";
  const LEADER_RULE_LINE =
    "When routing rules are listed, a post like a rule goes to that rule's member, even when another member's scope fits or another member spoke last, unless the post only continues the current exchange. Treat a post like a past correction the same way.";

  interface Capture {
    state?: Record<string, unknown>;
    questions?: Record<string, { instructions?: unknown }>;
  }

  function capturingJev(capture: Capture): JevClient {
    return {
      ask(state, questions) {
        capture.state = state;
        capture.questions = questions;
        return Promise.resolve({
          answers: { answerer: { choice: "m0", probabilities: { m0: 0.4 } } },
          model: "jev-test",
          usage: { input: 1, output: 1 },
        });
      },
    };
  }

  for (const backend of ["jev", "leader", "rules"] as const) {
    it(`routes a similar post by a learned rule in ${backend} after one correction`, async () => {
      const script: Script = { routes: {}, reader: "", worker: "ok", routingAware: backend !== "rules" };
      const world = await boot(script);
      const seen: object[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, seen) });
      } else if (backend === "rules") {
        await storeKey(world);
        setTeamRouters({ jev: () => ({ ask: () => Promise.reject(new Error("TypeSafe is down")) }) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "upload a beta");
      expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
        backend,
        roles: [{ bot: "lead", role: "answer" }],
      });
      ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "ada", key: "k-reroute" }));
      await untilIdle(world.db);
      await routingLearned(world.db);
      await post(world, teamId, "p2", "upload the beta build");
      expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
        backend,
        roles: [{ bot: "ada", role: "answer" }],
      });
      const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p2");
      if (row === undefined) throw new Error("no route log row for p2");
      expect(row.context.routing).toEqual({
        rules: [{ about: "upload, beta", bot: "ada" }],
        corrections: [{ post: "upload a beta", from: ["lead"], bot: "ada" }],
      });
      if (backend === "rules") {
        expect(row.attempts.at(-1)).toMatchObject({
          backend: "rules",
          response: { matched: "rule", about: "upload, beta", bot: "ada" },
        });
      }
      if (backend === "jev") {
        expect(seen.at(-1)).toMatchObject({
          routingRules: [{ postsLike: "upload, beta", answeredBy: "Ada" }],
          corrections: [{ post: "upload a beta", routedTo: "Lead", shouldBe: "Ada" }],
        });
      }
    });

    it(`keeps named and quoted members ahead of routing rules in ${backend}`, async () => {
      const script: Script = { routes: {}, reader: "", worker: "ok", routingAware: backend !== "rules" };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      } else if (backend === "rules") {
        await storeKey(world);
        setTeamRouters({ jev: () => ({ ask: () => Promise.reject(new Error("TypeSafe is down")) }) });
      }
      const teamId = await launchTeam(world);
      ok<"team.routing.change">(
        await world.a.call("team.routing.change", {
          op: "add",
          key: "k-rule",
          team: teamId,
          about: "upload a beta",
          bot: "Ada",
        }),
      );
      await post(world, teamId, "p1", "@Scout upload the beta build");
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "scout", role: "answer" }]);
      const scoutSeat = await seatId(world.a, teamId, "scout");
      const scoutAnswer = (await read(world.a, scoutSeat)).messages.find((row) => row.kind === "assistant");
      if (scoutAnswer === undefined) throw new Error("no answer from scout");
      await post(world, teamId, "p2", "upload the beta build", scoutAnswer.id);
      expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);
      await post(world, teamId, "p3", "what is the weather tomorrow?");
      expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "lead", role: "answer" }]);
    });
  }

  it("matches varied posts with a keyword pattern and keeps named, quoted, partial, and follow-up posts out", async () => {
    const script: Script = { routes: {}, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    setTeamRouters({ jev: () => ({ ask: () => Promise.reject(new Error("TypeSafe is down")) }) });
    const teamId = await launchTeam(world);
    ok<"team.routing.change">(
      await world.a.call("team.routing.change", {
        op: "add",
        key: "k-rule",
        team: teamId,
        about: "screen, display, bug, layout",
        bot: "Ada",
      }),
    );
    await post(world, teamId, "p1", "the settings screen has a layout bug");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "ada", role: "answer" }],
    });
    expect(world.routerPrompts.at(-1)).toContain(
      '- Posts matching keywords "screen, display, bug, layout" are answered by Ada (id ada)',
    );
    await post(world, teamId, "p2", "the display layout is off on narrow windows");
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "ada", role: "answer" }]);
    await post(world, teamId, "p3", "@Scout the screen layout bug blocks release");
    expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "scout", role: "answer" }]);
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const scoutAnswer = (await read(world.a, scoutSeat)).messages.find((row) => row.kind === "assistant");
    if (scoutAnswer === undefined) throw new Error("no answer from scout");
    await post(world, teamId, "p4", "screen display bug needs a fix", scoutAnswer.id);
    expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "scout", role: "answer" }]);
    await post(world, teamId, "p5", "screen");
    expect(routeOf(await teamPost(world, teamId, "p5")).roles).toEqual([{ bot: "lead", role: "answer" }]);
    await post(world, teamId, "p6", "what is the weather tomorrow?");
    expect(routeOf(await teamPost(world, teamId, "p6")).roles).toEqual([{ bot: "lead", role: "answer" }]);
    await post(world, teamId, "p7", "go on");
    expect(routeOf(await teamPost(world, teamId, "p7")).roles).toEqual([{ bot: "lead", role: "answer" }]);
  });

  it("leaves the request of today unchanged when there are no rules or corrections", async () => {
    const script: Script = { routes: { "hello there": { answer: "lead" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    const capture: Capture = {};
    setTeamRouters({ jev: () => capturingJev(capture) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "hello there");
    const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
    const row = rows.find((entry) => entry.post === "p1");
    if (row === undefined) throw new Error("no route log row for p1");
    expect(Object.keys(capture.state ?? {}).sort()).toEqual(["members", "named", "post", "quoted", "thread"]);
    expect(capture.state).toEqual({
      post: row.context.post,
      thread: row.context.recent.map((line) => ({ author: line.author, text: line.text })),
      named: [],
      quoted: null,
      members: row.context.members.map((member, index) => ({
        key: `m${String(index)}`,
        name: member.name,
        scope: member.scope,
      })),
    });
    const answerer = capture.questions?.["answerer"];
    expect(answerer?.instructions).toBe(BASE_ANSWER_QUESTION);
    expect("routing" in row.context).toBe(false);
    const members = row.context.members.map(
      (member) =>
        `- ${member.name} (id ${member.id})${member.id === row.context.leader ? " — leader" : ""}\n${member.scope
          .split("\n")
          .map((line) => `  ${line}`)
          .join("\n")}`,
    );
    const thread = row.context.recent.map((line) => `${line.author}: ${line.text}`);
    const expectedPrompt = [
      "Members:",
      ...members,
      "",
      "Recent thread, oldest first:",
      ...(thread.length === 0 ? ["(empty)"] : thread),
      "",
      "Named in the post: nobody",
      "Replying to a message by: nobody",
      "",
      "Rules:",
      "- If the answerer's own SOUL In scope covers the requested task, the answerer also does the work: set answererInScope true and leave work empty.",
      "- Add a member to work only when the task is outside the answerer's scope (or the post names that member) and that member has the scope for it.",
      "- A post that chooses an option from a pending (choice) card goes to the member named in that option, or whose SOUL In scope covers the option's action, never the member who posted the card.",
      "- A post that asks to build, release, deploy, or implement or change UI or app behavior goes to the specialist whose SOUL In scope covers that work, not the leader; set answererInScope true for that specialist.",
      "- Small talk has no reader and no worker.",
      "",
      "Latest post:",
      "hello there",
    ].join("\n");
    expect(world.routerPrompts.at(-1)).toBe(expectedPrompt);
    expect((world.routerRequests.at(-1)?.system ?? "").split("\n")[2]).toBe(LEADER_RULE_LINE);
  });

  it("appends only the rules sentence and prompt block when there are rules and no corrections", async () => {
    const script: Script = { routes: { "upload the beta build": { answer: "ada" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    await storeKey(world);
    const capture: Capture = {};
    setTeamRouters({ jev: () => capturingJev(capture) });
    const teamId = await launchTeam(world);
    ok<"team.routing.change">(
      await world.a.call("team.routing.change", {
        op: "add",
        key: "k-rule",
        team: teamId,
        about: "upload a beta",
        bot: "Ada",
      }),
    );
    await post(world, teamId, "p1", "upload the beta build");
    expect(capture.state?.["routingRules"]).toEqual([{ postsLike: "upload a beta", answeredBy: "Ada" }]);
    expect(capture.state?.["corrections"]).toEqual([]);
    const answerer = capture.questions?.["answerer"];
    expect(answerer?.instructions).toBe(`${BASE_ANSWER_QUESTION}${RULES_SENTENCE}`);
    const prompt = world.routerPrompts.at(-1) ?? "";
    expect(prompt).toContain(
      'Routing rules of this team:\n- Posts like "upload a beta" are answered by Ada (id ada)\n\nRecent thread, oldest first:',
    );
    expect(prompt).not.toContain("Recent corrections, newest first:");
  });

  it("appends only the corrections sentence and prompt block when there are corrections and no rules", async () => {
    const script: Script = {
      routes: { "upload a beta": { answer: "lead" }, "upload the beta build": { answer: "ada" } },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    const capture: Capture = {};
    setTeamRouters({ jev: () => capturingJev(capture) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "upload a beta");
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "ada", key: "k-reroute" }));
    await untilIdle(world.db);
    await routingLearned(world.db);
    unlinkSync(routingFile(world, teamId));
    await post(world, teamId, "p2", "upload the beta build");
    expect(capture.state?.["routingRules"]).toEqual([]);
    expect(capture.state?.["corrections"]).toEqual([
      { post: "upload a beta", routedTo: "Lead", shouldBe: "Ada" },
    ]);
    const answerer = capture.questions?.["answerer"];
    expect(answerer?.instructions).toBe(`${BASE_ANSWER_QUESTION}${CORRECTIONS_SENTENCE}${ACTIVITY_SENTENCE}`);
    const prompt = world.routerPrompts.at(-1) ?? "";
    expect(prompt).not.toContain("Routing rules of this team:");
    expect(prompt).toContain(
      'Recent corrections, newest first:\n- "upload a beta" went to Lead and should have gone to Ada (id ada)\n\nRecent thread, oldest first:',
    );
  });

  it("sends the exact routing text and omits routedTo for an old correction", async () => {
    const script: Script = {
      routes: { "upload the beta build": { answer: "ada" } },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    const capture: Capture = {};
    setTeamRouters({ jev: () => capturingJev(capture) });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "deploy the release");
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "scout", key: "k-1" }));
    await untilIdle(world.db);
    await routingLearned(world.db);
    await post(world, teamId, "p2", "old format post");
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p2", bot: "ada", key: "k-2" }));
    await untilIdle(world.db);
    await routingLearned(world.db);
    const now = Date.now();
    const p1At = new Date(now - 60_000).toISOString();
    const p2At = new Date(now - 30_000).toISOString();
    world.db.prepare("UPDATE team_route_log SET updated_at = ? WHERE post_id = 'p1'").run(p1At);
    world.db
      .prepare("UPDATE team_route_log SET corrections = ?, updated_at = ? WHERE post_id = 'p2'")
      .run(JSON.stringify([{ bot: "ada", at: p2At }]), p2At);
    writeRoutingFile(world, teamId, `${ruleLine("upload a beta", "ada", false, "2026-12-17", "Ada")}\n`);
    await post(world, teamId, "p3", "upload the beta build");
    expect(capture.state?.["routingRules"]).toEqual([{ postsLike: "upload a beta", answeredBy: "Ada" }]);
    expect(capture.state?.["corrections"]).toEqual([
      { post: "old format post", shouldBe: "Ada" },
      { post: "deploy the release", routedTo: "Lead", shouldBe: "Scout" },
    ]);
    const corrections = capture.state?.["corrections"] as Record<string, unknown>[];
    expect(corrections[0]).not.toHaveProperty("routedTo");
    const answerer = capture.questions?.["answerer"];
    expect(answerer?.instructions).toBe(
      `${BASE_ANSWER_QUESTION}${RULES_SENTENCE}${CORRECTIONS_SENTENCE}${ACTIVITY_SENTENCE}`,
    );
    const prompt = world.routerPrompts.at(-1) ?? "";
    expect(prompt).toContain(
      [
        "Routing rules of this team:",
        '- Posts like "upload a beta" are answered by Ada (id ada)',
        "",
        "Recent corrections, newest first:",
        '- "old format post" should have gone to Ada (id ada)',
        '- "deploy the release" went to Lead and should have gone to Scout (id scout)',
        "",
        "Recent thread, oldest first:",
      ].join("\n"),
    );
    expect((world.routerRequests.at(-1)?.system ?? "").split("\n")[2]).toBe(LEADER_RULE_LINE);
  });

  it("routes by a recent correction when routing.md cannot be read", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    mkdirSync(routingFile(world, teamId), { recursive: true });
    await post(world, teamId, "p0", "an ordinary post");
    expect(routeOf(await teamPost(world, teamId, "p0"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "lead", role: "answer" }],
    });
    await post(world, teamId, "p1", "upload a beta");
    ok<"team.reroute">(await world.a.call("team.reroute", { post: "p1", bot: "ada", key: "k-reroute" }));
    await untilIdle(world.db);
    await routingLearned(world.db);
    await post(world, teamId, "p2", "upload the beta build");
    expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "ada", role: "answer" }],
    });
    const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p2");
    if (row === undefined) throw new Error("no route log row for p2");
    expect(row.context.routing).toEqual({
      rules: [],
      corrections: [{ post: "upload a beta", from: ["lead"], bot: "ada" }],
    });
    expect(row.attempts.at(-1)).toMatchObject({
      backend: "rules",
      response: { matched: "correction", about: "upload a beta", bot: "ada" },
    });
  });
});

describe("team routing member work context", () => {
  interface ActivityMember {
    readonly key?: string;
    readonly id?: string;
    readonly name: string;
    currentWork?: string;
    lastMessage?: { readonly text: string; readonly ago: string };
  }

  function promptActivityMembers(prompt: string): ActivityMember[] {
    const start = prompt.indexOf("Members:\n");
    if (start < 0) return [];
    const body = prompt.slice(start + "Members:\n".length);
    const end = body.indexOf("\n\n");
    const block = end < 0 ? body : body.slice(0, end);
    const members: ActivityMember[] = [];
    for (const line of block.split("\n")) {
      const head = /^- (.+?) \(id ([^)]+)\)(?: — leader)?$/.exec(line);
      if (head !== null) {
        members.push({ id: head[2] ?? "", name: head[1] ?? "" });
        continue;
      }
      const member = members.at(-1);
      if (member === undefined) continue;
      const work = /^ {2}Current work: (.*)$/.exec(line);
      if (work !== null) {
        member.currentWork = work[1] ?? "";
        continue;
      }
      const last = /^ {2}Last message \(([^)]+)\): (.*)$/.exec(line);
      if (last !== null) member.lastMessage = { ago: last[1] ?? "", text: last[2] ?? "" };
    }
    return members;
  }

  function stateActivityMembers(state: Record<string, unknown>): ActivityMember[] {
    return (state["members"] ?? []) as ActivityMember[];
  }

  function pickActivity(
    members: readonly ActivityMember[],
    post: string,
    idOf: (member: ActivityMember) => string,
  ): Pick {
    const words = (post.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
      (word) => word.length >= 4 && !["that", "this", "done", "going"].includes(word),
    );
    const activity = (member: ActivityMember): string =>
      [member.currentWork ?? "", member.lastMessage?.text ?? ""].join(" ").toLowerCase();
    const matching = members.find((member) => words.some((word) => activity(member).includes(word)));
    if (matching !== undefined) return { answer: idOf(matching) };
    const spoke = members.find((member) => member.lastMessage !== undefined);
    if (spoke !== undefined) return { answer: idOf(spoke) };
    const working = members.find((member) => member.currentWork !== undefined);
    if (working !== undefined) return { answer: idOf(working) };
    return { answer: "lead" };
  }

  function activityScript(target: string): Script {
    return {
      routes: {},
      reader: "",
      worker: "ok",
      pickFrom: ({ state, prompt }) => {
        const members = prompt !== undefined ? promptActivityMembers(prompt) : stateActivityMembers(state ?? {});
        const idOf =
          prompt !== undefined
            ? (member: ActivityMember): string => member.id ?? "lead"
            : (member: ActivityMember): string => botIdOfName(member.name) ?? "lead";
        return pickActivity(members, target, idOf);
      },
    };
  }

  function activityJev(
    script: Script,
    seen: object[],
    questions: Record<string, { instructions?: string | null }>[],
  ): JevClient {
    const inner = fakeJev(script, []);
    return {
      ask(state, asked, signal) {
        seen.push(state);
        questions.push(asked as unknown as Record<string, { instructions?: string | null }>);
        return inner.ask(state, asked, signal);
      },
    };
  }

  function capturedMembers(
    backend: "jev" | "leader",
    world: World,
    seen: readonly object[],
  ): ActivityMember[] {
    return backend === "jev"
      ? stateActivityMembers((seen.at(-1) ?? {}) as Record<string, unknown>)
      : promptActivityMembers(world.routerPrompts.at(-1) ?? "");
  }

  for (const backend of ["jev", "leader"] as const) {
    it(`routes a short follow-up to the member whose last message it continues (${backend})`, async () => {
      const target = "is that done?";
      const script = activityScript(target);
      script.routes = { "@ada start the budget notes": { answer: "ada" } };
      script.replies = { Ada: "The budget notes draft is half done." };
      const world = await boot(script);
      const seen: object[] = [];
      const questions: Record<string, { instructions?: string | null }>[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => activityJev(script, seen, questions) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@ada start the budget notes");
      const old = new Date(Date.now() - 10 * 60_000).toISOString();
      world.db.prepare("UPDATE messages SET created_at = ? WHERE author_bot_id = 'ada' AND kind = 'assistant'").run(old);
      await post(world, teamId, "p2", target);
      expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
        backend,
        roles: [{ bot: "ada", role: "answer" }],
      });
      const members = capturedMembers(backend, world, seen);
      expect(members.find((member) => member.name === "Ada")?.lastMessage).toEqual({
        text: "The budget notes draft is half done.",
        ago: "10m ago",
      });
      const logRow = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p2");
      expect(logRow?.context.members.find((member) => member.id === "ada")?.lastMessage).toEqual({
        text: "The budget notes draft is half done.",
        ago: "10m ago",
      });
      expect(logRow?.context.members.find((member) => member.id === "scout")).not.toHaveProperty("lastMessage");
      const scout = members.find((member) => member.name === "Scout");
      expect(scout).toBeDefined();
      expect(scout?.currentWork).toBeUndefined();
      expect(scout?.lastMessage).toBeUndefined();
      if (backend === "jev") {
        const rawScout = (seen.at(-1) as { members: Record<string, unknown>[] }).members.find(
          (member) => member["name"] === "Scout",
        );
        expect(Object.keys(rawScout ?? {}).sort()).toEqual(["key", "name", "scope"]);
        const instructions = questions.at(-1)?.["answerer"]?.instructions ?? "";
        expect(instructions).toContain("currentWork and lastMessage");
        expect(instructions).toContain("named members, a quoted reply and routing rules win in that order");
      } else {
        const system = world.routerRequests.at(-1)?.system ?? "";
        expect(system).toContain("whose current work or last message it continues");
        expect(system).toContain("Named members and a quoted reply decide first, then routing rules, then current work and last message.");
      }
    });

    it(`routes a follow-up to a member's running work and shows Worker and turn status text (${backend})`, async () => {
      const target = "how is the budget draft going?";
      const script = activityScript(target);
      const world = await boot(script);
      const seen: object[] = [];
      const questions: Record<string, { instructions?: string | null }>[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => activityJev(script, seen, questions) });
      }
      const teamId = await launchTeam(world);
      const adaSoul = join(world.dataDir, "bots", "ada", "memory", "SOUL.md");
      mkdirSync(dirname(adaSoul), { recursive: true });
      writeFileSync(adaSoul, "## Role\nBudget writer.\n\n## In scope\nBudget notes.\n\n## Ongoing work\n- Finish the budget notes draft.\n");
      const adaSeat = await seatId(world.a, teamId, "ada");
      await callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-budget",
        title: "Draft the budget notes",
        kind: "other",
        prompt: "Draft the budget notes.",
        bot: "ada",
        conversation: adaSeat,
        status: "running",
      });
      await callMethod(world.daemon.socketPath, "worker.update", {
        id: "wrk-budget",
        key: "k-budget-worker",
        progress: "Editing budget-notes.md",
      });
      const mainRow = world.db.prepare("SELECT id FROM conversations WHERE bot_id = 'ada' AND kind = 'main'").get();
      if (mainRow === undefined) throw new Error("no main conversation for ada");
      const adaMain = text(mainRow, "id");
      world.db
        .prepare(
          "INSERT INTO turns (id, conversation_id, trigger, status, started_at, queued, status_text) VALUES ('t-budget', ?, 'user', 'running', ?, 0, ?)",
        )
        .run(adaMain, new Date().toISOString(), "Checking the budget numbers");
      ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "p-work", text: target }));
      world.db.prepare("DELETE FROM turns WHERE id = 't-budget'").run();
      await untilIdle(world.db);
      expect(routeOf(await teamPost(world, teamId, "p-work"))).toMatchObject({
        backend,
        roles: [{ bot: "ada", role: "answer" }],
      });
      const members = capturedMembers(backend, world, seen);
      const ada = members.find((member) => member.name === "Ada");
      expect(ada?.currentWork).toContain("Finish the budget notes draft.");
      const workLog = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p-work");
      expect(workLog?.context.members.find((member) => member.id === "ada")?.currentWork).toContain("Checking the budget numbers");
      expect(ada?.currentWork).toContain('Worker "Draft the budget notes"');
      expect(ada?.currentWork).toContain("running");
      expect(ada?.currentWork).toContain("Editing budget-notes.md");
      expect(ada?.currentWork).toContain("Running user turn");
      expect(ada?.currentWork).toContain("Checking the budget numbers");
      const scout = members.find((member) => member.name === "Scout");
      expect(scout?.currentWork).toBeUndefined();
      expect(scout?.lastMessage).toBeUndefined();
    });

    it(`keeps named members and quoted replies ahead of member activity (${backend})`, async () => {
      const script = activityScript("is that done?");
      script.routes = {
        "@ada start the budget notes": { answer: "ada" },
        "@scout check the notes": { answer: "scout" },
      };
      script.replies = { Ada: "The budget notes draft is half done." };
      script.pickFrom = ({ state, prompt }) => {
        const members = prompt !== undefined ? promptActivityMembers(prompt) : stateActivityMembers(state ?? {});
        const any = members.some((member) => member.currentWork !== undefined || member.lastMessage !== undefined);
        return { answer: any ? "scout" : "lead" };
      };
      const world = await boot(script);
      const seen: object[] = [];
      const questions: Record<string, { instructions?: string | null }>[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => activityJev(script, seen, questions) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@ada start the budget notes");
      await post(world, teamId, "p2", "@scout check the notes");
      const adaSeat = await seatId(world.a, teamId, "ada");
      const adaAnswer = (await read(world.a, adaSeat)).messages.find((row) => row.kind === "assistant");
      if (adaAnswer === undefined) throw new Error("no answer from ada");
      await post(world, teamId, "p3", "@ada is that done?");
      expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "ada", role: "answer" }]);
      const members = capturedMembers(backend, world, seen);
      expect(members.some((member) => member.lastMessage !== undefined)).toBe(true);
      await post(world, teamId, "p4", "is that done?", adaAnswer.id);
      expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "ada", role: "answer" }]);
    });

    it(`keeps a learned routing rule ahead of member activity (${backend})`, async () => {
      const script: Script = {
        routes: { "@ada start the draft": { answer: "ada" } },
        reader: "",
        worker: "ok",
        routingAware: true,
        replies: { Ada: "The budget notes draft is ready." },
      };
      const world = await boot(script);
      const seen: object[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, seen) });
      }
      const teamId = await launchTeam(world);
      writeRoutingFile(world, teamId, `${ruleLine("budget notes", "scout", true, "2026-12-17", "Scout")}\n`);
      await post(world, teamId, "p1", "@ada start the draft");
      await post(world, teamId, "p2", "update the budget notes");
      expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
        backend,
        roles: [{ bot: "scout", role: "answer" }],
      });
      expect(capturedMembers(backend, world, seen).find((member) => member.name === "Ada")?.lastMessage?.text).toBe(
        "The budget notes draft is ready.",
      );
    });

    it(`redacts secrets, skips tool rows, caps text, and leaves idle members without a block (${backend})`, async () => {
      const target = "is that done?";
      const script = activityScript(target);
      script.routes = { "@ada start the budget notes": { answer: "ada" } };
      script.replies = { Ada: `${"A".repeat(260)} TAIL-MARKER` };
      const world = await boot(script);
      const seen: object[] = [];
      const questions: Record<string, { instructions?: string | null }>[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => activityJev(script, seen, questions) });
      }
      const teamId = await launchTeam(world);
      const adaSoul = join(world.dataDir, "bots", "ada", "memory", "SOUL.md");
      mkdirSync(dirname(adaSoul), { recursive: true });
      writeFileSync(
        adaSoul,
        `## Role\nBudget writer.\n\n## Ongoing work\n- ${"B".repeat(300)}\napi_key=supersecret-value\n`,
      );
      const adaSeat = await seatId(world.a, teamId, "ada");
      await callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-secret",
        title: "Secret worker",
        kind: "other",
        prompt: "Do the secret work.",
        bot: "ada",
        conversation: adaSeat,
        status: "running",
      });
      await callMethod(world.daemon.socketPath, "worker.update", {
        id: "wrk-secret",
        key: "k-secret-worker",
        progress: "api_key=worker-secret",
      });
      const seqRow = world.db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM messages WHERE conversation_id = ?")
        .get(adaSeat);
      if (seqRow === undefined) throw new Error("no seq for ada seat");
      world.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
           VALUES ('step-tool', ?, ?, 'step', NULL, 'TOOL-OUTPUT-MARKER', ?, NULL, ?)`,
        )
        .run(adaSeat, int(seqRow, "seq"), JSON.stringify({ tool: "test" }), new Date().toISOString());
      await post(world, teamId, "p1", "@ada start the budget notes");
      await post(world, teamId, "p2", target);
      const members = capturedMembers(backend, world, seen);
      const ada = members.find((member) => member.name === "Ada");
      expect(ada?.currentWork).toBeDefined();
      expect(ada?.currentWork?.length ?? 0).toBeLessThanOrEqual(480);
      expect(ada?.currentWork).toContain("[redacted]");
      expect(ada?.lastMessage?.text.length ?? 0).toBeLessThanOrEqual(200);
      expect(ada?.lastMessage?.text).toContain("TAIL-MARKER");
      const raw =
        backend === "jev" ? JSON.stringify(seen.at(-1)) : `${world.routerPrompts.at(-1) ?? ""}\n${world.routerRequests.at(-1)?.system ?? ""}`;
      expect(raw).not.toContain("supersecret-value");
      expect(raw).not.toContain("worker-secret");
      expect(raw).not.toContain("TOOL-OUTPUT-MARKER");
      const scout = members.find((member) => member.name === "Scout");
      expect(scout?.currentWork).toBeUndefined();
      expect(scout?.lastMessage).toBeUndefined();
    });
  }
});

describe("routing thread and quoted reply input", () => {
  for (const backend of ["jev", "leader"] as const) {
    it(`includes progress notes and choice cards in the routing thread and leaves out plan steps and steps (${backend})`, async () => {
      const script: Script = { routes: { "which one?": { answer: "ada", sure: false } }, reader: "", worker: "ok" };
      const world = await boot(script);
      const seen: object[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, seen) });
      }
      const teamId = await launchTeam(world);
      const adaSeat = await seatId(world.a, teamId, "ada");
      insertTurn(world, { id: "t-work", conversation: adaSeat, trigger: "user", teamPost: "p0", role: "work" });
      insertTurn(world, { id: "t-plan", conversation: adaSeat, trigger: "user", teamPost: "p0", role: "answer", planStep: "s0" });
      const at = (offset: number): string => new Date(Date.parse("2026-12-19T00:00:00.000Z") + offset * 1000).toISOString();
      insertMessageRow(world, { id: "u-note", conversation: teamId, kind: "user", text: "earlier question", at: at(1) });
      insertMessageRow(world, {
        id: "lead-progress",
        conversation: teamId,
        kind: "progress",
        bot: "lead",
        text: "Progress note: A. Lead, B. Scout",
        at: at(2),
      });
      insertMessageRow(world, { id: "lead-final", conversation: teamId, kind: "assistant", bot: "lead", text: "Lead final reply", at: at(3) });
      insertMessageRow(world, {
        id: "ada-send",
        conversation: adaSeat,
        kind: "progress",
        bot: "ada",
        text: "Ada visible message with option B",
        data: { send: true },
        at: at(4),
      });
      insertMessageRow(world, {
        id: "ada-note",
        conversation: adaSeat,
        kind: "progress",
        bot: "ada",
        text: "ADA-HIDDEN-PROGRESS-NOTE",
        at: at(5),
      });
      insertMessageRow(world, {
        id: "ada-choice",
        conversation: adaSeat,
        kind: "assistant",
        bot: "ada",
        text: "Which one?\n\nA. Lead\nB. Scout",
        data: {
          post: "reply",
          choice: { question: "Which one?", options: [{ key: "A", label: "Lead" }, { key: "B", label: "Scout" }] },
        },
        turn: "t-work",
        at: at(6),
      });
      insertMessageRow(world, {
        id: "plan-choice",
        conversation: adaSeat,
        kind: "assistant",
        bot: "ada",
        text: "PLAN-STEP-CHOICE",
        data: { choice: { question: "Step?", options: [{ key: "A", label: "Yes" }, { key: "B", label: "No" }] } },
        turn: "t-plan",
        at: at(7),
      });
      insertMessageRow(world, { id: "step-row", conversation: adaSeat, kind: "step", bot: "ada", text: "STEP-ROW", turn: "t-work", at: at(8) });
      insertMessageRow(world, { id: "event-row", conversation: teamId, kind: "event", bot: "lead", text: "EVENT-ROW", at: at(9) });
      insertMessageRow(world, {
        id: "plan-marked",
        conversation: teamId,
        kind: "assistant",
        bot: "lead",
        text: "PLAN-STEP-MARKED",
        data: { planStep: "s1" },
        at: at(10),
      });

      await post(world, teamId, "p1", "which one?");
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "ada", role: "answer" }]);

      const expected = [
        { author: "person", text: "earlier question" },
        { author: "Lead (progress)", text: "Progress note: A. Lead, B. Scout" },
        { author: "Lead", text: "Lead final reply" },
        { author: "Ada (progress)", text: "Ada visible message with option B" },
        { author: "Ada (choice)", text: "Which one?\n\nA. Lead\nB. Scout" },
      ];
      if (backend === "jev") {
        const state = seen.at(-1) as { readonly thread?: readonly { author: string; text: string }[] } | undefined;
        expect(state?.thread).toEqual(expected);
      }
      const prompt = world.routerPrompts.at(-1) ?? "";
      const lines = ["person: earlier question", ...expected.slice(1).map((line) => `${line.author}: ${line.text}`)];
      const threadBlock = prompt.slice(
        prompt.indexOf("Recent thread, oldest first:"),
        prompt.indexOf("\n\nNamed in the post:"),
      );
      expect(threadBlock).toBe(`Recent thread, oldest first:\n${lines.join("\n")}`);
      for (const hidden of ["ADA-HIDDEN-PROGRESS-NOTE", "PLAN-STEP-CHOICE", "STEP-ROW", "EVENT-ROW", "PLAN-STEP-MARKED"]) {
        expect(threadBlock).not.toContain(hidden);
      }
    });

    it(`passes the quoted message text and author to the router and the log (${backend})`, async () => {
      const longReply = `HEAD-MARKER ${"Q".repeat(500)} TAIL-MARKER`;
      const script: Script = {
        routes: {
          "@ada write the release note": { answer: "ada" },
          "shorten it please": { answer: "ada", sure: false },
          "clarify that": { answer: "lead", sure: false },
        },
        reader: "",
        worker: "ok",
        replies: { Ada: longReply },
      };
      const world = await boot(script);
      const seen: object[] = [];
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, seen) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@ada write the release note");
      const adaSeat = await seatId(world.a, teamId, "ada");
      const adaAnswer = (await read(world.a, adaSeat)).messages.find((row) => row.kind === "assistant");
      if (adaAnswer === undefined) throw new Error("no answer from ada");
      await post(world, teamId, "p2", "shorten it please", adaAnswer.id);
      expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "ada", role: "answer" }]);

      const rows = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows;
      const row = rows.find((entry) => entry.post === "p2");
      if (row === undefined) throw new Error("no route log row for p2");
      expect(row.context.quotedAuthor).toBe("ada");
      expect(row.context.quotedAuthorName).toBe("Ada");
      expect(row.context.quotedText).toBe(`${longReply.slice(0, 240)}…${longReply.slice(-159)}`);
      expect(row.context.quotedText).toHaveLength(400);
      expect(row.context.quotedText).toContain("HEAD-MARKER");
      expect(row.context.quotedText).toContain("TAIL-MARKER");

      if (backend === "jev") {
        const state = seen.at(-1) as { readonly quoted?: unknown } | undefined;
        expect(state?.quoted).toEqual({ author: "Ada", text: row.context.quotedText });
      }
      const prompt = world.routerPrompts.at(-1) ?? "";
      expect(prompt).toContain("Replying to a message by: Ada");
      expect(prompt).toContain(`Quoted message: ${row.context.quotedText ?? ""}`);

      await post(world, teamId, "p3", "clarify that", "p2");
      const after = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p3");
      if (after === undefined) throw new Error("no route log row for p3");
      expect(after.context.quotedAuthor).toBeNull();
      expect(after.context.quotedAuthorName).toBe("person");
      expect(after.context.quotedText).toBe("shorten it please");
      const personPrompt = world.routerPrompts.at(-1) ?? "";
      expect(personPrompt).toContain("Replying to a message by: person");
      expect(personPrompt).toContain("Quoted message: shorten it please");
    });
  }
});

describe("quoted team message author", () => {
  const before = (): string => new Date(Date.now() - 60_000).toISOString();

  it("routes a reply to a team-local bot-message event to its author when the router picks the leader", async () => {
    const script: Script = { routes: { "what did that mean?": { answer: "lead" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "ada-bot-message",
      conversation: teamId,
      kind: "event",
      bot: "ada",
      text: "Bot message from Ada to Lead",
      data: { type: "bot-message", from: "ada", to: "lead" },
      at: before(),
    });
    await post(world, teamId, "p1", "what did that mean?", "ada-bot-message");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "leader",
      roles: [{ bot: "ada", role: "answer" }],
    });
    const log = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p1");
    expect(log?.context.quotedAuthor).toBe("ada");
    expect(log?.context.quotedAuthorName).toBe("Ada");
    expect(log?.context.quotedText).toBe("Bot message from Ada to Lead");
    const adaSeat = await seatId(world.a, teamId, "ada");
    const delivered = (await read(world.a, adaSeat)).messages.find(
      (row) => row.kind === "user" && row.team?.post === "p1",
    );
    expect(delivered).toMatchObject({
      text: "> Ada wrote:\n> Bot message from Ada to Lead\n\nwhat did that mean?",
      team: { conversation: teamId, post: "p1" },
    });
    expect(seatTurns(world.db, teamId, "ada")).toBe(1);
    expect(seatTurns(world.db, teamId, "lead")).toBe(0);
    expect(turnsIn(world.db, teamId)).toBe(0);
  });

  it("routes a reply to a member's team conversation message to that member", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "ada-team-message",
      conversation: teamId,
      kind: "assistant",
      bot: "ada",
      text: "Ada wrote this in the team",
      at: before(),
    });
    await post(world, teamId, "p1", "tell me more", "ada-team-message");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "ada", role: "answer" }],
    });
    const adaSeat = await seatId(world.a, teamId, "ada");
    const delivered = (await read(world.a, adaSeat)).messages.find(
      (row) => row.kind === "user" && row.team?.post === "p1",
    );
    expect(delivered).toMatchObject({
      text: "> Ada wrote:\n> Ada wrote this in the team\n\ntell me more",
      team: { conversation: teamId, post: "p1" },
    });
    expect(seatTurns(world.db, teamId, "ada")).toBe(1);
    expect(turnsIn(world.db, teamId)).toBe(0);
  });

  it("keeps an explicit mention ahead of the quoted team author", async () => {
    const script: Script = { routes: { "@scout handle this one": { answer: "ada" } }, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "ada-team-message",
      conversation: teamId,
      kind: "assistant",
      bot: "ada",
      text: "Ada wrote this in the team",
      at: before(),
    });
    await post(world, teamId, "p1", "@scout handle this one", "ada-team-message");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "leader",
      roles: [{ bot: "scout", role: "answer" }],
    });
    const log = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p1");
    expect(log?.context.quotedAuthor).toBe("ada");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const delivered = (await read(world.a, scoutSeat)).messages.find(
      (row) => row.kind === "user" && row.team?.post === "p1",
    );
    expect(delivered).toMatchObject({ text: "> Ada wrote:\n> Ada wrote this in the team\n\n@scout handle this one" });
    expect(seatTurns(world.db, teamId, "scout")).toBe(1);
    expect(seatTurns(world.db, teamId, "ada")).toBe(0);
    expect(turnsIn(world.db, teamId)).toBe(0);
  });

  it("does not resolve a message from another team", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-2",
        title: "Other",
        coordinator: "lead",
        members: ["lead", "ada", "scout"],
      }),
    );
    insertMessageRow(world, {
      id: "ada-other-team",
      conversation: "team-2",
      kind: "assistant",
      bot: "ada",
      text: "Ada wrote this in the other team",
      at: before(),
    });
    const sent = await world.a.call("conversation.send", {
      conversation: teamId,
      id: "p1",
      text: "tell me more",
      replyTo: "ada-other-team",
    });
    expect(codeOf(sent)).toBe("not_found");
    const log = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p1");
    expect(log?.context.quotedAuthor ?? null).toBeNull();
    expect(turnsIn(world.db, teamId)).toBe(0);
    expect(seatTurns(world.db, teamId, "ada")).toBe(0);
    expect((await read(world.a, teamId)).messages.some((message) => message.id === "p1")).toBe(false);
  });

  it("does not resolve an absent author", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "person-post",
      conversation: teamId,
      kind: "user",
      text: "A post from the person",
      data: { teamPost: true },
      at: before(),
    });
    await post(world, teamId, "p1", "follow up on that", "person-post");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "lead", role: "answer" }],
    });
    const log = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p1");
    expect(log?.context.quotedAuthor).toBeNull();
    expect(log?.context.quotedAuthorName).toBe("person");
    expect(turnsIn(world.db, teamId)).toBe(1);
    expect(seatTurns(world.db, teamId, "lead")).toBe(0);
  });

  it("does not resolve a former member's team message author", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    const teamId = await launchTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    insertMessageRow(world, {
      id: "ada-before-removal",
      conversation: teamId,
      kind: "assistant",
      bot: "ada",
      text: "Ada wrote this while on the team",
      at: before(),
    });
    ok<"team.update">(
      await world.a.call("team.update", {
        id: teamId,
        key: "remove-ada",
        members: ["lead", "scout"],
      }),
    );
    await post(world, teamId, "p1", "still there?", "ada-before-removal");
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "lead", role: "answer" }],
    });
    const log = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p1");
    expect(log?.context.quotedAuthor).toBeNull();
    expect(log?.context.quotedAuthorName).toBe("Ada");
    expect(turnsIn(world.db, teamId)).toBe(1);
    expect(seatTurns(world.db, teamId, "ada")).toBe(0);
    expect(turnsIn(world.db, adaSeat)).toBe(0);
    expect(
      (await read(world.a, adaSeat)).messages.some((message) => message.kind === "user" && message.team?.post === "p1"),
    ).toBe(false);
  });
});

describe("deterministic answerer post-processing", () => {
  function writeScope(world: World, bot: string, inScope: string): void {
    const file = join(world.dataDir, "bots", bot, "memory", "SOUL.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `## Role\nTeam member.\n\n## In scope\n${inScope}\n\n## Out of scope\nUnrelated work.\n`);
  }

  function addChoiceCard(
    world: World,
    teamId: string,
    id: string,
    author: string,
    question: string,
    options: readonly { readonly key: "A" | "B"; readonly label: string }[],
  ): void {
    const choice = { question, options: options.map((option) => ({ ...option })) };
    insertMessageRow(world, {
      id,
      conversation: teamId,
      kind: "assistant",
      bot: author,
      text: choiceText(choice),
      data: { post: "reply", attachments: [], model: null, choice },
      at: new Date().toISOString(),
    });
  }

  async function useBackend(
    world: World,
    backend: "jev" | "leader" | "rules",
    script: Script,
  ): Promise<void> {
    if (backend === "jev") {
      await storeKey(world);
      setTeamRouters({ jev: () => fakeJev(script, []) });
    } else if (backend === "rules") {
      await storeKey(world);
      setTeamRouters({ jev: () => ({ ask: () => Promise.reject(new Error("TypeSafe is down")) }) });
    }
  }

  for (const backend of ["jev", "leader", "rules"] as const) {
    it(`resolves choice labels and option numbers and never picks the questioner (${backend})`, async () => {
      const script: Script = {
        routes: {
          "Scout fixes the screen layout": { answer: "lead" },
          "2번으로": { answer: "lead" },
          "1": { answer: "lead", work: ["lead"] },
          "2": { answer: "ada" },
        },
        reader: "",
        worker: "ok",
      };
      if (backend === "rules") script.routes = {};
      const world = await boot(script);
      writeScope(world, "lead", "project management, implementation, releases");
      writeScope(world, "ada", "builds, beta and stable releases, release notes");
      writeScope(world, "scout", "screens, displays, layout bugs, visual polish");
      await useBackend(world, backend, script);
      const teamId = await launchTeam(world);

      addChoiceCard(world, teamId, "card-label", "lead", "Which work should go first?", [
        { key: "A", label: "Release Bot cuts the beta build" },
        { key: "B", label: "Scout fixes the screen layout" },
      ]);
      await post(world, teamId, "p1", "Scout fixes the screen layout", "card-label");
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "scout", role: "answer" }]);

      addChoiceCard(world, teamId, "card-number", "lead", "Which work should go first?", [
        { key: "A", label: "Scout fixes the screen layout" },
        { key: "B", label: "Ada cuts the beta build" },
      ]);
      await post(world, teamId, "p2", "2번으로", "card-number");
      expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "ada", role: "answer" }]);

      addChoiceCard(world, teamId, "card-asker", "lead", "Which work should go first?", [
        { key: "A", label: "Lead cuts the beta build" },
        { key: "B", label: "Lead updates the screen layout" },
      ]);
      await post(world, teamId, "p3", "1", "card-asker");
      expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "ada", role: "answer" }]);

      addChoiceCard(world, teamId, "card-open", "lead", "How should we answer?", [
        { key: "A", label: "Reply with a haiku" },
        { key: "B", label: "Reply with a joke" },
      ]);
      await post(world, teamId, "p4", "2", "card-open");
      expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "lead", role: "answer" }]);

      addChoiceCard(world, teamId, "card-mention", "lead", "Which work should go first?", [
        { key: "A", label: "Ada cuts the beta build" },
        { key: "B", label: "Scout fixes the screen layout" },
      ]);
      await post(world, teamId, "p5", "@lead 1. check the release checklist");
      expect(routeOf(await teamPost(world, teamId, "p5")).roles).toEqual([{ bot: "lead", role: "answer" }]);
    });

    it(`sends build, release, and UI requests to the specialist over the leader (${backend})`, async () => {
      const script: Script = {
        routes: {
          "Can you cut a beta build from main for this week's release?": { answer: "lead", inScope: ["lead"] },
          "Change the settings screen layout so the buttons fit on narrow windows": { answer: "lead" },
          "good morning everyone": { answer: "lead" },
          "@scout can you cut a beta build from main for this week's release?": { answer: "lead" },
        },
        reader: "",
        worker: "ok",
      };
      if (backend === "rules") script.routes = {};
      const world = await boot(script);
      writeScope(world, "lead", "project management, implementation, releases");
      writeScope(world, "ada", "builds, beta and stable releases, release notes");
      writeScope(world, "scout", "screens, displays, layout bugs, visual polish");
      await useBackend(world, backend, script);
      const teamId = await launchTeam(world);

      await post(world, teamId, "p1", "Can you cut a beta build from main for this week's release?");
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "ada", role: "answer" }]);

      await post(world, teamId, "p2", "Change the settings screen layout so the buttons fit on narrow windows");
      expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);

      await post(world, teamId, "p3", "good morning everyone");
      expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "lead", role: "answer" }]);

      await post(world, teamId, "p4", "@scout can you cut a beta build from main for this week's release?");
      expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "scout", role: "answer" }]);
    });
  }

  for (const backend of ["jev", "leader"] as const) {
    it(`assigns the specialist as work when another member answers a work request (${backend})`, async () => {
      const script: Script = {
        routes: {
          "Deploy the stable release to production now": { answer: "scout", work: [], inScope: [] },
        },
        reader: "",
        worker: "ok",
      };
      const world = await boot(script);
      writeScope(world, "lead", "project management, implementation, releases");
      writeScope(world, "ada", "builds, beta and stable releases, release notes");
      writeScope(world, "scout", "screens, displays, layout bugs, visual polish");
      await useBackend(world, backend, script);
      const teamId = await launchTeam(world);

      await post(world, teamId, "p1", "Deploy the stable release to production now");
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([
        { bot: "scout", role: "answer" },
        { bot: "ada", role: "work" },
      ]);
    });

    it(`does not force an app specialist as work for generic requests, Korean questions, bug statements, or scope ties (${backend})`, async () => {
      const featurePost = "메모리에 동기화랑 정리 기능 넣어줘";
      const questionPost = "지금 차트 제대로 동작해?";
      const bugReportPost = "팀 채팅 열면 ui 깨지는거 재발해";
      const tieUiPost = "사이드바 UI 정렬이 이상해. 원래대로 돌려줘";
      const script: Script = {
        routes: {
          [featurePost]: { answer: "scout", work: [], inScope: [] },
          [questionPost]: { answer: "scout", work: [], inScope: [] },
          [bugReportPost]: { answer: "scout", work: [], inScope: [] },
          [tieUiPost]: { answer: "scout", work: [], inScope: [] },
        },
        reader: "",
        worker: "ok",
      };
      const world = await boot(script);
      writeScope(world, "lead", "project management, coordination");
      writeScope(world, "ada", "mobile app behavior, workers, implementation, UI, screens, layout");
      writeScope(world, "scout", "desktop UI, screens, layout, visual polish");
      await useBackend(world, backend, script);
      const teamId = await launchTeam(world);

      await post(world, teamId, "p1", featurePost);
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "scout", role: "answer" }]);

      await post(world, teamId, "p2", questionPost);
      expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "scout", role: "answer" }]);

      await post(world, teamId, "p3", bugReportPost);
      expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "scout", role: "answer" }]);

      await post(world, teamId, "p4", tieUiPost);
      expect(routeOf(await teamPost(world, teamId, "p4")).roles).toEqual([{ bot: "scout", role: "answer" }]);
    });
  }
});

describe("team routing follow-ups in the thread", () => {
  const FOLLOW_UP = "Please fix the mobile app worker problem and hand it over";

  function writeScope(world: World, bot: string, inScope: string): void {
    const file = join(world.dataDir, "bots", bot, "memory", "SOUL.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `## Role\nTeam member.\n\n## In scope\n${inScope}\n\n## Out of scope\nUnrelated work.\n`);
  }

  function writeScopes(world: World): void {
    writeScope(world, "lead", "project management, coordination, releases");
    writeScope(world, "ada", "mobile app behavior, workers, implementation");
    writeScope(world, "scout", "screens, displays, layout bugs, visual polish");
  }

  async function useRulesBackend(world: World): Promise<void> {
    await storeKey(world);
    setTeamRouters({
      jev: () => ({ ask: () => Promise.reject(new Error("TypeSafe is down")) }),
      leader: () => Promise.resolve(null),
    });
  }

  function probabilityJev(scores: Readonly<Record<string, number>>, pick: string): JevClient {
    return {
      ask(state) {
        const members = state["members"] as { key: string; name: string }[];
        const probabilities: Record<string, number> = {};
        for (const [bot, value] of Object.entries(scores)) {
          const member = members.find((item) => item.name === NAMES[bot]);
          if (member !== undefined) probabilities[member.key] = value;
        }
        const chosen = members.find((item) => item.name === NAMES[pick])?.key ?? "none";
        return Promise.resolve({
          answers: { answerer: { choice: chosen, probabilities } },
          model: "jev-test",
          usage: { input: 1, output: 1 },
        });
      },
    };
  }

  it("routes a follow-up to the leader who answered instead of the work specialist", async () => {
    const modes: readonly { readonly name: string; readonly setup: (world: World) => Promise<void> | void }[] = [
      {
        name: "Jev unavailable and leader unavailable",
        setup: async (world) => {
          await useRulesBackend(world);
        },
      },
      {
        name: "Jev unsure and leader unavailable",
        setup: async (world) => {
          await storeKey(world);
          const script: Script = { routes: { [FOLLOW_UP]: { answer: "lead", sure: false } }, reader: "", worker: "ok" };
          setTeamRouters({ jev: () => fakeJev(script, []), leader: () => Promise.resolve(null) });
        },
      },
      {
        name: "leader unsure",
        setup: () => {
          setTeamRouters({
            leader: () =>
              Promise.resolve({
                picked: { answer: null, work: [], read: [], alert: [] },
                model: "test/model",
                response: null,
              }),
          });
        },
      },
    ];
    for (const mode of modes) {
      const world = await boot({ routes: {}, reader: "", worker: "ok" });
      writeScopes(world);
      await mode.setup(world);
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@lead check the release status");
      expect(routeOf(await teamPost(world, teamId, "p1")).roles).toEqual([{ bot: "lead", role: "answer" }]);
      await post(world, teamId, "p2", FOLLOW_UP);
      expect(routeOf(await teamPost(world, teamId, "p2")), mode.name).toMatchObject({
        backend: "rules",
        roles: [
          { bot: "lead", role: "answer" },
          { bot: "ada", role: "work" },
        ],
      });
    }
  });

  it("routes a first work request with no prior answer to the work specialist", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    writeScopes(world);
    await useRulesBackend(world);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", FOLLOW_UP);
    expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
      backend: "rules",
      roles: [{ bot: "ada", role: "answer" }],
    });
  });

  it("routes a follow-up after the last answerer left the team to the leader", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    writeScopes(world);
    writeScope(world, "scout", "mobile app behavior, workers, implementation");
    await useRulesBackend(world);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada check the release status");
    ok<"team.update">(await world.a.call("team.update", { id: teamId, key: "k-remove-ada", members: ["lead", "scout"] }));
    await post(world, teamId, "p2", FOLLOW_UP);
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([
      { bot: "lead", role: "answer" },
      { bot: "scout", role: "work" },
    ]);
  });

  it("keeps named members and quoted replies ahead of follow-ups", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    writeScopes(world);
    await useRulesBackend(world);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@lead check the release status");
    const leadSeat = await seatId(world.a, teamId, "lead");
    const leadAnswer = (await read(world.a, leadSeat)).messages.find((row) => row.kind === "assistant");
    if (leadAnswer === undefined) throw new Error("no answer from lead");
    await post(world, teamId, "p2", "@ada Please fix the mobile app worker problem and hand it over");
    expect(routeOf(await teamPost(world, teamId, "p2")).roles).toEqual([{ bot: "ada", role: "answer" }]);
    await post(world, teamId, "p3", FOLLOW_UP, leadAnswer.id);
    expect(routeOf(await teamPost(world, teamId, "p3")).roles).toEqual([{ bot: "lead", role: "answer" }]);
  });

  it("passes the last answerer to Jev and the leader prompt", async () => {
    const script: Script = {
      routes: {
        "@lead check the release status": { answer: "lead" },
        "can you also check the beta release?": { answer: "lead", sure: false },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    await storeKey(world);
    const seen: object[] = [];
    const inner = fakeJev(script, []);
    setTeamRouters({
      jev: () => ({
        ask(state, questions, signal) {
          seen.push(state);
          return inner.ask(state, questions, signal);
        },
      }),
    });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@lead check the release status");
    await post(world, teamId, "p2", "can you also check the beta release?");
    expect((seen.at(-1) as { lastAnswerer?: string }).lastAnswerer).toBe("Lead");
    expect(world.routerPrompts.at(-1)).toContain("Last answerer in the thread: Lead");
  });

  it("accepts a clear Jev pick by margin and rejects ambiguous ones", async () => {
    {
      const world = await boot({ routes: {}, reader: "", worker: "ok" });
      await storeKey(world);
      setTeamRouters({ jev: () => probabilityJev({ lead: 0.55, ada: 0.27, scout: 0.15 }, "lead") });
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "and the budget?");
      expect(routeOf(await teamPost(world, teamId, "p1"))).toMatchObject({
        backend: "jev",
        roles: [{ bot: "lead", role: "answer" }],
      });
      const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1");
      expect(row?.attempts[0]).toMatchObject({ backend: "jev", outcome: "used" });
    }
    for (const [name, scores] of [
      ["split", { lead: 0.55, ada: 0.45, scout: 0.1 }],
      ["low", { lead: 0.45, ada: 0.05, scout: 0.1 }],
    ] as const) {
      const script: Script = { routes: { "and the budget?": { answer: "scout" } }, reader: "", worker: "ok" };
      const world = await boot(script);
      await storeKey(world);
      setTeamRouters({ jev: () => probabilityJev(scores, "lead") });
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "and the budget?");
      expect(routeOf(await teamPost(world, teamId, "p1")), name).toMatchObject({
        backend: "leader",
        roles: [{ bot: "scout", role: "answer" }],
      });
      const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1");
      expect(row?.attempts[0], name).toMatchObject({ backend: "jev", outcome: "unsure" });
    }
  });

  it("logs why the leader routing attempt failed when it times out", async () => {
    const world = await boot({ routes: {}, reader: "", worker: "ok" });
    setTeamRouters({
      leader: (_host, _team, _input, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            resolve(null);
          });
        }),
    });
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "and the budget?");
    const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p1");
    expect(row).toMatchObject({
      backend: "rules",
      roles: [{ bot: "lead", role: "answer" }],
    });
    expect(row?.attempts[0]).toMatchObject({ backend: "leader", outcome: "timed out", response: null, model: null });
    expect(row?.attempts[0]?.latencyMs).toBeGreaterThanOrEqual(8000);
    let log = "";
    await until(
      () => {
        try {
          log = readFileSync(join(world.dataDir, "logs", "daemon.log"), "utf8");
        } catch {
          return false;
        }
        return log.includes('"event":"team route leader"');
      },
      "the leader timeout was not logged",
    );
    const line = log.split("\n").find((entry) => entry.includes('"event":"team route leader"')) ?? "";
    expect(JSON.parse(line)).toMatchObject({
      level: "error",
      event: "team route leader",
      team: teamId,
      post: "p1",
      outcome: "timed out",
      reason: "leader routing timed out after 8000 ms",
    });
    expect(line).not.toContain("and the budget?");
  });
});

describe("message comments in team chat", () => {
  it("routes comment selections to the source member without an @ mention and inlines them in the seat copy", async () => {
    const script: Script = {
      routes: { "@ada draft notes": { answer: "ada" } },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada draft notes");
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaAnswer = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "assistant");
    if (adaAnswer === undefined) throw new Error("no Ada answer");
    await postComments(world, teamId, "p2", "", [{ source: adaAnswer.id, quote: "answer from Ada", comment: "make it shorter" }]);
    const stored = await teamPost(world, teamId, "p2");
    expect(routeOf(stored)).toMatchObject({ roles: [{ bot: "ada", role: "answer" }] });
    expect(stored).toMatchObject({
      kind: "user",
      text: "",
      comments: [{ source: adaAnswer.id, quote: "answer from Ada", comment: "make it shorter", author: "Ada" }],
    });
    const copy = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "user" && message.team?.post === "p2");
    expect(copy).toMatchObject({ kind: "user", team: { conversation: teamId, post: "p2" } });
    const copyText = copy?.kind === "user" ? copy.text : "";
    expect(copyText).toContain("The person marked parts of earlier messages:");
    expect(copyText).toContain("1. From Ada:\n   > answer from Ada\n   Comment: make it shorter");
    expect(copyText).toContain("The person did not write a separate message; the marked comments above are the request.");
    expect(copy !== undefined && copy.kind === "user" ? "comments" in copy : true).toBe(false);
    const log = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((row) => row.post === "p2");
    expect(log?.context.comments).toEqual([
      { author: "ada", authorName: "Ada", quote: "answer from Ada", comment: "make it shorter" },
    ]);
  });

  it("gives answer roles to every distinct member whose messages were marked", async () => {
    const script: Script = {
      routes: {
        "@ada draft notes": { answer: "ada" },
        "@scout check numbers": { answer: "scout" },
      },
      reader: "",
      worker: "ok",
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    await post(world, teamId, "p1", "@ada draft notes");
    await post(world, teamId, "p2", "@scout check numbers");
    const adaSeat = await seatId(world.a, teamId, "ada");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const adaAnswer = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "assistant");
    const scoutAnswer = (await read(world.a, scoutSeat)).messages.find((message) => message.kind === "assistant");
    if (adaAnswer === undefined || scoutAnswer === undefined) throw new Error("no member answers");
    await postComments(world, teamId, "p3", "compare these", [
      { source: adaAnswer.id, quote: "answer from Ada", comment: "tighten the intro" },
      { source: scoutAnswer.id, quote: "answer from Scout", comment: "add numbers" },
    ]);
    const stored = await teamPost(world, teamId, "p3");
    expect(routeOf(stored)).toMatchObject({
      roles: [
        { bot: "ada", role: "answer" },
        { bot: "scout", role: "answer" },
      ],
    });
    const adaCopy = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "user" && message.team?.post === "p3");
    const adaText = adaCopy?.kind === "user" ? adaCopy.text : "";
    expect(adaText).toContain("1. From Ada:");
    expect(adaText).toContain("2. From Scout:");
    expect(adaText).toContain("compare these");
    expect(adaCopy !== undefined && adaCopy.kind === "user" ? "comments" in adaCopy : true).toBe(false);
  });

  for (const backend of ["jev", "leader"] as const) {
    it(`lets explicit @mentions win over marked comment members (${backend})`, async () => {
      const script: Script = {
        routes: {
          "@ada draft notes": { answer: "ada" },
          "@scout update the plan": { answer: "lead" },
        },
        reader: "",
        worker: "ok",
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@ada draft notes");
      const adaSeat = await seatId(world.a, teamId, "ada");
      const adaAnswer = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "assistant");
      if (adaAnswer === undefined) throw new Error("no Ada answer");
      await postComments(world, teamId, "p2", "@scout update the plan", [
        { source: adaAnswer.id, quote: "answer from Ada", comment: "shorten this" },
      ]);
      expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
        roles: [{ bot: "scout", role: "answer" }],
      });
    });
  }

  for (const backend of ["jev", "leader"] as const) {
    it(`keeps the stored author name in a leader turn prompted from a seat comment (${backend})`, async () => {
      const script: Script = {
        routes: {
          "@ada draft notes": { answer: "ada" },
          "@lead summarize this": { answer: "lead" },
        },
        reader: "",
        worker: "ok",
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      await post(world, teamId, "p1", "@ada draft notes");
      const adaSeat = await seatId(world.a, teamId, "ada");
      const adaAnswer = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "assistant");
      if (adaAnswer === undefined) throw new Error("no Ada answer");
      await postComments(world, teamId, "p2", "@lead summarize this", [
        { source: adaAnswer.id, quote: "answer from Ada", comment: "keep the numbers" },
      ]);
      expect(routeOf(await teamPost(world, teamId, "p2"))).toMatchObject({
        roles: [{ bot: "lead", role: "answer" }],
      });
      const leadRequest = world.turnRequests.find(
        (request) => (request.system ?? "").includes("# Lead") && userTexts(request).some((body) => body.includes("summarize this")),
      );
      const leadInput = userTexts(leadRequest).join("\n");
      expect(leadInput).toContain("The person marked parts of earlier messages:");
      expect(leadInput).toContain("1. From Ada:");
      expect(leadInput).toContain("   > answer from Ada");
      expect(leadInput).toContain("   Comment: keep the numbers");
    });
  }

  it("accepts team conversation and same-team seat sources and rejects another team's seat", async () => {
    const script: Script = { routes: {}, reader: "", worker: "ok" };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "team-assistant",
      conversation: teamId,
      kind: "assistant",
      bot: "lead",
      text: "Team summary",
      at: "2026-01-02T03:04:05.000Z",
    });
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "p-team-source",
        text: "expand this",
        comments: [{ source: "team-assistant", quote: "Team summary", comment: "add detail" }],
      }),
    );
    await untilIdle(world.db);
    expect(routeOf(await teamPost(world, teamId, "p-team-source"))).toMatchObject({
      roles: [{ bot: "lead", role: "answer" }],
    });
    const other = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-2",
        title: "Other",
        coordinator: "lead",
        members: ["lead", "ada", "scout"],
      }),
    );
    const otherSeat = await seatId(world.a, other.id, "ada");
    insertMessageRow(world, {
      id: "other-seat-message",
      conversation: otherSeat,
      kind: "assistant",
      bot: "ada",
      text: "Other team answer",
      at: "2026-01-02T03:04:05.000Z",
    });
    const bad = await world.a.call("conversation.send", {
      conversation: teamId,
      id: "p-bad-source",
      text: "bad source",
      comments: [{ source: "other-seat-message", quote: "Other team answer" }],
    });
    expect(codeOf(bad)).toBe("not_found");
    expect((await read(world.a, teamId)).messages.some((message) => message.id === "p-bad-source")).toBe(false);
    expect(sent.message).toBe("p-team-source");
  });

  it("includes rendered comments in answerer, step, and report plan prompts", async () => {
    const script: Script = {
      routes: {
        "build the launch page": { answer: "lead", work: ["ada"], inScope: [] },
      },
      reader: "",
      worker: "Drafted the notes.",
      plans: {
        "build the launch page": [{ bot: "ada", task: "write the issue", after: [] }],
      },
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "earlier-person",
      conversation: teamId,
      kind: "user",
      text: "earlier person message",
      data: { attachments: [] },
      at: "2026-01-02T03:04:05.000Z",
    });
    await postComments(world, teamId, "p1", "build the launch page", [
      { source: "earlier-person", quote: "earlier person message", comment: "focus on launch" },
    ]);
    const leadSeat = await seatId(world.a, teamId, "lead");
    const assignment = (await read(world.a, leadSeat)).messages.find(
      (message) => message.kind === "user" && message.text.includes("You are the answerer for this team post."),
    );
    const assignmentText = assignment?.kind === "user" ? assignment.text : "";
    expect(assignmentText).toContain("The person marked parts of earlier messages:");
    expect(assignmentText).toContain("1. From the person:");
    expect(assignmentText).toContain("   > earlier person message");
    expect(assignmentText).toContain("   Comment: focus on launch");
    expect(assignmentText).toContain("build the launch page");
    const stepRequest = world.turnRequests.find(
      (request) => request.note?.includes("start or continue a task") === true && (request.system ?? "").includes("# Ada"),
    );
    const stepInput = userTexts(stepRequest).join("\n");
    expect(stepInput).toContain("write the issue");
    expect(stepInput).toContain("The person marked parts of earlier messages:");
    expect(stepInput).toContain("Comment: focus on launch");
    const reportRequest = world.turnRequests.find((request) =>
      userTexts(request).some((body) => body.includes("Results from the team")),
    );
    const reportInput = userTexts(reportRequest).join("\n");
    expect(reportInput).toContain("The person marked parts of earlier messages:");
    expect(reportInput).toContain("Comment: focus on launch");
    expect(reportInput).toContain("Ada: Drafted the notes.");
  });

  it("includes rendered comments in the blocked-step question", async () => {
    const script: Script = {
      routes: {
        "build the launch page": { answer: "scout", work: ["lead"], inScope: [] },
      },
      reader: "",
      worker: "ok",
      failWorkers: new Set(["Lead"]),
    };
    const world = await boot(script);
    const teamId = await launchTeam(world);
    insertMessageRow(world, {
      id: "earlier-person",
      conversation: teamId,
      kind: "user",
      text: "earlier person message",
      data: { attachments: [] },
      at: "2026-01-02T03:04:05.000Z",
    });
    await postComments(world, teamId, "p1", "build the launch page", [
      { source: "earlier-person", quote: "earlier person message", comment: "focus on launch" },
    ]);
    const blocked = world.turnRequests.find((request) =>
      userTexts(request).some((body) => body.includes("A step in the team plan is blocked")),
    );
    const blockedInput = userTexts(blocked).join("\n");
    expect(blockedInput).toContain("The person marked parts of earlier messages:");
    expect(blockedInput).toContain("Comment: focus on launch");
  });

  it("routes a comment-only team post by its comment text in both routing backends", async () => {
    for (const backend of ["jev", "leader"] as const) {
      const script: Script = {
        routes: { "move the launch date": { answer: "ada" } },
        reader: "",
        worker: "ok",
      };
      const world = await boot(script);
      if (backend === "jev") {
        await storeKey(world);
        setTeamRouters({ jev: () => fakeJev(script, []) });
      }
      const teamId = await launchTeam(world);
      insertMessageRow(world, {
        id: "earlier-person",
        conversation: teamId,
        kind: "user",
        text: "earlier person message",
        data: { attachments: [] },
        at: "2026-01-02T03:04:05.000Z",
      });
      await postComments(world, teamId, "p-comment-only", "", [
        { source: "earlier-person", quote: "earlier person message", comment: "move the launch date" },
      ]);
      expect(routeOf(await teamPost(world, teamId, "p-comment-only")), backend).toMatchObject({
        roles: [{ bot: "ada", role: "answer" }],
      });
    }
  });

  for (const backend of ["jev", "leader"] as const) {
    it(`includes clipped comments in the leader prompt, Jev state, and route log (${backend})`, async () => {
      const quote = `HEAD-MARKER-${"q".repeat(500)}-TAIL-MARKER`;
      const comment = `COMMENT-HEAD-${"c".repeat(500)}-COMMENT-TAIL`;
      const script: Script = {
        routes: {},
        reader: "",
        worker: "ok",
        pickFrom: () => ({ answer: "ada" }),
      };
      const world = await boot(script);
      const seen: object[] = [];
      if (backend === "jev") {
        await storeKey(world);
        const inner = fakeJev(script, seen);
        setTeamRouters({ jev: () => inner });
      }
      const teamId = await launchTeam(world);
      insertMessageRow(world, {
        id: "earlier-person",
        conversation: teamId,
        kind: "user",
        text: "earlier person message",
        data: { attachments: [] },
        at: "2026-01-02T03:04:05.000Z",
      });
      await postComments(world, teamId, "p-clipped", "", [{ source: "earlier-person", quote, comment }]);
      const row = ok<"team.routeLog">(await world.a.call("team.routeLog", {})).rows.find((entry) => entry.post === "p-clipped");
      expect(row?.context.comments).toHaveLength(1);
      const logged = row?.context.comments?.[0];
      expect(logged?.author).toBeNull();
      expect(logged?.authorName).toBeNull();
      expect(logged?.quote).toHaveLength(400);
      expect(logged?.comment).toHaveLength(400);
      expect(logged?.quote).toContain("HEAD-MARKER");
      expect(logged?.quote).toContain("TAIL-MARKER");
      expect(logged?.comment).toContain("COMMENT-HEAD");
      expect(logged?.comment).toContain("COMMENT-TAIL");
      if (backend === "jev") {
        const state = seen.at(-1) as { readonly post?: string; readonly comments?: readonly { author: string; quote: string; comment?: string }[] };
        expect(state.post).toBe(logged?.comment);
        expect(state.comments).toEqual([{ author: "person", quote: logged?.quote, comment: logged?.comment }]);
      } else {
        const prompt = world.routerPrompts.at(-1) ?? "";
        expect(prompt).toContain("Marked comments in earlier messages:");
        expect(prompt).toContain("1. From the person:");
        expect(prompt).toContain(`   > ${logged?.quote ?? ""}`);
        expect(prompt).toContain(`   Comment: ${logged?.comment ?? ""}`);
        expect(prompt).toContain(`Latest post:\n${logged?.comment ?? ""}`);
      }
    });
  }
});

function agePost(world: World, post: string, ageMs: number): void {
  const at = new Date(Date.now() - ageMs).toISOString();
  world.db.prepare("UPDATE team_route_log SET created_at = ?, updated_at = ? WHERE post_id = ?").run(at, at, post);
  world.db.prepare("UPDATE messages SET created_at = ? WHERE id = ?").run(at, post);
}

function screenshot(world: World, teamId: string): { media: string; name: string; type: string; size: number } {
  const media = `shot-${teamId}`;
  const file = join(world.dataDir, "media", media.slice(0, 2), media);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "12345");
  world.db
    .prepare("INSERT INTO media (id, name, type, size, conversation_id, created_at) VALUES (?, 'shot.png', 'image/png', 5, NULL, ?)")
    .run(media, new Date().toISOString());
  return { media, name: "shot.png", type: "image/png", size: 5 };
}

function turnFor(db: DatabaseSync, post: string, bot: string): { readonly id: string; readonly conversation: string } {
  const row = db
    .prepare(
      `SELECT turns.id AS id, turns.conversation_id AS conversation FROM turns
       JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.team_post_id = ? AND conversations.bot_id = ?
       ORDER BY turns.rowid DESC LIMIT 1`,
    )
    .get(post, bot);
  if (row === undefined) throw new Error(`no turn for ${bot} on ${post}`);
  return { id: text(row, "id"), conversation: text(row, "conversation") };
}

function turnToken(turnId: string, botId: string, conversationId: string): Record<string, string> {
  const token = beginTurnToken({ turnId, botId, conversationId });
  turns.push(turnId);
  return { [TURN_TOKEN_ENV]: token };
}

function insertTurn(
  world: World,
  input: {
    readonly id: string;
    readonly conversation: string;
    readonly trigger: "user" | "routine" | "wake";
    readonly teamPost?: string;
    readonly role?: "answer" | "read" | "work";
    readonly planStep?: string;
  },
): void {
  const team =
    input.teamPost === undefined
      ? null
      : JSON.stringify({ conversation: "team-1", post: input.teamPost, ...(input.role === undefined ? {} : { role: input.role }) });
  world.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, queued, team, team_post_id, plan_step)
       VALUES (?, ?, ?, 'done', ?, 0, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.conversation,
      input.trigger,
      new Date().toISOString(),
      team,
      input.teamPost ?? null,
      input.planStep ?? null,
    );
}

function insertMessageRow(
  world: World,
  input: {
    readonly id: string;
    readonly conversation: string;
    readonly kind: "user" | "assistant" | "progress" | "step" | "event";
    readonly bot?: string;
    readonly text: string;
    readonly data?: unknown;
    readonly turn?: string;
    readonly at: string;
  },
): void {
  const seqRow = world.db
    .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM messages WHERE conversation_id = ?")
    .get(input.conversation);
  if (seqRow === undefined) throw new Error("no seq");
  world.db
    .prepare(
      `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.conversation,
      int(seqRow, "seq"),
      input.kind,
      input.bot ?? null,
      input.text,
      JSON.stringify(input.data ?? {}),
      input.turn ?? null,
      input.at,
    );
}

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly a: TestClient;
  readonly routerPrompts: string[];
  readonly routerRequests: ModelRequest[];
  readonly systems: string[];
  readonly turnRequests: ModelRequest[];
}

const NAMES: Record<string, string> = { lead: "Lead", ada: "Ada", scout: "Scout" };

function fakeJev(script: Script, seen: TeamRouteInput[] | object[]): JevClient {
  return {
    ask(state, questions) {
      (seen as object[]).push(state);
      expect(Object.keys(questions).sort()).toEqual([
        "after_0",
        "after_1",
        "after_2",
        "answerer",
        "own_0",
        "own_1",
        "own_2",
        "read_0",
        "read_1",
        "read_2",
        "work_0",
        "work_1",
        "work_2",
      ]);
      const members = state["members"] as { key: string; name: string }[];
      const pick =
        script.routes[state["post"] as string] ??
        (script.routingAware === true ? routeFromJevState(state) : undefined) ??
        script.pickFrom?.({ state });
      if (pick === undefined || pick === "fail") return Promise.reject(new Error("no route"));
      const key = (bot: string | null): string => (bot === null ? "none" : (members.find((member) => member.name === NAMES[bot])?.key ?? "none"));
      const answers: Record<string, JevAnswer> = {
        answerer: { choice: key(pick.answer), probabilities: { [key(pick.answer)]: pick.sure === false ? 0.4 : 0.9 } },
      };
      members.forEach((member, index) => {
        const bot = Object.keys(NAMES).find((id) => NAMES[id] === member.name) ?? "";
        const readScore =
          pick.alert?.includes(bot) === true
            ? (pick.alertScore ?? script.alertScore ?? 0.9)
            : pick.read?.includes(bot) === true
              ? (pick.readScore ?? script.readScore ?? 0.8)
              : 0.1;
        answers[`read_${String(index)}`] = { noul: readScore };
        answers[`own_${String(index)}`] = { noul: pick.inScope?.includes(bot) === true ? 0.9 : 0.1 };
        answers[`work_${String(index)}`] = { noul: pick.work?.includes(bot) === true ? 0.85 : 0.1 };
        const after = pick.after?.[bot] ?? null;
        const afterKey = after === null ? "none" : key(after);
        answers[`after_${String(index)}`] = {
          choice: afterKey,
          probabilities: { [afterKey]: pick.afterSure === false ? 0.4 : 0.9 },
        };
      });
      return Promise.resolve({ answers, model: "jev-test", usage: { input: 12, output: 3 } });
    },
  };
}

function botIdOfName(name: string): string | undefined {
  return Object.entries(NAMES).find(([, value]) => value === name)?.[0];
}

function routeFromJevState(state: { readonly [key: string]: unknown }): Pick | undefined {
  const post = state["post"];
  if (typeof post !== "string") return undefined;
  const members = (state["members"] ?? []) as readonly { readonly name: string }[];
  const roster = members.map((member) => ({ id: member.name, name: member.name }));
  const rules = (state["routingRules"] ?? []) as readonly { readonly postsLike: string; readonly answeredBy: string }[];
  for (const rule of rules) {
    if (!ruleMatches(rule.postsLike, post, roster)) continue;
    const answer = botIdOfName(rule.answeredBy);
    if (answer !== undefined) return { answer };
  }
  const corrections = (state["corrections"] ?? []) as readonly { readonly post: string; readonly shouldBe: string }[];
  for (const correction of corrections) {
    if (!ruleMatches(correction.post, post, roster)) continue;
    const answer = botIdOfName(correction.shouldBe);
    if (answer !== undefined) return { answer };
  }
  return { answer: "lead" };
}

function routeFromLeaderPrompt(prompt: string, latest: string): Pick | undefined {
  const membersEnd = prompt.indexOf("\n\n");
  const membersBlock = membersEnd === -1 ? prompt : prompt.slice(0, membersEnd);
  const members: { readonly id: string; readonly name: string }[] = [];
  let leader = "lead";
  for (const match of membersBlock.matchAll(/^- (.+?) \(id ([A-Za-z0-9][A-Za-z0-9._:-]*)\)( — leader)?$/gm)) {
    const name = match[1] ?? "";
    const id = match[2] ?? "";
    members.push({ id, name });
    if (match[3] !== undefined) leader = id;
  }
  for (const match of prompt.matchAll(
    /^- Posts like "([^"]+)" are answered by .+? \(id ([A-Za-z0-9][A-Za-z0-9._:-]*)\)$/gm,
  )) {
    const about = match[1] ?? "";
    const id = match[2] ?? "";
    if (ruleMatches(about, latest, members)) return { answer: id };
  }
  for (const match of prompt.matchAll(
    /^- "([^"]+)" (?:went to .+ and )?should have gone to .+? \(id ([A-Za-z0-9][A-Za-z0-9._:-]*)\)$/gm,
  )) {
    const post = match[1] ?? "";
    const id = match[2] ?? "";
    if (ruleMatches(post, latest, members)) return { answer: id };
  }
  return { answer: leader };
}

async function boot(script: Script): Promise<World> {
  const { home, dataDir } = tempHome();
  const routerPrompts: string[] = [];
  const routerRequests: ModelRequest[] = [];
  const systems: string[] = [];
  const turnRequests: ModelRequest[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: provider(script, routerPrompts, routerRequests, systems, turnRequests), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const [id, name] of Object.entries(NAMES)) {
    await callMethod(daemon.socketPath, "bot.create", { id, name, chain: [{ account: "acct-1", model: "model-a" }] });
  }
  const a = await TestClient.connect(daemon.port);
  clients.push(a);
  const paired = await pair(daemon, home, dataDir);
  expect((await a.hello(paired.id, paired.key, null)).ok).toBe(true);
  return { daemon, home, dataDir, db, a, routerPrompts, routerRequests, systems, turnRequests };
}

function provider(
  script: Script,
  routerPrompts: string[],
  routerRequests: ModelRequest[],
  systems: string[],
  turnRequests: ModelRequest[],
): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      const system = [request.system ?? "", request.note ?? ""].join("\n\n");
      if (request.tools?.some((tool) => tool.name === "team_route") === true) {
        const prompt = request.messages[0]?.role === "user" ? request.messages[0].text : "";
        routerPrompts.push(prompt);
        routerRequests.push(request);
        const latest = prompt.slice(prompt.lastIndexOf("Latest post:\n") + "Latest post:\n".length);
        const pick =
          script.routes[latest] ??
          (script.routingAware === true ? routeFromLeaderPrompt(prompt, latest) : undefined) ??
          script.pickFrom?.({ prompt });
        if (pick === undefined || pick === "fail") return events(reply("no route"));
        const args = JSON.stringify({
          answer: pick.answer,
          answererInScope: pick.answer !== null && pick.inScope?.includes(pick.answer) === true,
          work: pick.work ?? [],
          read: pick.read ?? [],
          alert: pick.alert ?? [],
        });
        return events([
          { type: "tool_call", call: { id: "call-1", name: "team_route", arguments: args } },
          { type: "usage", input: 500, output: 20, cacheRead: null, cacheWrite: null },
          done("tool_use"),
        ]);
      }
      if (request.tools?.some((tool) => tool.name === "team_plan") === true) {
        const prompt = request.messages[0]?.role === "user" ? request.messages[0].text : "";
        routerPrompts.push(prompt);
        routerRequests.push(request);
        const latest = prompt.slice(prompt.lastIndexOf("Latest post:\n") + "Latest post:\n".length);
        const steps = script.plans?.[latest];
        if (steps === undefined || steps === "fail") return events(reply("no plan"));
        return events([
          {
            type: "tool_call",
            call: { id: "plan-1", name: "team_plan", arguments: JSON.stringify({ steps }) },
          },
          { type: "usage", input: 500, output: 20, cacheRead: null, cacheWrite: null },
          done("tool_use"),
        ]);
      }
      turnRequests.push(request);
      systems.push(system);
      const named = Object.values(NAMES).find((name) => system.includes(`# ${name}`));
      const lastUser = userTexts(request).at(-1) ?? "";
      const gate = script.heldBy?.get(named ?? "") ?? script.held?.get(lastUser);
      const afterTool = request.messages.some((message) => message.role === "tool");
      const toolName = afterTool ? undefined : script.tools?.[lastUser];
      const answerReply = reply(`answer from ${named ?? "someone"}`);
      if (gate !== undefined) return held(gate, toolName === undefined ? answerReply : toolEvents(toolName));
      if (toolName !== undefined) return events(toolEvents(toolName));
      if (system.includes("start or continue a task") && named !== undefined && script.failWorkers?.has(named) === true) {
        throw new Error(`${named} failed`);
      }
      if (system.includes("shared with you for context only")) return turnEvents(script, script.reader);
      if (system.includes("start or continue a task")) return turnEvents(script, script.worker);
      if (script.failAnswers?.has(named ?? "") === true) throw new Error(`${named ?? "member"} failed`);
      return turnEvents(script, script.replies?.[named ?? ""] ?? `answer from ${named ?? "someone"}`);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

async function storeKey(world: World): Promise<void> {
  await unlock(world);
  await world.daemon.secrets.put(TYPESAFE_SECRET, "test-not-a-key");
}

async function unlock(world: World): Promise<void> {
  const unlocked = await run(["unlock"], { env: { MARU_HOME: world.dataDir }, home: world.home, stdinText: "test-passphrase-7d1c", platform: "linux" });
  expect(unlocked.exitCode).toBe(0);
}

function stored(world: World, key: string): boolean {
  const tables = world.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((row) => text(row, "name"));
  return tables.some((table) => world.db.prepare(`SELECT * FROM "${table}"`).all().some((row) => JSON.stringify(row).includes(key.slice(-12))));
}

async function launchTeam(world: World): Promise<string> {
  return ok<"team.create">(
    await world.a.call("team.create", { id: "team-1", title: "Launch", coordinator: "lead", members: ["lead", "ada", "scout"] }),
  ).id;
}

function routingFile(world: World, teamId: string): string {
  return join(world.dataDir, "teams", teamId, "memory", "routing.md");
}

function writeRoutingFile(world: World, teamId: string, content: string): void {
  const file = routingFile(world, teamId);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function ruleLine(about: string, bot: string, learned: boolean, date: string, name: string): string {
  return `- Posts like "${about}" are answered by ${name} [bot:${bot}${learned ? " learned" : ""}] (as of ${date})`;
}

async function post(world: World, teamId: string, id: string, body: string, replyTo?: string): Promise<void> {
  ok<"conversation.send">(
    await world.a.call("conversation.send", { conversation: teamId, id, text: body, ...(replyTo === undefined ? {} : { replyTo }) }),
  );
  await untilIdle(world.db);
}

async function postComments(
  world: World,
  teamId: string,
  id: string,
  body: string,
  comments: readonly { readonly source: string; readonly quote: string; readonly comment?: string; readonly occurrence?: number }[],
  replyTo?: string,
): Promise<void> {
  ok<"conversation.send">(
    await world.a.call("conversation.send", {
      conversation: teamId,
      id,
      text: body,
      comments,
      ...(replyTo === undefined ? {} : { replyTo }),
    }),
  );
  await untilIdle(world.db);
}

async function teamPost(world: World, teamId: string, id: string): Promise<Message> {
  const row = (await read(world.a, teamId)).messages.find((message) => message.id === id);
  if (row === undefined) throw new Error(`no post ${id}`);
  return row;
}

function routeOf(message: Message): TeamRoute {
  if (message.kind !== "user" || message.teamRoute === undefined) throw new Error(`post ${message.id} has no route`);
  return message.teamRoute;
}

function assistantTexts(page: Result<"conversation.read">): string[] {
  return page.messages.flatMap((message) => (message.kind === "assistant" ? [message.text] : []));
}

function recoveryRequests(world: World): ModelRequest[] {
  return world.turnRequests.filter((request) =>
    userTexts(request).some((body) => body.includes("A team post was not handled")),
  );
}

interface RecoveryRecord {
  readonly turn: string;
  readonly bot: string;
  readonly reason: string;
  readonly wakeTurn: string | null;
}

function recoveryOf(world: World, post: string): RecoveryRecord | null {
  const row = world.db.prepare("SELECT data FROM messages WHERE id = ?").get(post);
  if (row === undefined) return null;
  const data = JSON.parse(text(row, "data")) as Record<string, unknown>;
  const value = data["teamRecovery"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record["turn"] !== "string" || typeof record["bot"] !== "string" || typeof record["reason"] !== "string") {
    return null;
  }
  const wakeTurn = typeof record["wakeTurn"] === "string" ? record["wakeTurn"] : null;
  return { turn: record["turn"], bot: record["bot"], reason: record["reason"], wakeTurn };
}

function userTexts(request: ModelRequest | undefined): string[] {
  if (request === undefined) return [];
  return request.messages.flatMap((message) => (message.role === "user" ? [message.text] : []));
}

function seatTurns(db: DatabaseSync, teamId: string, botId: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE conversations.kind = 'seat' AND conversations.team_id = ? AND conversations.bot_id = ?`,
    )
    .get(teamId, botId);
  return row === undefined ? 0 : int(row, "n");
}

function turnsIn(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ?").get(conversationId);
  return row === undefined ? 0 : int(row, "n");
}

async function seatId(client: TestClient, teamId: string, botId: string): Promise<string> {
  const list = ok<"bot.list">(await client.call("bot.list", {}));
  const seat = list.conversations.find((item) => item.id === teamId)?.seats?.find((item) => item.bot === botId);
  if (seat === undefined) throw new Error(`no seat for ${botId}`);
  return seat.conversation;
}

async function read(client: TestClient, conversationId: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
}

async function until(ready: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function answered(db: DatabaseSync, conversationId: string): boolean {
  return assistantTextsIn(db, conversationId) > 0;
}

function assistantTextsIn(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND kind = 'assistant'").get(conversationId);
  return row === undefined ? 0 : int(row, "n");
}

async function* held(gate: Promise<void>, list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  await gate;
  yield* list;
}

async function untilIdle(db: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running'").get();
    if (row !== undefined && int(row, "n") === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const stuck = db.prepare("SELECT id, conversation_id FROM turns WHERE status = 'running'").all();
  throw new Error(`turns still running: ${stuck.map((row) => text(row, "id")).join(", ")}`);
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", "Box one"], { env: { MARU_HOME: dataDir }, home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

function codeOf(frame: ResponseFrame): string {
  if (frame.ok) throw new Error("expected an error");
  return frame.error.code;
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function reply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function toolEvents(name: string): ModelEvent[] {
  return [{ type: "tool_call", call: { id: "call-1", name, arguments: "{}" } }, done("tool_use")];
}

function turnEvents(script: Script, body: string): AsyncIterable<ModelEvent> {
  if (script.usage === undefined) return events(reply(body));
  return events([
    { type: "text", text: body },
    { type: "usage", input: script.usage.input, output: script.usage.output, cacheRead: null, cacheWrite: null },
    done("end"),
  ]);
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}
