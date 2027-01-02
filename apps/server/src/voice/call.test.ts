import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  VOICE_CALL_AUDIO_KIND_SPEECH,
  VOICE_CALL_AUDIO_MAX_BYTES,
  type Message,
  type VoiceCallServerFrame,
} from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage, listStoredMessages } from "../conversations/messages.js";
import { createTeam } from "../conversations/teams.js";
import { handoffTeamPost } from "../conversations/team-route.js";
import { appendEvent, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { resumeAfterRestart, resumeSpokenTranscripts, sendConversation, type LoopHost } from "../loop/engine.js";
import { estimateTokens } from "../loop/tokens.js";
import { SPOKEN_HISTORY_MAX_TOKENS } from "./call-context.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { Hub } from "../protocol/hub.js";
import { Cancelled, type ModelEvent, type ModelRequest, type Provider, type ProviderAccount, type Stop } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import type { SttEngine, TtsEngine } from "./registry.js";
import { createVoiceCalls, VOICE_CALL_HANDOVER_ANNOUNCEMENT, type VoiceCallPeer, type VoiceCalls } from "./call.js";
import { storeTranscript } from "./call-store.js";

const NOW = "2026-01-02T03:04:05.000Z";
const DEVICE = "dev-1";
const OTHER_DEVICE = "dev-2";

const dbs: DatabaseSync[] = [];
const worlds: World[] = [];

afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

class FakeStt implements SttEngine {
  readonly id: string;
  readonly backend = "builtin" as const;
  readonly remote = false;
  readonly live: boolean;
  readonly scripts: {
    readonly text?: string;
    readonly fail?: string;
    readonly hold?: Promise<void>;
    readonly partials?: readonly string[];
    readonly onStart?: () => void;
  }[] = [];
  readonly heardBytes: number[] = [];
  readonly signals: AbortSignal[] = [];
  ready = true;
  calls = 0;
  warmCalls = 0;
  warmReleases = 0;

  constructor(options: { readonly live?: boolean; readonly id?: string } = {}) {
    this.id = options.id ?? "fake-stt";
    this.live = options.live === true;
  }

  check(): Promise<{ ready: true } | { ready: false; reason: "not_installed" }> {
    return Promise.resolve(this.ready ? { ready: true } : { ready: false, reason: "not_installed" });
  }

  warm(): { readonly ready: Promise<void>; release(): void } {
    this.warmCalls += 1;
    return {
      ready: Promise.resolve(),
      release: () => {
        this.warmReleases += 1;
      },
    };
  }

  async *stream(audio: AsyncIterable<Uint8Array>, { signal }: { readonly language: string | null; readonly signal: AbortSignal }): AsyncIterable<{ readonly text: string; readonly final: boolean }> {
    const script = this.scripts.shift() ?? { text: "transcript" };
    this.calls += 1;
    this.signals.push(signal);
    let bytes = 0;
    for await (const chunk of audio) bytes += chunk.byteLength;
    this.heardBytes.push(bytes);
    script.onStart?.();
    if (script.hold !== undefined) await Promise.race([script.hold, abortPromise(signal)]);
    if (signal.aborted) throw new Error("aborted");
    if (script.fail !== undefined) throw new Error(script.fail);
    for (const partial of script.partials ?? []) yield { text: partial, final: false };
    yield { text: script.text ?? "", final: true };
  }
}

class FakeTts implements TtsEngine {
  readonly id = "fake-tts";
  readonly backend = "builtin" as const;
  readonly remote = false;
  readonly spoken: string[] = [];
  ready = true;
  fail = false;
  hold: Promise<void> | undefined;
  holdFor: ((sentence: string) => Promise<void> | undefined) | undefined;
  chunksPerSentence = 1;
  bytesPerChunk = 4;
  rate = 24_000;
  onSpeak: ((sentence: string) => void) | undefined;

  check(): Promise<{ ready: true } | { ready: false; reason: "not_installed" }> {
    return Promise.resolve(this.ready ? { ready: true } : { ready: false, reason: "not_installed" });
  }

  async *stream(text: AsyncIterable<string>, { signal }: { readonly signal: AbortSignal }): AsyncIterable<{ readonly audio: Uint8Array; readonly rate: number }> {
    for await (const sentence of text) {
      this.spoken.push(sentence);
      this.onSpeak?.(sentence);
      const hold = this.holdFor?.(sentence) ?? this.hold;
      if (hold !== undefined) await Promise.race([hold, abortPromise(signal)]);
      if (signal.aborted) throw new Error("aborted");
      if (this.fail) throw new Error("tts broke");
      for (let index = 0; index < this.chunksPerSentence; index += 1) {
        yield { audio: new Uint8Array(this.bytesPerChunk).fill(index + 1), rate: this.rate };
      }
    }
  }
}

class FakeModel {
  readonly requests: ModelRequest[] = [];
  fast: (request: ModelRequest) => AsyncIterable<ModelEvent> = () => events([{ type: "text", text: "Alright." }, done("end")]);
  chat: (request: ModelRequest) => AsyncIterable<ModelEvent> = () => events([{ type: "text", text: "Bot reply." }, done("end")]);

  provider(): Provider {
    return {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        this.requests.push(request);
        return request.model === "fast-model" ? this.fast(request) : this.chat(request);
      },
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
  }

  fastRequests(): ModelRequest[] {
    return this.requests.filter((request) => request.model === "fast-model");
  }

  chatRequests(): ModelRequest[] {
    return this.requests.filter((request) => request.model !== "fast-model");
  }
}

class FakePeer implements VoiceCallPeer {
  open = true;
  buffered = 0;
  readonly controls: VoiceCallServerFrame[] = [];
  readonly audio: { readonly turn: number; readonly seq: number; readonly bytes: Uint8Array }[] = [];
  readonly audioRaw: Uint8Array[] = [];
  closedWith: { readonly code: number; readonly reason: string } | null = null;
  blockAfterAudioFrames: number | null = null;
  blockBytes = 0;
  readonly waiters: { readonly done: () => void }[] = [];

  isOpen(): boolean {
    return this.open;
  }

  sendControl(text: string): void {
    this.controls.push(JSON.parse(text) as VoiceCallServerFrame);
  }

  sendAudio(data: Uint8Array): void {
    const decoded = decodeVoiceCallAudioFrame(data);
    if (!decoded.ok) throw new Error("bad audio frame");
    this.audioRaw.push(data);
    this.audio.push({ turn: decoded.value.turn, seq: decoded.value.seq, bytes: decoded.value.audio });
    if (this.blockAfterAudioFrames !== null && this.audio.length === this.blockAfterAudioFrames) {
      this.buffered = this.blockBytes;
    }
  }

  bufferedBytes(): number {
    return this.buffered;
  }

  waitForWritable(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        signal.removeEventListener("abort", finish);
        resolve();
      };
      if (signal.aborted) {
        finish();
        return;
      }
      signal.addEventListener("abort", finish, { once: true });
      this.waiters.push({
        done: () => {
          finish();
        },
      });
    });
  }

  releaseBuffer(bytes = 0): void {
    this.buffered = bytes;
    for (const waiter of this.waiters.splice(0)) waiter.done();
  }

  close(code: number, reason: string): void {
    this.open = false;
    this.closedWith = { code, reason };
    this.releaseBuffer(0);
  }

  frames(type: VoiceCallServerFrame["type"]): VoiceCallServerFrame[] {
    return this.controls.filter((frame) => frame.type === type);
  }

  replyText(): string {
    return this.controls
      .filter((frame): frame is Extract<VoiceCallServerFrame, { type: "reply" }> => frame.type === "reply")
      .map((frame) => frame.text)
      .join("");
  }

  replyTextAfterReset(): string {
    let lastReset = -1;
    this.controls.forEach((frame, index) => {
      if (frame.type === "reply.reset") lastReset = index;
    });
    return this.controls
      .slice(lastReset + 1)
      .filter((frame): frame is Extract<VoiceCallServerFrame, { type: "reply" }> => frame.type === "reply")
      .map((frame) => frame.text)
      .join("");
  }
}

interface World {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly clock: { at: number };
  readonly stt: FakeStt;
  readonly tts: FakeTts;
  readonly model: FakeModel;
  readonly calls: VoiceCalls;
  readonly host: LoopHost;
  readonly conversationId: string;
  close(): Promise<void>;
}

function memorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: (id, value) => {
      map.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(map.get(id) ?? null),
    delete: (id) => {
      map.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...map.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function abortPromise(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => { resolve(); }, { once: true });
  });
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

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function textEvents(text: string): AsyncIterable<ModelEvent> {
  return events([{ type: "text", text }, done("end")]);
}

function toolEvents(name = "handover"): AsyncIterable<ModelEvent> {
  return events([{ type: "tool_call", call: { id: "call-1", name, arguments: "{}" } }, done("tool_use")]);
}

function gate(): { readonly promise: Promise<void>; readonly release: () => void } {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function heldAfterText(prefix: string, gatePromise: Promise<void>, suffix: string, signal: AbortSignal | undefined): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "text", text: prefix };
      if (signal !== undefined) {
        await Promise.race([
          gatePromise,
          new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => { resolve(); }, { once: true });
          }),
        ]);
        if (signal.aborted) throw new Cancelled();
      } else await gatePromise;
      yield { type: "text", text: suffix };
      yield done("end");
    },
  };
}

function heldText(gatePromise: Promise<void>, text: string, signal: AbortSignal | undefined): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      if (signal !== undefined) {
        await Promise.race([
          gatePromise,
          new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => { resolve(); }, { once: true });
          }),
        ]);
        if (signal.aborted) throw new Cancelled();
      } else await gatePromise;
      yield { type: "text", text };
      yield done("end");
    },
  };
}

function boot(options: {
  readonly fastModel?: boolean;
  readonly interruptWaitMs?: number;
  readonly sendHighWaterBytes?: number;
  readonly maxTurnAudioBytes?: number;
  readonly liveStt?: boolean;
  readonly extraStt?: readonly SttEngine[];
  readonly team?: boolean;
} = {}): World {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, 'test-box', 'client', 'test-key-1', ?)").run(DEVICE, NOW);
  db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, 'test-box-two', 'client', 'test-key-2', ?)").run(OTHER_DEVICE, NOW);
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "chat-model" }] }, NOW);
  let conversationId: string;
  if (options.team === true) {
    createBot(db, { id: "bot-2", name: "Scout", chain: [{ account: "acct-1", model: "chat-model" }] }, NOW);
    conversationId = createTeam(
      db,
      { id: "team-1", title: "Team", coordinator: "bot-1", members: ["bot-1", "bot-2"] },
      NOW,
    ).id;
  } else {
    const botList = listBots(db);
    const conversation = botList.conversations.find((item) => item.kind === "main" && item.bot === "bot-1");
    if (conversation === undefined) throw new Error("no main conversation");
    conversationId = conversation.id;
  }
  if (options.fastModel !== false) {
    applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "fast-model" } });
  }
  const hub = new Hub(db);
  const clock = { at: Date.parse(NOW) };
  const stt = new FakeStt(options.liveStt === true ? { live: true, id: "fake-live-stt" } : {});
  const tts = new FakeTts();
  const model = new FakeModel();
  const secrets = memorySecrets();
  const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
  const host: LoopHost = {
    db,
    hub,
    secrets,
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(clock.at),
    wait: () => Promise.resolve(),
    loadProvider: () => Promise.resolve({ provider: model.provider(), account }),
  };
  const calls = createVoiceCalls({
    host: () => host,
    stt: [stt, ...(options.extraStt ?? [])],
    tts: [tts],
    chosen: () => new Set<string>(),
    now: () => new Date(clock.at),
    ...(options.interruptWaitMs === undefined ? {} : { interruptWaitMs: options.interruptWaitMs }),
    ...(options.sendHighWaterBytes === undefined ? {} : { sendHighWaterBytes: options.sendHighWaterBytes }),
    ...(options.maxTurnAudioBytes === undefined ? {} : { maxTurnAudioBytes: options.maxTurnAudioBytes }),
  });
  const world: World = {
    db,
    hub,
    clock,
    stt,
    tts,
    model,
    calls,
    host,
    conversationId,
    async close() {
      await calls.shutdown();
    },
  };
  worlds.push(world);
  return world;
}

async function until(ready: () => boolean, label = "condition", timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(label);
}

async function pause(ms = 10): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function attach(
  world: World,
  deviceId = DEVICE,
  language: string | null = null,
): Promise<{ readonly opened: ReturnType<VoiceCalls["open"]>; readonly callId: string; readonly peer: FakePeer }> {
  const opened = world.calls.open(deviceId, { conversation: world.conversationId, language });
  const grant = world.calls.redeemTicket(opened.ticket);
  if (grant === null) throw new Error("ticket did not redeem");
  const peer = new FakePeer();
  expect(world.calls.bind(grant, peer)).toBe(true);
  await until(() => peer.controls.some((frame) => frame.type === "ready"), "ready was not sent");
  await until(() => peer.controls.some((frame) => frame.type === "state" && frame.turn === 0), "initial state was not sent");
  return { opened, callId: grant.call, peer };
}

function sendControl(world: World, callId: string, peer: FakePeer, frame: Record<string, unknown>): void {
  world.calls.receive(callId, peer, false, new TextEncoder().encode(JSON.stringify(frame)));
}

function sendMic(world: World, callId: string, peer: FakePeer, turn: number, seq: number, bytes = new Uint8Array(8)): void {
  world.calls.receive(
    callId,
    peer,
    true,
    encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn, seq, audio: bytes }),
  );
}

const RATE = 16_000;

function tone(seconds: number): Uint8Array {
  const samples = Math.round(seconds * RATE);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i += 1) view.setInt16(i * 2, Math.round(Math.sin(i / 10) * 0.2 * 32767), true);
  return bytes;
}

function silence(seconds: number): Uint8Array {
  return new Uint8Array(Math.round(seconds * RATE) * 2);
}

function joinAudio(...parts: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

function sendAudioChunks(
  world: World,
  callId: string,
  peer: FakePeer,
  turn: number,
  audio: Uint8Array,
  startSeq = 0,
): number {
  let seq = startSeq;
  for (let at = 0; at < audio.byteLength; at += VOICE_CALL_AUDIO_MAX_BYTES) {
    const piece = audio.subarray(at, Math.min(at + VOICE_CALL_AUDIO_MAX_BYTES, audio.byteLength));
    world.calls.receive(
      callId,
      peer,
      true,
      encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn, seq, audio: piece }),
    );
    seq += 1;
  }
  return seq;
}

function startTurn(world: World, callId: string, peer: FakePeer, turn: number, audio = true): void {
  sendControl(world, callId, peer, { type: "turn.start", turn });
  if (audio) sendMic(world, callId, peer, turn, 0);
}

function endTurn(world: World, callId: string, peer: FakePeer, turn: number): void {
  sendControl(world, callId, peer, { type: "turn.end", turn });
}

type RecapPayload = {
  readonly callId: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationSeconds: number;
  readonly durationMs: number;
  readonly transcript: readonly { readonly role: "user" | "assistant"; readonly text: string; readonly at?: number }[];
};

function isRecap(message: unknown): boolean {
  return typeof message === "object" && message !== null && (message as { readonly voiceCall?: unknown }).voiceCall !== undefined;
}

function messages(world: World): string[] {
  return listStoredMessages(world.db, world.conversationId)
    .map((row) => row.message)
    .filter((message) => message.kind === "user" || message.kind === "assistant")
    .filter((message) => !isRecap(message))
    .map((message) => `${message.kind}:${message.text}`);
}

function recapRows(world: World, conversationId = world.conversationId): Extract<Message, { kind: "assistant" }>[] {
  return listStoredMessages(world.db, conversationId)
    .map((row) => row.message)
    .filter((message): message is Extract<Message, { kind: "assistant" }> => message.kind === "assistant" && isRecap(message));
}

function recaps(world: World, conversationId = world.conversationId): RecapPayload[] {
  const out: RecapPayload[] = [];
  for (const message of recapRows(world, conversationId)) {
    const recap = (message as { readonly voiceCall?: RecapPayload }).voiceCall;
    if (recap !== undefined) out.push(recap);
  }
  return out;
}

function audioFrameTurns(peer: FakePeer): { readonly turn: number; readonly seq: number }[] {
  return peer.audio.map((item) => ({ turn: item.turn, seq: item.seq }));
}

function insertChoiceCard(world: World, id = "choice-card-1"): void {
  insertMessage(world.db, {
    id,
    conversationId: world.conversationId,
    kind: "assistant",
    authorBotId: "bot-1",
    turnId: null,
    text: "Pick one",
    data: {
      post: "reply",
      attachments: [],
      model: null,
      choice: {
        question: "Pick one?",
        options: [
          { key: "A", label: "Yes please" },
          { key: "B", label: "No thanks" },
        ],
      },
    },
    createdAt: NOW,
    unread: false,
  });
  appendEvent(world.db, { type: "message", ref: id, createdAt: NOW });
  world.hub.flush();
}

describe("voice call session", () => {
  it("moves through listening, thinking, speaking, and done with reply pieces equal to stored text and turn.done after speech.end", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "Hello there." });
    world.model.fast = () => events([{ type: "text", text: "Hi. " }, { type: "text", text: "Welcome." }, done("end")]);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done"), "turn.done was not sent");
    expect(messages(world)).toEqual(["user:Hello there.", "assistant:Hi. Welcome."]);
    expect(peer.replyText()).toBe("Hi. Welcome.");
    const types = peer.controls.map((frame) => frame.type);
    expect(peer.controls.filter((frame) => frame.type === "state").map((frame) => frame.phase)).toEqual([
      "listening",
      "listening",
      "thinking",
      "speaking",
    ]);
    expect(peer.controls.find((frame) => frame.type === "speech.start")).toMatchObject({ turn: 1, rate: 24_000 });
    expect(types.lastIndexOf("speech.end")).toBeLessThan(types.indexOf("turn.done"));
    expect(peer.frames("turn.done")[0]).toMatchObject({ turn: 1, waitingFor: null });
    expect(peer.audio.every((item) => item.turn === 1)).toBe(true);
    expect(audioFrameTurns(peer).map((item) => item.seq)).toEqual([0, 1]);
    expect(peer.frames("transcript").at(-1)).toMatchObject({ turn: 1, text: "Hello there.", final: true });
  });

  it("treats an empty transcript with no carried words as a done turn with nothing stored", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "   " });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done"), "turn.done was not sent");
    expect(messages(world)).toEqual([]);
    expect(world.model.requests).toEqual([]);
    expect(peer.frames("reply")).toEqual([]);
    expect(peer.frames("speech.start")).toEqual([]);
    expect(peer.frames("transcript")).toEqual([]);
    expect(peer.frames("turn.done")).toEqual([{ type: "turn.done", turn: 1, waitingFor: null }]);
  });

  it("announces handover aloud before working, has two speech segments, and speaks and stores the bot result", async () => {
    const world = boot();
    const chatGate = gate();
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => toolEvents();
    world.model.chat = (request) => heldText(chatGate.promise, "Here is the note.", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "state" && frame.phase === "working"), "working state was not sent");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT]);
    expect(peer.frames("speech.start")).toHaveLength(1);
    expect(peer.frames("speech.end")).toHaveLength(1);
    chatGate.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done"), "turn.done was not sent");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Here is the note."]);
    expect(peer.frames("speech.start")).toHaveLength(2);
    expect(peer.frames("speech.end")).toHaveLength(2);
    expect(peer.replyText()).toBe("Here is the note.");
    expect(messages(world)).toEqual(["user:Check my notes.", "assistant:Here is the note."]);
    const states = peer.controls.filter((frame) => frame.type === "state").map((frame) => frame.phase);
    expect(states).toEqual(["listening", "listening", "thinking", "speaking", "working", "speaking"]);
    const types = peer.controls.map((frame) => frame.type);
    expect(types.lastIndexOf("speech.end")).toBeLessThan(types.indexOf("turn.done"));
    expect(peer.frames("turn.done")[0]).toMatchObject({ turn: 1, waitingFor: null });
  });
});

describe("voice call commit, merge, and cancel", () => {
  it("merges two turns when the next turn starts before the older transcript is ready", async () => {
    const world = boot();
    const first = gate();
    world.stt.scripts.push({ text: "first words", hold: first.promise }, { text: "second words" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1 && frame.mergedInto === 2), "turn 1 merged turn.done missing");
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not finish");
    expect(messages(world)).toEqual([]);
    first.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:first words second words", "assistant:Alright."]);
    expect(peer.frames("transcript")).toEqual(
      expect.arrayContaining([
        { type: "transcript", turn: 1, text: "first words", final: true },
        { type: "transcript", turn: 2, text: "second words", final: true },
      ]),
    );
    expect(peer.replyText()).toBe("Alright.");
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 2)).toBe(true);
    expect(world.model.fastRequests()).toHaveLength(1);
    expect(world.model.fastRequests()[0]?.messages).toEqual([{ role: "user", text: "first words second words" }]);
  });

  it("merges three turns into one stored message with chained mergedInto values", async () => {
    const world = boot();
    const first = gate();
    const second = gate();
    world.stt.scripts.push({ text: "one", hold: first.promise }, { text: "two", hold: second.promise }, { text: "three" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not start");
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1 && frame.mergedInto === 2), "turn 1 merge missing");
    startTurn(world, callId, peer, 3);
    endTurn(world, callId, peer, 3);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2 && frame.mergedInto === 3), "turn 2 merge missing");
    await until(() => world.stt.heardBytes.length === 3, "turn 3 STT did not finish");
    expect(messages(world)).toEqual([]);
    second.release();
    await pause();
    expect(messages(world)).toEqual([]);
    first.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 3), "turn 3 done missing");
    expect(messages(world)).toEqual(["user:one two three", "assistant:Alright."]);
    expect(peer.frames("turn.done")).toEqual(
      expect.arrayContaining([
        { type: "turn.done", turn: 1, waitingFor: null, mergedInto: 2 },
        { type: "turn.done", turn: 2, waitingFor: null, mergedInto: 3 },
        { type: "turn.done", turn: 3, waitingFor: null },
      ]),
    );
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 3)).toBe(true);
  });

  it("carries words heard before the next turn starts even without an older turn.end", async () => {
    const world = boot();
    const first = gate();
    world.stt.scripts.push({ text: "heard before", hold: first.promise }, { text: "heard after" });
    const { callId, peer } = await attach(world);
    sendControl(world, callId, peer, { type: "turn.start", turn: 1 });
    sendMic(world, callId, peer, 1, 0);
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "both STT calls did not start");
    expect(world.stt.heardBytes[0]).toBe(8);
    first.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:heard before heard after", "assistant:Alright."]);
  });

  it("stores carried words alone under the next turn number when the next turn is cancelled", async () => {
    const world = boot();
    const first = gate();
    const second = gate();
    world.stt.scripts.push({ text: "carried", hold: first.promise }, { text: "dropped", hold: second.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not start");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 2 });
    second.release();
    await pause();
    expect(messages(world)).toEqual([]);
    first.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:carried", "assistant:Alright."]);
    expect(world.model.fastRequests()[0]?.messages).toEqual([{ role: "user", text: "carried" }]);
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 2)).toBe(true);
    expect(peer.frames("turn.done")).not.toContainEqual(expect.objectContaining({ turn: 2, mergedInto: expect.anything() as unknown }));
  });

  it("stores carried words alone under the next turn number when the next turn is empty", async () => {
    const world = boot();
    const first = gate();
    world.stt.scripts.push({ text: "carried", hold: first.promise }, { text: "" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not finish");
    first.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:carried", "assistant:Alright."]);
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 2)).toBe(true);
  });

  it("drops only the cancelled turn's own words and keeps carried words from earlier turns", async () => {
    const world = boot();
    const first = gate();
    const second = gate();
    world.stt.scripts.push({ text: "keep", hold: first.promise }, { text: "drop", hold: second.promise }, { text: "tail" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not start");
    startTurn(world, callId, peer, 3);
    endTurn(world, callId, peer, 3);
    await until(() => world.stt.heardBytes.length === 3, "turn 3 STT did not finish");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 2 });
    first.release();
    second.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 3), "turn 3 done missing");
    expect(messages(world)).toEqual(["user:keep tail", "assistant:Alright."]);
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 3)).toBe(true);
  });

  it("cancels a turn after turn.end before commit and stores nothing", async () => {
    const world = boot();
    const held = gate();
    world.stt.scripts.push({ text: "should not store", hold: held.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "STT did not start");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    held.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(messages(world)).toEqual([]);
    expect(world.model.requests).toEqual([]);
    expect(peer.frames("reply")).toEqual([]);
    expect(peer.frames("speech.start")).toEqual([]);
  });

  it("ignores turn.cancel after the turn is committed", async () => {
    const world = boot();
    const modelGate = gate();
    world.stt.scripts.push({ text: "hello" });
    world.model.fast = (request) => heldText(modelGate.promise, "answer", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => messages(world).includes("user:hello") && world.model.fastRequests().length === 1, "turn did not commit");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    modelGate.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(messages(world)).toEqual(["user:hello", "assistant:answer"]);
  });
});

describe("voice call mute and merged cancel rules", () => {
  it("cancels a merged turn and keeps only the later turn's words without a second turn.done", async () => {
    const world = boot();
    const first = gate();
    const second = gate();
    world.stt.scripts.push({ text: "older", hold: first.promise }, { text: "newer", hold: second.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not start");
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1 && frame.mergedInto === 2), "merge done missing");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    first.release();
    second.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:newer", "assistant:Alright."]);
    expect(peer.frames("turn.done").filter((frame) => frame.type === "turn.done" && frame.turn === 1)).toEqual([
      { type: "turn.done", turn: 1, waitingFor: null, mergedInto: 2 },
    ]);
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 2)).toBe(true);
  });

  it("cancels every uncommitted turn from the lowest up for mute and stores nothing with one turn.done", async () => {
    const world = boot();
    const first = gate();
    const second = gate();
    world.stt.scripts.push({ text: "one", hold: first.promise }, { text: "two", hold: second.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not start");
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1 && frame.mergedInto === 2), "merge done missing");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 2 });
    first.release();
    second.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    await pause(20);
    expect(messages(world)).toEqual([]);
    expect(world.model.requests).toEqual([]);
    expect(peer.frames("reply")).toEqual([]);
    expect(peer.frames("speech.start")).toEqual([]);
    expect(peer.frames("turn.done")).toEqual([
      { type: "turn.done", turn: 1, waitingFor: null, mergedInto: 2 },
      { type: "turn.done", turn: 2, waitingFor: null },
    ]);
  });

  it("does not commit an already-resolved head between two ordered mute cancels", async () => {
    const world = boot();
    const first = gate();
    world.stt.scripts.push({ text: "older", hold: first.promise }, { text: "newer" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not finish");
    await pause(20);
    expect(messages(world)).toEqual([]);
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 2 });
    first.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    await pause(30);
    expect(messages(world)).toEqual([]);
    expect(world.model.requests).toEqual([]);
    expect(peer.frames("turn.done")).toEqual([
      { type: "turn.done", turn: 1, waitingFor: null, mergedInto: 2 },
      { type: "turn.done", turn: 2, waitingFor: null },
    ]);
  });

  it("cancels all turns over three merged turns for mute with one turn.done for the open turn", async () => {
    const world = boot();
    const first = gate();
    const second = gate();
    const third = gate();
    world.stt.scripts.push({ text: "a", hold: first.promise }, { text: "b", hold: second.promise }, { text: "c", hold: third.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "turn 1 STT did not start");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => world.stt.heardBytes.length === 2, "turn 2 STT did not start");
    startTurn(world, callId, peer, 3);
    endTurn(world, callId, peer, 3);
    await until(() => world.stt.heardBytes.length === 3, "turn 3 STT did not start");
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2 && frame.mergedInto === 3), "turn 2 merge done missing");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 2 });
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 3 });
    first.release();
    second.release();
    third.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 3), "turn 3 done missing");
    await pause(20);
    expect(messages(world)).toEqual([]);
    expect(world.model.requests).toEqual([]);
    expect(peer.frames("turn.done")).toEqual([
      { type: "turn.done", turn: 1, waitingFor: null, mergedInto: 2 },
      { type: "turn.done", turn: 2, waitingFor: null, mergedInto: 3 },
      { type: "turn.done", turn: 3, waitingFor: null },
    ]);
  });

  it("has exactly one outcome when turn.cancel races the commit", async () => {
    const world = boot();
    const first = gate();
    world.stt.scripts.push({ text: "race lost", hold: first.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "STT did not start");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    first.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    await pause(20);
    expect(messages(world)).toEqual([]);
    expect(world.model.requests).toEqual([]);

    const second = boot();
    const committed = gate();
    second.stt.scripts.push({ text: "race won" });
    second.model.fast = (request) => heldText(committed.promise, "answer", request.signal);
    const opened = await attach(second);
    startTurn(second, opened.callId, opened.peer, 1);
    endTurn(second, opened.callId, opened.peer, 1);
    await until(() => messages(second).includes("user:race won") && second.model.fastRequests().length === 1, "turn did not commit");
    sendControl(second, opened.callId, opened.peer, { type: "turn.cancel", turn: 1 });
    committed.release();
    await until(() => opened.peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(second)).toEqual(["user:race won", "assistant:answer"]);
  });

  it("does not stop a committed reply that is speaking when the client mutes an uncommitted turn", async () => {
    const world = boot({ sendHighWaterBytes: 8 });
    world.stt.scripts.push({ text: "speak please" });
    world.model.fast = () => events([{ type: "text", text: "Still speaking." }, done("end")]);
    world.tts.chunksPerSentence = 2;
    const { callId, peer } = await attach(world);
    peer.blockAfterAudioFrames = 1;
    peer.blockBytes = 16;
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "state" && frame.phase === "speaking") && peer.audio.length === 1, "speaking state missing");
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    peer.releaseBuffer(0);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(peer.audio).toHaveLength(2);
    expect(peer.replyText()).toBe("Still speaking.");
    expect(messages(world)).toEqual(["user:speak please", "assistant:Still speaking."]);
  });
});

describe("voice call interrupt and barge-in", () => {
  it("waits up to the interrupt window before committing when no next turn starts", async () => {
    const world = boot({ interruptWaitMs: 40 });
    const sttGate = gate();
    world.stt.scripts.push({ text: "still mine", hold: sttGate.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "STT did not start");
    world.calls.interrupt(DEVICE, callId, 1);
    sttGate.release();
    await pause(10);
    expect(messages(world)).toEqual([]);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(messages(world)).toEqual(["user:still mine", "assistant:Alright."]);
    expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 1)).toBe(true);
  });

  it("merges when the next turn starts during the interrupt window", async () => {
    const world = boot({ interruptWaitMs: 40 });
    const sttGate = gate();
    world.stt.scripts.push({ text: "older", hold: sttGate.promise }, { text: "newer" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.stt.heardBytes.length === 1, "STT did not start");
    world.calls.interrupt(DEVICE, callId, 1);
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1 && frame.mergedInto === 2), "merge missing");
    sttGate.release();
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:older newer", "assistant:Alright."]);
  });

  it("commits normally after interrupt before commit even when the interrupted turn was still listening", async () => {
    const world = boot({ interruptWaitMs: 20 });
    world.stt.scripts.push({ text: "from listening" });
    const { callId, peer } = await attach(world);
    sendControl(world, callId, peer, { type: "turn.start", turn: 1 });
    sendMic(world, callId, peer, 1, 0);
    world.calls.interrupt(DEVICE, callId, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(messages(world)).toEqual(["user:from listening", "assistant:Alright."]);
  });

  it("cancels a committed reply while thinking on barge-in in both frame orders", async () => {
    for (const interruptFirst of [true, false]) {
      const world = boot();
      const oldGate = gate();
      world.stt.scripts.push({ text: "first" }, { text: "second" });
      world.model.fast = (request) => {
        if (world.model.fastRequests().length === 1) return heldText(oldGate.promise, "old reply", request.signal);
        return textEvents("new reply");
      };
      const { callId, peer } = await attach(world);
      startTurn(world, callId, peer, 1);
      endTurn(world, callId, peer, 1);
      await until(() => world.model.fastRequests().length === 1, "first reply model did not start");
      if (interruptFirst) {
        world.calls.interrupt(DEVICE, callId, 1);
        startTurn(world, callId, peer, 2);
      } else {
        startTurn(world, callId, peer, 2);
        world.calls.interrupt(DEVICE, callId, 1);
      }
      endTurn(world, callId, peer, 2);
      oldGate.release();
      await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "new turn done missing");
      expect(messages(world)).toEqual(["user:first", "user:second", "assistant:new reply"]);
      expect(peer.frames("reply").every((frame) => frame.type === "reply" && frame.turn === 2)).toBe(true);
      expect(peer.audio.every((frame) => frame.turn === 2)).toBe(true);
    }
  });

  it("cancels a committed reply while speaking on barge-in in both frame orders", async () => {
    for (const interruptFirst of [true, false]) {
      const world = boot({ sendHighWaterBytes: 8 });
      world.stt.scripts.push({ text: "first" }, { text: "second" });
      world.model.fast = () => textEvents("First sentence. Second sentence.");
      world.tts.chunksPerSentence = 2;
      const { callId, peer } = await attach(world);
      peer.blockAfterAudioFrames = 1;
      peer.blockBytes = 16;
      startTurn(world, callId, peer, 1);
      endTurn(world, callId, peer, 1);
      await until(() => peer.controls.some((frame) => frame.type === "state" && frame.phase === "speaking") && peer.audio.length === 1, "first speech did not start");
      if (interruptFirst) {
        world.calls.interrupt(DEVICE, callId, 1);
        startTurn(world, callId, peer, 2);
      } else {
        startTurn(world, callId, peer, 2);
        world.calls.interrupt(DEVICE, callId, 1);
      }
      endTurn(world, callId, peer, 2);
      const before = peer.audio.length;
      peer.releaseBuffer(0);
      await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "new turn done missing");
      expect(peer.audio.slice(before).every((frame) => frame.turn === 2)).toBe(true);
      expect(messages(world)).toContain("user:second");
    }
  });

  it("drops client audio for an older turn while its control end and transcript still apply", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "older words" }, { text: "newer words" });
    const { callId, peer } = await attach(world);
    sendControl(world, callId, peer, { type: "turn.start", turn: 1 });
    sendMic(world, callId, peer, 1, 0, new Uint8Array(8));
    startTurn(world, callId, peer, 2, false);
    sendControl(world, callId, peer, { type: "turn.end", turn: 1 });
    sendMic(world, callId, peer, 1, 1, new Uint8Array(8));
    sendMic(world, callId, peer, 2, 0, new Uint8Array(8));
    endTurn(world, callId, peer, 2);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(world.stt.heardBytes[0]).toBe(8);
    expect(messages(world)).toEqual(["user:older words newer words", "assistant:Alright."]);
    expect(peer.frames("transcript")).toEqual(
      expect.arrayContaining([{ type: "transcript", turn: 1, text: "older words", final: true }]),
    );
  });

  it("stops speech only when interrupting after handover while the bot work finishes and is stored", async () => {
    const world = boot();
    const chatGate = gate();
    world.stt.scripts.push({ text: "do the long task" });
    world.model.fast = () => toolEvents();
    world.model.chat = (request) => heldText(chatGate.promise, "Work finished.", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "state" && frame.phase === "working") && world.model.chatRequests().length === 1, "handover did not start");
    const audioBefore = peer.audio.length;
    world.calls.interrupt(DEVICE, callId, 1);
    chatGate.release();
    await until(() => {
      const row = world.db.prepare("SELECT status FROM turns WHERE id = ?").get(world.db.prepare("SELECT id FROM turns ORDER BY rowid DESC LIMIT 1").get()?.id ?? "");
      return row !== undefined && row["status"] === "done";
    }, "bot turn did not finish");
    await pause(20);
    expect(peer.audio.length).toBe(audioBefore);
    expect(messages(world)).toEqual(["user:do the long task", "assistant:Work finished."]);
    expect(world.model.chatRequests()).toHaveLength(1);
  });

  it("leaves a pending choice card pending and reports waitingFor when the spoken words match a label", async () => {
    const world = boot();
    insertChoiceCard(world);
    world.stt.scripts.push({ text: "Yes please" });
    world.model.fast = () => toolEvents();
    world.model.chat = () => textEvents("I did not touch the card.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    const card = world.db.prepare("SELECT data FROM messages WHERE id = 'choice-card-1'").get();
    const data = JSON.parse(String(card?.["data"] ?? "{}")) as { choice?: { answer?: unknown } };
    expect(data.choice?.answer).toBeUndefined();
    expect(peer.frames("turn.done")[0]).toMatchObject({ turn: 1, waitingFor: "choice" });
    expect(messages(world)).toContain("user:Yes please");
  });

  it("does not cancel a waiting terminal ask on a spoken handover", async () => {
    const world = boot();
    const { openExec, findExec } = await import("../exec/registry.js");
    openExec(world.db, { id: "exec-wait", device: DEVICE, joined: false, sshAlias: null, conversation: world.conversationId, turn: null });
    world.stt.scripts.push({ text: "continue" });
    world.model.fast = () => toolEvents();
    world.model.chat = () => textEvents("Okay.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(findExec(world.db, "exec-wait")).not.toBeNull();
  });
});

describe("voice call errors and lifecycle", () => {
  it("reports a missing engine before ready and releases the call", async () => {
    for (const missing of ["stt", "tts"] as const) {
      const world = boot();
      if (missing === "stt") world.stt.ready = false;
      else world.tts.ready = false;
      const opened = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
      const grant = world.calls.redeemTicket(opened.ticket);
      if (grant === null) throw new Error("no ticket");
      const peer = new FakePeer();
      expect(world.calls.bind(grant, peer)).toBe(true);
      await until(() => peer.controls.some((frame) => frame.type === "error") && peer.closedWith !== null, "engine error was not sent");
      expect(peer.frames("ready")).toEqual([]);
      expect(peer.controls[0]).toMatchObject({
        type: "error",
        turn: null,
        code: missing === "stt" ? "no_stt" : "no_tts",
        fatal: true,
      });
      const again = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
      expect(again.call).not.toBe(opened.call);
    }
  });

  it("keeps the call open after an STT failure and answers the next turn", async () => {
    const world = boot();
    world.stt.scripts.push({ fail: "stt boom" }, { text: "second try" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(peer.frames("error")).toEqual([
      expect.objectContaining({ type: "error", turn: 1, code: "stt_failed", fatal: false }),
    ]);
    expect(messages(world)).toEqual([]);
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:second try", "assistant:Alright."]);
  });

  it("keeps the call open after a TTS failure and still stores the reply text", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "say it" }, { text: "again" });
    world.tts.fail = true;
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(peer.frames("error")).toEqual([
      expect.objectContaining({ type: "error", turn: 1, code: "tts_failed", fatal: false }),
    ]);
    expect(messages(world)).toEqual(["user:say it", "assistant:Alright."]);
    expect(peer.audio).toEqual([]);
    world.tts.fail = false;
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(peer.audio.length).toBeGreaterThan(0);
  });

  it("keeps the call open after a fast model failure hands over and after no fast model is configured", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "first" }, { text: "second" });
    world.model.fast = () => {
      throw new Error("model boom");
    };
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    expect(peer.frames("error")).toEqual([]);
    expect(world.model.chatRequests()).toHaveLength(1);
    expect(messages(world)).toEqual(["user:first", "assistant:Bot reply."]);
    world.model.fast = () => textEvents("Recovered.");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:first", "assistant:Bot reply.", "user:second", "assistant:Recovered."]);

    const noFast = boot({ fastModel: false });
    noFast.stt.scripts.push({ text: "hello" });
    const opened = await attach(noFast);
    startTurn(noFast, opened.callId, opened.peer, 1);
    endTurn(noFast, opened.callId, opened.peer, 1);
    await until(() => opened.peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "no-fast turn done missing");
    expect(opened.peer.frames("error")).toEqual([]);
    expect(noFast.model.chatRequests()).toHaveLength(1);
    expect(messages(noFast)).toEqual(["user:hello", "assistant:Bot reply."]);
  });

  it("stores the full reply when the call is closed mid-reply and releases the call", async () => {
    const world = boot();
    const replyGate = gate();
    world.stt.scripts.push({ text: "please answer" });
    world.model.fast = (request) => heldAfterText("Full ", replyGate.promise, "reply.", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("reply").length > 0, "reply did not start");
    world.calls.closeCall(DEVICE, callId);
    const framesAtClose = peer.controls.length;
    replyGate.release();
    await until(() => messages(world).includes("assistant:Full reply."), "reply was not stored");
    await pause(10);
    expect(peer.closedWith).not.toBeNull();
    expect(peer.controls.length).toBe(framesAtClose);
    expect(messages(world)).toEqual(["user:please answer", "assistant:Full reply."]);
    const again = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
    expect(again.call).not.toBe(callId);
  });

  it("stores the full reply when the socket is lost mid-reply and releases the call", async () => {
    const world = boot();
    const replyGate = gate();
    world.stt.scripts.push({ text: "please answer" });
    world.model.fast = (request) => heldAfterText("Lost ", replyGate.promise, "reply.", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("reply").length > 0, "reply did not start");
    peer.open = false;
    world.calls.lost(callId, peer);
    replyGate.release();
    await until(() => messages(world).includes("assistant:Lost reply."), "reply was not stored");
    await pause(10);
    expect(peer.closedWith).not.toBeNull();
    expect(messages(world)).toEqual(["user:please answer", "assistant:Lost reply."]);
    const again = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
    expect(again.call).not.toBe(callId);
  });

  it("drops uncommitted words on close and on a lost socket", async () => {
    for (const mode of ["close", "lost"] as const) {
      const world = boot();
      const sttGate = gate();
      world.stt.scripts.push({ text: "uncommitted", hold: sttGate.promise });
      const { callId, peer } = await attach(world);
      sendControl(world, callId, peer, { type: "turn.start", turn: 1 });
      sendMic(world, callId, peer, 1, 0);
      sendControl(world, callId, peer, { type: "turn.end", turn: 1 });
      await until(() => world.stt.heardBytes.length === 1, "STT did not start");
      if (mode === "close") world.calls.closeCall(DEVICE, callId);
      else {
        peer.open = false;
        world.calls.lost(callId, peer);
      }
      sttGate.release();
      await pause(20);
      expect(messages(world)).toEqual([]);
      expect(world.model.requests).toEqual([]);
      const again = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
      expect(again.call).not.toBe(callId);
    }
  });

  it("releases an unused call when its ticket expires and lets the device open again", () => {
    const world = boot();
    const opened = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
    world.clock.at += 61_000;
    expect(world.calls.redeemTicket(opened.ticket)).toBeNull();
    const again = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
    expect(again.call).not.toBe(opened.call);
  });

  it("enforces one call per device, ownership, idempotency, and revocation", async () => {
    const world = boot();
    const { callId, peer } = await attach(world);
    expect(() => {
      world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
    }).toThrow(/already has an open call/);
    expect(() => {
      world.calls.interrupt(OTHER_DEVICE, callId, 1);
    }).toThrow(/only the device/);
    expect(() => {
      world.calls.closeCall(OTHER_DEVICE, callId);
    }).toThrow(/only the device/);
    world.calls.interrupt(DEVICE, callId, 99);
    expect(peer.closedWith).toBeNull();
    world.calls.closeCall(DEVICE, callId);
    world.calls.closeCall(DEVICE, callId);
    world.calls.interrupt(DEVICE, callId, 1);
    expect(peer.closedWith).not.toBeNull();
    const second = await attach(world);
    world.db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(NOW, DEVICE);
    world.calls.endDevice(DEVICE);
    expect(second.peer.closedWith).not.toBeNull();
    expect(() => {
      world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
    }).toThrow(/cannot open/);
  });

  it("refuses malformed and oversized frames fatally and releases the call", async () => {
    const cases: (readonly [string, (world: World, callId: string, peer: FakePeer) => void])[] = [
      ["short binary", (world, callId, peer) => {
        world.calls.receive(callId, peer, true, new Uint8Array(4));
      }],
      [
        "odd PCM",
        (world, callId, peer) => {
          const valid = encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn: 1, seq: 0, audio: new Uint8Array(2) });
          world.calls.receive(callId, peer, true, valid.subarray(0, 10));
        },
      ],
      [
        "speech frame from client",
        (world, callId, peer) => {
          world.calls.receive(callId, peer, true, encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_SPEECH, turn: 1, seq: 0, audio: new Uint8Array(2) }));
        },
      ],
      ["non JSON control", (world, callId, peer) => {
        world.calls.receive(callId, peer, false, new TextEncoder().encode("not json"));
      }],
      [
        "bad control frame",
        (world, callId, peer) => {
          world.calls.receive(callId, peer, false, new TextEncoder().encode(JSON.stringify({ type: "turn.start", turn: -1 })));
        },
      ],
      ["oversized control", (world, callId, peer) => {
        world.calls.receive(callId, peer, false, new Uint8Array(5_000).fill(97));
      }],
      [
        "oversized audio frame",
        (world, callId, peer) => {
          const huge = new Uint8Array(9 + 131_074);
          huge[0] = VOICE_CALL_AUDIO_KIND_MICROPHONE;
          world.calls.receive(callId, peer, true, huge);
        },
      ],
    ];
    for (const [name, send] of cases) {
      const world = boot();
      const { callId, peer } = await attach(world);
      send(world, callId, peer);
      await until(() => peer.controls.some((frame) => frame.type === "error") && peer.closedWith !== null, `${name} was not fatal`);
      expect(peer.frames("error")[0], name).toMatchObject({ type: "error", turn: null, code: "failed", fatal: true });
      const again = world.calls.open(DEVICE, { conversation: world.conversationId, language: null });
      expect(again.call, name).not.toBe(callId);
    }
  });

  it("bounds audio per turn without closing the call", async () => {
    const world = boot({ maxTurnAudioBytes: 8 });
    world.stt.scripts.push({ text: "after overflow" });
    const { callId, peer } = await attach(world);
    sendControl(world, callId, peer, { type: "turn.start", turn: 1 });
    sendMic(world, callId, peer, 1, 0, new Uint8Array(8));
    sendMic(world, callId, peer, 1, 1, new Uint8Array(8));
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "overflow turn done missing");
    expect(peer.frames("error")).toEqual([
      expect.objectContaining({ type: "error", turn: 1, code: "failed", fatal: false }),
    ]);
    expect(messages(world)).toEqual([]);
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 2), "next turn done missing");
    expect(messages(world)).toEqual(["user:after overflow", "assistant:Alright."]);
  });
});

describe("voice call backpressure and independent replies", () => {
  it("keeps control frames in order when the buffer drains before a waiting frame is sent", async () => {
    const world = boot({ sendHighWaterBytes: 8 });
    world.stt.scripts.push({ text: "hello" });
    world.model.fast = () => textEvents("Hi.");
    const { callId, peer } = await attach(world);
    const before = peer.controls.length;
    peer.buffered = 16;
    startTurn(world, callId, peer, 1);
    await until(() => peer.waiters.length > 0, "no frame waited for the buffer");
    peer.buffered = 0;
    endTurn(world, callId, peer, 1);
    await pause();
    peer.releaseBuffer();
    await until(() => peer.frames("turn.done").length === 1, "turn did not finish");
    const phases = peer.controls
      .slice(before)
      .filter((frame): frame is Extract<VoiceCallServerFrame, { type: "state" }> => frame.type === "state")
      .map((frame) => frame.phase);
    expect(phases).toEqual(["listening", "thinking", "speaking"]);
  });

  it("pauses generation when the speech buffer is full without dropping frames", async () => {
    const world = boot({ sendHighWaterBytes: 8 });
    world.stt.scripts.push({ text: "say two sentences" });
    world.model.fast = () => textEvents("First. Second.");
    world.tts.chunksPerSentence = 2;
    const { callId, peer } = await attach(world);
    peer.blockAfterAudioFrames = 1;
    peer.blockBytes = 16;
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.audio.length === 1, "first audio frame missing");
    await pause(30);
    expect(world.tts.spoken).toEqual(["First."]);
    expect(peer.audio).toHaveLength(1);
    peer.releaseBuffer(0);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.tts.spoken).toEqual(["First.", "Second."]);
    expect(audioFrameTurns(peer).map((item) => item.seq)).toEqual([0, 1, 2, 3]);
    expect(peer.replyText()).toBe("First. Second.");
    expect(messages(world)).toEqual(["user:say two sentences", "assistant:First. Second."]);
  });

  it("answers a spoken turn while a long generation runs in the same conversation", async () => {
    const world = boot();
    const chatGate = gate();
    world.model.chat = (request) => heldText(chatGate.promise, "Long answer.", request.signal);
    world.stt.scripts.push({ text: "quick question" });
    world.model.fast = () => textEvents("Quick answer.");
    sendConversation(world.host, { conversation: world.conversationId, id: "chat-long", text: "long request" });
    await until(() => world.model.chatRequests().length === 1, "long chat generation did not start");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "spoken reply was blocked");
    expect(peer.audio.length).toBeGreaterThan(0);
    expect(messages(world)).toContain("user:quick question");
    expect(messages(world)).toContain("assistant:Quick answer.");
    chatGate.release();
    await until(() => messages(world).includes("assistant:Long answer."), "long chat generation did not finish");
  });
});

describe("voice call spoken reply history", () => {
  function insertRow(
    world: World,
    kind: "user" | "assistant",
    id: string,
    text: string,
    data: Readonly<Record<string, unknown>> = {},
  ): void {
    insertMessage(world.db, {
      id,
      conversationId: world.conversationId,
      kind,
      authorBotId: kind === "assistant" ? "bot-1" : null,
      turnId: null,
      text,
      data: kind === "assistant" ? { post: "reply", attachments: [], model: null, ...data } : { attachments: [], ...data },
      createdAt: NOW,
      unread: false,
    });
  }

  it("includes earlier call turns and ordinary chat without replaced, tool, card, or secret rows", async () => {
    const world = boot();
    insertRow(world, "user", "ordinary-u", "What is the plan?");
    insertRow(world, "assistant", "ordinary-a", "Ship on Friday.");
    insertRow(world, "user", "replaced-u", "This replaced question is gone");
    world.db.prepare("UPDATE messages SET replaced_by = ? WHERE id = ?").run("ordinary-a", "replaced-u");
    insertMessage(world.db, {
      id: "tool-step",
      conversationId: world.conversationId,
      kind: "step",
      authorBotId: "bot-1",
      turnId: null,
      text: "",
      data: {
        tool: "shell",
        status: "done",
        summary: "Tool summary",
        narration: "Tool narration",
        callId: "call-1",
        arguments: "{}",
        batch: "batch-1",
        result: "Tool output text",
      },
      createdAt: NOW,
      unread: false,
    });
    insertChoiceCard(world, "history-choice");
    insertRow(world, "assistant", "secret-card", "Enter the secret value", {
      secret: { label: "API key", reason: "Needed for work", target: "env:API_KEY", expiresAt: "2099-01-01T00:00:00.000Z" },
    });
    world.stt.scripts.push({ text: "Earlier question" }, { text: "and tomorrow?" });
    world.model.fast = () => textEvents("Answer.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(world.model.fastRequests()).toHaveLength(2);
    expect(world.model.fastRequests()[1]?.messages).toEqual([
      { role: "user", text: "What is the plan?" },
      { role: "assistant", text: "Ship on Friday." },
      { role: "user", text: "Earlier question" },
      { role: "assistant", text: "Answer." },
      { role: "user", text: "and tomorrow?" },
    ]);
  });

  it("bounds recent spoken history to a small token budget", async () => {
    const world = boot();
    for (let index = 0; index < 20; index += 1) {
      insertRow(world, "user", `bulk-u-${String(index)}`, `question ${String(index)} ${"context ".repeat(40)}`);
      insertRow(world, "assistant", `bulk-a-${String(index)}`, `answer ${String(index)} ${"detail ".repeat(40)}`);
    }
    world.stt.scripts.push({ text: "and now?" });
    world.model.fast = () => textEvents("Fine.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    const messages = world.model.fastRequests()[0]?.messages ?? [];
    expect(messages.at(-1)).toEqual({ role: "user", text: "and now?" });
    expect(messages.some((message) => message.text.includes("answer 19"))).toBe(true);
    expect(messages.some((message) => message.text.includes("question 0 "))).toBe(false);
    const used = messages.slice(0, -1).reduce((sum, message) => sum + estimateTokens(message.text), 0);
    expect(used).toBeLessThanOrEqual(SPOKEN_HISTORY_MAX_TOKENS);
  });

  it("includes the compaction summary and skips messages it already covers", async () => {
    const world = boot();
    insertRow(world, "user", "folded-u", "Folded question");
    insertRow(world, "assistant", "folded-a", "Folded answer");
    const through = listStoredMessages(world.db, world.conversationId).at(-1)?.message.seq ?? 0;
    world.db
      .prepare("UPDATE conversations SET context_summary = ?, summarized_through_seq = ? WHERE id = ?")
      .run("The plan moved to June.", through, world.conversationId);
    insertRow(world, "user", "recent-u", "Recent question");
    world.stt.scripts.push({ text: "and later?" });
    world.model.fast = () => textEvents("Fine.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    const request = world.model.fastRequests()[0];
    expect(request?.system).toContain("The plan moved to June.");
    expect(request?.messages).toEqual([
      { role: "user", text: "Recent question" },
      { role: "user", text: "and later?" },
    ]);
  });
});

describe("voice call handover announcement language", () => {
  const KOREAN_ANNOUNCEMENT = "\uc774\uac74 \ubd07\uc5d0\uac8c \ub118\uae38\uac8c\uc694.";
  const KOREAN_SPEECH = "\uc548\ub155\ud558\uc138\uc694";

  async function handoverAnnouncementFor(
    world: World,
    language: string | null,
    transcript: string,
  ): Promise<string> {
    world.stt.scripts.push({ text: transcript });
    world.model.fast = () => toolEvents();
    world.model.chat = () => textEvents("Done.");
    const { callId, peer } = await attach(world, DEVICE, language);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done"), "turn done missing");
    return world.tts.spoken[0] ?? "";
  }

  it("uses Korean for a Korean call or a Korean transcript when language is null", async () => {
    const explicit = boot();
    expect(await handoverAnnouncementFor(explicit, "ko", "Check my notes.")).toBe(KOREAN_ANNOUNCEMENT);
    const detected = boot();
    expect(await handoverAnnouncementFor(detected, null, KOREAN_SPEECH)).toBe(KOREAN_ANNOUNCEMENT);
  });

  it("uses English for English calls, unsupported languages, and non-Korean transcripts", async () => {
    const cases: readonly (readonly [string | null, string])[] = [
      ["en", KOREAN_SPEECH],
      ["ja", KOREAN_SPEECH],
      ["fr", "Check my notes."],
      [null, "Check my notes."],
    ];
    for (const [language, transcript] of cases) {
      const world = boot();
      expect(await handoverAnnouncementFor(world, language, transcript)).toBe(VOICE_CALL_HANDOVER_ANNOUNCEMENT);
    }
  });
});

describe("voice call fallback and queued handover", () => {
  function fastFailsBeforeText(stop: "error" = "error"): () => AsyncIterable<ModelEvent> {
    return () => events([done(stop)]);
  }

  it("hands a spoken turn to the normal bot turn when no fast model is configured", async () => {
    const world = boot({ fastModel: false });
    world.stt.scripts.push({ text: "hello" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.model.chatRequests()).toHaveLength(1);
    expect(peer.frames("error")).toEqual([]);
    expect(messages(world)).toEqual(["user:hello", "assistant:Bot reply."]);
    expect(peer.replyText()).toBe("Bot reply.");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Bot reply."]);
    expect(peer.controls.filter((frame) => frame.type === "state").map((frame) => frame.phase)).toContain("working");
  });

  it("hands a spoken turn to the normal bot turn when the fast model fails before sending text", async () => {
    const cases: readonly ((() => AsyncIterable<ModelEvent>) | "throw" | "empty")[] = [
      fastFailsBeforeText(),
      "throw",
      "empty",
    ];
    for (const failure of cases) {
      const world = boot();
      world.stt.scripts.push({ text: "hello" });
      if (failure === "throw") {
        world.model.fast = () => {
          throw new Error("model boom");
        };
      } else if (failure === "empty") {
        world.model.fast = () => events([done("end")]);
      } else {
        world.model.fast = failure;
      }
      const { callId, peer } = await attach(world);
      startTurn(world, callId, peer, 1);
      endTurn(world, callId, peer, 1);
      await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
      expect(world.model.chatRequests()).toHaveLength(1);
      expect(peer.frames("error")).toEqual([]);
      expect(messages(world)).toEqual(["user:hello", "assistant:Bot reply."]);
      expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Bot reply."]);
    }
  });

  it("reports model_failed after the fast model has already sent text", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "hello" });
    world.model.fast = () => ({
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        yield { type: "text" as const, text: "Partial" };
        throw new Error("model broke");
      },
    });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.model.chatRequests()).toEqual([]);
    expect(peer.frames("error")).toEqual([
      expect.objectContaining({ type: "error", turn: 1, code: "model_failed", fatal: false }),
    ]);
    expect(messages(world)).toEqual(["user:hello"]);
  });

  it("keeps a queued handover from blocking a later spoken turn and finishes it after the active turn", async () => {
    const world = boot();
    const chatGate = gate();
    world.model.chat = (request) =>
      world.model.chatRequests().length === 1
        ? heldText(chatGate.promise, "Long answer.", request.signal)
        : textEvents("Queued answer.");
    world.stt.scripts.push({ text: "hand me this" }, { text: "quick question" });
    world.model.fast = (request) =>
      request.messages.at(-1)?.text === "quick question" ? textEvents("Quick answer.") : toolEvents();
    sendConversation(world.host, { conversation: world.conversationId, id: "chat-long", text: "long request" });
    await until(() => world.model.chatRequests().length === 1, "long chat generation did not start");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(
      () => peer.controls.some((frame) => frame.type === "state" && frame.turn === 1 && frame.phase === "working"),
      "handover did not start",
    );
    const queuedRow = world.db
      .prepare("SELECT t.id, t.queued, t.status FROM messages m JOIN turns t ON t.id = m.turn_id WHERE m.text = ?")
      .get("hand me this");
    expect(queuedRow?.["queued"]).toBe(1);
    expect(queuedRow?.["status"]).toBe("running");
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "spoken turn 2 was blocked");
    expect(messages(world)).toEqual(
      expect.arrayContaining(["user:quick question", "assistant:Quick answer."]),
    );
    const stillQueued = world.db.prepare("SELECT queued, status FROM turns WHERE id = ?").get(queuedRow?.["id"] ?? "");
    expect(stillQueued?.["queued"]).toBe(1);
    chatGate.release();
    await until(() => messages(world).includes("assistant:Queued answer."), "queued handover did not finish");
    expect(messages(world)).toEqual(
      expect.arrayContaining(["user:hand me this", "assistant:Queued answer."]),
    );
    const finished = world.db.prepare("SELECT queued, status FROM turns WHERE id = ?").get(queuedRow?.["id"] ?? "");
    expect(finished?.["status"]).toBe("done");
  });

  it("ends every stored spoken message with a reply, a bot turn, or a visible error", async () => {
    const scenarios: readonly {
      readonly boot: () => World;
      readonly fast?: () => AsyncIterable<ModelEvent>;
    }[] = [
      { boot: () => boot() },
      { boot: () => boot({ fastModel: false }) },
      {
        boot: () => boot(),
        fast: () => ({
          async *[Symbol.asyncIterator]() {
            await Promise.resolve();
            yield { type: "text" as const, text: "Partial" };
            throw new Error("model broke");
          },
        }),
      },
      { boot: () => boot(), fast: () => toolEvents() },
    ];
    for (const scenario of scenarios) {
      const world = scenario.boot();
      if (scenario.fast !== undefined) world.model.fast = scenario.fast;
      world.stt.scripts.push({ text: "hello" });
      const { callId, peer } = await attach(world);
      startTurn(world, callId, peer, 1);
      endTurn(world, callId, peer, 1);
      await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
      const stored = messages(world);
      const user = stored.filter((line) => line.startsWith("user:"));
      const assistant = stored.filter((line) => line.startsWith("assistant:"));
      expect(user).toHaveLength(1);
      const botTurn = world.db
        .prepare("SELECT t.status FROM messages m JOIN turns t ON t.id = m.turn_id WHERE m.kind = 'user' AND m.text = ?")
        .get("hello");
      const visibleError = peer.frames("error").length > 0;
      expect(assistant.length > 0 || botTurn !== undefined || visibleError).toBe(true);
      if (assistant.length === 0 && botTurn === undefined) {
        expect(visibleError).toBe(true);
      }
    }
  });
});

describe("voice call committed turn durability", () => {
  it("hands a committed turn to the bot when the server stops before the handover", async () => {
    const world = boot();
    const modelGate = gate();
    world.stt.scripts.push({ text: "hello" });
    world.model.fast = (request) => heldText(modelGate.promise, "Direct reply.", request.signal);
    world.model.chat = () => textEvents("Bot reply.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.model.fastRequests().length === 1 && messages(world).includes("user:hello"), "turn did not commit");
    await world.calls.shutdown();
    modelGate.release();
    await until(() => messages(world).includes("assistant:Bot reply."), "stopped server did not hand over the turn", 1000);
    expect(messages(world)).toEqual(["user:hello", "assistant:Bot reply."]);
  });

  it("hands a committed turn to the bot when the call closes and the fast model fails after text", async () => {
    const world = boot();
    const textGate = gate();
    world.stt.scripts.push({ text: "hello" });
    world.model.fast = () => ({
      async *[Symbol.asyncIterator]() {
        yield { type: "text" as const, text: "Partial " };
        await textGate.promise;
        throw new Error("model broke");
      },
    });
    world.model.chat = () => textEvents("Bot reply.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("reply").length > 0, "reply text did not start");
    world.calls.closeCall(DEVICE, callId);
    textGate.release();
    await until(() => messages(world).includes("assistant:Bot reply."), "closed turn was not handed over", 1000);
    expect(messages(world)).toEqual(["user:hello", "assistant:Bot reply."]);
  });

  it("answers a spoken transcript stored at commit after a restart when no reply was stored", async () => {
    const world = boot();
    storeTranscript(world.host, world.conversationId, "orphan words");
    expect(resumeSpokenTranscripts(world.host)).toHaveLength(1);
    await until(() => messages(world).includes("assistant:Bot reply."), "recovered transcript was not answered", 1000);
    expect(messages(world)).toEqual(["user:orphan words", "assistant:Bot reply."]);
    const attached = world.db.prepare("SELECT turn_id FROM messages WHERE text = ?").get("orphan words");
    expect(typeof attached?.["turn_id"]).toBe("string");
  });
});

describe("voice call recovery beside interrupted work", () => {
  it("resumes the turn a restart cut off and then answers the stored transcript", async () => {
    const world = boot();
    world.db
      .prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, interrupt_reason, started_at, ended_at, attempts, queued)
         VALUES ('turn-cut', ?, 'user', 'interrupted', 'restart', ?, ?, '[]', 0)`,
      )
      .run(world.conversationId, NOW, NOW);
    storeTranscript(world.host, world.conversationId, "orphan words");
    expect(resumeAfterRestart(world.host, true)).toHaveLength(1);
    const finished = (): unknown[] =>
      world.db.prepare("SELECT trigger, status FROM turns WHERE id != 'turn-cut' ORDER BY rowid").all().map((row) => ({ ...row }));
    await until(() => finished().length === 2 && finished().every((row) => (row as { status: string }).status === "done"), "recovery did not finish", 2000);
    expect(finished()).toEqual([
      { trigger: "resume", status: "done" },
      { trigger: "user", status: "done" },
    ]);
  });
});

describe("voice call answered spoken transcript", () => {
  it("keeps a directly replied message out of recovery and in later normal turn history", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "spoken question" });
    world.model.fast = () => textEvents("Direct answer.");
    world.model.chat = () => textEvents("Normal answer.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:spoken question", "assistant:Direct answer."]);
    expect(resumeSpokenTranscripts(world.host)).toEqual([]);
    await pause(10);
    expect(messages(world)).toEqual(["user:spoken question", "assistant:Direct answer."]);
    expect(world.model.chatRequests()).toEqual([]);
    sendConversation(world.host, { conversation: world.conversationId, id: "typed-1", text: "typed words" });
    await until(() => messages(world).includes("assistant:Normal answer."), "later normal turn did not answer");
    expect(messages(world)).toEqual([
      "user:spoken question",
      "assistant:Direct answer.",
      "user:typed words",
      "assistant:Normal answer.",
    ]);
    expect(world.model.chatRequests()[0]?.messages).toEqual([
      { role: "user", text: "spoken question" },
      { role: "assistant", text: "Direct answer." },
      { role: "user", text: "typed words" },
    ]);
    expect(resumeSpokenTranscripts(world.host)).toEqual([]);
  });
});

describe("voice call handover start", () => {
  it("starts the handover bot turn while the notice is still being synthesized", async () => {
    const world = boot();
    const hold = gate();
    world.tts.holdFor = (sentence) => (sentence === VOICE_CALL_HANDOVER_ANNOUNCEMENT ? hold.promise : undefined);
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => toolEvents();
    world.model.chat = () => textEvents("Here is the note.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.model.chatRequests().length === 1, "bot turn did not start while the notice was held");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT]);
    expect(peer.frames("speech.start")).toEqual([]);
    expect(peer.frames("speech.end")).toEqual([]);
    expect(peer.frames("turn.done")).toEqual([]);
    hold.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Here is the note."]);
    expect(peer.replyText()).toBe("Here is the note.");
    const states = peer.controls.filter((frame) => frame.type === "state").map((frame) => frame.phase);
    expect(states).toEqual(["listening", "listening", "thinking", "speaking", "working", "speaking"]);
    const types = peer.controls.map((frame) => frame.type);
    expect(types.filter((type) => type === "speech.start" || type === "speech.end")).toEqual([
      "speech.start",
      "speech.end",
      "speech.start",
      "speech.end",
    ]);
  });

  it("starts the handover bot turn while a slow client blocks the notice", async () => {
    const world = boot({ sendHighWaterBytes: 8 });
    const fastGate = gate();
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => ({
      async *[Symbol.asyncIterator]() {
        await fastGate.promise;
        yield { type: "tool_call" as const, call: { id: "call-1", name: "handover", arguments: "{}" } };
        yield done("tool_use");
      },
    });
    world.model.chat = () => textEvents("Here is the note.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.model.fastRequests().length === 1 && messages(world).includes("user:Check my notes."), "turn did not commit");
    peer.buffered = 16;
    fastGate.release();
    await until(() => world.model.chatRequests().length === 1, "bot turn did not start with a slow client");
    expect(peer.frames("turn.done")).toEqual([]);
    peer.releaseBuffer(0);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Here is the note."]);
    expect(peer.replyText()).toBe("Here is the note.");
  });
});

describe("voice call reply reset", () => {
  it("resets streamed text before a handover so pieces after the reset equal the stored reply", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => events([
      { type: "text", text: "Hold on." },
      { type: "tool_call", call: { id: "call-1", name: "handover", arguments: "{}" } },
      done("tool_use"),
    ]);
    world.model.chat = () => textEvents("Here is the note.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:Check my notes.", "assistant:Here is the note."]);
    expect(peer.frames("reply.reset")).toEqual([{ type: "reply.reset", turn: 1 }]);
    expect(peer.replyText()).toBe("Hold on.Here is the note.");
    expect(peer.replyTextAfterReset()).toBe("Here is the note.");
    const types = peer.controls.map((frame) => frame.type);
    expect(types.indexOf("reply.reset")).toBeLessThan(types.lastIndexOf("turn.done"));
  });

  it("resets streamed text when the spoken model takes it back", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "Say it." });
    world.model.fast = () => events([
      { type: "text", text: "Draft " },
      { type: "text_taken" },
      { type: "text", text: "Final." },
      done("end"),
    ]);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:Say it.", "assistant:Final."]);
    expect(peer.frames("reply.reset")).toEqual([{ type: "reply.reset", turn: 1 }]);
    expect(peer.replyText()).toBe("Draft Final.");
    expect(peer.replyTextAfterReset()).toBe("Final.");
  });

  it("resets streamed text that the normal bot turn stores as tool narration", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "Look it up." });
    world.model.fast = () => toolEvents();
    world.model.chat = () => {
      if (world.model.chatRequests().length === 1) {
        return events([
          { type: "text", text: "Checking notes." },
          { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
          done("tool_use"),
        ]);
      }
      return textEvents("Done.");
    };
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:Look it up.", "assistant:Done."]);
    expect(peer.frames("reply.reset")).toEqual([{ type: "reply.reset", turn: 1 }]);
    expect(peer.replyTextAfterReset()).toBe("Done.");
    expect(peer.replyText()).toBe("Checking notes.Done.");
  });

  it("resets streamed text when the stored reply differs from it in any other way", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "Use tools." });
    world.model.fast = () => toolEvents();
    world.model.chat = () => events([
      { type: "text", text: "Draft " },
      { type: "text_taken" },
      { type: "text", text: "Final." },
      done("end"),
    ]);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:Use tools.", "assistant:Final."]);
    expect(peer.frames("reply.reset")).toEqual([{ type: "reply.reset", turn: 1 }]);
    expect(peer.replyTextAfterReset()).toBe("Final.");
  });

  it("sends no reset when no reply piece was sent since the last one", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => toolEvents();
    world.model.chat = () => textEvents("Here is the note.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(peer.frames("reply.reset")).toEqual([]);
    expect(peer.replyText()).toBe("Here is the note.");

    const second = boot();
    second.stt.scripts.push({ text: "Try again." });
    second.model.fast = () => events([
      { type: "text_taken" },
      { type: "text", text: "Final." },
      done("end"),
    ]);
    const opened = await attach(second);
    startTurn(second, opened.callId, opened.peer, 1);
    endTurn(second, opened.callId, opened.peer, 1);
    await until(
      () => opened.peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1),
      "turn done missing",
    );
    expect(opened.peer.frames("reply.reset")).toEqual([]);
    expect(opened.peer.replyText()).toBe("Final.");
  });
});

describe("voice call speech on reset", () => {
  it("finishes the sentence in progress, closes the segment, and speaks the notice and result in new segments", async () => {
    const world = boot();
    const hold = gate();
    world.tts.holdFor = (sentence) => (sentence === "Hold on." ? hold.promise : undefined);
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => events([
      { type: "text", text: "Hold on. Wait for it." },
      { type: "tool_call", call: { id: "call-1", name: "handover", arguments: "{}" } },
      done("tool_use"),
    ]);
    world.model.chat = () => textEvents("Here is the note.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.tts.spoken.includes("Hold on."), "first sentence did not start");
    await until(() => peer.frames("reply.reset").length === 1, "reply reset missing");
    hold.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.tts.spoken).toEqual(["Hold on.", VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Here is the note."]);
    expect(peer.controls.filter((frame) => frame.type === "speech.start" || frame.type === "speech.end").map((frame) => frame.type)).toEqual([
      "speech.start",
      "speech.end",
      "speech.start",
      "speech.end",
      "speech.start",
      "speech.end",
    ]);
    expect(peer.replyTextAfterReset()).toBe("Here is the note.");
  });

  it("keeps the handover notice whole and segments the bot result after a narration reset", async () => {
    const world = boot();
    const hold = gate();
    world.tts.holdFor = (sentence) => (sentence === "Checking notes." ? hold.promise : undefined);
    world.stt.scripts.push({ text: "Look it up." });
    world.model.fast = () => toolEvents();
    world.model.chat = () => {
      if (world.model.chatRequests().length === 1) {
        return events([
          { type: "text", text: "Checking notes. Looking closer." },
          { type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } },
          done("tool_use"),
        ]);
      }
      return textEvents("Done.");
    };
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.tts.spoken.includes("Checking notes."), "narration sentence did not start");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Checking notes."]);
    hold.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.tts.spoken).toEqual([VOICE_CALL_HANDOVER_ANNOUNCEMENT, "Checking notes.", "Done."]);
    expect(peer.frames("reply.reset")).toEqual([{ type: "reply.reset", turn: 1 }]);
    expect(peer.replyTextAfterReset()).toBe("Done.");
    expect(peer.controls.filter((frame) => frame.type === "speech.start" || frame.type === "speech.end").map((frame) => frame.type)).toEqual([
      "speech.start",
      "speech.end",
      "speech.start",
      "speech.end",
      "speech.start",
      "speech.end",
    ]);
  });

  it("stops remaining withdrawn sentences when the spoken model takes text back", async () => {
    const world = boot();
    const hold = gate();
    const modelGate = gate();
    world.tts.holdFor = (sentence) => (sentence === "Draft." ? hold.promise : undefined);
    world.stt.scripts.push({ text: "Say it." });
    world.model.fast = () => ({
      async *[Symbol.asyncIterator]() {
        yield { type: "text" as const, text: "Draft. Extra." };
        await modelGate.promise;
        yield { type: "text_taken" as const };
        yield { type: "text" as const, text: "Final." };
        yield done("end");
      },
    });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.tts.spoken.includes("Draft."), "first sentence did not start");
    modelGate.release();
    await until(() => peer.frames("reply.reset").length === 1, "reply reset missing");
    hold.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.tts.spoken).toEqual(["Draft.", "Final."]);
    expect(peer.replyTextAfterReset()).toBe("Final.");
    expect(peer.controls.filter((frame) => frame.type === "speech.start" || frame.type === "speech.end").map((frame) => frame.type)).toEqual([
      "speech.start",
      "speech.end",
      "speech.start",
      "speech.end",
    ]);
  });
});

describe("voice call live speech-to-text", () => {
  const LONG_TURN_AUDIO = (): Uint8Array => joinAudio(tone(15.2), silence(0.2), tone(1));

  it("decodes segments and sends partial transcripts while the person is speaking", async () => {
    const world = boot({ liveStt: true });
    world.stt.scripts.push({ text: "first part" }, { text: "tail part" });
    world.model.fast = () => textEvents("Understood.");
    const { callId, peer } = await attach(world);
    expect(world.stt.warmCalls).toBe(1);
    startTurn(world, callId, peer, 1, false);
    sendAudioChunks(world, callId, peer, 1, LONG_TURN_AUDIO());
    await until(() => world.stt.heardBytes.length === 1, "live segment decode did not start during the turn", 1000);
    await until(
      () =>
        peer.frames("transcript").some(
          (frame) => frame.type === "transcript" && frame.turn === 1 && !frame.final && frame.text === "first part",
        ),
      "live partial transcript was not sent during the turn",
      1000,
    );
    expect(peer.frames("transcript").some((frame) => frame.type === "transcript" && frame.final)).toBe(false);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(world.stt.heardBytes).toHaveLength(2);
    expect(peer.frames("transcript").at(-1)).toMatchObject({ turn: 1, text: "first part tail part", final: true });
    expect(messages(world)).toEqual(["user:first part tail part", "assistant:Understood."]);
  });

  it("aborts an in-flight live segment decode when the turn is cancelled and stores nothing", async () => {
    const world = boot({ liveStt: true });
    const decodeGate = gate();
    world.stt.scripts.push({ text: "cancelled words", hold: decodeGate.promise });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1, false);
    sendAudioChunks(world, callId, peer, 1, LONG_TURN_AUDIO());
    await until(() => world.stt.signals.length === 1, "live segment decode did not start", 1000);
    expect(world.stt.signals[0]?.aborted).toBe(false);
    sendControl(world, callId, peer, { type: "turn.cancel", turn: 1 });
    expect(world.stt.signals[0]?.aborted).toBe(true);
    decodeGate.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual([]);
    expect(peer.frames("transcript").some((frame) => frame.type === "transcript" && frame.final)).toBe(false);
    expect(peer.frames("reply")).toEqual([]);
  });

  it("falls back to the next speech engine on close when the live engine fails mid-turn", async () => {
    const fallback = new FakeStt({ id: "fake-fallback-stt" });
    const world = boot({ liveStt: true, extraStt: [fallback] });
    world.stt.scripts.push({ fail: "live decode failed" });
    fallback.scripts.push({ text: "fallback words" });
    world.model.fast = () => textEvents("Recovered.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1, false);
    sendAudioChunks(world, callId, peer, 1, LONG_TURN_AUDIO());
    await until(() => world.stt.heardBytes.length === 1, "live segment decode did not start", 1000);
    await pause(10);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(fallback.heardBytes).toHaveLength(1);
    expect(peer.frames("error")).toEqual([]);
    expect(peer.frames("transcript").at(-1)).toMatchObject({ turn: 1, text: "fallback words", final: true });
    expect(messages(world)).toEqual(["user:fallback words", "assistant:Recovered."]);
  });

  it("merges a live turn that started before the earlier live transcript finished", async () => {
    const world = boot({ liveStt: true });
    const firstGate = gate();
    world.stt.scripts.push({ text: "first words", hold: firstGate.promise }, { text: "second words" });
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1, false);
    sendAudioChunks(world, callId, peer, 1, joinAudio(tone(15.2), silence(0.5)));
    await until(() => world.stt.signals.length === 1, "turn 1 live decode did not start", 1000);
    endTurn(world, callId, peer, 1);
    startTurn(world, callId, peer, 2, false);
    sendAudioChunks(world, callId, peer, 2, tone(0.5));
    endTurn(world, callId, peer, 2);
    await until(
      () => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1 && frame.mergedInto === 2),
      "turn 1 merge missing",
    );
    firstGate.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    expect(messages(world)).toEqual(["user:first words second words", "assistant:Alright."]);
  });
});

describe("voice call team chats", () => {
  it("opens a team call with the leader bot and stores the spoken turn and reply in the team thread", async () => {
    const world = boot({ team: true });
    world.stt.scripts.push({ text: "Hello team." });
    world.model.fast = () => textEvents("Hi from the lead.");
    const { opened, callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:Hello team.", "assistant:Hi from the lead."]);
    const reply = world.db
      .prepare("SELECT author_bot_id FROM messages WHERE conversation_id = ? AND text = ?")
      .get(world.conversationId, "Hi from the lead.");
    expect(reply?.["author_bot_id"]).toBe("bot-1");
    world.calls.closeCall(DEVICE, callId);
    expect(recaps(world)).toHaveLength(1);
    const recap = recaps(world)[0];
    expect(recap?.callId).toBe(opened.call);
    const recapRow = world.db
      .prepare("SELECT author_bot_id, turn_id, text FROM messages WHERE id = ?")
      .get(recapRows(world)[0]?.id ?? "");
    expect(recapRow).toMatchObject({ author_bot_id: "bot-1", turn_id: null, text: "" });
  });

  it("uses the team_members leader row as the call bot when conversations.bot differs", async () => {
    const world = boot({ team: true });
    world.db.prepare("UPDATE conversations SET bot_id = ? WHERE id = ?").run("bot-2", world.conversationId);
    world.stt.scripts.push({ text: "Who answers?" });
    world.model.fast = () => textEvents("Leader answers.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    const reply = world.db
      .prepare("SELECT author_bot_id FROM messages WHERE conversation_id = ? AND text = ?")
      .get(world.conversationId, "Leader answers.");
    expect(reply?.["author_bot_id"]).toBe("bot-1");
    world.calls.closeCall(DEVICE, callId);
    expect(recaps(world)).toHaveLength(1);
    const recap = world.db
      .prepare("SELECT author_bot_id FROM messages WHERE id = ?")
      .get(recapRows(world)[0]?.id ?? "");
    expect(recap?.["author_bot_id"]).toBe("bot-1");
  });

  it("refuses a team with no leader and any other conversation kind", () => {
    const teamWorld = boot({ team: true });
    teamWorld.db.prepare("DELETE FROM team_members WHERE conversation_id = ? AND role = 'leader'").run(teamWorld.conversationId);
    let leaderError: unknown;
    try {
      teamWorld.calls.open(DEVICE, { conversation: teamWorld.conversationId, language: null });
    } catch (error) {
      leaderError = error;
    }
    expect(leaderError).toMatchObject({ name: "MethodError", code: "invalid_params" });
    expect((leaderError as Error).message).toMatch(/no leader/i);

    const world = boot();
    world.db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('worker-1', 'bot-1', 'worker', ?)").run(NOW);
    let kindError: unknown;
    try {
      world.calls.open(DEVICE, { conversation: "worker-1", language: null });
    } catch (error) {
      kindError = error;
    }
    expect(kindError).toMatchObject({ name: "MethodError", code: "invalid_params" });
  });

  it("hands a team spoken turn to the leader normal turn as a leader-answered team post", async () => {
    const world = boot({ team: true });
    const chatGate = gate();
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => toolEvents();
    world.model.chat = (request) => heldText(chatGate.promise, "Here is the note.", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.controls.some((frame) => frame.type === "state" && frame.phase === "working"), "working state missing");
    chatGate.release();
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn done missing");
    expect(messages(world)).toEqual(["user:Check my notes.", "assistant:Here is the note."]);
    const userRow = world.db
      .prepare("SELECT id, turn_id, data FROM messages WHERE conversation_id = ? AND kind = 'user' AND text = ?")
      .get(world.conversationId, "Check my notes.");
    expect(typeof userRow?.["turn_id"]).toBe("string");
    const turnRow = world.db
      .prepare("SELECT team, team_post_id, trigger FROM turns WHERE id = ?")
      .get(String(userRow?.["turn_id"] ?? ""));
    expect(turnRow?.["team_post_id"]).toBe(userRow?.["id"]);
    expect(turnRow?.["team"]).toBeNull();
    expect(turnRow?.["trigger"]).toBe("user");
    const data = JSON.parse(String(userRow?.["data"] ?? "{}")) as { teamRoute?: { backend?: string; roles?: unknown } };
    expect(data.teamRoute?.backend).toBe("rules");
    expect(data.teamRoute?.roles).toEqual([{ bot: "bot-1", role: "answer" }]);
    const chat = world.model.chatRequests()[0];
    expect(chat).toBeDefined();
    expect(JSON.stringify(chat)).toContain("classify team handoff");
  });

  it("lets the handed-over team turn hand work to a member", async () => {
    const world = boot({ team: true });
    const leaderGate = gate();
    world.stt.scripts.push({ text: "Please ask Scout." });
    world.model.fast = () => toolEvents();
    world.model.chat = (request) =>
      world.model.chatRequests().length === 1
        ? heldText(leaderGate.promise, "Leader answer.", request.signal)
        : textEvents("Scout answer.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.model.chatRequests().length === 1, "leader turn did not start");
    const userRow = world.db
      .prepare("SELECT id, turn_id FROM messages WHERE conversation_id = ? AND text = ?")
      .get(world.conversationId, "Please ask Scout.");
    const leaderTurn = String(userRow?.["turn_id"] ?? "");
    expect(leaderTurn.length).toBeGreaterThan(0);
    const route = handoffTeamPost(
      world.host,
      { kind: "bot", botId: "bot-1", conversationId: world.conversationId, turnId: leaderTurn, orchestrator: false },
      { bot: "Scout", key: "k-handoff" },
    );
    expect(route.roles).toEqual([
      { bot: "bot-2", role: "answer" },
      { bot: "bot-1", role: "read" },
    ]);
    const seat = world.db
      .prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? AND bot_id = 'bot-2'")
      .get(world.conversationId);
    const seatId = String(seat?.["id"] ?? "");
    await until(
      () => listStoredMessages(world.db, seatId).some((row) => row.message.kind === "assistant" && row.message.text === "Scout answer."),
      "member did not answer",
    );
    leaderGate.release();
    world.calls.closeCall(DEVICE, callId);
    await until(() => recaps(world).length === 1, "recap missing");
    expect(recaps(world)[0]?.transcript).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "user", text: "Please ask Scout." }),
        expect.objectContaining({ role: "assistant", text: "Scout answer." }),
      ]),
    );
  });
});

describe("voice call recap", () => {
  it("writes one recap synchronously on hang-up with id, times, duration, and full transcript", async () => {
    const world = boot();
    world.stt.scripts.push({ text: "First." }, { text: "Second." });
    world.model.fast = (request) => textEvents(request.messages.at(-1)?.text === "First." ? "One." : "Two.");
    const { opened, callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1), "turn 1 done missing");
    world.clock.at += 2_500;
    startTurn(world, callId, peer, 2);
    endTurn(world, callId, peer, 2);
    await until(() => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 2), "turn 2 done missing");
    world.clock.at += 750;
    world.calls.closeCall(DEVICE, callId);
    expect(recaps(world)).toHaveLength(1);
    const recap = recaps(world)[0];
    const startedAtMs = Date.parse(NOW);
    expect(recap).toMatchObject({
      callId: opened.call,
      startedAt: NOW,
      endedAt: new Date(startedAtMs + 3_250).toISOString(),
      durationMs: 3_250,
      durationSeconds: 3,
    });
    expect(recap?.transcript.map((turn) => `${turn.role}:${turn.text}`)).toEqual([
      "user:First.",
      "assistant:One.",
      "user:Second.",
      "assistant:Two.",
    ]);
    expect(recap?.transcript.map((turn) => turn.at)).toEqual([
      startedAtMs,
      startedAtMs,
      startedAtMs + 2_500,
      startedAtMs + 2_500,
    ]);
    expect(recap?.transcript.every((turn) => Number.isInteger(turn.at))).toBe(true);
    const row = world.db
      .prepare("SELECT kind, author_bot_id, text, turn_id, data FROM messages WHERE id = ?")
      .get(recapRows(world)[0]?.id ?? "");
    expect(row).toMatchObject({ kind: "assistant", author_bot_id: "bot-1", text: "", turn_id: null });
    const data = JSON.parse(String(row?.["data"] ?? "{}")) as Record<string, unknown>;
    expect(data).toMatchObject({ post: "reply", attachments: [], model: null });
  });

  it("writes exactly one recap on hang-up, lost socket, fatal error, device revoke, and shutdown", async () => {
    for (const path of ["close", "lost", "failed", "revoked", "shutdown"] as const) {
      const world = boot({ team: true });
      world.stt.scripts.push({ text: `Hello ${path}.` });
      world.model.fast = () => textEvents("Reply.");
      const { callId, peer } = await attach(world);
      startTurn(world, callId, peer, 1);
      endTurn(world, callId, peer, 1);
      await until(
        () => peer.frames("turn.done").some((frame) => frame.type === "turn.done" && frame.turn === 1),
        `${path} turn done missing`,
      );
      if (path === "close") world.calls.closeCall(DEVICE, callId);
      else if (path === "lost") {
        peer.open = false;
        world.calls.lost(callId, peer);
      } else if (path === "failed") {
        sendControl(world, callId, peer, { type: "turn.start", turn: -1 });
      } else if (path === "revoked") {
        world.db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(NOW, DEVICE);
        world.calls.endDevice(DEVICE);
      } else {
        await world.calls.shutdown();
      }
      expect(recaps(world), path).toHaveLength(1);
      expect(recaps(world)[0]?.transcript.map((turn) => `${turn.role}:${turn.text}`), path).toEqual([
        `user:Hello ${path}.`,
        "assistant:Reply.",
      ]);
    }
  });

  it("writes one recap after a reply finishes post-close and ignores repeated end paths", async () => {
    const world = boot({ team: true });
    const replyGate = gate();
    world.stt.scripts.push({ text: "please answer" });
    world.model.fast = (request) => heldAfterText("Full ", replyGate.promise, "reply.", request.signal);
    const { opened, callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => peer.frames("reply").length > 0, "reply did not start");
    world.calls.closeCall(DEVICE, callId);
    world.calls.lost(callId, peer);
    world.calls.closeCall(DEVICE, callId);
    world.calls.endDevice(DEVICE);
    expect(recaps(world)).toEqual([]);
    replyGate.release();
    await until(() => recaps(world).length === 1, "recap missing");
    await world.calls.shutdown();
    await pause(20);
    expect(recaps(world)).toHaveLength(1);
    expect(messages(world)).toEqual(["user:please answer", "assistant:Full reply."]);
    const recap = recaps(world)[0];
    expect(recap?.callId).toBe(opened.call);
    expect(recap?.transcript.map((turn) => `${turn.role}:${turn.text}`)).toEqual([
      "user:please answer",
      "assistant:Full reply.",
    ]);
  });

  it("writes no recap for an empty call, a cancelled-only call, or an expired unused call", async () => {
    const empty = boot();
    const openedEmpty = await attach(empty);
    empty.calls.closeCall(DEVICE, openedEmpty.callId);
    await pause(20);
    expect(recaps(empty)).toEqual([]);

    const cancelled = boot();
    const sttGate = gate();
    cancelled.stt.scripts.push({ text: "uncommitted", hold: sttGate.promise });
    const openedCancelled = await attach(cancelled);
    startTurn(cancelled, openedCancelled.callId, openedCancelled.peer, 1);
    endTurn(cancelled, openedCancelled.callId, openedCancelled.peer, 1);
    await until(() => cancelled.stt.heardBytes.length === 1, "STT did not start");
    sendControl(cancelled, openedCancelled.callId, openedCancelled.peer, { type: "turn.cancel", turn: 1 });
    cancelled.calls.closeCall(DEVICE, openedCancelled.callId);
    sttGate.release();
    await pause(20);
    expect(messages(cancelled)).toEqual([]);
    expect(recaps(cancelled)).toEqual([]);

    const expired = boot();
    const unused = expired.calls.open(DEVICE, { conversation: expired.conversationId, language: null });
    expired.clock.at += 61_000;
    expired.calls.open(DEVICE, { conversation: expired.conversationId, language: null });
    expect(expired.calls.redeemTicket(unused.ticket)).toBeNull();
    await pause(20);
    expect(recaps(expired)).toEqual([]);
  });

  it("includes a handover bot reply stored after the socket closed", async () => {
    const world = boot({ team: true });
    const chatGate = gate();
    world.stt.scripts.push({ text: "Check my notes." });
    world.model.fast = () => toolEvents();
    world.model.chat = (request) => heldText(chatGate.promise, "After close answer.", request.signal);
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.model.chatRequests().length === 1, "handover turn did not start");
    world.calls.closeCall(DEVICE, callId);
    expect(recaps(world)).toEqual([]);
    chatGate.release();
    await until(() => recaps(world).length === 1, "recap missing");
    expect(recaps(world)[0]?.transcript.map((turn) => `${turn.role}:${turn.text}`)).toEqual([
      "user:Check my notes.",
      "assistant:After close answer.",
    ]);
  });

  it("writes the recap after a shutdown handover finishes in a team chat", async () => {
    const world = boot({ team: true });
    const modelGate = gate();
    world.stt.scripts.push({ text: "hello" });
    world.model.fast = (request) => heldText(modelGate.promise, "Direct reply.", request.signal);
    world.model.chat = () => textEvents("Bot reply.");
    const { callId, peer } = await attach(world);
    startTurn(world, callId, peer, 1);
    endTurn(world, callId, peer, 1);
    await until(() => world.model.fastRequests().length === 1 && messages(world).includes("user:hello"), "turn did not commit");
    await world.calls.shutdown();
    modelGate.release();
    await until(() => recaps(world).length === 1, "recap missing");
    expect(messages(world)).toEqual(["user:hello", "assistant:Bot reply."]);
    expect(recaps(world)[0]?.transcript.map((turn) => `${turn.role}:${turn.text}`)).toEqual([
      "user:hello",
      "assistant:Bot reply.",
    ]);
  });

  it("recovers a pending team spoken transcript after restart as a leader-answered team post", async () => {
    const world = boot({ team: true });
    world.model.chat = () => textEvents("Leader recovered.");
    const storedId = storeTranscript(world.host, world.conversationId, "orphan team words");
    expect(resumeSpokenTranscripts(world.host)).toHaveLength(1);
    await until(() => messages(world).includes("assistant:Leader recovered."), "recovered transcript was not answered", 1000);
    expect(messages(world)).toEqual(["user:orphan team words", "assistant:Leader recovered."]);
    const userRow = world.db.prepare("SELECT turn_id, data FROM messages WHERE id = ?").get(storedId);
    expect(typeof userRow?.["turn_id"]).toBe("string");
    const turnRow = world.db
      .prepare("SELECT team, team_post_id, trigger FROM turns WHERE id = ?")
      .get(String(userRow?.["turn_id"] ?? ""));
    expect(turnRow?.["team_post_id"]).toBe(storedId);
    expect(turnRow?.["team"]).toBeNull();
    expect(turnRow?.["trigger"]).toBe("user");
    const data = JSON.parse(String(userRow?.["data"] ?? "{}")) as { teamRoute?: { backend?: string; roles?: unknown } };
    expect(data.teamRoute?.backend).toBe("rules");
    expect(data.teamRoute?.roles).toEqual([{ bot: "bot-1", role: "answer" }]);
  });
});
