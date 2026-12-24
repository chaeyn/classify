import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { AuthenticationError } from "@typesafe-ai/sdk";
import type { Message, MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { beginTurnToken, TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { parseAskArgs } from "../cli/ask.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import type { FetchLike, ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { setJevFactory, TYPESAFE_SECRET } from "./typesafe.js";

const CANARY = "sk-canary-5f1d-0c3a-77e2-secret";
const PASSPHRASE = "passphrase-canary-41aa-e0d2";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  setJevFactory(null);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("maru ask --secret parsing", () => {
  it("reads the label, the target, and the reason", () => {
    expect(parseAskArgs(["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "To answer with Claude"])).toEqual({
      label: "Anthropic API key",
      target: "account:anthropic/acct-2",
      reason: "To answer with Claude",
    });
  });

  it("reads --check and refuses an unknown kind", () => {
    expect(parseAskArgs(["--secret", "Key", "--to", "env:TEST_TOKEN", "--check", "anthropic-key", "Needed"])).toEqual({
      label: "Key",
      target: "env:TEST_TOKEN",
      reason: "Needed",
      check: "anthropic-key",
    });
    expect(() => parseAskArgs(["--secret", "Key", "--to", "env:TEST_TOKEN", "--check", "bogus", "Needed"])).toThrow(/unknown --check bogus/);
  });

  it("refuses a missing target, a missing reason, and --secret with --option", () => {
    expect(() => parseAskArgs(["--secret", "Key", "why"])).toThrow(/usage: classify ask --secret/);
    expect(() => parseAskArgs(["--secret", "Key", "--to", "account:acct-1"])).toThrow(/usage: classify ask --secret/);
    expect(() => parseAskArgs(["--secret", "Key", "--to", "account:acct-1", "--option", "A", "why"])).toThrow(/cannot be combined/);
  });
});

describe("secret card", () => {
  it("adds an API key account from the card without the value reaching the bot, the chat, or the disk", async () => {
    const world = await boot(["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "To answer with Claude"]);
    const card = await askedCard(world);
    expect(card.secret).toMatchObject({
      label: "Anthropic API key",
      reason: "To answer with Claude",
      target: "account:anthropic/acct-2",
    });
    expect(card.secret?.outcome).toBeUndefined();
    expect(card.text).toBe("Anthropic API key\n\nTo answer with Claude\n\nSaves to account:anthropic/acct-2");

    const saved = ok<"secret.answer">(
      await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }),
    );
    expect(saved.outcome).toEqual({ by: "saved", last4: "cret" });
    const seen = await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === card.id && event.data.kind === "assistant" && event.data.secret?.outcome !== undefined,
    );
    expect(JSON.stringify(seen)).not.toContain(CANARY);
    const updated = (await readMessages(world)).find((message) => message.id === card.id);
    expect(updated?.kind === "assistant" ? updated.text : null).toBe(
      "Anthropic API key\n\nTo answer with Claude\n\nStored in account:anthropic/acct-2",
    );

    expect(await world.daemon.secrets.get("acct-2")).toBe(CANARY);
    const accounts = await callMethod(world.daemon.socketPath, "account.list", {});
    expect(accounts.accounts.find((item) => item.id === "acct-2")).toMatchObject({ kind: "api-key", label: "Anthropic API key" });

    await untilTurns(world.db, 2);
    const messages = await readMessages(world);
    expect(messages.flatMap((message) => (message.kind === "user" && message.text.startsWith("Saved:") ? [message.text] : []))).toEqual([
      "Saved: Anthropic API key is stored in account:anthropic/acct-2.",
    ]);
    expect(JSON.stringify(messages)).not.toContain(CANARY);
    expect(world.prompts.join("\n")).not.toContain(CANARY);
    expect(dumpDatabase(world.db)).not.toContain(CANARY);
    expect(world.stderr.join("\n")).not.toContain(CANARY);
    expect(filesContaining(world.dataDir, CANARY)).toEqual([]);
  });

  it("replaces the key of an existing account and keeps a short value's last characters hidden", async () => {
    const world = await boot(["--secret", "Work key", "--to", "account:acct-1", "The old key stopped working"]);
    const card = await askedCard(world);
    const saved = ok<"secret.answer">(
      await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: "short-key" }),
    );
    expect(saved.outcome).toEqual({ by: "saved", last4: "" });
    expect(await world.daemon.secrets.get("acct-1")).toBe("short-key");
  });

  it("seals one secret field of an existing connection and keeps the other fields", async () => {
    const world = await boot(["--secret", "Notes token", "--to", "connector:notes/work:token", "To read your notes"], async (socket) => {
      await callMethod(socket, "connector.add", {
        id: "notes",
        title: "Notes",
        auth: "key",
        target: { transport: "http", url: "https://example.com/mcp" },
        keyFields: [
          { id: "token", label: "token", where: "header", name: "Authorization", secret: true },
          { id: "extra", label: "extra", where: "header", name: "X-Extra", secret: true },
        ],
      });
      await callMethod(socket, "connection.add", {
        id: "conn-work",
        connector: "notes",
        label: "work",
        fields: [
          { field: "token", value: "old-token" },
          { field: "extra", value: "kept-extra" },
        ],
      });
    });
    const card = await askedCard(world);
    ok<"secret.answer">(await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }));
    expect(JSON.parse((await world.daemon.secrets.get("connection/conn-work")) ?? "{}")).toEqual({
      v: 1,
      fields: { token: CANARY, extra: "kept-extra" },
    });
    expect(dumpDatabase(world.db)).not.toContain(CANARY);
  });

  it("cancels without storing anything and tells the bot", async () => {
    const world = await boot(["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "To answer with Claude"]);
    const card = await askedCard(world);
    const cancelled = ok<"secret.answer">(await world.a.call("secret.answer", { by: "cancel", message: card.id, key: randomUUID() }));
    expect(cancelled.outcome).toEqual({ by: "cancelled" });
    expect(await world.daemon.secrets.get("acct-2")).toBeNull();
    const again = ok<"secret.answer">(
      await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }),
    );
    expect(again.outcome).toEqual({ by: "cancelled" });
    expect(await world.daemon.secrets.get("acct-2")).toBeNull();
    await untilTurns(world.db, 2);
    const messages = await readMessages(world);
    expect(messages.some((message) => message.kind === "user" && message.text === "Cancelled: Anthropic API key. Nothing was saved.")).toBe(true);
  });

  it("refuses an expired request, marks it expired, and stores nothing", async () => {
    const world = await boot(["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "To answer with Claude"]);
    const card = await askedCard(world);
    world.db
      .prepare("UPDATE messages SET data = json_set(data, '$.secret.expiresAt', '2000-01-01T00:00:00.000Z') WHERE id = ?")
      .run(card.id);
    const refused = await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY });
    expect(refused.ok ? null : refused.error.code).toBe("conflict");
    expect(JSON.stringify(refused)).not.toContain(CANARY);
    expect(await world.daemon.secrets.get("acct-2")).toBeNull();
    const after = (await readMessages(world)).find((message) => message.id === card.id);
    expect(after?.kind === "assistant" ? after.secret?.outcome : null).toEqual({ by: "expired" });
  });

  it("refuses a target that cannot take the value before posting", async () => {
    const world = await boot(["--secret", "Key", "--to", "account:missing", "Needed"]);
    await untilTurns(world.db, 1);
    expect(world.outputs.join("\n")).toMatch(/no account missing; name a provider/);
    expect((await readMessages(world)).some((message) => message.kind === "assistant" && message.secret !== undefined)).toBe(false);
  });

  it("writes the value to a file in the home folder on a device with mode 0600", async () => {
    const world = await boot(["--secret", "Tool key", "--to", "device:primary:~/.config/test-tool/key", "The tool reads it from a file"]);
    mkdirSync(join(world.home, ".config", "test-tool"), { recursive: true });
    const card = await askedCard(world);
    expect(card.secret?.target).toBe("device:primary:~/.config/test-tool/key");
    const saved = ok<"secret.answer">(
      await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }),
    );
    expect(saved.outcome).toEqual({ by: "saved", last4: "cret" });
    const file = join(world.home, ".config", "test-tool", "key");
    expect(readFileSync(file, "utf8")).toBe(CANARY);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(world.home, ".config", "test-tool"))).toEqual(["key"]);
    expect(JSON.stringify(await readMessages(world))).not.toContain(CANARY);
    expect(dumpDatabase(world.db)).not.toContain(CANARY);
    expect(world.stderr.join("\n")).not.toContain(CANARY);
    expect(filesContaining(world.dataDir, CANARY)).toEqual([]);
    await untilTurns(world.db, 2);
    expect(world.prompts.join("\n")).not.toContain(CANARY);
  });

  it("keeps the card open with the error when the folder is missing or outside the home folder", async () => {
    const missing = await boot(["--secret", "Tool key", "--to", "device:primary:~/no-such-folder/key", "Needed"]);
    const card = await askedCard(missing);
    const refused = await missing.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY });
    expect(refused.ok ? null : refused.error.code).toBe("not_found");
    expect(JSON.stringify(refused)).not.toContain(CANARY);
    const open = (await readMessages(missing)).find((message) => message.id === card.id);
    expect(open?.kind === "assistant" ? open.secret?.outcome : "missing").toBeUndefined();
  });

  it("refuses a device target with no such device, a relative path, or a .. part before posting", async () => {
    const unknown = await boot(["--secret", "Tool key", "--to", "device:no-such-box:~/key", "Needed"]);
    await untilTurns(unknown.db, 1);
    expect(unknown.outputs.join("\n")).toMatch(/no device no-such-box/);
    const relative = await boot(["--secret", "Tool key", "--to", "device:primary:key", "Needed"]);
    await untilTurns(relative.db, 1);
    expect(relative.outputs.join("\n")).toMatch(/starts with ~\/ or \//);
    const parent = await boot(["--secret", "Tool key", "--to", "device:primary:~/../key", "Needed"]);
    await untilTurns(parent.db, 1);
    expect(parent.outputs.join("\n")).toMatch(/no \.\. part/);
  });

  it("refuses a path outside the home folder when saving", async () => {
    const world = await boot(["--secret", "Tool key", "--to", "device:primary:/tmp/classify-secret-card-test", "Needed"]);
    const card = await askedCard(world);
    const refused = await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY });
    expect(refused.ok ? null : refused.error.code).toBe("forbidden");
  });

  it("seals an env setting for the asking bot and records only its name", async () => {
    const world = await boot(["--secret", "Registry token", "--to", "env:TEST_TOKEN", "A Worker publishes with it"]);
    const card = await askedCard(world);
    const saved = ok<"secret.answer">(
      await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }),
    );
    expect(saved.outcome).toEqual({ by: "saved", last4: "cret" });
    expect(await world.daemon.secrets.get("env:TEST_TOKEN")).toBe(CANARY);
    expect(world.db.prepare("SELECT name, bot_id FROM env_settings").all()).toEqual([{ name: "TEST_TOKEN", bot_id: "bot-1" }]);
    expect(dumpDatabase(world.db)).not.toContain(CANARY);
    expect(filesContaining(world.dataDir, CANARY)).toEqual([]);
  });

  it("refuses a reserved env name before posting", async () => {
    const world = await boot(["--secret", "Path", "--to", "env:PATH", "Needed"]);
    await untilTurns(world.db, 1);
    expect(world.outputs.join("\n")).toMatch(/PATH is reserved/);
  });

  it("lists the env names the asking bot holds, without values or another bot's names", async () => {
    const world = await boot(["--secret", "Registry token", "--to", "env:TEST_TOKEN", "A Worker publishes with it"]);
    const card = await askedCard(world);
    ok<"secret.answer">(await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }));
    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-2", name: "Other" });
    await putEnvSetting(world.db, world.daemon.secrets, "OTHER_TOKEN", "bot-2", "other-canary-8b4c", new Date().toISOString());
    const token = beginTurnToken({ turnId: "turn-env-list", botId: "bot-1", conversationId: world.conversation });
    const listed = await run(["env", "ls"], { env: { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token }, home: world.home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stderr).toBe("");
    expect(listed.stdout).toBe("TEST_TOKEN\n");
    expect(listed.stdout).not.toContain(CANARY);
    expect(listed.stdout).not.toContain("OTHER_TOKEN");
  });

  it("scopes env.list to a bot's own names, with no values and no other bot's names", async () => {
    const world = await boot(["--secret", "Registry token", "--to", "env:TEST_TOKEN", "A Worker publishes with it"]);
    const card = await askedCard(world);
    ok<"secret.answer">(await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }));
    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-2", name: "Other" });
    await putEnvSetting(world.db, world.daemon.secrets, "OTHER_TOKEN", "bot-2", "other-canary-8b4c", new Date().toISOString());
    const token = beginTurnToken({ turnId: "turn-env-list", botId: "bot-1", conversationId: world.conversation });
    const botEnv = { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token };
    const own = await callMethod(world.daemon.socketPath, "env.list", {}, undefined, botEnv);
    expect(own.envs).toEqual([{ name: "TEST_TOKEN", updatedAt: expect.any(String) as unknown }]);
    expect(JSON.stringify(own)).not.toContain(CANARY);
    const person = await run(["env", "ls", "--bot", "bot-1"], { env: { MARU_HOME: world.dataDir }, home: world.home });
    expect(person.exitCode).toBe(0);
    expect(person.stdout).toBe("TEST_TOKEN\n");
    await expect(callMethod(world.daemon.socketPath, "env.list", { bot: "bot-2" }, undefined, botEnv)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(callMethod(world.daemon.socketPath, "env.list", {})).rejects.toMatchObject({ code: "invalid_params" });
    const other = await callMethod(world.daemon.socketPath, "env.list", { bot: "bot-2" });
    expect(other.envs.map((item) => item.name)).toEqual(["OTHER_TOKEN"]);
    expect(JSON.stringify(other)).not.toContain("other-canary-8b4c");
  });

  it("keeps the env card open with an error when the sealed store is locked", async () => {
    const world = await boot(
      ["--secret", "Registry token", "--to", "env:TEST_TOKEN", "A Worker publishes with it"],
      undefined,
      false,
      undefined,
      false,
    );
    const card = await askedCard(world);
    expect(card.text).toBe("Registry token\n\nA Worker publishes with it\n\nSaves to env:TEST_TOKEN");
    const refused = await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY });
    expect(refused.ok ? null : refused.error.code).toBe("no_key_source");
    const still = (await readMessages(world)).find((message) => message.id === card.id);
    expect(still?.kind === "assistant" ? still.secret?.outcome : "missing").toBeUndefined();
    expect(still?.kind === "assistant" ? still.text : null).toBe("Registry token\n\nA Worker publishes with it\n\nSaves to env:TEST_TOKEN");
    expect(world.db.prepare("SELECT name FROM env_settings").all()).toEqual([]);
    expect(dumpDatabase(world.db)).not.toContain(CANARY);
  });

  it("stores a web search key from account:exa/<id> only after one search, and keeps check off the card", async () => {
    const refusedWorld = await boot(
      ["--secret", "Exa API key", "--to", "account:exa/exa", "--check", "exa-key", "To search the web"],
      undefined,
      false,
      refusingFetch(),
    );
    const refusedCard = await askedCard(refusedWorld);
    expect(refusedCard.secret?.target).toBe("account:exa/exa");
    expect(refusedCard.secret?.check).toBeUndefined();
    const refused = await refusedWorld.a.call("secret.answer", { by: "save", message: refusedCard.id, key: randomUUID(), value: CANARY });
    expect(refused.ok ? "" : refused.error.message).toMatch(/exa check failed: the key was refused \(HTTP 401\)\. Nothing was saved\./);
    expect(JSON.stringify(refused)).not.toContain(CANARY);
    expect(await refusedWorld.daemon.secrets.get("websearch:exa")).toBeNull();

    const world = await boot(["--secret", "Exa API key", "--to", "account:exa/exa", "To search the web"], undefined, false, acceptingFetch());
    const card = await askedCard(world);
    const saved = ok<"secret.answer">(await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }));
    expect(saved.outcome).toEqual({ by: "saved", last4: "cret" });
    expect(await world.daemon.secrets.get("websearch:exa")).toBe(CANARY);
    const state = ok<"websearch.get">(await world.a.call("websearch.get", {}));
    expect(state.providers).toMatchObject([{ provider: "exa", ready: true, last4: "cret" }]);
    expect(dumpDatabase(world.db)).not.toContain(CANARY);
    expect(filesContaining(world.dataDir, CANARY)).toEqual([]);
  });

  it("refuses a check kind that does not match a web search target", async () => {
    const world = await boot(["--secret", "Exa API key", "--to", "account:exa/exa", "--check", "brave-key", "To search the web"]);
    await untilTurns(world.db, 1);
    expect(world.outputs.join("\n")).toMatch(/account:exa\/exa is checked with --check exa-key/);
  });

  it("checks the key before saving and shows the error on the card", async () => {
    const world = await boot(
      ["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "--check", "anthropic-key", "To answer with Claude"],
      undefined,
      false,
      refusingFetch(),
    );
    const card = await askedCard(world);
    expect(card.secret?.check).toBe("anthropic-key");
    const refused = await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY });
    expect(refused.ok ? null : refused.error.code).toBe("invalid_params");
    expect(refused.ok ? "" : refused.error.message).toMatch(/anthropic-key check failed.*Nothing was saved/);
    expect(JSON.stringify(refused)).not.toContain(CANARY);
    expect(await world.daemon.secrets.get("acct-2")).toBeNull();
    const still = (await readMessages(world)).find((message) => message.id === card.id);
    expect(still?.kind === "assistant" ? still.secret?.outcome : "missing").toBeUndefined();
  });

  it("saves after the check passes", async () => {
    const world = await boot(
      ["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "--check", "anthropic-key", "To answer with Claude"],
      undefined,
      false,
      acceptingFetch(),
    );
    const card = await askedCard(world);
    const saved = ok<"secret.answer">(
      await world.a.call("secret.answer", { by: "save", message: card.id, key: randomUUID(), value: CANARY }),
    );
    expect(saved.outcome).toEqual({ by: "saved", last4: "cret" });
    expect(await world.daemon.secrets.get("acct-2")).toBe(CANARY);
  });

  it("does not let a bot answer its own request", async () => {
    const world = await boot(["--secret", "Anthropic API key", "--to", "account:anthropic/acct-2", "To answer with Claude"], undefined, true);
    await askedCard(world);
    const deadline = Date.now() + 5000;
    while (world.outputs.length < 4 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(world.outputs.join("\n")).toMatch(/a bot cannot call this/);
    expect(await world.daemon.secrets.get("acct-2")).toBeNull();
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly home: string;
  readonly dataDir: string;
  readonly conversation: string;
  readonly a: TestClient;
  readonly b: TestClient;
  readonly stderr: string[];
  readonly outputs: string[];
  readonly prompts: string[];
}

async function boot(
  argv: readonly string[],
  setup?: (socket: string) => Promise<void>,
  botAnswers = false,
  fetchImpl?: FetchLike,
  unlocked = true,
): Promise<World> {
  const { home, dataDir } = tempHome();
  const stderr: string[] = [];
  const outputs: string[] = [];
  const prompts: string[] = [];
  const model = provider(prompts);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    runEnv: { HOME: home, PATH: process.env["PATH"] ?? "" },
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
    platform: "linux",
    mcp: unavailableMcpClient,
    stderr: (line) => {
      stderr.push(line);
    },
    loadProvider: () => Promise.resolve({ provider: model, account: account() }),
  });
  running.push(daemon);
  if (unlocked) {
    const opened = await run(["unlock"], { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE, platform: "linux" });
    expect(opened.exitCode).toBe(0);
  }
  setToolRunner(async (call) => {
    const token = tokenForTurn(call.turnId);
    if (token === null) throw new Error("no turn token");
    const result = await run(["ask", ...argv], { env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: token }, home });
    outputs.push(result.stdout, result.stderr);
    if (botAnswers) {
      const posted = db.prepare("SELECT id FROM messages WHERE json_extract(data, '$.secret') IS NOT NULL").get();
      if (posted !== undefined) {
        const answer = await run(["secret", "save", text(posted, "id")], {
          env: { MARU_HOME: dataDir, [TURN_TOKEN_ENV]: token },
          home,
          stdinText: CANARY,
        });
        outputs.push(answer.stdout, answer.stderr);
      }
    }
    return { status: "done" as const, summary: "asked", text: result.stdout || result.stderr };
  });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  if (setup !== undefined) await setup(daemon.socketPath);
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] });
  const listedBots = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listedBots.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  ok<"conversation.send">(await a.call("conversation.send", { conversation, id: "msg-1", text: "set up a key" }));
  return { daemon, db, home, dataDir, conversation, a, b, stderr, outputs, prompts };
}

async function askedCard(world: World): Promise<Extract<Message, { kind: "assistant" }>> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = (await readMessages(world)).find((message) => message.kind === "assistant" && message.secret !== undefined);
    if (found?.kind === "assistant") return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no secret card: ${world.outputs.join("")}`);
}

async function readMessages(world: World): Promise<readonly Message[]> {
  const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
  return page.messages;
}

async function untilTurns(db: DatabaseSync, count: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = db.prepare("SELECT status FROM turns").all();
    if (rows.length >= count && rows.every((row) => text(row, "status") !== "running" && text(row, "status") !== "queued")) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`fewer than ${String(count)} finished turns`);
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

async function pair(daemon: RunningDaemon, home: string, dataDir: string, name: string) {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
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

function provider(prompts: string[]): Provider {
  let calls = 0;
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      prompts.push(JSON.stringify(request));
      calls += 1;
      if (calls > 1) return events([{ type: "text", text: "Thanks." }, done("end")]);
      return events([{ type: "tool_call", call: { id: "call-1", name: "shell", arguments: "{}" } }, done("tool_use")]);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function refusingFetch(): FetchLike {
  return () => Promise.resolve(new Response(JSON.stringify({ error: { message: `invalid x-api-key ${CANARY}` } }), { status: 401 }));
}

function acceptingFetch(): FetchLike {
  return () => Promise.resolve(new Response(JSON.stringify({ data: [], has_more: false }), { status: 200 }));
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

describe("TypeSafe secret target", () => {
  const KEY = "test-typesafe-key-0042abcd";
  const BAD = "test-typesafe-key-refused9";

  it("tests the key with one call before it seals it, and stores nothing when TypeSafe refuses", async () => {
    const seen: string[] = [];
    setJevFactory((key) => ({
      ask: () => {
        seen.push(key);
        if (key === BAD) {
          return Promise.reject(
            new AuthenticationError(401, {}, new Headers(), `401 invalid api key ${key}`),
          );
        }
        return Promise.resolve({
          answers: { check: { noul: 0.9 } },
          model: "jev-test",
          usage: { input: 1, output: 1 },
        });
      },
    }));
    const world = await boot([
      "--secret",
      "TypeSafe API key",
      "--to",
      "account:typesafe/typesafe",
      "To route team posts",
    ]);
    const card = await askedCard(world);

    const refused = await world.a.call("secret.answer", {
      by: "save",
      message: card.id,
      key: randomUUID(),
      value: BAD,
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("save should fail");
    expect(refused.error.code).toBe("invalid_params");
    expect(refused.error.message).toMatch(/^TypeSafe refused the key: .*Nothing was saved\.$/);
    expect(refused.error.message).not.toContain(BAD);
    expect(await world.daemon.secrets.get(TYPESAFE_SECRET)).toBeNull();

    const saved = ok<"secret.answer">(
      await world.a.call("secret.answer", {
        by: "save",
        message: card.id,
        key: randomUUID(),
        value: KEY,
      }),
    );
    expect(saved.outcome).toEqual({ by: "saved", last4: "abcd" });
    expect(await world.daemon.secrets.get(TYPESAFE_SECRET)).toBe(KEY);
    expect(ok<"typesafe.get">(await world.a.call("typesafe.get", {}))).toMatchObject({
      status: "set",
      last4: "abcd",
    });
    expect(seen).toEqual([BAD, KEY]);
  });
});
