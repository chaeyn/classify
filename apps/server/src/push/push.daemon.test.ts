import { generateKeyPairSync, randomUUID, type KeyObject } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureMissingError, supports, type EventFrame, type MethodName, type Params, type ResponseFrame, type Result } from "@chaeyn/classify-protocol";
import { beginTurnToken, endTurnToken, tokenForTurn, TURN_TOKEN_ENV } from "../approvals/token.js";
import { requestApproval } from "../approvals/store.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import type { Services } from "../protocol/dispatch.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { startFakeApns, ZERO_TOKEN, type FakeApns } from "./fake-apns.test-util.js";

const PASSPHRASE = "passphrase-canary-77b1-90ce";
const TEAM = "TEAM123456";
const KEY_ID = "KEY9876543";
const TARGET = `account:apns/${TEAM}.${KEY_ID}`;
const TOPIC = "com.example.maru.dev";
const TOKEN_A = "a1".repeat(32);
const TOKEN_B = "b2".repeat(32);
const LONG_REPLY = `Here is the plan for the week. ${"Every step is listed below with its owner and due date. ".repeat(4)}`;

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const databases: DatabaseSync[] = [];
const servers: FakeApns[] = [];
const turns: string[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const client of clients.splice(0)) client.close();
  for (const db of databases.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const server of servers.splice(0)) await server.close();
  removeTempHomes();
});

describe("push registration", () => {
  it("sends to the newest token a paired phone registered, and to none after it unregisters", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_B)));
    await reply(world, "First answer");
    expect(world.sandbox.requests.map((push) => push.token)).toEqual([TOKEN_B]);

    ok<"push.unregister">(await world.phone.call("push.unregister", {}));
    ok<"push.unregister">(await world.phone.call("push.unregister", {}));
    await reply(world, "Second answer");
    expect(world.sandbox.requests).toHaveLength(1);
  });

  it("refuses a bot turn, the local CLI, and a joined computer", async () => {
    const world = await boot({ key: true });
    const turnId = randomUUID();
    turns.push(turnId);
    const botEnv = { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "bot-1", conversationId: world.conversation }) };
    await expect(callMethod(world.daemon.socketPath, "push.register", register(TOKEN_A), undefined, botEnv)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(callMethod(world.daemon.socketPath, "push.register", register(TOKEN_A))).rejects.toMatchObject({ code: "forbidden" });
    const joinedKey = newKey();
    world.db
      .prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES ('dev-joined', 'test-box', 'joined', ?, ?)")
      .run(joinedKey.publicKey, new Date().toISOString());
    const joined = await connect(world.daemon.port);
    expect((await joined.hello("dev-joined", joinedKey, null)).ok).toBe(true);
    expect(await joined.call("push.register", register(TOKEN_A))).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await joined.call("push.viewing", { conversation: null })).toMatchObject({ ok: false, error: { code: "forbidden" } });

    await reply(world, "Nobody registered");
    expect(world.sandbox.requests).toEqual([]);
  });

  it("drops the token when the phone is revoked", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await callMethod(world.daemon.socketPath, "device.revoke", { id: world.phoneId, key: randomUUID() });
    expect(world.db.prepare("SELECT count(*) AS n FROM push_tokens").get()).toEqual({ n: 0 });
    await reply(world, "After the revoke");
    expect(world.sandbox.requests).toEqual([]);
  });

  it("lists the push methods, so an app tells an older server by its feature list", async () => {
    const world = await boot({ key: false });
    const version = ok<"app.version">(await world.phone.call("app.version", { version: "0.1.0", minServer: "0.1.0" }));
    const methods = ["push.register", "push.unregister", "push.viewing", "push.activity"] as const;
    for (const method of methods) expect(supports(version.features ?? null, method)).toBe(true);
    const older = (version.features ?? []).filter((feature) => !feature.startsWith("push."));
    for (const method of methods) {
      expect(supports(older, method)).toBe(false);
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toBe("This needs a newer Classify Server. Update Classify Server.");
    }
  });
});

describe("push for a reply", () => {
  it("sends one push with the bot name, a short preview, the thread, the badge, and the topic", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await reply(world, LONG_REPLY);

    expect(world.production.requests.filter((push) => push.token !== ZERO_TOKEN)).toEqual([]);
    expect(world.sandbox.requests).toHaveLength(1);
    const [push] = world.sandbox.requests;
    if (push === undefined) throw new Error("no push");
    expect(push.path).toBe(`/3/device/${TOKEN_A}`);
    expect(push.headers["apns-topic"]).toBe(TOPIC);
    expect(push.headers["apns-push-type"]).toBe("alert");
    expect(push.headers["apns-priority"]).toBe("10");
    expect(push.jwt).toMatchObject({ header: { alg: "ES256", kid: KEY_ID }, claims: { iss: TEAM }, verified: true });
    expect(Object.keys(push.jwt.claims as object).sort()).toEqual(["iat", "iss"]);
    const body = `${LONG_REPLY.slice(0, 99)}…`;
    expect(push.body).toEqual({
      aps: { alert: { title: "Scout", body }, "thread-id": world.conversation, badge: 1, sound: "default" },
      conversation: world.conversation,
    });

    await reply(world, "**Done.** The report is sent.");
    expect(world.sandbox.requests[1]?.body).toMatchObject({
      aps: { alert: { title: "Scout", body: "Done. The report is sent." }, badge: 2 },
    });
    expect(world.sandbox.requests[1]?.headers["authorization"]).toBe(push.headers["authorization"]);
  });

  it("leaves a hidden bot's main conversation out of the badge, and keeps its team messages", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await reply(world, "First answer");
    expect(world.sandbox.requests.at(-1)?.body).toMatchObject({ aps: { badge: 1 } });

    ok<"prefs.hidden.set">(await world.observer.call("prefs.hidden.set", { hidden: ["bot-1"], key: randomUUID() }));
    ok<"bot.create">(
      await world.observer.call("bot.create", { id: "bot-2", name: "Helper", chain: [{ account: "acct-1", model: "model-a" }] }),
    );
    ok<"team.create">(
      await world.observer.call("team.create", {
        id: "team-hidden",
        title: "Team",
        coordinator: "bot-1",
        members: ["bot-1", "bot-2"],
      }),
    );
    world.db.prepare("UPDATE conversations SET unread_count = 2 WHERE id = 'team-hidden'").run();
    const listed = ok<"bot.list">(await world.observer.call("bot.list", {}));
    const other = listed.conversations.find((item) => item.bot === "bot-2")?.id;
    if (other === undefined) throw new Error("no conversation for bot-2");
    world.script.push({ text: "Second bot answer" });
    await callMethod(world.daemon.socketPath, "conversation.send", {
      conversation: other,
      id: randomUUID(),
      text: "Go on",
    });
    await world.observer.waitFor((event) => event.event === "notice" && event.data.conversation === other);
    await world.services.push?.idle();
    expect(world.sandbox.requests.at(-1)?.body).toMatchObject({ aps: { badge: 3 } });
  });

  it("sends a production token to the production origin", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", { ...register(TOKEN_A), environment: "production" }));
    await reply(world, "To production");
    expect(world.sandbox.requests).toEqual([]);
    expect(world.production.requests.filter((push) => push.token !== ZERO_TOKEN).map((push) => push.token)).toEqual([TOKEN_A]);
  });

  it("sends the generic body with the preview off", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", { ...register(TOKEN_A), preview: false }));
    await reply(world, "Your password reset code is 482913");
    expect(world.sandbox.requests.map((push) => push.body)).toEqual([
      {
        aps: { alert: { title: "Scout", body: "New message" }, "thread-id": world.conversation, badge: 1, sound: "default" },
        conversation: world.conversation,
      },
    ]);
    expect(JSON.stringify(world.sandbox.requests)).not.toContain("482913");
  });

  it("skips the phone while it shows that conversation and sends when it shows another or disconnects", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"push.viewing">(await world.phone.call("push.viewing", { conversation: world.conversation }));
    await reply(world, "While you watch");
    expect(world.sandbox.requests).toEqual([]);

    ok<"push.viewing">(await world.phone.call("push.viewing", { conversation: "conv-other" }));
    await reply(world, "While you read another chat");
    expect(world.sandbox.requests).toHaveLength(1);

    ok<"push.viewing">(await world.phone.call("push.viewing", { conversation: world.conversation }));
    await reply(world, "Watching again");
    expect(world.sandbox.requests).toHaveLength(1);
    world.phone.close();
    await world.phone.closed;
    await reply(world, "After you left");
    expect(world.sandbox.requests).toHaveLength(2);
  });
});

describe("push badge", () => {
  it("counts a visible main reply and leaves worker transcripts out for hidden and visible owners", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"prefs.hidden.set">(await world.observer.call("prefs.hidden.set", { hidden: ["bot-1"], key: randomUUID() }));
    ok<"bot.create">(
      await world.observer.call("bot.create", { id: "bot-2", name: "Helper", chain: [{ account: "acct-1", model: "model-a" }] }),
    );
    addUnreadConversation(world, "worker-hidden", "bot-1", "worker", 4);
    addUnreadConversation(world, "worker-visible", "bot-2", "worker", 5);
    const helper = await mainConversation(world, "bot-2");
    await replyIn(world, helper, "Visible answer");
    expect(world.sandbox.requests.at(-1)?.body).toMatchObject({ aps: { badge: 1 } });
  });

  it("counts a visible team and visible main, leaving hidden main, worker, briefing, quick, and seat rows out", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await reply(world, "Before hiding");
    ok<"prefs.hidden.set">(await world.observer.call("prefs.hidden.set", { hidden: ["bot-1"], key: randomUUID() }));
    ok<"bot.create">(
      await world.observer.call("bot.create", { id: "bot-2", name: "Helper", chain: [{ account: "acct-1", model: "model-a" }] }),
    );
    ok<"team.create">(
      await world.observer.call("team.create", {
        id: "team-visible",
        title: "Launch",
        coordinator: "bot-2",
        members: ["bot-2", "bot-1"],
      }),
    );
    world.db.prepare("UPDATE conversations SET unread_count = 3 WHERE id = 'team-visible'").run();
    world.db
      .prepare("UPDATE conversations SET unread_count = 7 WHERE kind = 'seat' AND team_id = 'team-visible' AND bot_id = 'bot-2'")
      .run();
    addUnreadConversation(world, "worker-hidden", "bot-1", "worker", 4);
    addUnreadConversation(world, "worker-visible", "bot-2", "worker", 5);
    addUnreadConversation(world, "briefing-visible", "bot-2", "briefing", 8);
    addUnreadConversation(world, "quick-visible", "bot-2", "quick", 6);
    expect(world.db.prepare("SELECT unread_count AS unread FROM conversations WHERE id = ?").get(world.conversation)).toEqual({
      unread: 1,
    });
    const helper = await mainConversation(world, "bot-2");
    await replyIn(world, helper, "Visible answer");
    expect(world.sandbox.requests.at(-1)?.body).toMatchObject({ aps: { badge: 4 } });
  });

  it("sends a zero badge when only worker transcripts and a hidden main are unread, and ignores an expired approval", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"prefs.hidden.set">(await world.observer.call("prefs.hidden.set", { hidden: ["bot-1"], key: randomUUID() }));
    ok<"bot.create">(
      await world.observer.call("bot.create", { id: "bot-2", name: "Helper", chain: [{ account: "acct-1", model: "model-a" }] }),
    );
    addUnreadConversation(world, "worker-hidden", "bot-1", "worker", 4);
    addUnreadConversation(world, "worker-visible", "bot-2", "worker", 5);
    world.db
      .prepare(
        "INSERT INTO approvals (id, bot_id, conversation_id, tool, summary, status, expires_at) VALUES ('approval-expired', 'bot-1', ?, 'mail', 'Expired approval', 'pending', ?)",
      )
      .run(world.conversation, "2000-01-01T00:00:00.000Z");
    const pushes = world.sandbox.requests.length;
    const lastSeq = world.observer.lastSeq();
    world.script.push({ ask: true });
    await askForKey(world);
    await world.observer.waitFor(
      (event) =>
        event.seq > lastSeq && event.event === "notice" && event.data.kind === "input" && event.data.conversation === world.conversation,
    );
    await world.services.push?.idle();
    expect(
      world.db.prepare("SELECT count(*) AS n FROM conversations WHERE id = ? AND unread_count > 0").get(world.conversation),
    ).toEqual({ n: 1 });
    expect(world.sandbox.requests.slice(pushes)).toHaveLength(1);
    expect(world.sandbox.requests.at(-1)?.body).toMatchObject({ aps: { badge: 0 } });
  });
});

describe("push while a desktop is active", () => {
  it("sends nothing while a desktop is active and sends again when it reports inactive", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"push.activity">(await world.observer.call("push.activity", { active: true }));
    await reply(world, "While you work");
    expect(world.sandbox.requests).toEqual([]);

    ok<"push.activity">(await world.observer.call("push.activity", { active: false }));
    await reply(world, "After you stopped");
    expect(world.sandbox.requests).toHaveLength(1);
  });

  it("sends when no desktop has reported activity", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await reply(world, "No desktop");
    expect(world.sandbox.requests).toHaveLength(1);
  });

  it("sends when the active desktop heartbeat is lost", async () => {
    let now = new Date("2026-12-14T10:00:00Z");
    const world = await boot({ key: true, now: () => now });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    ok<"push.activity">(await world.observer.call("push.activity", { active: true }));
    now = new Date(now.getTime() + 2 * 60 * 1000 + 1);
    await reply(world, "After the heartbeat was lost");
    expect(world.sandbox.requests).toHaveLength(1);
  });

  it("refuses activity from a bot, the local CLI, and a joined computer", async () => {
    const world = await boot({ key: true });
    const turnId = randomUUID();
    turns.push(turnId);
    const botEnv = { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "bot-1", conversationId: world.conversation }) };
    await expect(callMethod(world.daemon.socketPath, "push.activity", { active: true }, undefined, botEnv)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(callMethod(world.daemon.socketPath, "push.activity", { active: true })).rejects.toMatchObject({ code: "forbidden" });
    const joinedKey = newKey();
    world.db
      .prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES ('dev-joined', 'test-box', 'joined', ?, ?)")
      .run(joinedKey.publicKey, new Date().toISOString());
    const joined = await connect(world.daemon.port);
    expect((await joined.hello("dev-joined", joinedKey, null)).ok).toBe(true);
    expect(await joined.call("push.activity", { active: true })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});

describe("push for an approval", () => {
  it("sends one push for a waiting approval, with the generic body when the preview is off", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", { ...register(TOKEN_A), preview: false }));
    const asked = requestApproval({
      db: world.services.db,
      hub: world.services.hub,
      now: new Date().toISOString(),
      botId: "bot-1",
      conversationId: world.conversation,
      turnId: randomUUID(),
      tool: "mail",
      summary: "Send the weekly report to the team",
      detail: "To: team@example.com",
      actor: "bot:bot-1",
    });
    await world.observer.waitFor((event) => event.event === "approval");
    await world.services.push?.idle();
    expect(world.sandbox.requests.map((push) => push.body)).toEqual([
      {
        aps: { alert: { title: "Scout", body: "Needs your approval" }, "thread-id": world.conversation, badge: 1, sound: "default" },
        conversation: world.conversation,
      },
    ]);
    const [approval] = ok<"approval.list">(await world.observer.call("approval.list", {})).approvals;
    if (approval === undefined) throw new Error("no approval");
    ok<"approval.resolve">(await world.observer.call("approval.resolve", { id: approval.id, decision: "deny", key: randomUUID() }));
    expect(await asked).toBe("deny");
    await world.services.push?.idle();
    expect(world.sandbox.requests).toHaveLength(1);
  });
});

describe("push failures", () => {
  it("drops a token APNs no longer knows and sends that phone nothing after", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    world.sandbox.respond = () => ({ status: 410, reason: "Unregistered" });
    await reply(world, "To a deleted app");
    expect(world.sandbox.requests).toHaveLength(1);
    expect(world.db.prepare("SELECT count(*) AS n FROM push_tokens").get()).toEqual({ n: 0 });
    await reply(world, "Again");
    expect(world.sandbox.requests).toHaveLength(1);
    expect(world.stderr.join("\n")).not.toContain(TOKEN_A);
  });

  it("sends nothing and logs nothing when no key is saved", async () => {
    const world = await boot({ key: false });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    const before = world.stderr.length;
    await reply(world, "No key yet");
    await reply(world, "Still no key");
    expect(world.sandbox.requests).toEqual([]);
    expect(world.production.requests).toEqual([]);
    expect(world.stderr.slice(before).filter((line) => /push|apns/i.test(line))).toEqual([]);
  });

  it("stops after APNs refuses the key and sends again once the key is saved again", async () => {
    const world = await boot({ key: true });
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    world.sandbox.respond = () => ({ status: 403, reason: "InvalidProviderToken" });
    await reply(world, "Refused");
    await reply(world, "Refused again");
    expect(world.sandbox.requests).toHaveLength(1);
    expect(world.stderr.filter((line) => line.includes("InvalidProviderToken"))).toHaveLength(1);

    world.sandbox.respond = () => ({ status: 200 });
    world.script.push({ ask: true });
    await saveKey(world, pem(world.key));
    expect(world.sandbox.requests).toHaveLength(2);
    expect(world.sandbox.requests[1]?.jwt.verified).toBe(true);
  });
});

describe("APNs key from the secret card", () => {
  it("seals the key after APNs accepts it and keeps it out of the database, the files, and the log", async () => {
    const world = await boot({ key: false });
    world.script.push({ ask: true });
    const saved = await saveKey(world, pem(world.key));
    expect(saved.outcome).toEqual({ by: "saved", last4: "" });
    const [check] = world.production.requests;
    expect(check?.token).toBe(ZERO_TOKEN);
    expect(check?.headers["apns-topic"]).toBe("com.chaeyn.classify");
    expect(check?.jwt).toMatchObject({ header: { kid: KEY_ID }, claims: { iss: TEAM }, verified: true });

    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await reply(world, "Signed with the saved key");
    expect(world.sandbox.requests.map((push) => push.jwt.verified)).toEqual([true]);

    const secret = keyBody(world.key);
    const jwt = String(world.sandbox.requests[0]?.headers["authorization"]).replace("bearer ", "");
    for (const needle of [secret, jwt, TOKEN_A]) {
      expect(world.stderr.join("\n")).not.toContain(needle);
    }
    expect(dumpDatabase(world.db)).not.toContain(secret);
    expect(dumpDatabase(world.db)).not.toContain(jwt);
    expect(filesContaining(world.dataDir, secret)).toEqual([]);
    expect(filesContaining(world.dataDir, jwt)).toEqual([]);
  });

  it("takes a key pasted as one line", async () => {
    const world = await boot({ key: false });
    world.script.push({ ask: true });
    const saved = await saveKey(world, pem(world.key).replace(/\n/g, " "));
    expect(saved.outcome?.by).toBe("saved");
    ok<"push.register">(await world.phone.call("push.register", register(TOKEN_A)));
    await reply(world, "From a one-line key");
    expect(world.sandbox.requests.map((push) => push.jwt.verified)).toEqual([true]);
  });

  it("stores nothing when APNs refuses the key or the text is not a P-256 key", async () => {
    const world = await boot({ key: false });
    world.production.respond = () => ({ status: 403, reason: "InvalidProviderToken" });
    world.script.push({ ask: true });
    const card = await askForKey(world);
    const refused = await world.phone.call("secret.answer", { by: "save", message: card, key: randomUUID(), value: pem(world.key) });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "invalid_params", message: "APNs check failed: InvalidProviderToken. Nothing was saved." },
    });
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const wrong = await world.phone.call("secret.answer", { by: "save", message: card, key: randomUUID(), value: pem(rsa) });
    expect(wrong).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(JSON.stringify(wrong)).not.toContain(keyBody(rsa));
    expect(world.production.requests).toHaveLength(1);
    expect(await world.daemon.secrets.ids()).not.toContain("apns");
  });

  it("stores nothing when APNs is down during the check", async () => {
    const world = await boot({ key: false });
    world.production.respond = () => ({ status: 503, reason: "ServiceUnavailable" });
    world.script.push({ ask: true });
    const card = await askForKey(world);
    const down = await world.phone.call("secret.answer", { by: "save", message: card, key: randomUUID(), value: pem(world.key) });
    expect(down).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await world.daemon.secrets.ids()).not.toContain("apns");
  });
});

interface Step {
  readonly ask?: true;
  readonly text?: string;
}

interface World {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly conversation: string;
  readonly phone: TestClient;
  readonly phoneId: string;
  readonly observer: TestClient;
  readonly production: FakeApns;
  readonly sandbox: FakeApns;
  readonly key: KeyObject;
  readonly script: Step[];
  readonly stderr: string[];
  readonly outputs: string[];
}

async function boot(options: { readonly key: boolean; readonly now?: () => Date }): Promise<World> {
  const { home, dataDir } = tempHome();
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const production = await startFakeApns(() => key.publicKey);
  const sandbox = await startFakeApns(() => key.publicKey);
  servers.push(production, sandbox);
  const stderr: string[] = [];
  const outputs: string[] = [];
  const script: Step[] = [];
  let services: Services | undefined;
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    ...(options.now === undefined ? {} : { now: options.now }),
    runEnv: { HOME: home, PATH: process.env["PATH"] ?? "" },
    platform: "linux",
    mcp: unavailableMcpClient,
    apns: { production: production.origin, sandbox: sandbox.origin },
    stderr: (line) => {
      stderr.push(line);
    },
    loadProvider: () => Promise.resolve({ provider: scripted(script), account: account() }),
    ready: (ready) => {
      services = ready;
    },
  });
  running.push(daemon);
  if (services === undefined) throw new Error("no services");
  const unlocked = await run(["unlock"], { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE, platform: "linux" });
  expect(unlocked.exitCode).toBe(0);
  setToolRunner(async (call) => {
    const token = tokenForTurn(call.turnId);
    if (token === null) throw new Error("no turn token");
    const result = await run(["ask", "--secret", "APNs key", "--to", TARGET, "To send push notifications"], {
      env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: token },
      home,
    });
    outputs.push(result.stdout, result.stderr);
    return { status: "done" as const, summary: "asked", text: result.stdout || result.stderr };
  });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  databases.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Scout", chain: [{ account: "acct-1", model: "model-a" }] });
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const phoneKey = await pair(daemon, home, dataDir, "Phone");
  const laptopKey = await pair(daemon, home, dataDir, "Laptop");
  const phone = await connect(daemon.port);
  const observer = await connect(daemon.port);
  expect((await phone.hello(phoneKey.id, phoneKey.key, null)).ok).toBe(true);
  expect((await observer.hello(laptopKey.id, laptopKey.key, null)).ok).toBe(true);
  const world: World = {
    daemon,
    services,
    db,
    dataDir,
    conversation,
    phone,
    phoneId: phoneKey.id,
    observer,
    production,
    sandbox,
    key: key.privateKey,
    script,
    stderr,
    outputs,
  };
  if (options.key) {
    script.push({ ask: true });
    await saveKey(world, pem(key.privateKey));
    production.requests.splice(0);
    const read = await callMethod(daemon.socketPath, "bot.list", {});
    const seq = read.conversations.find((item) => item.id === conversation)?.lastSeq ?? 0;
    await callMethod(daemon.socketPath, "conversation.markRead", { conversation, seq });
  }
  return world;
}

function register(token: string): Params<"push.register"> {
  return { token, environment: "sandbox", topic: TOPIC, preview: true };
}

async function reply(world: World, answer: string): Promise<void> {
  await replyIn(world, world.conversation, answer);
}

async function replyIn(world: World, conversation: string, answer: string): Promise<void> {
  world.script.push({ text: answer });
  const id = randomUUID();
  await callMethod(world.daemon.socketPath, "conversation.send", { conversation, id, text: "Go on" });
  await world.observer.waitFor((event) => isNoticeAfter(event, world, conversation, id));
  await world.services.push?.idle();
}

function isNoticeAfter(event: EventFrame, world: World, conversation: string, sent: string): boolean {
  if (event.event !== "notice" || event.data.conversation !== conversation) return false;
  const row = world.db.prepare("SELECT seq FROM messages WHERE id = ?").get(sent);
  return row !== undefined && event.data.seq > Number(row["seq"]);
}

async function mainConversation(world: World, bot: string): Promise<string> {
  const listed = ok<"bot.list">(await world.observer.call("bot.list", {}));
  const id = listed.conversations.find((item) => item.bot === bot && item.kind === "main")?.id;
  if (id === undefined) throw new Error(`no main conversation for ${bot}`);
  return id;
}

function addUnreadConversation(
  world: World,
  id: string,
  bot: string,
  kind: "worker" | "briefing" | "quick",
  unread: number,
): void {
  world.db
    .prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at, unread_count) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, bot, kind, `Synthetic ${kind}`, new Date().toISOString(), unread);
}

async function askForKey(world: World): Promise<string> {
  const id = randomUUID();
  await callMethod(world.daemon.socketPath, "conversation.send", { conversation: world.conversation, id, text: "Set up push" });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const row = world.db
      .prepare("SELECT id FROM messages WHERE json_extract(data, '$.secret') IS NOT NULL AND json_extract(data, '$.secret.outcome') IS NULL")
      .get();
    if (row !== undefined) return text(row, "id");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no secret card: ${world.outputs.join("")}`);
}

async function saveKey(world: World, value: string): Promise<Result<"secret.answer">> {
  const card = await askForKey(world);
  await world.services.push?.idle();
  const from = world.observer.events.length;
  const saved = ok<"secret.answer">(await world.phone.call("secret.answer", { by: "save", message: card, key: randomUUID(), value }));
  await world.observer.waitFor(
    (event) => world.observer.events.indexOf(event) >= from && event.event === "notice" && event.data.text === "Thanks.",
  );
  await world.services.push?.idle();
  return saved;
}

function scripted(script: Step[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: () => {
      const step = script.shift() ?? { text: "Thanks." };
      if (step.ask === true) return events([{ type: "tool_call", call: { id: randomUUID(), name: "shell", arguments: "{}" } }, done("tool_use")]);
      return events([{ type: "text", text: step.text ?? "Thanks." }, done("end")]);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function pem(key: KeyObject): string {
  return key.export({ format: "pem", type: "pkcs8" });
}

function keyBody(key: KeyObject): string {
  return pem(key)
    .split("\n")
    .filter((line) => line.length > 0 && !line.startsWith("-----"))
    .join("");
}

function dumpDatabase(db: DatabaseSync): string {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  return tables.map((table) => JSON.stringify(db.prepare(`SELECT * FROM "${text(table, "name")}"`).all())).join("\n");
}

function filesContaining(root: string, needle: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    const info = statSync(path);
    if (info.isDirectory()) found.push(...filesContaining(path, needle));
    else if (info.isFile() && readFileSync(path).includes(needle)) found.push(path);
  }
  return found;
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string, name: string): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key, name);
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

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator]: () => ({
      next: (): Promise<IteratorResult<ModelEvent>> => {
        const value = list[index];
        if (value === undefined) return Promise.resolve({ done: true, value: undefined });
        index += 1;
        return Promise.resolve({ done: false, value });
      },
    }),
  };
}
