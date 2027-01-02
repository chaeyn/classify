import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  VOICE_CALL_DUPLEX_SPEECH_RATE,
  type VoiceCallServerFrame,
} from "@chaeyn/classify-protocol";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { createTeam } from "../conversations/teams.js";
import { migrate, openDatabase } from "../db/database.js";
import { tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { LoopHost } from "../loop/engine.js";
import { applyTaskUpdate } from "../models/tasks.js";
import { Hub } from "../protocol/hub.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { createVoiceCalls, type VoiceCallDuplex, type VoiceCallPeer, type VoiceCalls } from "./call.js";
import { duplexCard } from "./call-context.js";
import type { DuplexOutputFrame, DuplexProgress, DuplexSpeechEngine } from "./duplex-lifecycle.js";
import type { DuplexLifecycle, DuplexPrepareResult, DuplexStatus } from "./duplex-lifecycle.js";
import type { SttEngine, TtsEngine } from "./registry.js";

const NOW = "2026-01-02T03:04:05.000Z";
const DEVICE = "dev-1";
const OTHER_DEVICE = "dev-2";

const dbs: DatabaseSync[] = [];
const worlds: World[] = [];

afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
  for (const db of dbs.splice(0)) db.close();
});

class RecordingStt implements SttEngine {
  readonly id = "recording-stt";
  readonly backend = "builtin" as const;
  readonly remote = false;
  readonly texts: string[] = [];
  readonly received: Uint8Array[] = [];

  check(): Promise<{ ready: true }> {
    return Promise.resolve({ ready: true });
  }

  async *stream(audio: AsyncIterable<Uint8Array>): AsyncIterable<{ readonly text: string; readonly final: boolean }> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of audio) chunks.push(chunk);
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const pcm = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      pcm.set(chunk, at);
      at += chunk.byteLength;
    }
    this.received.push(pcm);
    yield { text: this.texts.shift() ?? "Heard.", final: true };
  }
}

class FakeTts implements TtsEngine {
  readonly id = "fake-tts";
  readonly backend = "builtin" as const;
  readonly remote = false;
  readonly spoken: string[] = [];

  check(): Promise<{ ready: true }> {
    return Promise.resolve({ ready: true });
  }

  async *stream(text: AsyncIterable<string>): AsyncIterable<{ readonly audio: Uint8Array; readonly rate: number }> {
    for await (const sentence of text) {
      this.spoken.push(sentence);
      yield { audio: new Uint8Array(4).fill(1), rate: 24_000 };
    }
  }
}

class FakeModel {
  readonly requests: ModelRequest[] = [];
  fastReply = "Fast reply.";
  chatReply = "Bot reply.";

  provider(): Provider {
    const reply = (text: string): ModelEvent[] => [
      { type: "text", text },
      { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
    ];
    return {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => {
        this.requests.push(request);
        const list = reply(request.model === "fast-model" ? this.fastReply : this.chatReply);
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

  fastRequests(): ModelRequest[] {
    return this.requests.filter((request) => request.model === "fast-model");
  }

  chatRequests(): ModelRequest[] {
    return this.requests.filter((request) => request.model !== "fast-model");
  }
}

function frame(text: string, loud: boolean): DuplexOutputFrame {
  const audio = new Uint8Array(6_400);
  if (loud) {
    const view = new DataView(audio.buffer);
    for (let index = 0; index < 3_200; index += 1) view.setInt16(index * 2, 1_500, true);
  }
  return { audio, text };
}

function quiet(text = ""): DuplexOutputFrame {
  return frame(text, false);
}

function loud(text = ""): DuplexOutputFrame {
  return frame(text, true);
}

class FakeEngine implements DuplexSpeechEngine {
  readonly pushed: Uint8Array[] = [];
  readonly responses: (readonly DuplexOutputFrame[])[] = [];
  failNext = false;
  stopped = 0;
  hold: Promise<void> | null = null;
  readonly workerPid: number | null = null;

  async push(audio: Uint8Array): Promise<readonly DuplexOutputFrame[]> {
    this.pushed.push(audio);
    if (this.hold !== null) await this.hold;
    if (this.failNext) {
      this.failNext = false;
      throw new Error("the speech model stopped");
    }
    return this.responses.shift() ?? [quiet()];
  }

  stop(): Promise<void> {
    this.stopped += 1;
    return Promise.resolve();
  }

  pid(): number | null {
    return this.workerPid;
  }
}

class FakeLifecycle implements DuplexLifecycle {
  result: DuplexPrepareResult;
  readonly prepares: { readonly callId: string; readonly card: string }[] = [];
  readonly released: string[] = [];
  statusValue: DuplexStatus = { available: true, reason: null, message: null };
  progress: DuplexProgress[] = [{ phase: "checking" }, { phase: "acquiring" }, { phase: "loading" }, { phase: "ready" }];
  active: string | null = null;

  readonly engine: FakeEngine;

  constructor(engine: FakeEngine) {
    this.engine = engine;
    this.result = { ok: true, leaseId: "call-1", engine };
  }

  status(): Promise<DuplexStatus> {
    return Promise.resolve(this.statusValue);
  }

  prepare(
    callId: string,
    _device: string,
    card: string,
    _signal: AbortSignal,
    onProgress?: (progress: DuplexProgress) => void,
  ): Promise<DuplexPrepareResult> {
    if (this.active !== null) return Promise.resolve({ ok: false, reason: "busy", message: "A duplex call is already running." });
    this.prepares.push({ callId, card });
    for (const entry of this.progress) onProgress?.(entry);
    if (this.result.ok) this.active = callId;
    return Promise.resolve(this.result);
  }

  async release(callId?: string): Promise<{ readonly ok: boolean; readonly message: string | null }> {
    this.released.push(callId ?? "*");
    if (callId === undefined || this.active === callId) {
      const wasActive = this.active !== null;
      this.active = null;
      if (wasActive) await this.engine.stop();
    }
    return { ok: true, message: null };
  }

  recover(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

class FakePeer implements VoiceCallPeer {
  open = true;
  readonly controls: VoiceCallServerFrame[] = [];
  readonly audio: { readonly turn: number; readonly seq: number; readonly bytes: Uint8Array }[] = [];
  closedWith: { readonly code: number; readonly reason: string } | null = null;

  isOpen(): boolean {
    return this.open;
  }

  sendControl(text: string): void {
    this.controls.push(JSON.parse(text) as VoiceCallServerFrame);
  }

  sendAudio(data: Uint8Array): void {
    const decoded = decodeVoiceCallAudioFrame(data);
    if (!decoded.ok) throw new Error("bad audio frame");
    this.audio.push({ turn: decoded.value.turn, seq: decoded.value.seq, bytes: decoded.value.audio });
  }

  bufferedBytes(): number {
    return 0;
  }

  waitForWritable(): Promise<void> {
    return Promise.resolve();
  }

  close(code: number, reason: string): void {
    this.open = false;
    this.closedWith = { code, reason };
  }

  frames<T extends VoiceCallServerFrame["type"]>(type: T): Extract<VoiceCallServerFrame, { type: T }>[] {
    return this.controls.filter((entry): entry is Extract<VoiceCallServerFrame, { type: T }> => entry.type === type);
  }

  replyText(turn?: number): string {
    return this.controls
      .filter((entry): entry is Extract<VoiceCallServerFrame, { type: "reply" }> => entry.type === "reply" && (turn === undefined || entry.turn === turn))
      .map((entry) => entry.text)
      .join("");
  }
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

interface World {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly stt: RecordingStt;
  readonly tts: FakeTts;
  readonly model: FakeModel;
  readonly engine: FakeEngine;
  readonly lifecycle: FakeLifecycle;
  readonly calls: VoiceCalls;
  readonly conversationId: string;
  close(): Promise<void>;
}

function boot(options: {
  readonly route?: (transcript: string) => boolean;
  readonly prepare?: (lifecycle: FakeLifecycle, engine: FakeEngine) => DuplexPrepareResult;
  readonly fastModel?: boolean;
  readonly maxTurnAudioBytes?: number;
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
  const stt = new RecordingStt();
  const tts = new FakeTts();
  const model = new FakeModel();
  const engine = new FakeEngine();
  const lifecycle = new FakeLifecycle(engine);
  if (options.prepare !== undefined) lifecycle.result = options.prepare(lifecycle, engine);
  const secrets = memorySecrets();
  const account: ProviderAccount = { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" };
  const host: LoopHost = {
    db,
    hub,
    secrets,
    fetch: () => Promise.reject(new Error("fetch was not used")),
    now: () => new Date(NOW),
    wait: () => Promise.resolve(),
    loadProvider: () => Promise.resolve({ provider: model.provider(), account }),
  };
  const duplex: VoiceCallDuplex = {
    lifecycle,
    card: (host, botId, conversationId) => duplexCard(host.db, botId, conversationId),
    ...(options.route === undefined ? { route: (transcript) => transcript.includes("delegate") } : { route: options.route }),
    notice: () => "Let me check on that.",
  };
  const calls = createVoiceCalls({
    host: () => host,
    stt: [stt],
    tts: [tts],
    chosen: () => new Set<string>(),
    now: () => new Date(NOW),
    duplex,
    ...(options.maxTurnAudioBytes === undefined ? {} : { maxTurnAudioBytes: options.maxTurnAudioBytes }),
  });
  const world: World = {
    db,
    hub,
    stt,
    tts,
    model,
    engine,
    lifecycle,
    calls,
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

async function attach(
  world: World,
  options: { readonly mode?: "default" | "duplex"; readonly deviceId?: string; readonly waitReady?: boolean } = {},
): Promise<{ readonly callId: string; readonly peer: FakePeer; readonly opened: ReturnType<VoiceCalls["open"]> }> {
  const opened = world.calls.open(options.deviceId ?? DEVICE, {
    conversation: world.conversationId,
    language: null,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  });
  const grant = world.calls.redeemTicket(opened.ticket);
  if (grant === null) throw new Error("ticket did not redeem");
  const peer = new FakePeer();
  expect(world.calls.bind(grant, peer)).toBe(true);
  if (options.waitReady !== false) {
    await until(() => peer.controls.some((entry) => entry.type === "ready"), "ready");
    await until(() => peer.controls.some((entry) => entry.type === "state" && entry.turn === 0), "initial state");
  }
  return { opened, callId: grant.call, peer };
}

function control(world: World, callId: string, peer: FakePeer, value: Record<string, unknown>): void {
  world.calls.receive(callId, peer, false, new TextEncoder().encode(JSON.stringify(value)));
}

function mic(world: World, callId: string, peer: FakePeer, turn: number, seq: number, bytes: Uint8Array): void {
  world.calls.receive(
    callId,
    peer,
    true,
    encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn, seq, audio: bytes }),
  );
}

function pattern(byte: number, bytes = 640): Uint8Array {
  return new Uint8Array(bytes).fill(byte);
}

function joinAudio(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

function stored(world: World): { readonly id: string; readonly kind: string; readonly text: string; readonly data: Record<string, unknown> }[] {
  return world.db
    .prepare("SELECT id, kind, text, data FROM messages ORDER BY seq")
    .all()
    .map((row) => ({
      id: String(row["id"]),
      kind: String(row["kind"]),
      text: String(row["text"]),
      data: JSON.parse(String(row["data"])) as Record<string, unknown>,
    }));
}

describe("duplex call mode", () => {
  it("prepares the model, streams a reply with 24 kHz audio, stores both sides, and releases on close", async () => {
    const world = boot();
    world.engine.responses.push(
      [loud("Hi "), loud("there.")],
      [quiet(), quiet(), quiet(), quiet(), quiet()],
    );
    world.stt.texts.push("Hello model.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    expect(peer.frames("prepare").map((entry) => entry.phase)).toEqual(["checking", "acquiring", "loading", "ready"]);
    expect(peer.frames("ready")).toHaveLength(1);
    expect(peer.frames("mode")).toEqual([{ type: "mode", mode: "duplex", reason: null }]);
    expect(world.lifecycle.prepares).toHaveLength(1);
    expect(world.lifecycle.prepares[0]).toMatchObject({ callId });
    expect(world.lifecycle.prepares[0]?.card).toContain("[\ub2f9\uc2e0\uc758 \uc774\ub984]\nBot");
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    mic(world, callId, peer, 0, 1, pattern(0));
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "turn.done");
    expect(peer.replyText(1)).toBe("Hi there.");
    expect(peer.frames("speech.start")).toContainEqual({ type: "speech.start", turn: 1, rate: VOICE_CALL_DUPLEX_SPEECH_RATE });
    expect(peer.frames("speech.end").some((entry) => entry.turn === 1)).toBe(true);
    expect(peer.audio.length).toBeGreaterThan(0);
    for (const entry of peer.audio) expect(entry.turn).toBe(1);
    expect(peer.frames("error")).toEqual([]);
    expect(stored(world).map((row) => [row.kind, row.text])).toEqual([
      ["user", "Hello model."],
      ["assistant", "Hi there."],
    ]);
    const replyRow = stored(world)[1];
    expect(replyRow?.data["post"]).toBe("reply");
    expect(typeof replyRow?.data["voiceReplyTo"]).toBe("string");
    world.calls.closeCall(DEVICE, callId);
    await until(() => world.lifecycle.released.includes(callId), "released");
    expect(world.engine.stopped).toBe(1);
  });

  it("runs a duplex call in a team chat with the leader bot and writes one leader recap", async () => {
    const world = boot({ team: true });
    world.engine.responses.push(
      [loud("Team "), loud("answer.")],
      [quiet(), quiet(), quiet(), quiet(), quiet()],
    );
    world.stt.texts.push("Hello team.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    expect(world.lifecycle.prepares[0]?.card).toContain("[\ub2f9\uc2e0\uc758 \uc774\ub984]\nBot");
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    mic(world, callId, peer, 0, 1, pattern(0));
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "turn.done");
    expect(peer.replyText(1)).toBe("Team answer.");
    world.calls.closeCall(DEVICE, callId);
    await until(() => world.lifecycle.released.includes(callId), "released");
    const rows = world.db
      .prepare("SELECT kind, author_bot_id, text, data FROM messages WHERE conversation_id = ? ORDER BY seq")
      .all(world.conversationId)
      .map((row) => ({
        kind: String(row["kind"]),
        author: row["author_bot_id"] === null ? null : String(row["author_bot_id"]),
        text: String(row["text"]),
        data: JSON.parse(String(row["data"])) as Record<string, unknown>,
      }));
    expect(rows.map((row) => `${row.kind}:${row.text}`)).toEqual(["user:Hello team.", "assistant:Team answer.", "assistant:"]);
    expect(rows[0]?.author).toBeNull();
    expect(rows[1]?.author).toBe("bot-1");
    expect(typeof rows[1]?.data["voiceReplyTo"]).toBe("string");
    expect(rows[2]?.author).toBe("bot-1");
    const recap = rows[2]?.data["voiceCall"] as
      | { callId: string; transcript: { role: string; text: string }[] }
      | undefined;
    expect(recap?.callId).toBe(callId);
    expect(recap?.transcript.map((turn) => `${turn.role}:${turn.text}`)).toEqual([
      "user:Hello team.",
      "assistant:Team answer.",
    ]);
  });

  it("keeps the default mode handshake untouched and falls back visibly when busy or not configured", async () => {
    const busy = boot({
      prepare: () => ({ ok: false, reason: "busy", message: "Another local model is busy." }),
    });
    const { callId, peer } = await attach(busy, { mode: "duplex" });
    expect(peer.frames("fallback")).toEqual([
      { type: "fallback", mode: "default", reason: "busy", message: "Another local model is busy." },
    ]);
    expect(peer.frames("mode")).toEqual([{ type: "mode", mode: "default", reason: "busy" }]);
    expect(peer.frames("ready")).toHaveLength(1);
    control(busy, callId, peer, { type: "turn.start", turn: 1 });
    mic(busy, callId, peer, 1, 0, pattern(1));
    control(busy, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "default turn done");
    expect(peer.replyText(1)).toBe("Fast reply.");
    expect(busy.model.fastRequests()).toHaveLength(1);

    const plain = boot();
    const plainCall = await attach(plain, { mode: "default" });
    expect(plainCall.peer.frames("prepare")).toEqual([]);
    expect(plainCall.peer.frames("mode")).toEqual([]);
    expect(plainCall.peer.frames("fallback")).toEqual([]);
    expect(plain.lifecycle.prepares).toEqual([]);
  });

  it("drops late audio after an interrupt until the quiet gap, then answers the next turn", async () => {
    const world = boot();
    world.engine.responses.push(
      [loud("First "), loud("answer.")],
      [loud("Late."), loud("Still late.")],
      [quiet(), quiet(), loud("Second.")],
      [quiet(), quiet(), quiet(), quiet(), quiet()],
    );
    world.stt.texts.push("First question.", "Second question.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.replyText(1) === "First answer.", "first answer");
    const resetsBefore = peer.frames("reply.reset").length;
    world.calls.interrupt(DEVICE, callId, 1);
    await until(() => peer.frames("reply.reset").length > resetsBefore, "reply reset");
    control(world, callId, peer, { type: "turn.start", turn: 2 });
    mic(world, callId, peer, 2, 0, pattern(2));
    mic(world, callId, peer, 2, 1, pattern(2));
    mic(world, callId, peer, 2, 2, pattern(2));
    control(world, callId, peer, { type: "turn.end", turn: 2 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 2), "second turn done");
    expect(peer.replyText(2)).toBe("Second.");
    const texts = peer.controls
      .filter((entry): entry is Extract<VoiceCallServerFrame, { type: "reply" }> => entry.type === "reply")
      .map((entry) => entry.text)
      .join("");
    expect(texts).not.toContain("Late");
    expect(texts).not.toContain("Still");
    expect(peer.frames("error")).toEqual([]);
  });

  it("emits non-quiet model audio produced before the first turn.start with the first turn", async () => {
    const world = boot();
    world.engine.responses.push([loud("Early answer.")], [quiet(), quiet(), quiet(), quiet(), quiet()]);
    world.stt.texts.push("Hello early.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    mic(world, callId, peer, 0, 0, pattern(1));
    await until(() => world.engine.pushed.length >= 1, "early frame pushed");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(peer.frames("speech.start")).toEqual([]);
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 1, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "turn done");
    expect(peer.replyText(1)).toBe("Early answer.");
    expect(peer.frames("speech.start")).toContainEqual({ type: "speech.start", turn: 1, rate: VOICE_CALL_DUPLEX_SPEECH_RATE });
    expect(peer.audio.length).toBeGreaterThan(0);
    for (const entry of peer.audio) expect(entry.turn).toBe(1);
    expect(stored(world).map((row) => [row.kind, row.text])).toEqual([
      ["user", "Hello early."],
      ["assistant", "Early answer."],
    ]);
  });

  it("discards late audio without a newer turn and keeps a continuous reply in one turn", async () => {
    const world = boot();
    world.engine.responses.push(
      [loud("Answer.")],
      [quiet(), quiet(), loud("Orphan."), quiet(), quiet(), quiet()],
    );
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.replyText(1) === "Answer.", "answer");
    world.calls.interrupt(DEVICE, callId, 1);
    mic(world, callId, peer, 1, 1, pattern(1));
    mic(world, callId, peer, 1, 2, pattern(1));
    mic(world, callId, peer, 1, 3, pattern(1));
    mic(world, callId, peer, 1, 4, pattern(1));
    await until(() => world.engine.pushed.length >= 5, "late frames processed");
    expect(peer.controls.some((entry) => entry.type === "reply" && entry.text.includes("Orphan"))).toBe(false);
  });

  it("routes delegated requests to the normal turn after a spoken notice, mutes the model, and ignores model text as commands", async () => {
    const world = boot({ route: (transcript) => transcript.includes("send") });
    world.engine.responses.push([loud("I will not do it.")], [loud("Should be muted.")]);
    world.stt.texts.push("Please send an email to the team.");
    world.db
      .prepare(
        `INSERT INTO approvals (id, bot_id, conversation_id, tool, summary, status, expires_at)
         VALUES ('appr-1', 'bot-1', ?, 'terminal.new', 'Run the command', 'pending', '2099-01-01T00:00:00.000Z')`,
      )
      .run(world.conversationId);
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "delegated turn done");
    expect(world.tts.spoken).toEqual(["Let me check on that.", "Bot reply."]);
    expect(peer.frames("state").some((entry) => entry.phase === "working")).toBe(true);
    expect(world.model.chatRequests()).toHaveLength(1);
    expect(world.model.fastRequests()).toHaveLength(0);
    expect(peer.frames("reply.reset").length).toBeGreaterThan(0);
    let lastReset = -1;
    peer.controls.forEach((entry, index) => {
      if (entry.type === "reply.reset") lastReset = index;
    });
    const afterReset = peer.controls
      .slice(lastReset + 1)
      .filter((entry): entry is Extract<VoiceCallServerFrame, { type: "reply" }> => entry.type === "reply")
      .map((entry) => entry.text)
      .join("");
    expect(afterReset).toContain("Bot reply.");
    expect(afterReset).not.toContain("I will not do it");
    const rows = stored(world);
    expect(rows.find((row) => row.kind === "user")?.text).toBe("Please send an email to the team.");
    expect(rows.some((row) => row.kind === "assistant" && row.text === "Bot reply.")).toBe(true);
    const approval = world.db.prepare("SELECT status FROM approvals WHERE id = 'appr-1'").get();
    expect(approval?.["status"]).toBe("pending");
  });

  it("moves a running call to the default mode on a runtime failure without losing committed words", async () => {
    const world = boot();
    world.engine.responses.push([loud("First answer."), quiet(), quiet(), quiet(), quiet(), quiet()]);
    world.stt.texts.push("First question.", "Second question.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "first turn done");
    world.engine.failNext = true;
    control(world, callId, peer, { type: "turn.start", turn: 2 });
    mic(world, callId, peer, 2, 0, pattern(2));
    await until(() => peer.frames("fallback").length > 0, "runtime fallback");
    expect(peer.frames("fallback")[0]).toMatchObject({ type: "fallback", mode: "default", reason: "runtime_failed" });
    expect(peer.frames("mode").at(-1)).toEqual({ type: "mode", mode: "default", reason: "runtime_failed" });
    mic(world, callId, peer, 2, 1, pattern(2));
    control(world, callId, peer, { type: "turn.end", turn: 2 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 2), "second turn done in default");
    expect(world.model.fastRequests().map((request) => request.messages.at(-1)?.text)).toEqual(["Second question."]);
    mic(world, callId, peer, 0, 0, pattern(9));
    mic(world, callId, peer, 1, 9, pattern(9));
    expect(peer.frames("error")).toEqual([]);
    expect(peer.frames("turn.done").some((entry) => entry.turn === 3)).toBe(false);
    expect(world.stt.received).toHaveLength(2);
    expect(world.stt.received[1]).toEqual(joinAudio(pattern(2), pattern(2)));
    world.calls.closeCall(DEVICE, callId);
    await until(() => world.lifecycle.released.includes(callId), "released");
  });

  it("releases the lease when the socket is lost during prepare", async () => {
    let releaseAdded = false;
    const world = boot({
      prepare: (lifecycle) => {
        const original = lifecycle.prepare.bind(lifecycle);
        lifecycle.prepare = (callId, device, card, signal, onProgress) => {
          onProgress?.({ phase: "checking" });
          return new Promise<DuplexPrepareResult>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                releaseAdded = true;
                void original(callId, device, card, signal, onProgress);
                resolve({ ok: false, reason: null, message: "", cancelled: true });
              },
              { once: true },
            );
          });
        };
        return { ok: true, leaseId: "call-1", engine: new FakeEngine() };
      },
    });
    const opened = world.calls.open(DEVICE, { conversation: world.conversationId, language: null, mode: "duplex" });
    const grant = world.calls.redeemTicket(opened.ticket);
    if (grant === null) throw new Error("no ticket");
    const peer = new FakePeer();
    expect(world.calls.bind(grant, peer)).toBe(true);
    await until(() => peer.frames("prepare").length > 0, "prepare started");
    world.calls.lost(grant.call, peer);
    await until(() => releaseAdded, "prepare cancelled");
  });

  it("puts unconsumed microphone audio in front of the first turn through lookback once, never to the model twice", async () => {
    const world = boot();
    world.stt.texts.push("Hello.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    const early = pattern(7, 640);
    const spoken = pattern(8, 640);
    mic(world, callId, peer, 0, 0, early);
    mic(world, callId, peer, 0, 1, early);
    control(world, callId, peer, { type: "turn.start", turn: 1, lookbackMs: 1_000 });
    mic(world, callId, peer, 1, 2, spoken);
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => world.stt.received.length >= 1, "turn transcribed");
    expect(world.stt.received).toHaveLength(1);
    expect(world.stt.received[0]).toEqual(joinAudio(early, early, spoken));
    expect(world.engine.pushed).toHaveLength(3);
    expect(world.engine.pushed[0]).toEqual(early);
    expect(world.engine.pushed[1]).toEqual(early);
    expect(world.engine.pushed[2]).toEqual(spoken);
  });

  it("does not overlap consecutive turns through lookback and never reuses audio already given to speech-to-text", async () => {
    const world = boot();
    world.stt.texts.push("First.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    const first = pattern(3, 640);
    control(world, callId, peer, { type: "turn.start", turn: 1, lookbackMs: 0 });
    mic(world, callId, peer, 1, 0, first);
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => world.stt.received.length >= 1 && stored(world).some((row) => row.kind === "user"), "first transcribed");
    const gap = pattern(4, 640);
    mic(world, callId, peer, 1, 1, gap);
    control(world, callId, peer, { type: "turn.start", turn: 2, lookbackMs: 1_000 });
    const second = pattern(5, 640);
    mic(world, callId, peer, 2, 2, second);
    control(world, callId, peer, { type: "turn.end", turn: 2 });
    await until(() => world.stt.received.length >= 2, "second transcribed");
    expect(world.stt.received).toHaveLength(2);
    expect(world.stt.received[0]).toEqual(first);
    expect(world.stt.received[1]).toEqual(joinAudio(gap, second));
  });

  it("clears the lookback buffer on turn.cancel so muted speech never appears in a later transcript", async () => {
    const world = boot();
    world.stt.texts.push("Second.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    const before = pattern(6, 640);
    control(world, callId, peer, { type: "turn.start", turn: 1, lookbackMs: 0 });
    mic(world, callId, peer, 1, 0, before);
    control(world, callId, peer, { type: "turn.cancel", turn: 1 });
    const after = pattern(2, 640);
    control(world, callId, peer, { type: "turn.start", turn: 2, lookbackMs: 1_000 });
    mic(world, callId, peer, 2, 1, after);
    control(world, callId, peer, { type: "turn.end", turn: 2 });
    await until(() => world.stt.received.length >= 1, "second transcribed");
    expect(world.stt.received).toHaveLength(1);
    expect(world.stt.received[0]).toEqual(after);
  });

  it("moves a second duplex call to the default mode with a busy fallback instead of a conflict", async () => {
    const world = boot();
    const first = await attach(world, { mode: "duplex" });
    expect(first.peer.frames("mode")).toEqual([{ type: "mode", mode: "duplex", reason: null }]);
    const second = await attach(world, { mode: "duplex", deviceId: OTHER_DEVICE });
    expect(second.peer.frames("fallback")).toMatchObject([{ type: "fallback", mode: "default", reason: "busy" }]);
    expect(second.peer.frames("mode")).toEqual([{ type: "mode", mode: "default", reason: "busy" }]);
    control(world, second.callId, second.peer, { type: "turn.start", turn: 1 });
    mic(world, second.callId, second.peer, 1, 0, pattern(1));
    control(world, second.callId, second.peer, { type: "turn.end", turn: 1 });
    await until(() => second.peer.frames("turn.done").some((entry) => entry.turn === 1), "default turn done");
    expect(second.peer.replyText(1)).toBe("Fast reply.");
  });

  it("drops microphone frames without error while a duplex call prepares and keeps control frames", async () => {
    const world = boot();
    let finishPrepare: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finishPrepare = resolve;
    });
    const original = world.lifecycle.prepare.bind(world.lifecycle);
    world.lifecycle.prepare = (callId, device, card, signal, onProgress) => {
      onProgress?.({ phase: "checking" });
      return gate.then(() => original(callId, device, card, signal, onProgress));
    };
    const opened = world.calls.open(DEVICE, { conversation: world.conversationId, language: null, mode: "duplex" });
    const grant = world.calls.redeemTicket(opened.ticket);
    if (grant === null) throw new Error("no ticket");
    const peer = new FakePeer();
    expect(world.calls.bind(grant, peer)).toBe(true);
    await until(() => peer.frames("prepare").length > 0, "prepare started");
    for (let index = 0; index < 120; index += 1) mic(world, grant.call, peer, 0, index, pattern(1, 6_400));
    control(world, grant.call, peer, { type: "turn.start", turn: 1 });
    expect(peer.frames("error")).toEqual([]);
    expect(peer.frames("ready")).toEqual([]);
    finishPrepare();
    await until(() => peer.frames("ready").length > 0, "ready");
    await until(() => peer.frames("mode").length > 0, "mode");
    expect(peer.frames("error")).toEqual([]);
    expect(peer.frames("mode")).toEqual([{ type: "mode", mode: "duplex", reason: null }]);
  });

  it("hands a committed duplex turn with no reply to the normal bot turn on close, lost socket, and revoke, but not after interrupt", async () => {
    for (const how of ["close", "lost", "revoke"] as const) {
      const world = boot();
      const { callId, peer } = await attach(world, { mode: "duplex" });
      control(world, callId, peer, { type: "turn.start", turn: 1 });
      mic(world, callId, peer, 1, 0, pattern(1));
      control(world, callId, peer, { type: "turn.end", turn: 1 });
      await until(() => stored(world).some((row) => row.kind === "user"), "committed");
      if (how === "close") world.calls.closeCall(DEVICE, callId);
      else if (how === "lost") world.calls.lost(callId, peer);
      else world.calls.endDevice(DEVICE);
      await until(() => world.model.chatRequests().length === 1, `${how} handover`);
      expect(world.model.chatRequests()[0]?.messages.at(-1)?.text).toBe("Heard.");
    }
    const interrupted = boot();
    const attached = await attach(interrupted, { mode: "duplex" });
    control(interrupted, attached.callId, attached.peer, { type: "turn.start", turn: 1 });
    mic(interrupted, attached.callId, attached.peer, 1, 0, pattern(1));
    control(interrupted, attached.callId, attached.peer, { type: "turn.end", turn: 1 });
    await until(() => stored(interrupted).some((row) => row.kind === "user"), "committed interrupted");
    interrupted.calls.interrupt(DEVICE, attached.callId, 1);
    interrupted.calls.closeCall(DEVICE, attached.callId);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(interrupted.model.chatRequests()).toEqual([]);
  });

  it("bounds queued microphone audio when the model falls behind real time", async () => {
    const world = boot();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.engine.hold = gate;
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    for (let index = 0; index < 30; index += 1) mic(world, callId, peer, 1, index, pattern(1, 6_400));
    await until(() => world.engine.pushed.length >= 1, "first push");
    await new Promise((resolve) => setTimeout(resolve, 10));
    world.engine.hold = null;
    release();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(world.engine.pushed.length).toBe(10);
  });

  it("builds a bounded Korean persona card with the bot name and summary but no raw recent conversation", async () => {
    const world = boot();
    const base = { conversationId: world.conversationId, authorBotId: null, turnId: null, createdAt: NOW, unread: false } as const;
    for (let index = 0; index < 120; index += 1) {
      insertMessage(world.db, {
        ...base,
        id: `hist-long-${String(index)}`,
        kind: "user",
        text: `Long message ${String(index)} `.repeat(8),
        data: { attachments: [] },
      });
    }
    insertMessage(world.db, { ...base, id: "hist-user", kind: "user", text: "Recent question about tea.", data: { attachments: [] } });
    insertMessage(world.db, {
      ...base,
      id: "hist-reply",
      kind: "assistant",
      authorBotId: "bot-1",
      text: "Recent answer about tea.",
      data: { post: "reply", attachments: [] },
      unread: true,
    });
    insertMessage(world.db, {
      ...base,
      id: "hist-secret",
      kind: "assistant",
      authorBotId: "bot-1",
      text: "Secret card text",
      data: {
        post: "reply",
        attachments: [],
        secret: { label: "API key", reason: "Needs a key", target: "account:acct-1", expiresAt: "2099-01-01T00:00:00.000Z" },
      },
      unread: true,
    });
    insertMessage(world.db, {
      ...base,
      id: "hist-run",
      kind: "assistant",
      authorBotId: "bot-1",
      text: "Run card text",
      data: { post: "reply", attachments: [], run: { command: "echo hi", reason: "Test", binding: "a".repeat(64), approval: "appr-1" } },
      unread: true,
    });
    insertMessage(world.db, { ...base, id: "hist-tool", kind: "step", authorBotId: "bot-1", text: "Tool output line", data: { narration: "Tool output line" } });
    insertMessage(world.db, { ...base, id: "hist-replaced", kind: "user", text: "Replaced message text", data: { attachments: [] } });
    const replacement = insertMessage(world.db, { ...base, id: "hist-new", kind: "user", text: "Current message text", data: { attachments: [] } });
    world.db.prepare("UPDATE messages SET replaced_by = ? WHERE id = 'hist-replaced'").run(replacement.id);
    world.db.prepare("UPDATE conversations SET context_summary = ? WHERE id = ?").run("Summary of earlier tea talk.", world.conversationId);
    await attach(world, { mode: "duplex" });
    const card = world.lifecycle.prepares[0]?.card ?? "";
    expect(card.startsWith("\ub2f9\uc2e0\uc740 \uc544\ub798\uc5d0 \uc124\uba85\ub41c \uc778\ubb3c\uc774\uba70")).toBe(true);
    expect(card).toContain("[\ub2f9\uc2e0\uc758 \uc774\ub984]\nBot");
    expect(card).toContain("\uc778\uc0ac\ub098 \uc790\uae30\uc18c\uac1c\ub97c \ud558\uc9c0 \uc54a\uc73c\uba70");
    expect(card).toContain("\uba3c\uc800 \ub9d0\uc744 \uac78\uc9c0 \uc54a\ub294\ub2e4.");
    expect(card).toContain("Earlier summary:\nSummary of earlier tea talk.");
    expect(card).not.toContain("Recent conversation:");
    expect(card).not.toContain("Recent question about tea.");
    expect(card).not.toContain("Current message text");
    expect(card).not.toContain("Secret card text");
    expect(card).not.toContain("Run card text");
    expect(card).not.toContain("Tool output line");
    expect(card).not.toContain("Replaced message text");
    expect(card.length).toBeLessThanOrEqual(4_000);
  });
  it("stores reply text already sent when the call closes during a duplex reply", async () => {
    const world = boot();
    world.engine.responses.push([loud("Partial answer.")]);
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => stored(world).some((row) => row.kind === "user"), "committed transcript");
    await until(() => peer.frames("reply").some((entry) => entry.text.includes("Partial")), "partial reply");
    world.calls.closeCall(DEVICE, callId);
    await until(() => stored(world).some((row) => row.kind === "assistant" && row.text === "Partial answer."), "stored partial reply");
  });

  it("keeps feeding speech-to-text and the model after the reply starts, and stores the transcript once before its reply", async () => {
    const world = boot();
    world.engine.responses.push([loud("Answer.")], [quiet(), quiet(), quiet(), quiet(), quiet()]);
    world.stt.texts.push("Full question transcript.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1, 640));
    await until(() => peer.frames("speech.start").some((entry) => entry.turn === 1), "answer started");
    mic(world, callId, peer, 1, 1, pattern(2, 640));
    mic(world, callId, peer, 1, 2, pattern(3, 640));
    await until(() => world.engine.pushed.length >= 2, "reply settled");
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(stored(world)).toEqual([]);
    expect(peer.frames("turn.done")).toEqual([]);
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "turn done");
    expect(peer.frames("transcript").filter((entry) => entry.final)).toHaveLength(1);
    expect(peer.frames("transcript").find((entry) => entry.final)).toMatchObject({ text: "Full question transcript.", turn: 1 });
    expect(world.stt.received).toHaveLength(1);
    expect(world.stt.received[0]).toEqual(joinAudio(pattern(1, 640), pattern(2, 640), pattern(3, 640)));
    const rows = stored(world);
    expect(rows.map((row) => [row.kind, row.text])).toEqual([
      ["user", "Full question transcript."],
      ["assistant", "Answer."],
    ]);
    expect(rows[1]?.data["voiceReplyTo"]).toBe(rows[0]?.id);
    expect(peer.replyText(1)).toBe("Answer.");
  });

  it("withdraws an uncommitted turn cancelled while the model is answering", async () => {
    const world = boot();
    world.engine.responses.push([loud("Answering.")], [loud("Late audio.")], [loud("More late.")]);
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    await until(() => peer.replyText(1) === "Answering.", "reply started");
    expect(peer.frames("speech.start").length).toBeGreaterThan(0);
    control(world, callId, peer, { type: "turn.cancel", turn: 1 });
    await until(() => peer.frames("reply.reset").some((entry) => entry.turn === 1), "reply reset");
    await until(() => peer.frames("speech.end").some((entry) => entry.turn === 1), "speech end");
    const audioBefore = peer.audio.length;
    const speechStartsBefore = peer.frames("speech.start").length;
    mic(world, callId, peer, 1, 1, pattern(1));
    mic(world, callId, peer, 0, 2, pattern(0));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(peer.audio).toHaveLength(audioBefore);
    expect(peer.frames("speech.start")).toHaveLength(speechStartsBefore);
    const lastReset = peer.controls.findIndex((entry) => entry.type === "reply.reset");
    expect(peer.controls.slice(lastReset + 1).some((entry) => entry.type === "reply")).toBe(false);
    expect(world.model.chatRequests()).toEqual([]);
    expect(stored(world)).toEqual([]);
    expect(world.stt.received).toEqual([]);
    expect(peer.frames("error")).toEqual([]);
  });

  it("ignores turn.cancel for a committed, unknown, or finished turn and keeps the reply", async () => {
    const world = boot();
    world.engine.responses.push([loud("First answer.")], [quiet(), quiet(), quiet(), quiet(), quiet()]);
    world.stt.texts.push("First question.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    control(world, callId, peer, { type: "turn.start", turn: 1 });
    mic(world, callId, peer, 1, 0, pattern(1));
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => stored(world).some((row) => row.kind === "user"), "committed");
    control(world, callId, peer, { type: "turn.cancel", turn: 1 });
    mic(world, callId, peer, 0, 1, pattern(1));
    await until(() => peer.frames("turn.done").some((entry) => entry.turn === 1), "turn done");
    expect(stored(world).map((row) => [row.kind, row.text])).toEqual([
      ["user", "First question."],
      ["assistant", "First answer."],
    ]);
    expect(peer.frames("error")).toEqual([]);
    expect(peer.frames("reply.reset")).toEqual([]);
    control(world, callId, peer, { type: "turn.cancel", turn: 99 });
    control(world, callId, peer, { type: "turn.cancel", turn: 1 });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(peer.frames("error")).toEqual([]);
    expect(peer.closedWith).toBeNull();
    expect(peer.isOpen()).toBe(true);
  });

  it("clears the lookback buffer on every turn.cancel, including committed and unknown turns", async () => {
    const world = boot();
    world.stt.texts.push("After unknown.", "After committed.");
    const { callId, peer } = await attach(world, { mode: "duplex" });
    const stale1 = pattern(6, 640);
    const spoken1 = pattern(7, 640);
    const stale2 = pattern(8, 640);
    const spoken2 = pattern(9, 640);
    mic(world, callId, peer, 0, 0, stale1);
    control(world, callId, peer, { type: "turn.cancel", turn: 99 });
    control(world, callId, peer, { type: "turn.start", turn: 1, lookbackMs: 1_000 });
    mic(world, callId, peer, 1, 1, spoken1);
    control(world, callId, peer, { type: "turn.end", turn: 1 });
    await until(() => stored(world).some((row) => row.kind === "user"), "first stored");
    mic(world, callId, peer, 0, 2, stale2);
    control(world, callId, peer, { type: "turn.cancel", turn: 1 });
    control(world, callId, peer, { type: "turn.start", turn: 2, lookbackMs: 1_000 });
    mic(world, callId, peer, 2, 3, spoken2);
    control(world, callId, peer, { type: "turn.end", turn: 2 });
    await until(() => world.stt.received.length >= 2, "second transcribed");
    expect(world.stt.received[0]).toEqual(spoken1);
    expect(world.stt.received[1]).toEqual(spoken2);
  });
});
