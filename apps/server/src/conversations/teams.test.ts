import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Conversation, MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { botFolder } from "../permissions/paths.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

const MEMBERS = [
  { bot: "lead", role: "leader" },
  { bot: "ada", role: "member" },
  { bot: "scout", role: "member" },
  { bot: "scoutlead", role: "member" },
];

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("teams", () => {
  it("shows the same members to both clients and refuses a bad team", async () => {
    const world = await boot([]);
    const params = {
      id: "team-1",
      title: "Launch",
      coordinator: "lead",
      members: ["lead", "scout", "ada", "scoutlead"],
    };
    const created = ok<"team.create">(await world.a.call("team.create", params));
    expect(created.kind).toBe("team");
    expect(created.bot).toBe("lead");
    expect(created.title).toBe("Launch");
    expect(created.members).toEqual(MEMBERS);
    const seen = await world.b.waitFor((event) => event.event === "conversation" && event.data.id === "team-1");
    if (seen.event !== "conversation") throw new Error("not a conversation");
    expect(seen.data.members).toEqual(MEMBERS);
    const listA = await listed(world.a);
    const listB = await listed(world.b);
    expect(conversationOf(listA, "team-1")).toEqual(conversationOf(listB, "team-1"));
    expect(conversationOf(listA, "team-1").members).toEqual(MEMBERS);

    const ninth = await world.a.call("team.create", {
      id: "team-nine",
      title: "Nine",
      coordinator: "lead",
      members: ["lead", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8"],
    });
    expect(codeOf(ninth)).toBe("invalid_params");
    const one = await world.a.call("team.create", {
      id: "team-one",
      title: "One",
      coordinator: "lead",
      members: ["lead"],
    });
    expect(codeOf(one)).toBe("invalid_params");
    expect(conversationEvents(world.db, "team-1")).toBe(1);

    const again = ok<"team.create">(await world.a.call("team.create", params));
    expect(again).toEqual(created);
    await pause(50);
    expect(conversationEvents(world.db, "team-1")).toBe(1);
    expect(world.b.events.filter((event) => event.event === "conversation" && event.data.id === "team-1")).toHaveLength(1);
    const after = await listed(world.a);
    expect(after.conversations.some((item) => item.id === "team-nine" || item.id === "team-one")).toBe(false);
  });

  it("accepts seven and eight members and refuses nine or fewer than two", async () => {
    const world = await boot([]);
    for (const id of ["m4", "m5", "m6", "m7"]) {
      await callMethod(world.daemon.socketPath, "bot.create", {
        id,
        name: id,
        chain: [{ account: "acct-1", model: "model-a" }],
      });
    }
    const eight = ["lead", "scout", "ada", "scoutlead", "m4", "m5", "m6", "m7"];
    const seven = eight.slice(0, 7);
    const nine = [...eight, "m8"];
    const created7 = ok<"team.create">(
      await world.a.call("team.create", { id: "team-seven", title: "Seven", coordinator: "lead", members: seven }),
    );
    expect(created7.members?.map((member) => member.bot).sort()).toEqual([...seven].sort());
    const created8 = ok<"team.create">(
      await world.a.call("team.create", { id: "team-eight", title: "Eight", coordinator: "lead", members: eight }),
    );
    expect(created8.members?.map((member) => member.bot).sort()).toEqual([...eight].sort());
    const tooMany = await world.a.call("team.create", {
      id: "team-nine",
      title: "Nine",
      coordinator: "lead",
      members: nine,
    });
    expect(codeOf(tooMany)).toBe("invalid_params");
    const tooFew = await world.a.call("team.create", {
      id: "team-one",
      title: "One",
      coordinator: "lead",
      members: ["lead"],
    });
    expect(codeOf(tooFew)).toBe("invalid_params");
    if (!tooFew.ok) expect(tooFew.error.message).toBe("a team has 2 to 8 bots");

    const updated7 = ok<"team.update">(
      await world.a.call("team.update", {
        id: "team-eight",
        key: "key-seven",
        coordinator: "lead",
        members: seven,
      }),
    );
    expect(updated7.members).toHaveLength(7);
    const updated8 = ok<"team.update">(
      await world.a.call("team.update", {
        id: "team-seven",
        key: "key-eight",
        coordinator: "lead",
        members: eight,
      }),
    );
    expect(updated8.members).toHaveLength(8);
    const updateTooMany = await world.a.call("team.update", {
      id: "team-seven",
      key: "key-nine",
      coordinator: "lead",
      members: nine,
    });
    expect(codeOf(updateTooMany)).toBe("invalid_params");
    const updateTooFew = await world.a.call("team.update", {
      id: "team-seven",
      key: "key-one",
      coordinator: "lead",
      members: ["lead"],
    });
    expect(codeOf(updateTooFew)).toBe("invalid_params");
    if (!updateTooFew.ok) expect(updateTooFew.error.message).toBe("a team has 2 to 8 bots");
    expect(conversationOf(await listed(world.a), "team-eight").members).toHaveLength(7);
  });

  it("routes a team post to the leader or a named member", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const created = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-1",
        title: "Launch",
        coordinator: "lead",
        members: ["lead", "scout", "ada", "scoutlead"],
      }),
    );
    const list = await listed(world.a);
    const teamId = created.id;
    expect(conversationOf(list, teamId).bot).toBe("lead");
    const leadMain = mainId(list, "lead");
    const scoutMain = mainId(list, "scout");
    const adaMain = mainId(list, "ada");
    const scoutLeadMain = mainId(list, "scoutlead");
    expect(conversationOf(list, scoutMain).bot).toBe("scout");
    expect(conversationOf(list, adaMain).bot).toBe("ada");
    expect(conversationOf(list, scoutLeadMain).bot).toBe("scoutlead");

    const unnamed = await sendOne(world, captured, teamId, "msg-status", "status please");
    const teamAfter = await read(world.a, teamId);
    expect(teamAfter.turns.map((turn) => turn.id)).toEqual([unnamed.sent.turn]);
    expect(teamAfter.turns[0]?.conversation).toBe(teamId);
    expect(userLines(teamAfter)).toEqual(["status please"]);
    expect(turnIds(await read(world.a, leadMain))).toEqual([]);
    expect(userTexts(unnamed.request)).toEqual(["status please"]);

    const namedLead = await sendOne(world, captured, teamId, "msg-lead", "@lead hello");
    const leadSeat = await seatId(world.a, teamId, "lead");
    const leadPage = await read(world.a, leadSeat);
    expect(leadPage.turns.map((turn) => turn.id)).toEqual([namedLead.sent.turn]);
    expect(leadPage.turns[0]?.conversation).toBe(leadSeat);
    expect(turnIds(await read(world.a, leadMain))).toEqual([]);
    expect(userLines(leadPage)).toEqual(["@lead hello"]);
    expect(userTexts(namedLead.request)).toHaveLength(1);
    expect(userTexts(namedLead.request)[0]).toContain("Recent team messages:\nperson: status please");
    expect(userTexts(namedLead.request)[0]).toContain("@lead hello");
    expect(turnIds(await read(world.a, teamId))).toEqual([unnamed.sent.turn]);

    const hello = await sendOne(world, captured, teamId, "msg-hello", "Scout, hello");
    const scoutSeat = await seatId(world.a, teamId, "scout");
    const scoutHello = await read(world.a, scoutSeat);
    expect(scoutHello.turns.map((turn) => turn.id)).toEqual([hello.sent.turn]);
    expect(scoutHello.turns[0]?.conversation).toBe(scoutSeat);
    expect(userLines(scoutHello)).toEqual(["Scout, hello"]);
    expect(userTexts(hello.request)).toHaveLength(1);
    expect(userTexts(hello.request)[0]).toContain("Recent team messages:\nperson: status please\nLead: ok");
    expect(userTexts(hello.request)[0]).toContain("Scout, hello");
    expect(turnIds(await read(world.a, teamId))).toEqual([unnamed.sent.turn]);

    const atScout = await sendOne(world, captured, teamId, "msg-at", "@scout report");
    const scoutAt = await read(world.a, scoutSeat);
    expect(scoutAt.turns.map((turn) => turn.conversation)).toEqual([scoutSeat, scoutSeat]);
    expect(scoutAt.turns[1]?.id).toBe(atScout.sent.turn);
    expect(userLines(scoutAt)).toEqual(["Scout, hello", "@scout report"]);
    expect(userTexts(atScout.request)).toHaveLength(2);
    expect(userTexts(atScout.request)[0]).toContain("Scout, hello");
    expect(userTexts(atScout.request)[1]).toContain("@scout report");
    expect(turnIds(await read(world.a, teamId))).toEqual([unnamed.sent.turn]);
    expect(userLines(await read(world.a, teamId))).toEqual(["status please", "@lead hello", "Scout, hello", "@scout report"]);

    const longest = await sendOne(world, captured, teamId, "msg-long", "@ScoutLead status");
    const scoutLeadSeat = await seatId(world.a, teamId, "scoutlead");
    const leadNamed = await read(world.a, scoutLeadSeat);
    expect(leadNamed.turns.map((turn) => turn.id)).toEqual([longest.sent.turn]);
    expect(leadNamed.turns[0]?.conversation).toBe(scoutLeadSeat);
    expect(userLines(leadNamed)).toEqual(["@ScoutLead status"]);
    expect(userTexts(longest.request)).toHaveLength(1);
    expect(userTexts(longest.request)[0]).toContain("Recent team messages");
    expect(userTexts(longest.request)[0]).toContain("@ScoutLead status");
    expect(turnIds(await read(world.a, scoutSeat))).toEqual(scoutAt.turns.map((turn) => turn.id));
    expect(turnIds(await read(world.a, teamId))).toEqual([unnamed.sent.turn]);

    const both = "@ada @scout both";
    const scoutBefore = new Set(turnIds(await read(world.a, scoutSeat)));
    const from = captured.length;
    const sent = ok<"conversation.send">(await world.a.call("conversation.send", { conversation: teamId, id: "msg-both", text: both }));
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaNow = await read(world.a, adaSeat);
    expect(adaNow.turns.map((turn) => turn.id)).toEqual([sent.turn]);
    expect(adaNow.turns[0]?.conversation).toBe(adaSeat);
    const scoutNow = await read(world.a, scoutSeat);
    const scoutNew = scoutNow.turns.map((turn) => turn.id).filter((id) => !scoutBefore.has(id));
    expect(scoutNew).toHaveLength(1);
    expect(scoutNew).not.toContain(sent.turn);
    const scoutTurn = scoutNew[0];
    if (scoutTurn === undefined) throw new Error("no scout turn");
    await untilDone(world.db, sent.turn);
    await untilDone(world.db, scoutTurn);
    const pair = captured.slice(from);
    expect(pair).toHaveLength(2);
    forbid(pair);
    const fresh = pair.filter((request) => userTexts(request).length === 1);
    const continued = pair.filter((request) => userTexts(request).length > 1);
    expect(userTexts(only(fresh))).toHaveLength(1);
    expect(userTexts(only(fresh))[0]).toContain("Recent team messages");
    expect(userTexts(only(fresh))[0]).toContain(both);
    expect(userTexts(only(continued)).at(-1)).toContain(both);
    expect(userLines(await read(world.a, adaSeat))).toEqual([both]);
    expect(userLines(await read(world.a, scoutSeat)).at(-1)).toBe(both);
    expect(turnIds(await read(world.a, teamId))).toEqual([unnamed.sent.turn]);
    expect(turnIds(await read(world.a, scoutLeadSeat))).toEqual([longest.sent.turn]);
    for (const main of [leadMain, scoutMain, adaMain, scoutLeadMain]) {
      const page = await read(world.a, main);
      expect(page.turns).toEqual([]);
      expect(page.messages).toEqual([]);
    }
    const seats = conversationOf(await listed(world.a), teamId).seats ?? [];
    expect(seats.map((seat) => seat.bot).sort()).toEqual(["ada", "lead", "scout", "scoutlead"]);
    expect((await listed(world.a)).conversations.some((item) => item.kind === "seat")).toBe(false);

    const mail = "mail ada@example.com about the plan\n> @scout do this\n@nobody is this you";
    const beforeMail = {
      team: turnIds(await read(world.a, teamId)),
      lead: turnIds(await read(world.a, leadSeat)),
      scout: turnIds(await read(world.a, scoutSeat)),
      ada: turnIds(await read(world.a, adaSeat)),
      scoutLead: turnIds(await read(world.a, scoutLeadSeat)),
    };
    const mailed = await sendOne(world, captured, teamId, "msg-mail", mail);
    const teamMail = await read(world.a, teamId);
    expect(teamMail.turns.map((turn) => turn.id)).toEqual([...beforeMail.team, mailed.sent.turn]);
    expect(teamMail.turns.at(-1)?.conversation).toBe(teamId);
    expect(userLines(teamMail)).toEqual([
      "status please",
      "@lead hello",
      "Scout, hello",
      "@scout report",
      "@ScoutLead status",
      both,
      mail,
    ]);
    expect(userTexts(mailed.request)).toEqual(["status please", mail]);
    expect(turnIds(await read(world.a, leadSeat))).toEqual(beforeMail.lead);
    expect(turnIds(await read(world.a, scoutSeat))).toEqual(beforeMail.scout);
    expect(turnIds(await read(world.a, adaSeat))).toEqual(beforeMail.ada);
    expect(turnIds(await read(world.a, scoutLeadSeat))).toEqual(beforeMail.scoutLead);
    expect(conversationOf(await listed(world.a), teamId).bot).toBe("lead");
    forbid(captured);

    const scoutBeforeResend = turnIds(await read(world.a, scoutSeat));
    const again = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-hello", text: "Scout, hello" }),
    );
    expect(again).toEqual(hello.sent);
    expect(turnIds(await read(world.a, scoutSeat))).toEqual(scoutBeforeResend);
    expect(turnIds(await read(world.a, teamId))).toEqual(teamMail.turns.map((turn) => turn.id));
  });

  it("adds, changes, and removes a team from the command line", async () => {
    const world = await boot([]);
    const env = { MARU_HOME: world.dataDir };
    const bad = await run(["team", "nope"], { env, home: world.home });
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("usage: classify team add | set | rm");

    const added = await run(
      ["team", "add", "team-cli", "--title", "Launch", "--coordinator", "lead", "--member", "scout", "--member", "ada"],
      { env, home: world.home },
    );
    expect(added).toEqual({
      exitCode: 0,
      stdout: "team-cli  Launch\nlead  leader\nada  member\nscout  member\n",
      stderr: "",
    });

    const titled = await run(["team", "set", "team-cli", "--title", "Renamed"], { env, home: world.home });
    expect(titled.exitCode).toBe(0);
    expect(titled.stdout.startsWith("team-cli  Renamed\n")).toBe(true);
    const listedBots = await callMethod(world.daemon.socketPath, "bot.list", {});
    expect(listedBots.conversations.find((item) => item.id === "team-cli")?.title).toBe("Renamed");
    expect(listedBots.conversations.find((item) => item.id === "team-cli")?.members).toEqual([
      { bot: "lead", role: "leader" },
      { bot: "ada", role: "member" },
      { bot: "scout", role: "member" },
    ]);

    const removed = await run(["team", "rm", "team-cli"], { env, home: world.home });
    expect(removed).toEqual({ exitCode: 0, stdout: "removed team-cli\n", stderr: "" });
    const after = await callMethod(world.daemon.socketPath, "bot.list", {});
    expect(after.conversations.some((item) => item.id === "team-cli")).toBe(false);
  });

  it("removes a team that would keep fewer than two bots", async () => {
    const world = await boot([]);
    ok<"team.create">(
      await world.a.call("team.create", {
        id: "pair",
        title: "Pair",
        coordinator: "lead",
        members: ["lead", "scout"],
      }),
    );
    ok<"team.create">(
      await world.a.call("team.create", {
        id: "trio",
        title: "Trio",
        coordinator: "lead",
        members: ["lead", "scout", "ada"],
      }),
    );
    const frame = await world.a.call("bot.delete", { id: "scout", key: "drop-scout" });
    if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
    const list = await listed(world.a);
    expect(list.bots.some((bot) => bot.id === "scout")).toBe(false);
    expect(list.conversations.some((item) => item.id === "pair")).toBe(false);
    expect(mainId(list, "lead")).toBeTruthy();
    const trio = conversationOf(list, "trio");
    expect(trio.members).toEqual([
      { bot: "lead", role: "leader" },
      { bot: "ada", role: "member" },
    ]);
  });
  it("keeps a member's answer to a team post in its seat, tagged with the team, and out of its main", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const teamId = await launchTeam(world);
    const adaMain = mainId(await listed(world.a), "ada");

    const asked = await sendOne(world, captured, teamId, "msg-ask", "@ada check the plan");
    expect(userTexts(asked.request)).toEqual(["@ada check the plan"]);

    const team = await read(world.a, teamId);
    const post = team.messages.find((message) => message.id === "msg-ask");
    expect(post).toMatchObject({ kind: "user", text: "@ada check the plan", turn: null });
    expect(post?.team).toEqual({ conversation: teamId, post: "msg-ask" });
    expect(turnIds(team)).toEqual([]);
    const edit = await world.a.call("conversation.edit", { conversation: teamId, message: "msg-ask", text: "@ada check it", key: "edit-1" });
    expect(codeOf(edit)).toBe("conflict");

    const adaSeat = await seatId(world.a, teamId, "ada");
    const main = await read(world.a, adaMain);
    expect(main.turns).toEqual([]);
    expect(main.messages).toEqual([]);
    const ada = await read(world.a, adaSeat);
    expect(ada.turns.map((turn) => turn.id)).toEqual([asked.sent.turn]);
    expect(ada.messages.map((message) => message.kind)).toEqual(["user", "assistant"]);
    for (const message of ada.messages) {
      expect(message.turn).toBe(asked.sent.turn);
      expect(message.team).toEqual({ conversation: teamId, post: "msg-ask" });
    }
    expect(ada.messages[0]?.id).not.toBe("msg-ask");
    expect(conversationOf(await listed(world.a), adaMain).unread).toBe(0);

    const notice = await world.a.waitFor((event) => event.event === "notice" && event.data.bot === "ada");
    if (notice.event !== "notice") throw new Error("not a notice");
    expect(notice.data.conversation).toBe(teamId);

    const again = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-ask", text: "@ada check the plan" }),
    );
    expect(again).toEqual(asked.sent);
    expect(turnIds(await read(world.a, adaSeat))).toEqual([asked.sent.turn]);
  });

  it("sends a reply to a member's message to that member without naming it", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const teamId = await launchTeam(world);
    const list = await listed(world.a);
    const adaMain = mainId(list, "ada");
    const scoutMain = mainId(list, "scout");
    await sendOne(world, captured, teamId, "msg-ask", "@ada check the plan");
    const adaSeat = await seatId(world.a, teamId, "ada");
    const answer = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "assistant");
    if (answer === undefined) throw new Error("no answer from ada");

    const why = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-why", text: "why?", replyTo: answer.id }),
    );
    await untilDone(world.db, why.turn);
    expect(why.message).toBe("msg-why");
    const adaRows = (await read(world.a, adaSeat)).messages.filter((message) => message.turn === why.turn);
    expect(adaRows[0]).toMatchObject({ kind: "user", text: "why?", replyTo: answer.id, team: { conversation: teamId, post: "msg-why" } });
    expect(turnIds(await read(world.a, teamId))).toEqual([]);
    expect((await read(world.a, teamId)).messages.at(-1)).toMatchObject({ id: "msg-why", text: "why?", replyTo: answer.id });

    const both = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-both", text: "@scout agree?", replyTo: answer.id }),
    );
    const adaBoth = (await read(world.a, adaSeat)).messages.find((message) => message.kind === "user" && message.team?.post === "msg-both");
    expect(adaBoth).toMatchObject({ text: "@scout agree?", replyTo: answer.id, turn: both.turn });
    const scoutBoth = (await read(world.a, await seatId(world.a, teamId, "scout"))).messages.find(
      (message) => message.kind === "user" && message.team?.post === "msg-both",
    );
    expect((await read(world.a, adaMain)).messages).toEqual([]);
    expect((await read(world.a, scoutMain)).messages).toEqual([]);
    expect(scoutBoth).toMatchObject({ text: "> Ada wrote:\n> ok\n\n@scout agree?" });
    expect(scoutBoth?.kind === "user" ? scoutBoth.replyTo : "none").toBeUndefined();

    const gone = await world.a.call("conversation.send", { conversation: teamId, id: "msg-gone", text: "and this?", replyTo: "missing-message" });
    expect(codeOf(gone)).toBe("not_found");
    expect((await read(world.a, teamId)).messages.some((message) => message.id === "msg-gone")).toBe(false);
  });

  it("stores, returns, and edits comments through the protocol", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const adaMain = mainId(await listed(world.a), "ada");
    await sendOne(world, captured, adaMain, "msg-1", "hello");
    const first = await read(world.a, adaMain);
    const answer = first.messages.find((message) => message.kind === "assistant");
    if (answer === undefined) throw new Error("no assistant reply");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: adaMain,
        id: "msg-comment",
        text: "",
        comments: [
          { source: answer.id, quote: "ok", comment: "say more" },
          { source: "msg-1", quote: "hello" },
        ],
      }),
    );
    await untilDone(world.db, sent.turn);
    const stored = (await read(world.a, adaMain)).messages.find((message) => message.id === "msg-comment");
    expect(stored).toMatchObject({
      kind: "user",
      text: "",
      comments: [
        { source: answer.id, quote: "ok", comment: "say more", author: "Ada" },
        { source: "msg-1", quote: "hello" },
      ],
    });
    const edited = ok<"conversation.edit">(
      await world.a.call("conversation.edit", {
        conversation: adaMain,
        message: "msg-comment",
        text: "Changed",
        key: "edit-1",
      }),
    );
    await untilDone(world.db, edited.turn);
    expect((await read(world.a, adaMain)).messages.find((message) => message.id === "msg-comment")).toMatchObject({
      kind: "user",
      text: "Changed",
      comments: [
        { source: answer.id, quote: "ok", comment: "say more", author: "Ada" },
        { source: "msg-1", quote: "hello" },
      ],
    });
    const replaced = ok<"conversation.edit">(
      await world.a.call("conversation.edit", {
        conversation: adaMain,
        message: "msg-comment",
        text: "Changed again",
        key: "edit-2",
        comments: [{ source: "msg-1", quote: "hello", comment: "greet better" }],
      }),
    );
    await untilDone(world.db, replaced.turn);
    expect((await read(world.a, adaMain)).messages.find((message) => message.id === "msg-comment")).toMatchObject({
      kind: "user",
      text: "Changed again",
      comments: [{ source: "msg-1", quote: "hello", comment: "greet better" }],
    });
    const cleared = ok<"conversation.edit">(
      await world.a.call("conversation.edit", {
        conversation: adaMain,
        message: "msg-comment",
        text: "No comments",
        key: "edit-3",
        comments: [],
      }),
    );
    await untilDone(world.db, cleared.turn);
    const without = (await read(world.a, adaMain)).messages.find((message) => message.id === "msg-comment");
    expect(without).toMatchObject({ kind: "user", text: "No comments" });
    expect(without !== undefined && without.kind === "user" ? "comments" in without : true).toBe(false);
    const bad = await world.a.call("conversation.send", {
      conversation: adaMain,
      id: "msg-bad",
      text: "bad",
      comments: [{ source: "missing-message", quote: "x" }],
    });
    expect(codeOf(bad)).toBe("not_found");
    expect((await read(world.a, adaMain)).messages.some((message) => message.id === "msg-bad")).toBe(false);
    const plain = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: adaMain, id: "msg-plain", text: "old client" }),
    );
    await untilDone(world.db, plain.turn);
    const old = (await read(world.a, adaMain)).messages.find((message) => message.id === "msg-plain");
    expect(old).toMatchObject({ kind: "user", text: "old client" });
    expect(old !== undefined && old.kind === "user" ? "comments" in old : true).toBe(false);
  });

  it("keeps team and 1:1 context apart while the bot keeps one memory", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const teamId = await launchTeam(world);
    const adaMain = mainId(await listed(world.a), "ada");
    const memory = join(botFolder(world.dataDir, "ada"), "memory");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, "facts.md"), "We decided to ship on Friday.\n");

    const team = await sendOne(world, captured, teamId, "msg-team", "@ada status of the launch?");
    expect(userTexts(team.request)).toEqual(["@ada status of the launch?"]);
    expect(team.request.system).toContain("We decided to ship on Friday.");

    const direct = await sendOne(world, captured, adaMain, "msg-direct", "what is left for me?");
    expect(userTexts(direct.request)).toEqual(["what is left for me?"]);
    expect(JSON.stringify(direct.request.messages)).not.toContain("status of the launch");
    expect(direct.request.system).toContain("We decided to ship on Friday.");

    const again = await sendOne(world, captured, teamId, "msg-again", "@ada and the blockers?");
    expect(userTexts(again.request)).toHaveLength(2);
    expect(userTexts(again.request)[0]).toBe("@ada status of the launch?");
    expect(userTexts(again.request)[1]).toContain("Recent team messages:\nperson: @ada status of the launch?");
    expect(userTexts(again.request)[1]).toContain("@ada and the blockers?");
    expect(JSON.stringify(again.request.messages)).not.toContain("what is left for me");

    const main = await read(world.a, adaMain);
    expect(userLines(main)).toEqual(["what is left for me?"]);
    expect(main.messages.some((message) => message.team !== undefined)).toBe(false);

    ok<"team.delete">(await world.a.call("team.delete", { id: teamId, key: "drop-team" }));
    expect(world.db.prepare("SELECT count(*) AS n FROM conversations WHERE kind = 'seat'").get()).toEqual({ n: 0 });
    expect(userLines(await read(world.a, adaMain))).toEqual(["what is left for me?"]);
  });

  it("routes a reply to the leader's message in the team conversation to the leader's seat", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const teamId = await launchTeam(world);
    const first = await sendOne(world, captured, teamId, "msg-status", "status please");
    const leadAnswer = (await read(world.a, teamId)).messages.find((message) => message.kind === "assistant");
    if (leadAnswer === undefined) throw new Error("no answer from the leader");
    const followUp = await world.a.call("conversation.send", {
      conversation: teamId,
      id: "msg-follow",
      text: "and next?",
      replyTo: leadAnswer.id,
    });
    const sent = ok<"conversation.send">(followUp);
    await untilDone(world.db, sent.turn);
    const team = await read(world.a, teamId);
    const row = team.messages.find((message) => message.id === "msg-follow");
    expect(row).toMatchObject({
      kind: "user",
      replyTo: leadAnswer.id,
      team: { conversation: teamId, post: "msg-follow" },
    });
    expect(turnIds(team)).toEqual([first.sent.turn]);
    const leadSeat = await seatId(world.a, teamId, "lead");
    const seat = await read(world.a, leadSeat);
    expect(turnIds(seat)).toEqual([sent.turn]);
    const delivered = seat.messages.find((message) => message.kind === "user" && message.team?.post === "msg-follow");
    expect(delivered).toMatchObject({
      text: "> Lead wrote:\n> ok\n\nand next?",
      team: { conversation: teamId, post: "msg-follow" },
    });
    expect(delivered?.kind === "user" ? delivered.replyTo : "none").toBeUndefined();
  });

  it("creates a seat for every member when a team is created or gains a member", async () => {
    const world = await boot([]);
    const created = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-1",
        title: "Launch",
        coordinator: "lead",
        members: ["lead", "scout"],
      }),
    );
    expect(created.seats?.map((seat) => seat.bot).sort()).toEqual(["lead", "scout"]);
    const seatIds = new Map((created.seats ?? []).map((seat) => [seat.bot, seat.conversation]));
    expect(seatIds.size).toBe(2);

    const updated = ok<"team.update">(
      await world.a.call("team.update", {
        id: "team-1",
        key: "add-ada",
        members: ["lead", "scout", "ada"],
      }),
    );
    expect(updated.seats?.map((seat) => seat.bot).sort()).toEqual(["ada", "lead", "scout"]);
    for (const [bot, conversation] of seatIds) {
      expect(updated.seats?.find((seat) => seat.bot === bot)?.conversation).toBe(conversation);
    }
    expect(conversationEvents(world.db, "team-1")).toBe(2);
  });

  it("sets the model and effort of the team, a member seat, and a member main separately", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured);
    const teamId = await launchTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    ok<"conversation.settings">(
      await world.a.call("conversation.settings", {
        conversation: teamId,
        key: "team-model",
        model: { account: "acct-1", model: "model-team" },
        effort: "low",
      }),
    );
    ok<"conversation.settings">(
      await world.a.call("conversation.settings", {
        conversation: adaSeat,
        key: "seat-model",
        model: { account: "acct-1", model: "model-seat" },
        effort: "high",
      }),
    );

    const team = conversationOf(await listed(world.a), teamId);
    expect(team.model).toEqual({ account: "acct-1", model: "model-team" });
    expect(team.effort).toBe("low");
    expect(team.seats?.find((seat) => seat.bot === "ada")).toMatchObject({
      conversation: adaSeat,
      model: { account: "acct-1", model: "model-seat" },
      effort: "high",
    });

    const teamTurn = await sendOne(world, captured, teamId, "msg-team", "status please");
    expect(teamTurn.request.model).toBe("model-team");
    expect(teamTurn.request.effort).toBe("low");

    const seatTurn = await sendOne(world, captured, teamId, "msg-seat", "@ada check the plan");
    expect(seatTurn.request.model).toBe("model-seat");
    expect(seatTurn.request.effort).toBe("high");

    const adaMain = mainId(await listed(world.a), "ada");
    const mainTurn = await sendOne(world, captured, adaMain, "msg-main", "private question");
    expect(mainTurn.request.model).toBe("model-a");
    expect(mainTurn.request.effort).toBeUndefined();
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly a: TestClient;
  readonly b: TestClient;
}

async function boot(captured: ModelRequest[]): Promise<World> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: provider(captured), account: account() }),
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
    { id: "scout", name: "Scout" },
    { id: "ada", name: "Ada" },
    { id: "scoutlead", name: "ScoutLead" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", {
      id: bot.id,
      name: bot.name,
      chain: [{ account: "acct-1", model: "model-a" }],
    });
  }
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  return { daemon, home, dataDir, db, a, b };
}

async function launchTeam(world: World): Promise<string> {
  const created = ok<"team.create">(
    await world.a.call("team.create", { id: "team-1", title: "Launch", coordinator: "lead", members: ["lead", "scout", "ada"] }),
  );
  return created.id;
}

async function pair(
  daemon: RunningDaemon,
  home: string,
  dataDir: string,
  name: string,
): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  expect(listed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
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

async function listed(client: TestClient): Promise<Result<"bot.list">> {
  return ok<"bot.list">(await client.call("bot.list", {}));
}

async function read(client: TestClient, conversationId: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
}

async function sendOne(
  world: World,
  captured: ModelRequest[],
  conversation: string,
  id: string,
  body: string,
): Promise<{ sent: Result<"conversation.send">; request: ModelRequest }> {
  const from = captured.length;
  const sent = ok<"conversation.send">(await world.a.call("conversation.send", { conversation, id, text: body }));
  await untilDone(world.db, sent.turn);
  const requests = captured.slice(from);
  expect(requests).toHaveLength(1);
  const request = requests[0];
  if (request === undefined) throw new Error("no request");
  forbid(requests);
  return { sent, request };
}

function conversationOf(list: Result<"bot.list">, id: string): Conversation {
  const row = list.conversations.find((item) => item.id === id);
  if (row === undefined) throw new Error(`no conversation ${id}`);
  return row;
}

async function seatId(client: TestClient, teamId: string, botId: string): Promise<string> {
  const seat = conversationOf(await listed(client), teamId).seats?.find((item) => item.bot === botId);
  if (seat === undefined) throw new Error(`no seat for ${botId}`);
  return seat.conversation;
}

function mainId(list: Result<"bot.list">, botId: string): string {
  const row = list.conversations.find((item) => item.bot === botId && item.kind === "main");
  if (row === undefined) throw new Error(`no main for ${botId}`);
  return row.id;
}

function turnIds(page: Result<"conversation.read">): string[] {
  return page.turns.map((turn) => turn.id);
}

function userLines(page: Result<"conversation.read">): string[] {
  return page.messages.flatMap((message) => (message.kind === "user" ? [message.text] : []));
}

function userTexts(request: ModelRequest): string[] {
  return request.messages.flatMap((message) => (message.role === "user" ? [message.text] : []));
}

function only(requests: readonly ModelRequest[]): ModelRequest {
  const request = requests[0];
  if (request === undefined || requests.length !== 1) throw new Error(`expected one request, got ${String(requests.length)}`);
  return request;
}

function forbid(requests: readonly ModelRequest[]): void {
  const dumped = JSON.stringify(requests);
  expect(dumped).not.toContain("Classify group");
  expect(dumped).not.toContain("[coordinator]");
  expect(dumped).not.toContain("preamble");
}

function conversationEvents(db: DatabaseSync, id: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'conversation' AND ref = ?").get(id);
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

function codeOf(frame: ResponseFrame): string {
  if (frame.ok) throw new Error("expected an error");
  return frame.error.code;
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
    if (row !== undefined && text(row, "status") === "done") return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  const status = row === undefined ? "missing" : text(row, "status");
  const error = row === undefined ? null : textOrNull(row, "error");
  throw new Error(`turn ${id} is ${status}${error === null ? "" : `: ${error}`}`);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function provider(captured: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      if (request.tools?.some((tool) => tool.name === "team_route") === true) return events(reply("no route"));
      captured.push(request);
      return events(reply("ok"));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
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

function reply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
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
