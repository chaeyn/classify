import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  type VoiceCallServerFrame,
} from "@chaeyn/classify-protocol";
import { WebSocket, type RawData } from "ws";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import { duplexLeasePath } from "./duplex-lease.js";
import { writeDuplexHookScript, writeDuplexStub, hookCommand, type DuplexSchedule } from "./duplex-stubs.test-util.js";
import { writeCanoraStub, writeNanoStub } from "./voice-stubs.test-util.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const databases: DatabaseSync[] = [];
const sockets: WsCall[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const client of clients.splice(0)) client.close();
  for (const db of databases.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface HookPaths {
  readonly acquire: readonly string[];
  readonly acquireLog: string;
  readonly health: readonly string[];
  readonly healthLog: string;
  readonly release: readonly string[];
  readonly releaseLog: string;
}

interface World {
  readonly daemon: RunningDaemon;
  readonly dataDir: string;
  readonly home: string;
  readonly db: DatabaseSync;
  readonly hooks: HookPaths;
}

async function serve(options: {
  readonly dataDir?: string;
  readonly home?: string;
  readonly schedule?: DuplexSchedule;
  readonly acquirePaused?: boolean;
  readonly acquireMode?: string;
  readonly healthMode?: string;
  readonly releaseMode?: string;
  readonly configureHooks?: boolean;
} = {}): Promise<World> {
  const paths = options.dataDir === undefined || options.home === undefined ? tempHome() : { home: options.home, dataDir: options.dataDir };
  const bin = join(paths.home, "bin");
  writeNanoStub(bin);
  writeCanoraStub(bin);
  const acquireScript = writeDuplexHookScript(bin, "acquire");
  const healthScript = writeDuplexHookScript(bin, "health");
  const releaseScript = writeDuplexHookScript(bin, "release");
  const hooks: HookPaths = {
    acquire: hookCommand(acquireScript, options.acquireMode ?? "ok", join(bin, "acquire.log"), options.acquirePaused === true ? 5_000 : 0),
    acquireLog: join(bin, "acquire.log"),
    health: hookCommand(healthScript, options.healthMode ?? "ok", join(bin, "health.log")),
    healthLog: join(bin, "health.log"),
    release: hookCommand(releaseScript, options.releaseMode ?? "ok", join(bin, "release.log")),
    releaseLog: join(bin, "release.log"),
  };
  const stub = writeDuplexStub(bin, options.schedule ?? { frames: [] });
  const daemon = await startDaemon({
    dataDir: paths.dataDir,
    home: paths.home,
    port: 0,
    platform: "darwin",
    keychain: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
    env: {},
    runEnv: { HOME: paths.home, PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
    voiceFiles: [],
    voiceWorker: join(bin, "nano-stub.mjs"),
    voiceTtsWorker: join(bin, "canora-stub.mjs"),
    voiceDuplexFiles: [],
    voiceDuplexInstalled: () => Promise.resolve(true),
    voiceDuplexCommand: { command: stub.command, args: stub.args },
    stderr: () => undefined,
  });
  running.push(daemon);
  const db = openDatabase(join(paths.dataDir, DATABASE_FILENAME));
  databases.push(db);
  const world: World = { daemon, dataDir: paths.dataDir, home: paths.home, db, hooks };
  if (options.dataDir === undefined) {
    if (options.configureHooks !== false) await setHooks(world, world.hooks);
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
  }
  return world;
}

async function setHooks(world: World, hooks: { readonly acquire: readonly string[]; readonly health: readonly string[]; readonly release: readonly string[] }): Promise<void> {
  await callMethod(world.daemon.socketPath, "settings.update", {
    key: randomUUID(),
    confirm: "full-access",
    voiceDuplex: { acquire: hooks.acquire, health: hooks.health, release: hooks.release },
  });
}

async function pairApp(daemon: RunningDaemon, name = "test-box"): Promise<{ readonly device: string; readonly key: TestKey; readonly client: TestClient }> {
  const issued = await callMethod(daemon.socketPath, "device.add", { name, kind: "client", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const key = newKey();
  const paired = await pairOver(daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  expect((await client.hello(device, key, null)).ok).toBe(true);
  return { device, key, client };
}

async function mainConversation(client: TestClient): Promise<string> {
  const listed = await client.call("bot.list", {});
  if (!listed.ok) throw new Error("bot.list failed");
  const conversations = (listed.result as { conversations: { id: string; bot: string; kind: string }[] }).conversations;
  const main = conversations.find((item) => item.kind === "main");
  if (main === undefined) throw new Error("no main conversation");
  return main.id;
}

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function callUrl(daemon: RunningDaemon, ticket: string): string {
  return `ws://127.0.0.1:${String(daemon.port)}/voice/call/${ticket}`;
}

class WsCall {
  readonly socket: WebSocket;
  readonly controls: VoiceCallServerFrame[] = [];
  readonly audio: Uint8Array[] = [];
  readonly closed: Promise<number>;
  readonly opened: Promise<void>;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    sockets.push(this);
    this.opened = new Promise<void>((resolve, reject) => {
      this.socket.once("open", () => {
        resolve();
      });
      this.socket.once("error", reject);
      this.socket.on("unexpected-response", (_request, response) => {
        reject(new Error(`status ${String(response.statusCode)}`));
      });
    });
    this.closed = new Promise<number>((resolve) => {
      this.socket.on("close", (code) => {
        resolve(code);
      });
    });
    this.socket.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        this.audio.push(bytesOf(data));
        return;
      }
      this.controls.push(JSON.parse(bytesOf(data).toString("utf8")) as VoiceCallServerFrame);
    });
  }

  sendControl(frame: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(frame));
  }

  sendMic(turn: number, seq: number, bytes: Uint8Array): void {
    this.socket.send(encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn, seq, audio: bytes }), { binary: true });
  }

  async waitFor(predicate: (frame: VoiceCallServerFrame) => boolean, label = "frame", timeoutMs = 10_000): Promise<VoiceCallServerFrame> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.controls.find(predicate);
      if (found !== undefined) return found;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`${label} was not received; controls: ${JSON.stringify(this.controls)}`);
  }

  terminate(): void {
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) this.socket.terminate();
  }
}

function speech(bytes: number): Uint8Array {
  const audio = new Uint8Array(bytes);
  const view = new DataView(audio.buffer);
  for (let i = 0; i + 1 < bytes; i += 2) view.setInt16(i, 8000, true);
  return audio;
}

function readLog(path: string): { readonly mode: string; readonly lease: string | null; readonly leaseId: string | null }[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { mode: string; lease: string | null; leaseId: string | null });
}

async function openCall(client: TestClient, conversation: string, mode?: "duplex"): Promise<{ readonly call: string; readonly ticket: string }> {
  const opened = await client.call("voice.call.open", { conversation, language: null, ...(mode === undefined ? {} : { mode }) });
  if (!opened.ok) throw new Error(`${opened.error.code}: ${opened.error.message}`);
  return opened.result as { call: string; ticket: string };
}

describe("duplex call mode over the daemon", () => {
  it("advertises the capability, exposes status, and gates the hook settings to the person with full-access", async () => {
    const world = await serve({ configureHooks: false });
    const app = await pairApp(world.daemon);
    const version = await callMethod(world.daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    expect(version.features).toContain("voice-call-duplex");
    expect(version.features).toEqual(expect.arrayContaining(["voice.call.duplex.status", "voice.install"]));
    const status = await app.client.call("voice.call.duplex.status", {});
    expect(status).toMatchObject({ ok: true, result: { available: false, reason: "not_configured" } });

    const noConfirm = await app.client.call("settings.update", { key: randomUUID(), voiceDuplex: { acquire: ["/bin/true"] } });
    expect(noConfirm).toMatchObject({ ok: false, error: { code: "confirmation_required" } });

    const botTurn = await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-2", name: "Other" });
    expect(botTurn).toHaveProperty("id", "bot-2");
    world.db
      .prepare(
        `INSERT INTO approvals (id, bot_id, conversation_id, tool, summary, status, expires_at)
         VALUES ('appr-1', 'bot-2', ?, 'terminal.new', 'Run it', 'pending', '2099-01-01T00:00:00.000Z')`,
      )
      .run((await mainConversation(app.client)));
    const direct = await app.client.call("settings.update", {
      key: randomUUID(),
      confirm: "full-access",
      voiceDuplex: { acquire: world.hooks.acquire, health: world.hooks.health, release: world.hooks.release },
    });
    expect(direct).toMatchObject({ ok: true });
    const listed = await app.client.call("settings.get", {});
    expect(listed).toMatchObject({ ok: true, result: { voiceDuplex: { acquire: world.hooks.acquire } } });
    const statusReady = await app.client.call("voice.call.duplex.status", {});
    expect(statusReady).toMatchObject({ ok: true, result: { available: true, reason: null, message: null } });

    await expect(callMethod(world.daemon.socketPath, "voice.call.duplex.status", {})).rejects.toMatchObject({ code: "forbidden" });

    const env = { MARU_HOME: world.dataDir };
    const got = await run(["settings", "get"], { env, home: world.home });
    expect(got.stdout).toContain("voice-duplex-hooks: acquire");
    const cliWithoutConfirm = await run(["settings", "set", "--voice-duplex-health", "/bin/true"], { env, home: world.home });
    expect(cliWithoutConfirm.exitCode).not.toBe(0);
    const cliSet = await run(
      ["settings", "set", "--voice-duplex-acquire", "/bin/true", "arg", "--confirm", "full-access"],
      { env, home: world.home },
    );
    expect(cliSet.exitCode).toBe(0);
    const afterCli = await app.client.call("settings.get", {});
    expect(afterCli).toMatchObject({ ok: true, result: { voiceDuplex: { acquire: ["/bin/true", "arg"] } } });
  });

  it("runs the hooks in order, streams a duplex call over the socket, and releases on close", async () => {
    const world = await serve({
      schedule: {
        frames: [{ text: "Duplex reply.", loud: true }, {}, {}, {}, {}, {}],
      },
    });
    const app = await pairApp(world.daemon);
    const conversation = await mainConversation(app.client);
    const opened = await openCall(app.client, conversation, "duplex");
    const call = new WsCall(callUrl(world.daemon, opened.ticket));
    await call.opened;
    await call.waitFor((frame) => frame.type === "mode" && frame.mode === "duplex", "duplex mode");
    expect(
      call.controls
        .filter((frame): frame is Extract<VoiceCallServerFrame, { type: "prepare" }> => frame.type === "prepare")
        .map((frame) => frame.phase),
    ).toEqual([
      "checking",
      "acquiring",
      "loading",
      "ready",
    ]);
    expect(call.controls.map((frame) => frame.type).slice(0, 6)).toEqual(["prepare", "prepare", "prepare", "prepare", "ready", "state"]);
    expect(existsSync(duplexLeasePath(world.dataDir))).toBe(true);
    expect(readLog(world.hooks.healthLog)).toHaveLength(1);
    const acquireEvents = readLog(world.hooks.acquireLog);
    expect(acquireEvents).toHaveLength(1);
    expect(acquireEvents[0]?.lease).toContain(opened.call);
    expect(acquireEvents[0]?.leaseId).toBe(opened.call);
    expect(call.audio).toEqual([]);

    call.sendControl({ type: "turn.start", turn: 1 });
    for (let index = 0; index < 6; index += 1) call.sendMic(1, index, speech(6_400));
    call.sendControl({ type: "turn.end", turn: 1 });
    await call.waitFor((frame) => frame.type === "turn.done" && frame.turn === 1, "turn.done");
    expect(call.controls.some((frame) => frame.type === "reply" && frame.text === "Duplex reply.")).toBe(true);
    expect(call.audio.length).toBeGreaterThan(0);
    for (const data of call.audio) {
      const decoded = decodeVoiceCallAudioFrame(data);
      expect(decoded.ok).toBe(true);
    }
    const page = await app.client.call("conversation.read", { conversation });
    if (!page.ok) throw new Error("conversation.read failed");
    const messages = (page.result as { messages: { kind: string; text: string }[] }).messages;
    expect(messages.some((message) => message.kind === "user" && message.text === "Heard 38400 bytes.")).toBe(true);
    expect(messages.some((message) => message.kind === "assistant" && message.text === "Duplex reply.")).toBe(true);

    const closed = await app.client.call("voice.call.close", { call: opened.call });
    expect(closed).toMatchObject({ ok: true });
    await call.closed;
    await expect.poll(() => readLog(world.hooks.releaseLog).length).toBe(1);
    expect(existsSync(duplexLeasePath(world.dataDir))).toBe(false);
    await expect
      .poll(async () => {
        const status = await app.client.call("voice.call.duplex.status", {});
        if (!status.ok) return false;
        return (status.result as { available: boolean }).available;
      })
      .toBe(true);
  });

  it("leaves the default mode frames and request shape unchanged", async () => {
    const world = await serve();
    const app = await pairApp(world.daemon);
    const conversation = await mainConversation(app.client);
    const opened = await openCall(app.client, conversation);
    const call = new WsCall(callUrl(world.daemon, opened.ticket));
    await call.opened;
    await call.waitFor((frame) => frame.type === "ready", "ready");
    await call.waitFor((frame) => frame.type === "state" && frame.turn === 0, "state");
    expect(call.controls.some((frame) => frame.type === "prepare" || frame.type === "mode" || frame.type === "fallback")).toBe(false);
    expect(readLog(world.hooks.acquireLog)).toEqual([]);
    expect(existsSync(duplexLeasePath(world.dataDir))).toBe(false);
    await app.client.call("voice.call.close", { call: opened.call });
  });

  it("reports busy without touching the lease when health or acquire says busy", async () => {
    const busyHealth = await serve({ healthMode: "busy" });
    const healthApp = await pairApp(busyHealth.daemon);
    const healthConversation = await mainConversation(healthApp.client);
    const healthOpened = await openCall(healthApp.client, healthConversation, "duplex");
    const healthCall = new WsCall(callUrl(busyHealth.daemon, healthOpened.ticket));
    await healthCall.opened;
    const fallback = await healthCall.waitFor((frame) => frame.type === "fallback", "fallback");
    expect(fallback).toMatchObject({ type: "fallback", mode: "default", reason: "busy" });
    await healthCall.waitFor((frame) => frame.type === "mode" && frame.mode === "default", "default mode");
    expect(readLog(busyHealth.hooks.acquireLog)).toEqual([]);
    expect(existsSync(duplexLeasePath(busyHealth.dataDir))).toBe(false);
    await healthApp.client.call("voice.call.close", { call: healthOpened.call });

    const busyAcquire = await serve({ acquireMode: "busy" });
    const acquireApp = await pairApp(busyAcquire.daemon);
    const acquireConversation = await mainConversation(acquireApp.client);
    const acquireOpened = await openCall(acquireApp.client, acquireConversation, "duplex");
    const acquireCall = new WsCall(callUrl(busyAcquire.daemon, acquireOpened.ticket));
    await acquireCall.opened;
    expect(await acquireCall.waitFor((frame) => frame.type === "fallback", "fallback")).toMatchObject({ reason: "busy" });
    expect(existsSync(duplexLeasePath(busyAcquire.dataDir))).toBe(false);
    expect(readLog(busyAcquire.hooks.releaseLog)).toEqual([]);
    await acquireApp.client.call("voice.call.close", { call: acquireOpened.call });
  });

  it("cancels acquire and releases the lease when the call closes or the socket is lost during prepare", async () => {
    const closing = await serve({ acquirePaused: true });
    const closeApp = await pairApp(closing.daemon);
    const closeConversation = await mainConversation(closeApp.client);
    const closeOpened = await openCall(closeApp.client, closeConversation, "duplex");
    const closeCall = new WsCall(callUrl(closing.daemon, closeOpened.ticket));
    await closeCall.opened;
    await closeCall.waitFor((frame) => frame.type === "prepare" && frame.phase === "acquiring", "acquiring");
    await expect.poll(() => existsSync(duplexLeasePath(closing.dataDir))).toBe(true);
    await closeApp.client.call("voice.call.close", { call: closeOpened.call });
    await closeCall.closed;
    await expect.poll(() => existsSync(duplexLeasePath(closing.dataDir))).toBe(false);
    expect(readLog(closing.hooks.releaseLog)).toHaveLength(1);

    const lost = await serve({ acquirePaused: true });
    const lostApp = await pairApp(lost.daemon);
    const lostConversation = await mainConversation(lostApp.client);
    const lostOpened = await openCall(lostApp.client, lostConversation, "duplex");
    const lostCall = new WsCall(callUrl(lost.daemon, lostOpened.ticket));
    await lostCall.opened;
    await lostCall.waitFor((frame) => frame.type === "prepare" && frame.phase === "acquiring", "acquiring");
    await expect.poll(() => existsSync(duplexLeasePath(lost.dataDir))).toBe(true);
    lostCall.terminate();
    await expect.poll(() => existsSync(duplexLeasePath(lost.dataDir))).toBe(false);
    expect(readLog(lost.hooks.releaseLog)).toHaveLength(1);

    const shuttingDown = await serve({ acquirePaused: true });
    const shutdownApp = await pairApp(shuttingDown.daemon);
    const shutdownConversation = await mainConversation(shutdownApp.client);
    const shutdownOpened = await openCall(shutdownApp.client, shutdownConversation, "duplex");
    const shutdownCall = new WsCall(callUrl(shuttingDown.daemon, shutdownOpened.ticket));
    await shutdownCall.opened;
    await shutdownCall.waitFor((frame) => frame.type === "prepare" && frame.phase === "acquiring", "acquiring");
    await expect.poll(() => existsSync(duplexLeasePath(shuttingDown.dataDir))).toBe(true);
    await shuttingDown.daemon.close();
    await expect.poll(() => existsSync(duplexLeasePath(shuttingDown.dataDir))).toBe(false);
    expect(readLog(shuttingDown.hooks.releaseLog)).toHaveLength(1);
  });

  it("keeps the lease and disables the mode when release fails, then retries on the next call", async () => {
    const world = await serve({ releaseMode: "failtwice", schedule: { frames: [] } });
    const app = await pairApp(world.daemon);
    const conversation = await mainConversation(app.client);
    const opened = await openCall(app.client, conversation, "duplex");
    const call = new WsCall(callUrl(world.daemon, opened.ticket));
    await call.opened;
    await call.waitFor((frame) => frame.type === "mode" && frame.mode === "duplex", "duplex mode");
    await app.client.call("voice.call.close", { call: opened.call });
    await call.closed;
    await expect.poll(() => readLog(world.hooks.releaseLog).length).toBe(1);
    expect(existsSync(duplexLeasePath(world.dataDir))).toBe(true);
    const status = await app.client.call("voice.call.duplex.status", {});
    expect(status).toMatchObject({ ok: true, result: { available: false, reason: "release_failed" } });
    const voice = await app.client.call("voice.status", {});
    expect(voice).toMatchObject({ ok: true, result: { notice: "duplex_release_failed" } });
    const voiceAgain = await app.client.call("voice.status", {});
    expect(voiceAgain.ok ? (voiceAgain.result as { notice?: string }).notice : "failed").toBeUndefined();
    const failedRetry = await openCall(app.client, conversation, "duplex");
    const failedRetryCall = new WsCall(callUrl(world.daemon, failedRetry.ticket));
    await failedRetryCall.opened;
    expect(await failedRetryCall.waitFor((frame) => frame.type === "fallback", "fallback on retry")).toMatchObject({
      reason: "release_failed",
    });
    await app.client.call("voice.call.close", { call: failedRetry.call });
    const voiceAfterRetry = await app.client.call("voice.status", {});
    expect(voiceAfterRetry.ok ? (voiceAfterRetry.result as { notice?: string }).notice : "failed").toBeUndefined();
    await setHooks(world, {
      acquire: world.hooks.acquire,
      health: world.hooks.health,
      release: world.hooks.release.map((part) => (part === "failtwice" ? "ok" : part)),
    });
    const retried = await openCall(app.client, conversation, "duplex");
    const retryCall = new WsCall(callUrl(world.daemon, retried.ticket));
    await retryCall.opened;
    await retryCall.waitFor((frame) => frame.type === "mode" && frame.mode === "duplex", "duplex after retry");
    expect(readLog(world.hooks.releaseLog)).toHaveLength(3);
    expect(readLog(world.hooks.releaseLog)[2]?.mode).toBe("failtwice");
    await app.client.call("voice.call.close", { call: retried.call });
    await retryCall.closed;
    await expect.poll(() => existsSync(duplexLeasePath(world.dataDir))).toBe(false);
  });

  it("releases a persisted lease on restart and keeps it when recovery release fails", async () => {
    const lease = {
      callId: "call-old",
      deviceId: "dev-1",
      pid: 1,
      startedAt: "2026-01-02T03:04:05.000Z",
    };
    const first = await serve({ releaseMode: "ok" });
    const firstData = first.dataDir;
    const firstHome = first.home;
    await first.daemon.close();
    running.splice(running.indexOf(first.daemon), 1);
    const firstLease = duplexLeasePath(firstData);
    mkdirSync(join(firstData, "voice"), { recursive: true });
    writeFileSync(firstLease, JSON.stringify(lease));
    const restarted = await serve({ dataDir: firstData, home: firstHome });
    await expect.poll(() => existsSync(firstLease)).toBe(false);
    expect(readLog(restarted.hooks.releaseLog).length).toBeGreaterThanOrEqual(1);

    const second = await serve({ releaseMode: "fail" });
    const secondData = second.dataDir;
    const secondHome = second.home;
    await second.daemon.close();
    running.splice(running.indexOf(second.daemon), 1);
    const secondLease = duplexLeasePath(secondData);
    mkdirSync(join(secondData, "voice"), { recursive: true });
    writeFileSync(secondLease, JSON.stringify(lease));
    const failing = await serve({ dataDir: secondData, home: secondHome });
    await expect.poll(() => readLog(failing.hooks.releaseLog).length).toBeGreaterThanOrEqual(1);
    expect(existsSync(secondLease)).toBe(true);
    const app = await pairApp(failing.daemon);
    const status = await app.client.call("voice.call.duplex.status", {});
    expect(status).toMatchObject({ ok: true, result: { available: false, reason: "release_failed" } });
    const voice = await app.client.call("voice.status", {});
    expect(voice).toMatchObject({ ok: true, result: { notice: "duplex_release_failed" } });
  });
});
