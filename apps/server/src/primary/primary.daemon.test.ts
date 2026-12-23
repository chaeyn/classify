import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import {
  beginTurnToken,
  endTurnToken,
  TURN_TOKEN_ENV,
} from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import type { Services } from "../protocol/dispatch.js";
import { newKey, TestClient } from "../protocol/test-client.test-util.js";
import { KEY_BYTES } from "../secrets/format.js";
import { CREDENTIAL_NAME } from "../secrets/names.js";
import { SCHEMA_VERSION } from "../db/schema.js";
import type { CarryTarget } from "./carry.js";
import { RESTARTED } from "./lock.js";
import { noTailnet } from "./tailnet.js";

const MOVING = "The main device is moving to test-box.";
const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const turns: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("a move of the main device on the source", () => {
  it("answers reads, refuses writes, hooks, and pairing while locked, and cancels the move at restart", async () => {
    const { home, dataDir } = tempHome();
    const first = await serve(dataDir, home);
    const listener = await connect(first.daemon);
    const event = listener.waitFor((frame) => frame.event === "move");
    first.services.move.lock({
      id: "move-1",
      target: { device: "dev-ssh", name: "test-box" },
      reach: { kind: "ssh", host: "test-box", port: 8787 },
    });
    expect(await event).toMatchObject({
      event: "move",
      data: { id: "move-1", phase: "locked" },
    });

    await expect(
      callMethod(first.daemon.socketPath, "bot.create", {
        id: "bot-1",
        name: "Test",
      }),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: MOVING,
    });
    expect(
      (await callMethod(first.daemon.socketPath, "bot.list", {})).bots,
    ).toEqual([]);
    expect(
      await callMethod(first.daemon.socketPath, "primary.status", {}),
    ).toMatchObject({ move: { phase: "locked" } });
    const written = await listener.call("settings.update", {
      key: "k-1",
      permission: "read-only",
    });
    expect(written).toMatchObject({
      ok: false,
      error: { code: "unavailable", message: MOVING },
    });

    const hook = await post(first.daemon.port, "/hooks/hook-1", "{}");
    expect(hook.status).toBe(503);
    expect(hook.headers.get("retry-after")).toBe("60");
    const paired = await post(
      first.daemon.port,
      "/pair",
      JSON.stringify({
        code: "ABC-123",
        publicKey: newKey().publicKey,
        name: "x",
      }),
    );
    expect(paired.status).toBe(503);
    expect(await paired.json()).toMatchObject({
      error: { code: "unavailable", message: MOVING },
    });

    await stop(first.daemon);
    const second = await serve(dataDir, home);
    expect(
      await callMethod(second.daemon.socketPath, "primary.status", {}),
    ).toMatchObject({
      move: { id: "move-1", phase: "cancelled", reason: RESTARTED },
    });
    await callMethod(second.daemon.socketPath, "bot.create", {
      id: "bot-1",
      name: "Test",
    });
  });

  it("refuses every primary method to a bot's turn token", async () => {
    const { home, dataDir } = tempHome();
    const { daemon } = await serve(dataDir, home);
    await callMethod(daemon.socketPath, "bot.create", {
      id: "bot-1",
      name: "Test",
    });
    const env = {
      MARU_HOME: dataDir,
      [TURN_TOKEN_ENV]: botToken(await conversationOf(daemon)),
    };
    const reach = { kind: "ssh", host: "test-box", port: 8787 } as const;
    await expect(
      callMethod(daemon.socketPath, "primary.status", {}, undefined, env),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      callMethod(
        daemon.socketPath,
        "primary.check",
        { target: "dev-ssh", reach },
        undefined,
        env,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("maru primary check exits 1 and names a running turn, then 0 after the turn ends", async () => {
    const { home, dataDir } = tempHome();
    const { daemon } = await serve(dataDir, home);
    await callMethod(daemon.socketPath, "bot.create", {
      id: "bot-1",
      name: "Test",
    });
    const conversation = await conversationOf(daemon);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    try {
      db.prepare(
        "INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES ('dev-ssh', 'test-box', 'ssh', 'test-box', ?)",
      ).run(new Date().toISOString());
      db.prepare(
        "INSERT INTO turns (id, conversation_id, trigger, status, started_at) VALUES ('turn-1', ?, 'user', 'running', ?)",
      ).run(conversation, new Date().toISOString());
      const env = { MARU_HOME: dataDir };
      const blocked = await run(["primary", "check", "test-box"], {
        env,
        home,
      });
      expect(blocked).toMatchObject({ exitCode: 1, stderr: "" });
      expect(blocked.stdout).toContain(
        "source: Turn turn-1 of Test is running.",
      );
      db.prepare(
        "UPDATE turns SET status = 'done', ended_at = ? WHERE id = 'turn-1'",
      ).run(new Date().toISOString());
      const clear = await run(["primary", "check", "test-box"], { env, home });
      expect(clear).toMatchObject({ exitCode: 0, stderr: "" });
      expect(clear.stdout).toContain("Nothing blocks the move.");
      expect((await run(["primary", "status"], { env, home })).stdout).toBe(
        "No move.\n",
      );
    } finally {
      db.close();
    }
  });
});

const readyTarget: CarryTarget = {
  probe: () =>
    Promise.resolve({
      platform: "linux",
      node: "24.0.0",
      tmux: "3.4",
      freeBytes: 1024 ** 4,
      protocol: PROTOCOL_VERSION,
      schema: SCHEMA_VERSION,
      sealing: "systemd",
      holds: "nothing",
    }),
  prepare: () => Promise.reject(new Error("not carried in this test")),
  trySsh: () => Promise.resolve(null),
  receive: () => Promise.reject(new Error("not carried in this test")),
};

async function serve(
  dataDir: string,
  home: string,
): Promise<{ daemon: RunningDaemon; services: Services }> {
  const credentials = join(home, "credentials");
  mkdirSync(credentials, { recursive: true });
  const key = join(credentials, CREDENTIAL_NAME);
  if (!existsSync(key))
    writeFileSync(key, randomBytes(KEY_BYTES), { mode: 0o600 });
  let services: Services | undefined;
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    env: { CREDENTIALS_DIRECTORY: credentials },
    stderr: () => undefined,
    carryTargets: () => readyTarget,
    tailnet: noTailnet,
    ready: (ready) => {
      services = ready;
    },
  });
  running.push(daemon);
  if (services === undefined)
    throw new Error("the daemon did not report ready");
  return { daemon, services };
}

async function stop(daemon: RunningDaemon): Promise<void> {
  running.splice(running.indexOf(daemon), 1);
  for (const client of clients.splice(0)) client.close();
  await daemon.close();
}

async function connect(daemon: RunningDaemon): Promise<TestClient> {
  const key = newKey();
  const paired = await callMethod(daemon.socketPath, "device.add", {
    name: "Laptop",
    kind: "client",
    key: randomUUID(),
  });
  if (paired.kind === "ssh") throw new Error("expected a pairing code");
  const response = await post(
    daemon.port,
    "/pair",
    JSON.stringify({
      code: paired.code,
      publicKey: key.publicKey,
      name: "Laptop",
    }),
  );
  const body = (await response.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  const hello = await client.hello(body.device, key, null);
  if (!hello.ok) throw new Error("hello failed");
  return client;
}

async function conversationOf(daemon: RunningDaemon): Promise<string> {
  const conversation = (await callMethod(daemon.socketPath, "bot.list", {}))
    .conversations[0]?.id;
  if (conversation === undefined) throw new Error("no conversation");
  return conversation;
}

function botToken(conversationId: string): string {
  const turnId = randomUUID();
  turns.push(turnId);
  return beginTurnToken({ turnId, botId: "bot-1", conversationId });
}

function post(port: number, path: string, body: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${String(port)}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}
