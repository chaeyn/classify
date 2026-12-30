import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { createBot } from "../bots/bots.js";
import { EXCHANGE_CAP_REASON } from "../bots/exchange-cap.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { createTeam as createTeamRecord, seatOf } from "../conversations/teams.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { LoopHost } from "../loop/engine.js";
import { Hub } from "../protocol/hub.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { deliverBotMessage } from "./message.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const heldLists: Held[][] = [];

afterEach(async () => {
  for (const held of heldLists.splice(0)) {
    for (const entry of held) if (!entry.released) entry.release(modelReply(""));
  }
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
  removeTempDirs();
});

interface Held {
  readonly request: ModelRequest;
  released: boolean;
  release(events: ModelEvent[]): void;
}

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly a: TestClient;
  readonly held: Held[];
}

describe("team bot messages", () => {
  it("returns the receiver's answer to the sender's team seat and starts its turn there", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaMain = await mainId(world.a, "ada");
    const portfolioMain = await mainId(world.a, "portfolio");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-post", text: "@ada ask Portfolio for the chart" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio for the chart"), "ada seat turn");
    const sent = await sendBot(world, await untilToken(post.turn), "portfolio", "find the chart", "k-team-1");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\nfind the chart"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, modelReply("Portfolio found the chart."));
    const followRequest = await waitRequest(
      world,
      requestText("Message from Portfolio\nPortfolio found the chart."),
      "ada follow-up turn",
    );
    worldRelease(followRequest, modelReply("Portfolio found the chart."));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, adaSeat);

    const origin = { team: teamId, post: "msg-post", sender: adaSeat };
    const stored = world.db.prepare("SELECT data FROM messages WHERE id = ?").get(sent.message);
    if (stored === undefined) throw new Error("no bot message row");
    expect(JSON.parse(text(stored, "data"))).toMatchObject({
      type: "bot-message",
      from: "ada",
      key: "k-team-1",
      team: { conversation: teamId, post: "msg-post" },
      teamOrigin: origin,
    });
    const receiverTurn = world.db.prepare("SELECT team, team_post_id FROM turns WHERE id = ?").get(sent.turn);
    if (receiverTurn === undefined) throw new Error("no receiver turn");
    expect(JSON.parse(text(receiverTurn, "team"))).toEqual({ conversation: teamId, post: "msg-post" });
    expect(text(receiverTurn, "team_post_id")).toBe("msg-post");

    const receiver = await read(world.a, portfolioMain);
    const inbound = receiver.messages.find((message) => message.kind === "event" && message.type === "bot-message");
    expect(inbound).toMatchObject({
      text: "Message from Ada\nfind the chart",
      team: { conversation: teamId, post: "msg-post" },
    });
    const answer = receiver.messages.find((message) => message.kind === "assistant" && message.text === "Portfolio found the chart.");
    expect(answer?.team).toEqual({ conversation: teamId, post: "msg-post" });
    expect(unreadOf(world.db, portfolioMain)).toBe(0);
    expect(noticeCount(world.db, portfolioMain)).toBe(0);

    const adaSeatPage = await read(world.a, adaSeat);
    const replies = adaSeatPage.messages.filter((message) => message.kind === "event" && message.type === "bot-message");
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      text: "Message from Portfolio\nPortfolio found the chart.",
      team: { conversation: teamId, post: "msg-post" },
    });
    const follow = adaSeatPage.messages.find((message) => message.kind === "assistant" && message.text === "Portfolio found the chart.");
    expect(follow?.team).toEqual({ conversation: teamId, post: "msg-post" });
    const turns = world.db
      .prepare("SELECT trigger, team, team_post_id FROM turns WHERE conversation_id = ? ORDER BY rowid")
      .all(adaSeat);
    expect(turns.map((row) => text(row, "trigger"))).toEqual(["user", "bot"]);
    const followTurn = turns[1];
    if (followTurn === undefined) throw new Error("no follow-up turn");
    expect(JSON.parse(text(followTurn, "team"))).toEqual({ conversation: teamId, post: "msg-post" });
    expect(text(followTurn, "team_post_id")).toBe("msg-post");

    expect(botTurns(world.db, adaMain)).toBe(0);
    expect(botMessageCount(world.db, adaMain)).toBe(0);
    expect(botMessageCount(world.db, adaSeat)).toBe(1);
  });

  it("treats a placeholder reply as quiet and adds no seat or team row", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-quiet", text: "@ada ask Portfolio for a status" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio for a status"), "ada seat turn");
    const sent = await sendBot(world, await untilToken(post.turn), "portfolio", "status?", "k-team-quiet");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\nstatus?"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, modelReply("(\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c)"));
    await untilStatus(world.db, sent.turn, "done");
    await pause(30);

    const adaPage = await read(world.a, adaSeat);
    expect(adaPage.messages.filter((message) => message.kind === "event" && message.type === "bot-message")).toEqual([]);
    expect(botMessageCount(world.db, adaSeat)).toBe(0);
    const teamBotMessages = world.db
      .prepare("SELECT text, data FROM messages WHERE conversation_id = ? AND kind = 'event'")
      .all(teamId)
      .filter((row) => (JSON.parse(text(row, "data")) as { type?: string }).type === "bot-message")
      .map((row) => text(row, "text"));
    expect(teamBotMessages).toEqual(["Message from Ada\nstatus?"]);
    expect(world.db.prepare("SELECT id FROM messages WHERE turn_id = ? AND kind = 'assistant'").all(sent.turn)).toEqual([]);
    expect(botTurns(world.db, adaSeat)).toBe(0);
  });

  it("reports a failed receiver turn to the team origin", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const portfolioMain = await mainId(world.a, "portfolio");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-fail", text: "@ada ask Portfolio for the chart" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio for the chart"), "ada seat turn");
    const sent = await sendBot(world, await untilToken(post.turn), "portfolio", "find the chart", "k-team-2");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\nfind the chart"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, [done("error")]);
    const followRequest = await waitRequest(
      world,
      requestText("Message from Portfolio\nCould not answer: the provider request failed"),
      "ada follow-up turn",
    );
    worldRelease(followRequest, modelReply("Portfolio could not answer."));
    await untilStatus(world.db, sent.turn, "error");
    await untilBotTurnDone(world.db, adaSeat);

    const adaSeatPage = await read(world.a, adaSeat);
    const failedReply = adaSeatPage.messages.find((message) => message.kind === "event" && message.type === "bot-message");
    expect(failedReply).toMatchObject({
      text: "Message from Portfolio\nCould not answer: the provider request failed",
      team: { conversation: teamId, post: "msg-fail" },
    });
    expect(world.db.prepare("SELECT status, error FROM turns WHERE id = ?").get(sent.turn)).toEqual({
      status: "error",
      error: "the provider request failed",
    });
    expect(botTurns(world.db, adaSeat)).toBe(1);
    expect(unreadOf(world.db, portfolioMain)).toBe(0);
    expect(noticeCount(world.db, portfolioMain)).toBe(0);

    const teamPage = await read(world.a, teamId);
    const mirrored = botMessages(teamPage);
    expect(mirrored).toHaveLength(2);
    expect(mirrored[0]).toMatchObject({
      from: "ada",
      to: "portfolio",
      text: "Message from Ada\nfind the chart",
      turn: null,
    });
    expect(mirrored[1]).toMatchObject({
      from: "portfolio",
      to: "ada",
      text: "Message from Portfolio\nCould not answer: the provider request failed",
      turn: null,
    });
    expect(turnCount(world.db, teamId)).toBe(0);
    expect(unreadOf(world.db, teamId)).toBe(0);
  });

  it("maps two turns' bot messages to their own team posts", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const scoutSeat = await seatId(world.a, teamId, "scout");

    const first = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-one", text: "@ada ask Portfolio one" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio one"), "ada seat turn");
    const second = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-two", text: "@scout ask Portfolio two" }),
    );
    const scoutRequest = await waitRequest(world, requestText("@scout ask Portfolio two"), "scout seat turn");

    const sentOne = await sendBot(world, await untilToken(first.turn), "portfolio", "one", "k-one");
    const sentTwo = await sendBot(world, await untilToken(second.turn), "portfolio", "two", "k-two");
    if (sentOne.turn === null || sentTwo.turn === null) throw new Error("expected receiver turns");
    const portfolioOne = await waitRequest(world, requestText("Message from Ada\none"), "first receiver turn");
    worldRelease(adaRequest, modelReply("Handed it over."));
    worldRelease(portfolioOne, modelReply("answer one"));
    const adaFollow = await waitRequest(world, requestText("Message from Portfolio\nanswer one"), "ada follow-up");
    worldRelease(adaFollow, modelReply("answer one"));
    const portfolioTwo = await waitRequest(world, requestText("Message from Scout\ntwo"), "second receiver turn");
    worldRelease(scoutRequest, modelReply("Handed it over."));
    worldRelease(portfolioTwo, modelReply("answer two"));
    const scoutFollow = await waitRequest(world, requestText("Message from Portfolio\nanswer two"), "scout follow-up");
    worldRelease(scoutFollow, modelReply("answer two"));
    await untilBotTurnDone(world.db, adaSeat);
    await untilBotTurnDone(world.db, scoutSeat);

    const adaReply = (await read(world.a, adaSeat)).messages.find(
      (message) => message.kind === "event" && message.type === "bot-message",
    );
    expect(adaReply).toMatchObject({
      text: "Message from Portfolio\nanswer one",
      team: { conversation: teamId, post: "msg-one" },
    });
    const scoutReply = (await read(world.a, scoutSeat)).messages.find(
      (message) => message.kind === "event" && message.type === "bot-message",
    );
    expect(scoutReply).toMatchObject({
      text: "Message from Portfolio\nanswer two",
      team: { conversation: teamId, post: "msg-two" },
    });
    expect(botMessageCount(world.db, adaSeat)).toBe(1);
    expect(botMessageCount(world.db, scoutSeat)).toBe(1);
  });

  it("records a team-seat message and its reply in the team conversation once", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "msg-mirror",
        text: "@ada ask Portfolio for the chart",
      }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio for the chart"), "ada seat turn");
    const token = await untilToken(post.turn);
    const sent = await sendBot(world, token, "portfolio", "find the chart", "k-mirror");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    expect(botMessageCount(world.db, teamId)).toBe(1);
    expect(await sendBot(world, token, "portfolio", "find the chart", "k-mirror")).toEqual(sent);
    expect(botMessageCount(world.db, teamId)).toBe(1);

    const outboundLive = await world.a.waitFor(
      (event) =>
        event.event === "message" &&
        event.data.kind === "event" &&
        event.data.type === "bot-message" &&
        event.data.conversation === teamId &&
        event.data.from === "ada" &&
        event.data.to === "portfolio" &&
        event.data.turn === null &&
        event.data.text === "Message from Ada\nfind the chart",
    );
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\nfind the chart"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, modelReply("Portfolio found the chart."));
    const followRequest = await waitRequest(
      world,
      requestText("Message from Portfolio\nPortfolio found the chart."),
      "ada follow-up turn",
    );
    const replyLive = await world.a.waitFor(
      (event) =>
        event.event === "message" &&
        event.data.kind === "event" &&
        event.data.type === "bot-message" &&
        event.data.conversation === teamId &&
        event.data.from === "portfolio" &&
        event.data.to === "ada" &&
        event.data.turn === null &&
        event.data.text === "Message from Portfolio\nPortfolio found the chart.",
    );
    expect(outboundLive.seq).toBeLessThan(replyLive.seq);
    worldRelease(followRequest, modelReply("Portfolio found the chart."));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, adaSeat);

    const page = await read(world.a, teamId);
    const rows = botMessages(page);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: "event",
      type: "bot-message",
      from: "ada",
      to: "portfolio",
      text: "Message from Ada\nfind the chart",
      turn: null,
    });
    expect(rows[1]).toMatchObject({
      kind: "event",
      type: "bot-message",
      from: "portfolio",
      to: "ada",
      text: "Message from Portfolio\nPortfolio found the chart.",
      turn: null,
    });
    expect(rows[0]?.seq).toBeLessThan(rows[1]?.seq ?? 0);
    expect(page.turns).toEqual([]);

    const stored = dbBotMessageRows(world.db, teamId);
    expect(stored).toHaveLength(2);
    const [outboundMirror, replyMirror] = stored;
    if (outboundMirror === undefined || replyMirror === undefined) throw new Error("expected two mirror rows");
    const outboundData = JSON.parse(text(outboundMirror, "data")) as Record<string, unknown>;
    expect(outboundData).toMatchObject({
      type: "bot-message",
      from: "ada",
      to: "portfolio",
      exchange: { bots: ["ada", "portfolio"] },
      team: { conversation: teamId, post: "msg-mirror" },
    });
    expect(outboundData).not.toHaveProperty("key");
    expect(outboundData).not.toHaveProperty("teamOrigin");
    expect(outboundData).not.toHaveProperty("turnPrompt");
    expect(outboundData).not.toHaveProperty("forUser");
    expect(textOrNull(outboundMirror, "turn_id")).toBeNull();
    expect(textOrNull(replyMirror, "turn_id")).toBeNull();
    const outboundPrimary = world.db
      .prepare("SELECT created_at FROM messages WHERE json_extract(data, '$.key') = ?")
      .get("k-mirror");
    const replyPrimary = world.db
      .prepare("SELECT created_at FROM messages WHERE json_extract(data, '$.key') = ?")
      .get(`reply:${sent.turn}`);
    if (outboundPrimary === undefined || replyPrimary === undefined) throw new Error("no primary bot message row");
    expect(rows[0]?.createdAt).toBe(text(outboundPrimary, "created_at"));
    expect(rows[1]?.createdAt).toBe(text(replyPrimary, "created_at"));
    expect(text(outboundMirror, "created_at")).toBe(text(outboundPrimary, "created_at"));
    expect(text(replyMirror, "created_at")).toBe(text(replyPrimary, "created_at"));
    expect(turnCount(world.db, teamId)).toBe(0);
    expect(unreadOf(world.db, teamId)).toBe(0);

    const next = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "msg-summarize",
        text: "summarize the chart",
      }),
    );
    const nextRequest = await waitRequest(world, requestText("summarize the chart"), "leader next turn");
    const context = nextRequest.request.messages.map((message) => message.text).join("\n");
    expect(context).not.toContain("Message from Ada");
    expect(context).not.toContain("Message from Portfolio");
    expect(context).not.toContain("find the chart");
    expect(context).not.toContain("Portfolio found the chart.");
    worldRelease(nextRequest, modelReply("All done."));
    await untilStatus(world.db, next.turn, "done");
  });

  it("records a team leader's message and reply without duplicating the reply", async () => {
    const world = await boot();
    const teamId = await createTeam(world);

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "msg-lead",
        text: "ask Portfolio for the chart",
      }),
    );
    const leaderRequest = await waitRequest(world, requestText("ask Portfolio for the chart"), "leader team turn");
    const sent = await sendBot(world, await untilToken(post.turn), "portfolio", "find the chart", "k-lead");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    expect(unreadOf(world.db, teamId)).toBe(0);
    const portfolioRequest = await waitRequest(world, requestText("Message from Lead\nfind the chart"), "portfolio turn");
    worldRelease(leaderRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, modelReply("Portfolio found the chart."));
    const followRequest = await waitRequest(
      world,
      requestText("Message from Portfolio\nPortfolio found the chart."),
      "leader follow-up turn",
    );
    worldRelease(followRequest, modelReply("Portfolio found the chart."));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, teamId);

    const rows = botMessages(await read(world.a, teamId));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      from: "lead",
      to: "portfolio",
      text: "Message from Lead\nfind the chart",
      turn: null,
    });
    expect(rows[1]).toMatchObject({
      from: "portfolio",
      to: "lead",
      text: "Message from Portfolio\nPortfolio found the chart.",
    });
    expect(rows[1]?.turn).not.toBeNull();
    const stored = dbBotMessageRows(world.db, teamId);
    expect(stored).toHaveLength(2);
    const [outboundMirror, replyPrimary] = stored;
    if (outboundMirror === undefined || replyPrimary === undefined) throw new Error("expected two bot message rows");
    const outboundData = JSON.parse(text(outboundMirror, "data")) as Record<string, unknown>;
    expect(outboundData).toMatchObject({ type: "bot-message", from: "lead", to: "portfolio" });
    expect(outboundData).not.toHaveProperty("key");
    const replyData = JSON.parse(text(replyPrimary, "data")) as Record<string, unknown>;
    expect(replyData).toMatchObject({
      type: "bot-message",
      from: "portfolio",
      to: "lead",
      key: `reply:${sent.turn}`,
      team: { conversation: teamId, post: "msg-lead" },
    });
    expect(textOrNull(outboundMirror, "turn_id")).toBeNull();
    expect(textOrNull(replyPrimary, "turn_id")).not.toBeNull();
    expect(botTurns(world.db, teamId)).toBe(1);

    const next = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: teamId,
        id: "msg-next",
        text: "summarize what changed",
      }),
    );
    const nextRequest = await waitRequest(world, requestText("summarize what changed"), "leader next turn");
    const context = nextRequest.request.messages.map((message) => message.text).join("\n");
    expect(context).not.toContain("Message from Lead");
    expect(context).not.toContain("find the chart");
    worldRelease(nextRequest, modelReply("Nothing changed."));
    await untilStatus(world.db, next.turn, "done");
  });

  it("records a seat turn without a post in the seat's team", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaMain = await mainId(world.a, "ada");

    const started = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaSeat,
        id: "msg-seat-wake",
        text: "check the dock",
      }),
    );
    const adaRequest = await waitRequest(world, requestText("check the dock"), "ada seat wake turn");
    const turn = world.db.prepare("SELECT team, team_post_id FROM turns WHERE id = ?").get(started.turn);
    if (turn === undefined) throw new Error("no seat turn");
    expect(textOrNull(turn, "team")).toBeNull();
    expect(textOrNull(turn, "team_post_id")).toBeNull();

    const sent = await sendBot(world, await untilToken(started.turn), "scout", "confirm the schedule", "k-seat-wake");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const scoutRequest = await waitRequest(world, requestText("Message from Ada\nconfirm the schedule"), "scout turn");
    worldRelease(adaRequest, modelReply("Asked Scout."));
    worldRelease(scoutRequest, modelReply("Schedule confirmed."));
    const replyRequest = await waitRequest(
      world,
      requestText("Message from Scout\nSchedule confirmed."),
      "ada main reply turn",
    );
    worldRelease(replyRequest, modelReply("Noted, thanks!"));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, adaMain);

    const rows = botMessages(await read(world.a, teamId));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      from: "ada",
      to: "scout",
      text: "Message from Ada\nconfirm the schedule",
      turn: null,
    });
    expect(rows[1]).toMatchObject({
      from: "scout",
      to: "ada",
      text: "Message from Scout\nSchedule confirmed.",
      turn: null,
    });
    const adaPage = await read(world.a, adaMain);
    expect(botMessages(adaPage)).toEqual([
      expect.objectContaining({
        from: "scout",
        to: "ada",
        text: "Message from Scout\nSchedule confirmed.",
      }),
    ]);
    expect(turnCount(world.db, teamId)).toBe(0);
    expect(unreadOf(world.db, teamId)).toBe(0);
  });

  it("records direct messages between two bots that share exactly one team", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaMain = await mainId(world.a, "ada");

    const started = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaMain,
        id: "msg-ada-direct",
        text: "message scout",
      }),
    );
    const adaRequest = await waitRequest(world, requestText("message scout"), "ada user turn");
    const sent = await sendBot(world, await untilToken(started.turn), "scout", "check the dock", "k-direct");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const outboundLive = await world.a.waitFor(
      (event) =>
        event.event === "message" &&
        event.data.kind === "event" &&
        event.data.type === "bot-message" &&
        event.data.conversation === teamId &&
        event.data.from === "ada" &&
        event.data.to === "scout" &&
        event.data.turn === null &&
        event.data.text === "Message from Ada\ncheck the dock",
    );
    const scoutRequest = await waitRequest(world, requestText("Message from Ada\ncheck the dock"), "scout turn");
    worldRelease(adaRequest, modelReply("Asked Scout."));
    worldRelease(scoutRequest, modelReply("The dock is clear."));
    const replyRequest = await waitRequest(world, requestText("Message from Scout\nThe dock is clear."), "ada reply turn");
    const replyLive = await world.a.waitFor(
      (event) =>
        event.event === "message" &&
        event.data.kind === "event" &&
        event.data.type === "bot-message" &&
        event.data.conversation === teamId &&
        event.data.from === "scout" &&
        event.data.to === "ada" &&
        event.data.turn === null &&
        event.data.text === "Message from Scout\nThe dock is clear.",
    );
    expect(outboundLive.seq).toBeLessThan(replyLive.seq);
    worldRelease(replyRequest, modelReply("Noted, thanks!"));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, adaMain);

    const rows = botMessages(await read(world.a, teamId));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      from: "ada",
      to: "scout",
      text: "Message from Ada\ncheck the dock",
      turn: null,
    });
    expect(rows[1]).toMatchObject({
      from: "scout",
      to: "ada",
      text: "Message from Scout\nThe dock is clear.",
      turn: null,
    });
    expect(turnCount(world.db, teamId)).toBe(0);
    expect(unreadOf(world.db, teamId)).toBe(0);
    const primary = botMessages(await read(world.a, adaMain));
    expect(primary).toEqual([
      expect.objectContaining({
        from: "scout",
        to: "ada",
        text: "Message from Scout\nThe dock is clear.",
      }),
    ]);
  });

  it("leaves direct messages out of team conversations when the bots share no team or two teams", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaMain = await mainId(world.a, "ada");
    const portfolioMain = await mainId(world.a, "portfolio");

    const first = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaMain,
        id: "msg-direct-none",
        text: "message portfolio",
      }),
    );
    const adaRequest = await waitRequest(world, requestText("message portfolio"), "ada user turn");
    const sentNone = await sendBot(world, await untilToken(first.turn), "portfolio", "check the dock", "k-none");
    if (sentNone.turn === null) throw new Error("expected a receiver turn");
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\ncheck the dock"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Asked Portfolio."));
    worldRelease(portfolioRequest, modelReply("Noted, thanks!"));
    await untilStatus(world.db, sentNone.turn, "done");
    await untilBotTurnDone(world.db, portfolioMain);
    expect(botMessageCount(world.db, teamId)).toBe(0);

    const second = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-2",
        title: "Second",
        coordinator: "ada",
        members: ["ada", "scout"],
      }),
    );
    const next = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaMain,
        id: "msg-direct-two",
        text: "message scout now",
      }),
    );
    const adaRequestTwo = await waitRequest(world, requestText("message scout now"), "ada second turn");
    const sentTwo = await sendBot(world, await untilToken(next.turn), "scout", "check the rail", "k-two");
    if (sentTwo.turn === null) throw new Error("expected a receiver turn");
    const scoutRequest = await waitRequest(world, requestText("Message from Ada\ncheck the rail"), "scout turn");
    worldRelease(adaRequestTwo, modelReply("Asked Scout."));
    worldRelease(scoutRequest, modelReply("Noted, thanks!"));
    await untilStatus(world.db, sentTwo.turn, "done");
    expect(botMessageCount(world.db, teamId)).toBe(0);
    expect(botMessageCount(world.db, second.id)).toBe(0);
  });

  it("keeps the exchange cap count with mirror rows in a shared team", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaMain = await mainId(world.a, "ada");
    const scoutMain = await mainId(world.a, "scout");

    const started = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaMain,
        id: "msg-cap-start",
        text: "start exchange",
      }),
    );
    const env = { [TURN_TOKEN_ENV]: await untilToken(started.turn) };
    let previous: string | null = null;
    let sixth: Result<"bot.message"> | undefined;
    for (let index = 1; index <= 6; index += 1) {
      const key: string = previous === null ? "k-cap-1" : `reply:${previous}`;
      const sent: Result<"bot.message"> = await callMethod(
        world.daemon.socketPath,
        "bot.message",
        { bot: "scout", text: `round ${String(index)}`, key },
        undefined,
        env,
      );
      if (index < 6) {
        if (sent.turn === null) throw new Error("expected a receiver turn");
        previous = sent.turn;
      } else {
        sixth = sent;
      }
    }
    if (sixth === undefined) throw new Error("no sixth result");
    expect(sixth.turn).toBeNull();
    expect(sixth.state).toBe("refused");
    expect(sixth.reason).toBe(EXCHANGE_CAP_REASON);
    expect(botTurns(world.db, scoutMain)).toBe(5);
    const mirrors = dbBotMessageRows(world.db, teamId);
    expect(mirrors).toHaveLength(6);
    for (const row of mirrors) expect(textOrNull(row, "turn_id")).toBeNull();
    const counted = world.db
      .prepare(
        `SELECT count(*) AS n FROM messages
         WHERE kind = 'event' AND turn_id IS NOT NULL
           AND json_extract(data, '$.type') = 'bot-message'
           AND json_extract(data, '$.exchange.id') = (
             SELECT json_extract(data, '$.exchange.id') FROM messages WHERE json_extract(data, '$.key') = 'k-cap-1'
           )`,
      )
      .get();
    if (counted === undefined) throw new Error("no exchange count");
    expect(int(counted, "n")).toBe(5);
    await settleWorld(world);
  });

  it("does not mirror a person's 1:1 handoff between team members into the team", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const leadMain = await mainId(world.a, "lead");
    const scoutMain = await mainId(world.a, "scout");

    const started = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: leadMain,
        id: "msg-handoff",
        text: "@scout check the dock",
      }),
    );
    const leadRequest = await waitRequest(world, requestText("@scout check the dock"), "lead turn");
    const handed = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "scout", text: "Check the dock.", key: "handoff:msg-handoff:scout", handoff: "send" },
      undefined,
      { [TURN_TOKEN_ENV]: await untilToken(started.turn) },
    );
    if (handed.turn === null) throw new Error("expected a scout turn");
    const scoutRequest = await waitRequest(
      world,
      requestText("Message from Lead\nFor the user\nCheck the dock."),
      "scout turn",
    );
    worldRelease(leadRequest, modelReply("Handed to Scout."));
    worldRelease(scoutRequest, modelReply("Dock checked."));
    await untilStatus(world.db, handed.turn, "done");
    await untilStatus(world.db, started.turn, "done");

    expect(botMessageCount(world.db, teamId)).toBe(0);
    expect(turnCount(world.db, teamId)).toBe(0);
    const scoutPage = await read(world.a, scoutMain);
    expect(botMessages(scoutPage)).toEqual([
      expect.objectContaining({
        from: "lead",
        to: "scout",
        forUser: true,
        text: "Message from Lead\nFor the user\nCheck the dock.",
      }),
    ]);
  });
});

describe("bot message team routing", () => {
  it("records a handoff from a team or seat conversation in that team", async () => {
    const db = openDatabase(tempDatabaseFile());
    extra.push(db);
    migrate(db);
    const now = "2026-01-02T03:04:05.000Z";
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    const chain = [{ account: "acct-1", model: "model-a" }];
    createBot(db, { id: "lead", name: "Lead", chain }, now);
    createBot(db, { id: "scout", name: "Scout", chain }, now);
    createTeamRecord(db, { id: "team-1", title: "Launch", coordinator: "lead", members: ["lead", "scout"] }, now);
    const scoutSeat = seatOf(db, "team-1", "scout", now);
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: () => events(modelReply("Done.")),
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
    const host = {
      db,
      hub: new Hub(db),
      now: () => new Date(now),
      wait: () => Promise.resolve(),
      tools: [],
      fetch: () => Promise.reject(new Error("fetch was not used")),
      loadProvider: () => Promise.resolve({ provider, account: account() }),
    } as unknown as LoopHost;

    const fromTeam = deliverBotMessage(host, {
      senderId: "lead",
      bot: "scout",
      text: "Check the dock.",
      key: "handoff:msg-1:scout",
      handoff: { source: "team-1" },
    });
    expect(fromTeam.turn).not.toBeNull();
    const fromSeat = deliverBotMessage(host, {
      senderId: "lead",
      bot: "scout",
      text: "Check the rail.",
      key: "handoff:msg-2:scout",
      handoff: { source: scoutSeat },
    });
    expect(fromSeat.turn).not.toBeNull();
    await untilIdle(db);

    const rows = dbBotMessageRows(db, "team-1");
    expect(rows).toHaveLength(2);
    const [teamMirror, seatMirror] = rows;
    if (teamMirror === undefined || seatMirror === undefined) throw new Error("expected two handoff mirrors");
    const teamData = JSON.parse(text(teamMirror, "data")) as Record<string, unknown>;
    expect(teamData).toMatchObject({
      type: "bot-message",
      from: "lead",
      to: "scout",
      forUser: true,
      handoff: { source: "team-1", reply: null },
    });
    const seatData = JSON.parse(text(seatMirror, "data")) as Record<string, unknown>;
    expect(seatData).toMatchObject({
      type: "bot-message",
      from: "lead",
      to: "scout",
      forUser: true,
      handoff: { source: scoutSeat, reply: null },
    });
    for (const row of rows) {
      expect(textOrNull(row, "turn_id")).toBeNull();
      expect(JSON.parse(text(row, "data"))).not.toHaveProperty("key");
    }
  });
});

describe("team bot reply mention delivery guard", () => {
  it("nudges once in-turn when a team bot drafts an uncontacted @mention request, then delivers without duplicates", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const scoutMain = await mainId(world.a, "scout");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-guard-1", text: "Coordinate issue #2650" }),
    );
    const first = await waitRequest(world, requestText("Coordinate issue #2650"), "lead initial turn");
    expect(first.request.note).toContain("Writing @Name in a team reply is plain text");

    worldRelease(first, modelReply("@Scout #2650 \uB808\uC774\uC544\uC6C3 \uC218\uC815 \uC9C4\uD589\uD574 \uC8FC\uC138\uC694."));
    const check = await waitRequest(world, requestText("Your draft team reply mentioned @Scout (scout)"), "lead self-check");
    expect(botMessageCount(world.db, scoutMain)).toBe(0);
    expect(turnCount(world.db, scoutMain)).toBe(0);

    const token = await untilToken(post.turn);
    const sent = await sendBot(world, token, "scout", "Please implement #2650 layout fix.", "k-guard-1");
    if (sent.turn === null) throw new Error("expected scout turn");
    const scoutRequest = await waitRequest(world, requestText("Please implement #2650 layout fix."), "scout turn");

    worldRelease(check, modelReply("@Scout\uC5D0\uAC8C #2650 \uC791\uC5C5\uC744 \uC804\uB2EC\uD588\uC2B5\uB2C8\uB2E4."));
    worldRelease(scoutRequest, modelReply("(\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c)"));
    await untilStatus(world.db, post.turn, "done");
    await untilStatus(world.db, sent.turn, "done");

    const teamPage = await read(world.a, teamId);
    const replies = teamPage.messages.filter((message) => message.kind === "assistant" && message.turn === post.turn);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ text: "@Scout\uC5D0\uAC8C #2650 \uC791\uC5C5\uC744 \uC804\uB2EC\uD588\uC2B5\uB2C8\uB2E4." });
    expect(botMessageCount(world.db, scoutMain)).toBe(1);
    const stored = world.db.prepare("SELECT data FROM messages WHERE id = ?").get(sent.message);
    if (stored === undefined) throw new Error("no bot message row");
    expect(JSON.parse(text(stored, "data"))).toMatchObject({ callerTurn: post.turn, to: "scout" });
  });

  it("does not nudge or wake a bot on status-report @mentions", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const scoutMain = await mainId(world.a, "scout");

    const firstPost = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-report-ko", text: "What is the status?" }),
    );
    const first = await waitRequest(world, requestText("What is the status?"), "lead report ko");
    worldRelease(first, modelReply("@Scout\uAC00 PR #2632\uB97C \uBA38\uC9C0\uD588\uC2B5\uB2C8\uB2E4."));
    await untilStatus(world.db, firstPost.turn, "done");

    const secondPost = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-report-en", text: "Any other update?" }),
    );
    const second = await waitRequest(world, requestText("Any other update?"), "lead report en");
    worldRelease(second, modelReply("@Scout merged PR #2632."));
    await untilStatus(world.db, secondPost.turn, "done");

    expect(world.held).toHaveLength(2);
    expect(botMessageCount(world.db, scoutMain)).toBe(0);
    expect(turnCount(world.db, scoutMain)).toBe(0);
  });

  it("bounds the self-check to once per turn and never wakes the mentioned bot if the speaker declines", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const scoutMain = await mainId(world.a, "scout");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-bounded", text: "Give me a quick note" }),
    );
    const first = await waitRequest(world, requestText("Give me a quick note"), "lead ambiguous draft");
    worldRelease(first, modelReply("@Scout #2650 \uCC38\uACE0\uC6A9\uC785\uB2C8\uB2E4."));
    const check = await waitRequest(world, requestText("Your draft team reply mentioned @Scout (scout)"), "lead one-shot check");
    worldRelease(check, modelReply("@Scout #2650 \uCC38\uACE0\uC6A9\uC785\uB2C8\uB2E4."));
    await untilStatus(world.db, post.turn, "done");

    expect(world.held).toHaveLength(2);
    expect(botMessageCount(world.db, scoutMain)).toBe(0);
    expect(turnCount(world.db, scoutMain)).toBe(0);
  });

  it("does not nudge or duplicate when classify bot message already ran for that bot in the same turn", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const scoutMain = await mainId(world.a, "scout");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-already", text: "Delegate #2650" }),
    );
    const first = await waitRequest(world, requestText("Delegate #2650"), "lead already-sent turn");
    const sent = await sendBot(world, await untilToken(post.turn), "scout", "Handle #2650.", "k-already-1");
    if (sent.turn === null) throw new Error("expected scout turn");
    const scoutRequest = await waitRequest(world, requestText("Handle #2650."), "scout turn");

    worldRelease(first, modelReply("@Scout #2650 \uB808\uC774\uC544\uC6C3 \uC218\uC815 \uC9C4\uD589\uD574 \uC8FC\uC138\uC694."));
    worldRelease(scoutRequest, modelReply("(\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c)"));
    await untilStatus(world.db, post.turn, "done");
    await untilStatus(world.db, sent.turn, "done");

    expect(world.held).toHaveLength(2);
    expect(botMessageCount(world.db, scoutMain)).toBe(1);
  });

  it("catches uncontacted @mentions posted through classify send without duplicating the team reply", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const scoutMain = await mainId(world.a, "scout");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-send-guard", text: "Post update for team" }),
    );
    const first = await waitRequest(world, requestText("Post update for team"), "lead classify send turn");
    const token = await untilToken(post.turn);
    await callMethod(
      world.daemon.socketPath,
      "conversation.post",
      {
        conversation: teamId,
        id: "posted-mention-1",
        key: "k-post-1",
        text: "@Scout #2650 \uB808\uC774\uC544\uC6C3 \uC218\uC815 \uC9C4\uD589\uD574 \uC8FC\uC138\uC694.",
        post: "message",
      },
      undefined,
      { [TURN_TOKEN_ENV]: token },
    );

    worldRelease(first, modelReply(""));
    const check = await waitRequest(world, requestText("Your posted team message mentioned @Scout (scout)"), "lead posted self-check");
    expect(check.request.messages.at(-1)?.text).toContain("duplicate chat message");

    const sent = await sendBot(world, token, "scout", "Please handle #2650.", "k-send-guard-1");
    if (sent.turn === null) throw new Error("expected scout turn");
    const scoutRequest = await waitRequest(world, requestText("Please handle #2650."), "scout turn");

    worldRelease(check, modelReply(""));
    worldRelease(scoutRequest, modelReply("(\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c)"));
    await untilStatus(world.db, post.turn, "done");
    await untilStatus(world.db, sent.turn, "done");

    const teamPage = await read(world.a, teamId);
    const replies = teamPage.messages.filter((message) => message.kind === "assistant" && message.turn === post.turn);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.id).toBe("posted-mention-1");
    expect(botMessageCount(world.db, scoutMain)).toBe(1);
  });

  it("does not nudge when a bot-triggered team seat reply mentions the inbound sender", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const scoutMain = await mainId(world.a, "scout");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-inbound-sender", text: "@ada ask Scout for status" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Scout for status"), "ada seat turn");
    const sent = await sendBot(world, await untilToken(post.turn), "scout", "status?", "k-inbound-1");
    if (sent.turn === null) throw new Error("expected scout turn");
    const scoutRequest = await waitRequest(world, requestText("Message from Ada\nstatus?"), "scout turn");
    worldRelease(adaRequest, modelReply("Asked Scout."));
    worldRelease(scoutRequest, modelReply("Ready on my side."));

    const followRequest = await waitRequest(
      world,
      requestText("Message from Scout\nReady on my side."),
      "ada bot follow-up",
    );
    worldRelease(followRequest, modelReply("@Scout please check the next step too."));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, adaSeat);

    expect(world.held.filter((entry) => entry.request.messages.some((m) => m.text.includes("Your draft team reply mentioned")))).toEqual([]);
    expect(botMessageCount(world.db, scoutMain)).toBe(1);
  });
});

function sendBot(
  world: World,
  token: string,
  bot: string,
  body: string,
  key: string,
): Promise<Result<"bot.message">> {
  return callMethod(
    world.daemon.socketPath,
    "bot.message",
    { bot, text: body, key },
    undefined,
    { [TURN_TOKEN_ENV]: token },
  );
}

function worldRelease(entry: Held, events: ModelEvent[]): void {
  entry.release(events);
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const held: Held[] = [];
  heldLists.push(held);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: providerFor(held), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const bot of [
    { id: "lead", name: "Lead" },
    { id: "ada", name: "Ada" },
    { id: "scout", name: "Scout" },
    { id: "portfolio", name: "Portfolio" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", {
      id: bot.id,
      name: bot.name,
      chain: [{ account: "acct-1", model: "model-a" }],
    });
  }
  const a = await connect(daemon.port);
  const paired = await pair(daemon, home, dataDir, "Box one");
  expect((await a.hello(paired.id, paired.key, null)).ok).toBe(true);
  return { daemon, home, dataDir, db, a, held };
}

async function createTeam(world: World): Promise<string> {
  const created = ok<"team.create">(
    await world.a.call("team.create", { id: "team-1", title: "Launch", coordinator: "lead", members: ["lead", "ada", "scout"] }),
  );
  return created.id;
}

function requestText(body: string): (request: ModelRequest) => boolean {
  return (request) =>
    request.messages.some((message) => message.role === "user" && message.text.includes(body));
}

async function waitRequest(
  world: World,
  match: (request: ModelRequest) => boolean,
  label: string,
): Promise<Held> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = world.held.find((entry) => !entry.released && match(entry.request));
    if (found !== undefined) return found;
    await pause(5);
  }
  throw new Error(`no ${label}`);
}

async function untilToken(turnId: string): Promise<string> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const token = tokenForTurn(turnId);
    if (token !== null) return token;
    await pause(5);
  }
  throw new Error("no turn token");
}

async function untilStatus(db: DatabaseSync, turnId: string, status: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(turnId);
    if (row !== undefined && text(row, "status") === status) return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(turnId);
  throw new Error(`turn ${turnId} is ${row === undefined ? "missing" : text(row, "status")}`);
}

async function untilBotTurnDone(db: DatabaseSync, conversationId: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = db
      .prepare("SELECT status FROM turns WHERE conversation_id = ? AND trigger = 'bot'")
      .all(conversationId);
    if (rows.length > 0 && rows.every((row) => text(row, "status") === "done")) return;
    await pause(5);
  }
  throw new Error(`no finished bot turn in ${conversationId}`);
}

function botTurns(db: DatabaseSync, conversationId: string): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ? AND trigger = 'bot'")
    .get(conversationId);
  return row === undefined ? 0 : int(row, "n");
}

function botMessageCount(db: DatabaseSync, conversationId: string): number {
  const rows = db.prepare("SELECT data FROM messages WHERE conversation_id = ? AND kind = 'event'").all(conversationId);
  let count = 0;
  for (const row of rows) {
    const data = JSON.parse(text(row, "data")) as { type?: string };
    if (data.type === "bot-message") count += 1;
  }
  return count;
}

type ReadEventMessage = Extract<Result<"conversation.read">["messages"][number], { kind: "event" }>;

function botMessages(page: Result<"conversation.read">): ReadEventMessage[] {
  return page.messages.flatMap((message) =>
    message.kind === "event" && message.type === "bot-message" ? [message] : [],
  );
}

function dbBotMessageRows(db: DatabaseSync, conversationId: string): Row[] {
  return db
    .prepare(
      `SELECT data, turn_id, text, created_at FROM messages
       WHERE conversation_id = ? AND kind = 'event' AND json_extract(data, '$.type') = 'bot-message'
       ORDER BY seq`,
    )
    .all(conversationId);
}

function turnCount(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ?").get(conversationId);
  return row === undefined ? 0 : int(row, "n");
}

async function untilIdle(db: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const busy = db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running' OR queued = 1").get();
    if (busy !== undefined && int(busy, "n") === 0) return;
    await pause(10);
  }
  throw new Error("turns still busy");
}

async function settleWorld(world: World): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    for (const entry of world.held) if (!entry.released) entry.release(modelReply(""));
    const busy = world.db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running' OR queued = 1").get();
    if (busy !== undefined && int(busy, "n") === 0 && world.held.every((entry) => entry.released)) return;
    await pause(10);
  }
  throw new Error("turns still busy after releasing held requests");
}

function unreadOf(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) throw new Error(`no conversation ${conversationId}`);
  return int(row, "unread_count");
}

function noticeCount(db: DatabaseSync, conversationId: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM events
       JOIN messages ON messages.id = events.ref
       WHERE events.type = 'notice' AND messages.conversation_id = ?`,
    )
    .get(conversationId);
  if (row === undefined) throw new Error("no notice count");
  return int(row, "n");
}

async function listed(client: TestClient): Promise<Result<"bot.list">> {
  return ok<"bot.list">(await client.call("bot.list", {}));
}

async function read(client: TestClient, conversationId: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
}

async function mainId(client: TestClient, botId: string): Promise<string> {
  const row = (await listed(client)).conversations.find((item) => item.bot === botId && item.kind === "main");
  if (row === undefined) throw new Error(`no main for ${botId}`);
  return row.id;
}

async function seatId(client: TestClient, teamId: string, botId: string): Promise<string> {
  const team = (await listed(client)).conversations.find((item) => item.id === teamId);
  const seat = team?.seats?.find((item) => item.bot === botId);
  if (seat === undefined) throw new Error(`no seat for ${botId}`);
  return seat.conversation;
}

async function pair(
  daemon: RunningDaemon,
  home: string,
  dataDir: string,
  name: string,
): Promise<{ id: string; key: TestKey }> {
  const listedDevices = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  expect(listedDevices.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listedDevices.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listedDevices.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function connect(port: number): Promise<TestClient> {
  const client = await TestClient.connect(port);
  clients.push(client);
  return client;
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function providerFor(held: Held[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      if (request.tools?.some((tool) => tool.name === "team_route")) return events(modelReply("no route"));
      let resolveEvents: (list: ModelEvent[]) => void = () => undefined;
      const pending = new Promise<ModelEvent[]>((resolve) => {
        resolveEvents = resolve;
      });
      const entry: Held = {
        request,
        released: false,
        release: (list) => {
          entry.released = true;
          resolveEvents(list);
        },
      };
      held.push(entry);
      return events(pending);
    },
    classify: () => ({ failure: "network", action: "stop", retryAfterSeconds: null, message: "the provider request failed" }),
  };
}

function account(): ProviderAccount {
  return {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-not-a-key",
  };
}

function modelReply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function done(stop: Stop): ModelEvent {
  return {
    type: "done",
    stop,
    rawStop: stop,
    refusal: "",
    output: [],
    error: stop === "error" ? { type: "server_error", message: "boom" } : undefined,
  };
}

function events(list: ModelEvent[] | Promise<ModelEvent[]>): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const value of await list) yield value;
    },
  };
}
