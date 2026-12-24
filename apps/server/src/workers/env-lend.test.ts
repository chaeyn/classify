import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { run } from "../cli/run.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { bootTmuxWorld, closeTmuxWorlds, killWindow, tmuxWindows, until, type TmuxWorld } from "./tmux-world.test-util.js";

const VALUE = "ghp-canary-6c1a-03d9-env-value";
const PASSPHRASE = "passphrase-canary-77b3-c1f0";
const BARE = { title: "Publish", kind: "local-agent", prompt: "Publish it", bot: "bot-1", engine: "claude" } as const;

const SEE_TOKEN = `#!/bin/sh
case "$*" in *"Classify run folder: "*) printf '%s' "$TEST_TOKEN" > "$HOME/seen-token" ;; esac
printf 'ready\\n'
while IFS= read -r line; do
  case "$line" in
    quit) exit 0 ;;
  esac
done
`;

afterEach(async () => {
  await closeTmuxWorlds();
});

async function unlockedWorld(): Promise<TmuxWorld> {
  const world = await bootTmuxWorld();
  const unlocked = await run(["unlock"], { env: { MARU_HOME: world.dataDir }, home: world.home, stdinText: PASSPHRASE, platform: "linux" });
  expect(unlocked.exitCode).toBe(0);
  const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
  writeFileSync(join(bin, "claude"), SEE_TOKEN, { mode: 0o755 });
  return world;
}

async function lend(world: TmuxWorld, name: string, bot: string): Promise<void> {
  await putEnvSetting(world.services.db, world.services.secrets, name, bot, VALUE, new Date().toISOString());
}

async function refusal(attempt: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await attempt();
  } catch (error) {
    if (error instanceof DaemonError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("lending an env setting to a Worker", () => {
  it("puts the value in the agent's environment and in no stored row or run file", async () => {
    const world = await unlockedWorld();
    await lend(world, "TEST_TOKEN", "bot-1");
    const started = await callMethod(world.daemon.socketPath, "worker.start", { ...BARE, id: "wrk-env", folder: world.work, env: ["TEST_TOKEN"] });
    expect(started.status).toBe("running");
    const seen = join(world.home, "seen-token");
    await until(() => existsSync(seen), Boolean, "the agent to read its environment");
    expect(readFileSync(seen, "utf8")).toBe(VALUE);
    expect(JSON.stringify(started)).not.toContain(VALUE);
    const rows = world.services.db.prepare("SELECT * FROM workers").all();
    expect(JSON.stringify(rows)).not.toContain(VALUE);
    expect(world.services.db.prepare("SELECT env FROM workers WHERE id = 'wrk-env'").get()).toEqual({ env: '["TEST_TOKEN"]' });
    const runDir = join(world.dataDir, "runs", (started.tmux ?? "").slice((started.tmux ?? "").lastIndexOf(":") + 1));
    expect(readFileSync(join(runDir, "meta.txt"), "utf8")).not.toContain(VALUE);
    expect(readFileSync(join(runDir, "prompt.txt"), "utf8")).not.toContain(VALUE);
    expect(tmuxWindows(world.runEnv)).toEqual([started.tmux]);
  }, 60_000);

  it("refuses a setting that does not exist, one that belongs to another bot, and a Worker that is not launched", async () => {
    const world = await unlockedWorld();
    const socket = world.daemon.socketPath;
    await callMethod(socket, "bot.create", { id: "bot-2", name: "Bea" });
    await lend(world, "TEST_TOKEN", "bot-2");
    const asBot = { ...BARE, folder: world.work };
    expect(await refusal(() => callMethod(socket, "worker.start", { ...asBot, id: "wrk-none", env: ["NO_SUCH_SETTING"] }))).toMatchObject({
      code: "not_found",
    });
    await lend(world, "OTHER_TOKEN", "bot-2");
    const botTurn = await botCaller(world);
    expect(
      await refusal(() => callMethod(socket, "worker.start", { ...asBot, id: "wrk-other", env: ["OTHER_TOKEN"] }, undefined, botTurn)),
    ).toMatchObject({ code: "forbidden" });
    expect(
      await refusal(() => callMethod(socket, "worker.start", { id: "wrk-cloud", title: "Cloud", kind: "cloud-agent", prompt: "Go", bot: "bot-1", env: ["TEST_TOKEN"] })),
    ).toMatchObject({ code: "invalid_params" });
    expect(tmuxWindows(world.runEnv)).toEqual([]);
  }, 60_000);

  it("fails the Worker with a clear reason when the setting was removed before a rerun", async () => {
    const world = await unlockedWorld();
    await lend(world, "TEST_TOKEN", "bot-1");
    const started = await callMethod(world.daemon.socketPath, "worker.start", { ...BARE, id: "wrk-gone", folder: world.work, env: ["TEST_TOKEN"] });
    expect(started.status).toBe("running");
    killWindow(world.runEnv, started.tmux ?? "");
    await until(
      () => callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" }),
      (listed) => listed.workers.find((worker) => worker.id === "wrk-gone")?.capabilities.join() === "rerun",
      "the Worker to end",
    );
    world.services.db.prepare("DELETE FROM env_settings WHERE name = 'TEST_TOKEN'").run();
    expect(await refusal(() => callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-gone", key: "k-rerun" }))).toMatchObject({
      code: "not_found",
      message: expect.stringContaining("TEST_TOKEN") as unknown,
    });
  }, 60_000);

  it("stores the env setting from a card answer and lends it to a Worker started with --env", async () => {
    const world = await unlockedWorld();
    const bot = await botCaller(world);
    const listed = await callMethod(world.daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "bot-1")?.id;
    if (conversation === undefined) throw new Error("no conversation");
    await callMethod(
      world.daemon.socketPath,
      "conversation.post",
      { id: "card-1", text: "", key: "k-card-1", post: "secret", secret: { label: "Test token", reason: "Needed", target: "env:TEST_TOKEN" } },
      undefined,
      bot,
    );
    expect((await callMethod(world.daemon.socketPath, "env.list", {}, undefined, bot)).envs).toEqual([]);
    expect(
      await refusal(() =>
        callMethod(
          world.daemon.socketPath,
          "worker.start",
          { ...BARE, id: "wrk-card-early", folder: world.work, env: ["TEST_TOKEN"] },
          undefined,
          bot,
        ),
      ),
    ).toMatchObject({
      code: "not_found",
      message: expect.stringContaining("still open") as unknown,
    });
    world.services.db
      .prepare("UPDATE messages SET data = json_set(data, '$.secret.expiresAt', ?) WHERE id = 'card-1'")
      .run(new Date(Date.now() - 1_000).toISOString());
    expect(
      await refusal(() =>
        callMethod(
          world.daemon.socketPath,
          "worker.start",
          { ...BARE, id: "wrk-card-expired", folder: world.work, env: ["TEST_TOKEN"] },
          undefined,
          bot,
        ),
      ),
    ).toMatchObject({
      code: "not_found",
      message: expect.stringContaining("expired before an answer") as unknown,
    });
    world.services.db
      .prepare("UPDATE messages SET data = json_set(data, '$.secret.expiresAt', ?) WHERE id = 'card-1'")
      .run(new Date(Date.now() + 60_000).toISOString());
    const saved = await callMethod(world.daemon.socketPath, "secret.answer", { by: "save", message: "card-1", key: "k-save-1", value: VALUE });
    expect(saved.outcome).toEqual({ by: "saved", last4: "alue" });
    expect(world.services.db.prepare("SELECT name, bot_id FROM env_settings").all()).toEqual([{ name: "TEST_TOKEN", bot_id: "bot-1" }]);
    const started = await callMethod(
      world.daemon.socketPath,
      "worker.start",
      { ...BARE, id: "wrk-card", folder: world.work, env: ["TEST_TOKEN"] },
      undefined,
      bot,
    );
    expect(started.status).toBe("running");
    const seen = join(world.home, "seen-token");
    await until(() => existsSync(seen), Boolean, "the agent to read its environment");
    expect(readFileSync(seen, "utf8")).toBe(VALUE);
  }, 60_000);
});

async function botCaller(world: TmuxWorld): Promise<NodeJS.ProcessEnv> {
  const { beginTurnToken, TURN_TOKEN_ENV } = await import("../approvals/token.js");
  const listed = await callMethod(world.daemon.socketPath, "bot.list", {});
  const conversationId = listed.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversationId === undefined) throw new Error("no conversation");
  const turnId = "turn-env-test";
  world.services.db
    .prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES (?, ?, 'user', 'running', ?)")
    .run(turnId, conversationId, new Date().toISOString());
  return { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: beginTurnToken({ turnId, botId: "bot-1", conversationId }) };
}
