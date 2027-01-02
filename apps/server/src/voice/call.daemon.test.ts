import { randomUUID } from "node:crypto";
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
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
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

function scriptedProvider(requests: ModelRequest[]): Provider {
  const reply = (text: string): ModelEvent[] => [{ type: "text", text }, { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined }];
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      requests.push(request);
      const list = reply(request.model === "fast-model" ? "Fast reply." : "Chat reply.");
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
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function account(): ProviderAccount {
  return { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
}

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly requests: ModelRequest[];
  readonly clock: { at: number };
}

async function serve(clock: { at: number }, requests: ModelRequest[]): Promise<World> {
  const { home, dataDir } = tempHome();
  const bin = join(home, "bin");
  writeNanoStub(bin);
  writeCanoraStub(bin);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "darwin",
    keychain: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
    env: {},
    runEnv: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    now: () => new Date(clock.at),
    voiceFiles: [],
    voiceWorker: join(bin, "nano-stub.mjs"),
    voiceTtsWorker: join(bin, "canora-stub.mjs"),
    loadProvider: () => Promise.resolve({ provider: scriptedProvider(requests), account: account() }),
    stderr: () => undefined,
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  databases.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "chat-model" }] });
  await callMethod(daemon.socketPath, "settings.update", {
    key: "k-fast",
    task: { tier: "fast", model: { account: "acct-1", model: "fast-model" } },
  });
  return { daemon, db, requests, clock };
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
  const main = conversations.find((item) => item.bot === "bot-1" && item.kind === "main");
  if (main === undefined) throw new Error("no main conversation");
  return main.id;
}

class WsCall {
  readonly socket: WebSocket;
  readonly controls: VoiceCallServerFrame[] = [];
  readonly audio: Uint8Array[] = [];
  closeCode: number | null = null;
  readonly closed: Promise<number>;
  readonly opened: Promise<void>;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    sockets.push(this);
    this.opened = new Promise<void>((resolve, reject) => {
      this.socket.once("open", () => { resolve(); });
      this.socket.once("error", reject);
      this.socket.on("unexpected-response", (_request, response) => { reject(new Error(`status ${String(response.statusCode)}`)); });
    });
    this.closed = new Promise<number>((resolve) => {
      this.socket.on("close", (code) => {
        this.closeCode = code;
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

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function callUrl(daemon: RunningDaemon, ticket: string): string {
  return `ws://127.0.0.1:${String(daemon.port)}/voice/call/${ticket}`;
}

async function openCall(app: TestClient, conversation: string): Promise<{ readonly call: string; readonly ticket: string; readonly path: string }> {
  const opened = await app.call("voice.call.open", { conversation, language: null });
  if (!opened.ok) throw new Error(`${opened.error.code}: ${opened.error.message}`);
  return opened.result as { call: string; ticket: string; path: string };
}

function refused(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.on("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      response.destroy();
      socket.terminate();
      resolve(status);
    });
    socket.on("error", (error) => {
      if (socket.readyState === WebSocket.CLOSED) resolve(0);
      else reject(error);
    });
  });
}

function speech(bytes: number): Uint8Array {
  const audio = new Uint8Array(bytes);
  const view = new DataView(audio.buffer);
  for (let i = 0; i + 1 < bytes; i += 2) view.setInt16(i, 8000, true);
  return audio;
}

describe("voice call over the protocol and WebSocket", () => {
  it("streams a call through the dedicated socket, stores chat messages, and rejects ticket reuse", async () => {
    const clock = { at: Date.parse("2026-01-02T03:04:05.000Z") };
    const requests: ModelRequest[] = [];
    const world = await serve(clock, requests);
    const app = await pairApp(world.daemon);
    const conversation = await mainConversation(app.client);
    const version = await callMethod(world.daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    expect(version.features).toContain("voice-call");
    expect(version.features).toEqual(expect.arrayContaining(["voice.call.open", "voice.call.interrupt", "voice.call.close"]));

    const opened = await openCall(app.client, conversation);
    expect(opened.path).toBe(`/voice/call/${opened.ticket}`);
    const call = new WsCall(callUrl(world.daemon, opened.ticket));
    await call.opened;
    await call.waitFor((frame) => frame.type === "ready", "ready");
    expect(await refused(callUrl(world.daemon, opened.ticket))).toBe(403);
    await call.waitFor((frame) => frame.type === "state" && frame.turn === 0, "initial state");

    call.sendControl({ type: "turn.start", turn: 1 });
    call.sendMic(1, 0, speech(3_200));
    call.sendControl({ type: "turn.end", turn: 1 });
    const done = await call.waitFor((frame) => frame.type === "turn.done" && frame.turn === 1, "turn.done");
    expect(done).toMatchObject({ turn: 1, waitingFor: null });
    expect(call.controls.find((frame) => frame.type === "transcript" && frame.final)).toMatchObject({
      turn: 1,
      text: "Heard 3200 bytes.",
      final: true,
    });
    const replyText = call.controls
      .filter((frame): frame is Extract<VoiceCallServerFrame, { type: "reply" }> => frame.type === "reply")
      .map((frame) => frame.text)
      .join("");
    expect(replyText).toBe("Fast reply.");
    expect(call.audio.length).toBeGreaterThan(0);
    for (const frame of call.audio) {
      const decoded = decodeVoiceCallAudioFrame(frame);
      expect(decoded.ok).toBe(true);
    }
    const page = await app.client.call("conversation.read", { conversation });
    if (!page.ok) throw new Error("conversation.read failed");
    const messages = (page.result as { messages: { kind: string; text: string }[] }).messages;
    expect(messages.some((message) => message.kind === "user" && message.text === "Heard 3200 bytes.")).toBe(true);
    expect(messages.some((message) => message.kind === "assistant" && message.text === "Fast reply.")).toBe(true);

    const second = await app.client.call("voice.call.open", { conversation, language: null });
    expect(second).toMatchObject({ ok: false, error: { code: "conflict" } });
    const interrupted = await app.client.call("voice.call.interrupt", { call: opened.call, turn: 1 });
    expect(interrupted).toMatchObject({ ok: true });
    const closed = await app.client.call("voice.call.close", { call: opened.call });
    expect(closed).toMatchObject({ ok: true });
    await call.closed;

    const reopened = await openCall(app.client, conversation);
    expect(reopened.call).not.toBe(opened.call);
  });

  it("refuses another device, ends the call on device revoke, and releases on malformed or oversized frames", async () => {
    const clock = { at: Date.parse("2026-01-02T03:04:05.000Z") };
    const requests: ModelRequest[] = [];
    const world = await serve(clock, requests);
    const first = await pairApp(world.daemon, "test-box-one");
    const second = await pairApp(world.daemon, "test-box-two");
    const conversation = await mainConversation(first.client);

    const opened = await openCall(first.client, conversation);
    const call = new WsCall(callUrl(world.daemon, opened.ticket));
    await call.opened;
    await call.waitFor((frame) => frame.type === "ready", "ready");
    expect(await second.client.call("voice.call.interrupt", { call: opened.call, turn: 1 })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await second.client.call("voice.call.close", { call: opened.call })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });

    const revoked = await callMethod(world.daemon.socketPath, "device.revoke", { id: first.device, key: randomUUID() });
    expect(revoked).toEqual({});
    await call.closed;

    const secondOpened = await openCall(second.client, conversation);
    const malformed = new WsCall(callUrl(world.daemon, secondOpened.ticket));
    await malformed.opened;
    await malformed.waitFor((frame) => frame.type === "ready", "ready");
    malformed.socket.send("not json");
    const error = await malformed.waitFor((frame) => frame.type === "error", "fatal error");
    expect(error).toMatchObject({ type: "error", turn: null, code: "failed", fatal: true });
    await malformed.closed;
    let reopened: { readonly call: string; readonly ticket: string } | undefined;
    await expect.poll(async () => {
      const next = await second.client.call("voice.call.open", { conversation, language: null });
      if (!next.ok) return false;
      reopened = next.result as { call: string; ticket: string };
      return true;
    }).toBe(true);
    if (reopened === undefined) throw new Error("expected reopen");
    await second.client.call("voice.call.close", { call: reopened.call });

    const oversized = await openCall(second.client, conversation);
    const big = new WsCall(callUrl(world.daemon, oversized.ticket));
    await big.opened;
    await big.waitFor((frame) => frame.type === "ready", "ready");
    big.socket.send(new Uint8Array(300_000), { binary: true });
    await big.closed;
    const after = await openCall(second.client, conversation);
    expect(after.call).not.toBe(oversized.call);
  });

  it("releases an unused call when its ticket expires and rejects the expired ticket", async () => {
    const clock = { at: Date.parse("2026-01-02T03:04:05.000Z") };
    const requests: ModelRequest[] = [];
    const world = await serve(clock, requests);
    const app = await pairApp(world.daemon);
    const conversation = await mainConversation(app.client);
    const opened = await openCall(app.client, conversation);
    clock.at += 61_000;
    expect(await refused(callUrl(world.daemon, opened.ticket))).toBe(403);
    const again = await openCall(app.client, conversation);
    expect(again.call).not.toBe(opened.call);
  });
});
