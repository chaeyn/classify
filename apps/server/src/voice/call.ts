import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  parseJson,
  parseVoiceCallClientFrame,
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  VOICE_CALL_AUDIO_KIND_SPEECH,
  VOICE_CALL_AUDIO_MAX_BYTES,
  VOICE_CALL_CONTROL_MAX_BYTES,
  VOICE_CALL_DUPLEX_LOOKBACK_DEFAULT_MS,
  VOICE_CALL_DUPLEX_LOOKBACK_MAX_MS,
  VOICE_CALL_DUPLEX_SPEECH_RATE,
  VOICE_CALL_PATH_PREFIX,
  VOICE_CALL_SEND_HIGH_WATER_BYTES,
  VOICE_CALL_TURN_AUDIO_MAX_BYTES,
  VOICE_CALL_WS_MAX_PAYLOAD,
  voiceCallTicketOf,
  type EventFrame,
  type VoiceCallClientFrame,
  type VoiceCallErrorCode,
  type VoiceCallMode,
  type VoiceCallOpenParams,
  type VoiceCallOpenResult,
  type VoiceCallPhase,
  type VoiceCallServerFrame,
} from "@chaeyn/classify-protocol";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { providerAccountFor, type AccountLog } from "../accounts/accounts.js";
import { readBot, readConversation } from "../bots/bots.js";
import { soulScope } from "../bots/soul.js";
import { readDevice } from "../devices/devices.js";
import { newestSeq } from "../db/database.js";
import { text } from "../db/rows.js";
import { withSummary } from "../loop/context.js";
import { startSpokenTurn, type LoopHost, type ProviderSource } from "../loop/engine.js";
import { backgroundTarget } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import type { Subscriber } from "../protocol/hub.js";
import { Cancelled, safeMessage, type ModelRequest, type ModelTool } from "../providers/index.js";
import { createTicketStore, type TicketStore } from "../terminal/tickets.js";
import { meteredStream } from "../usage/model-usage.js";
import { LiveDecoder, liveEngineOf } from "./live.js";
import { noEngineError, readyEngines, speak, survey, transcribe, type SttEngine, type Transcript, type TtsEngine } from "./registry.js";
import { duplexNotice, handoverAnnouncement, spokenHistory } from "./call-context.js";
import { clearPendingTranscript, pendingTranscript, pendingWaitingFor, storeAssistantMessage, storeCallRecap, storeTranscript } from "./call-store.js";
import { speakableSentences, splitSpeakableStream } from "./speakable.js";
import {
  DUPLEX_MESSAGES,
  type DuplexLifecycle,
  type DuplexOutputFrame,
  type DuplexSpeechEngine,
} from "./duplex-lifecycle.js";
import {
  VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES,
  VOICE_CALL_DUPLEX_SETTLE_FRAMES,
  isQuietDuplexOutput,
  needsBotTurn,
} from "./duplex-call.js";

export { VOICE_CALL_HANDOVER_ANNOUNCEMENT } from "./call-context.js";
const HANDOVER_TOOL_NAME = "handover";
const HANDOVER_TOOL: ModelTool = {
  name: HANDOVER_TOOL_NAME,
  description: "Hand this spoken request to the bot's normal turn so it can use tools, permissions, or a longer answer.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};
const SPOKEN_MAX_TOKENS = 300;
const REPLY_PIECE_CHARS = 750;
const CLOSE_HANDSHAKE_MS = 1_000;
const MAX_QUEUED_FRAMES = 16;
const SOCKET_DRAIN_MS = 10;
const INTERRUPT_WAIT_MS = 2_000;
const CANCEL_BATCH_MS = 10;
const RECAP_POLL_MS = 10;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

export interface VoiceCallPeer {
  isOpen(): boolean;
  sendControl(text: string): void;
  sendAudio(data: Uint8Array): void;
  bufferedBytes(): number;
  waitForWritable(signal: AbortSignal): Promise<void>;
  close(code: number, reason: string): void;
}

interface VoiceCallGrant {
  readonly device: string;
  readonly call: string;
}

export interface VoiceCalls {
  open(deviceId: string, params: VoiceCallOpenParams): VoiceCallOpenResult;
  interrupt(deviceId: string, callId: string, turn: number): void;
  closeCall(deviceId: string, callId: string): void;
  endDevice(deviceId: string): void;
  redeemTicket(ticket: string): VoiceCallGrant | null;
  bind(grant: VoiceCallGrant, peer: VoiceCallPeer): boolean;
  receive(callId: string, peer: VoiceCallPeer, isBinary: boolean, data: Uint8Array): void;
  lost(callId: string, peer: VoiceCallPeer): void;
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  shutdown(): Promise<void>;
}

export interface VoiceCallDuplex {
  readonly lifecycle: DuplexLifecycle;
  readonly card: (host: LoopHost, botId: string, conversationId: string) => string;
  readonly route?: (transcript: string) => boolean;
  readonly notice?: (language: string | null, transcript: string) => string;
}

export interface VoiceCallOptions {
  readonly host: () => LoopHost;
  readonly stt: readonly SttEngine[];
  readonly tts: readonly TtsEngine[];
  readonly chosen: () => ReadonlySet<string>;
  readonly now?: () => Date;
  readonly log?: AccountLog;
  readonly maxTurnAudioBytes?: number;
  readonly sendHighWaterBytes?: number;
  readonly interruptWaitMs?: number;
  readonly duplex?: VoiceCallDuplex;
}

interface SpeechState {
  readonly abort: AbortController;
  pending: string;
  segmentOpen: boolean;
  segmentRate: number | null;
  failed: boolean;
  withdrawn: boolean;
  done: Promise<void> | null;
}

interface CallTurnState {
  readonly number: number;
  readonly call: ActiveCall;
  readonly replyAbort: AbortController;
  readonly speeches: SpeechState[];
  speechQueue: Promise<void>;
  replySpeech: SpeechState | null;
  beforeDone: Promise<void>;
  sttAbort: AbortController | null;
  chunks: Uint8Array[];
  sttBytes: number;
  listening: boolean;
  transcriptStarted: boolean;
  ownResolved: boolean;
  ownText: string;
  ownCancelled: boolean;
  mergedInto: number | null;
  committed: boolean;
  deferTimer: ReturnType<typeof setTimeout> | null;
  preCommit: Promise<void>;
  live: LiveDecoder | null;
  userMessageId: string | null;
  botTurnId: string | null;
  botWatch: (() => void) | null;
  speechSeq: number;
  replyText: string;
  replySent: boolean;
  streamedReply: boolean;
  ttsErrorSent: boolean;
  phase: VoiceCallPhase | null;
  handoverStarted: boolean;
  cancelled: boolean;
}

interface QueuedFrame {
  readonly isBinary: boolean;
  readonly data: Uint8Array;
}

type DuplexRunState = "idle" | "replying" | "withholding" | "muted";

interface DuplexReplyState {
  readonly turn: number;
  text: string;
  sentText: boolean;
  speechOpen: boolean;
  seq: number;
  withdrawn: boolean;
  stored: boolean;
  delegated: boolean;
  userMessageId: string | null;
  committedWords: string;
}

interface DuplexLookbackEntry {
  data: Uint8Array;
  consumed: boolean;
}

interface DuplexRun {
  readonly engine: DuplexSpeechEngine;
  state: DuplexRunState;
  owner: number | null;
  quiet: number;
  requireNewerThan: number;
  queue: Promise<void>;
  pendingBytes: number;
  lookback: DuplexLookbackEntry[];
  early: DuplexOutputFrame[];
  readonly replies: Map<number, DuplexReplyState>;
  readonly delegatedTurns: Set<number>;
  stopped: boolean;
}

const LOOKBACK_BYTES_PER_MS = 32;
const DUPLEX_MAX_LAG_BYTES = 64_000;
const DUPLEX_EARLY_MAX_FRAMES = 15;
const LOOKBACK_BYTES_MAX = VOICE_CALL_DUPLEX_LOOKBACK_MAX_MS * LOOKBACK_BYTES_PER_MS;

interface CommittedEntry {
  readonly messageId: string;
  settled: boolean;
  promise: Promise<void>;
}

interface ActiveCall {
  readonly id: string;
  readonly device: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly language: string | null;
  readonly ticketExpiresAt: number;
  readonly requestedMode: VoiceCallMode;
  readonly startedAt: Date;
  endedAt: Date | null;
  mode: VoiceCallMode;
  duplex: DuplexRun | null;
  peer: VoiceCallPeer | null;
  initializing: boolean;
  queuedFrames: QueuedFrame[];
  queuedBytes: number;
  readyStt: readonly SttEngine[];
  readyTts: readonly TtsEngine[];
  warmRelease: (() => void) | null;
  ended: boolean;
  readonly closeAbort: AbortController;
  newestStarted: number;
  newestInterrupted: number;
  readonly turns: Map<number, CallTurnState>;
  readonly pending: CallTurnState[];
  readonly committed: Map<string, CommittedEntry>;
  recapWritten: boolean;
  commitTimer: ReturnType<typeof setTimeout> | null;
  controlTail: Promise<void>;
  controlWaiting: number;
}

type EndReason = "close" | "lost" | "revoked" | "failed" | "shutdown" | "expired";

export function createVoiceCalls(options: VoiceCallOptions): VoiceCalls {
  const maxTurnAudioBytes = options.maxTurnAudioBytes ?? VOICE_CALL_TURN_AUDIO_MAX_BYTES;
  const sendHighWaterBytes = options.sendHighWaterBytes ?? VOICE_CALL_SEND_HIGH_WATER_BYTES;
  const interruptWaitMs = options.interruptWaitMs ?? INTERRUPT_WAIT_MS;
  const clock = options.now ?? (() => new Date());
  const tickets: TicketStore<VoiceCallGrant> = createTicketStore<VoiceCallGrant>(clock);
  const callsById = new Map<string, ActiveCall>();
  const callsByDevice = new Map<string, string>();
  const duplexReleases = new Set<Promise<unknown>>();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: VOICE_CALL_WS_MAX_PAYLOAD, perMessageDeflate: false });
  const clients = new Set<WebSocket>();
  sockets.on("error", () => undefined);
  let closing: Promise<void> | undefined;

  const hostOf = (): LoopHost => options.host();

  function newCall(
    id: string,
    device: string,
    conversationId: string,
    botId: string,
    language: string | null,
    ticketExpiresAt: number,
    requestedMode: VoiceCallMode,
    startedAt: Date,
  ): ActiveCall {
    return {
      id,
      device,
      conversationId,
      botId,
      language,
      ticketExpiresAt,
      requestedMode,
      startedAt,
      endedAt: null,
      mode: "default",
      duplex: null,
      peer: null,
      initializing: false,
      queuedFrames: [],
      queuedBytes: 0,
      readyStt: [],
      readyTts: [],
      warmRelease: null,
      ended: false,
      closeAbort: new AbortController(),
      newestStarted: -1,
      newestInterrupted: -1,
      turns: new Map(),
      pending: [],
      committed: new Map(),
      recapWritten: false,
      commitTimer: null,
      controlTail: Promise.resolve(),
      controlWaiting: 0,
    };
  }

  function newTurnState(call: ActiveCall, number: number): CallTurnState {
    const sttAbort = new AbortController();
    const turn: CallTurnState = {
      number,
      call,
      replyAbort: new AbortController(),
      speeches: [],
      speechQueue: Promise.resolve(),
      replySpeech: null,
      beforeDone: Promise.resolve(),
      sttAbort,
      chunks: [],
      sttBytes: 0,
      listening: true,
      transcriptStarted: false,
      ownResolved: false,
      ownText: "",
      ownCancelled: false,
      mergedInto: null,
      committed: false,
      deferTimer: null,
      preCommit: Promise.resolve(),
      live: null,
      userMessageId: null,
      botTurnId: null,
      botWatch: null,
      speechSeq: 0,
      replyText: "",
      replySent: false,
      streamedReply: false,
      ttsErrorSent: false,
      phase: null,
      handoverStarted: false,
      cancelled: false,
    };
    const engine = liveEngineOf(call.readyStt);
    if (engine !== null) {
      turn.live = new LiveDecoder({
        engine,
        language: call.language,
        signal: sttAbort.signal,
        log: options.log,
        onPartial: (value) => {
          if (value.length > 0 && !call.ended && !turn.ownCancelled && !turn.cancelled) {
            void sendTurnControl(turn, { type: "transcript", turn: turn.number, text: value, final: false });
            duplexRoutePartial(call, turn, value);
          }
        },
      });
    }
    return turn;
  }

  function sendFloorOf(call: ActiveCall): number {
    return Math.max(call.newestStarted, call.newestInterrupted);
  }

  function isStaleAudioTurn(call: ActiveCall, turn: number): boolean {
    return turn < sendFloorOf(call);
  }

  function canSendControl(turn: CallTurnState): boolean {
    const call = turn.call;
    return !call.ended && call.peer !== null && !turn.cancelled;
  }

  const callEnded = (call: ActiveCall): boolean => call.ended;
  const callPeer = (call: ActiveCall): VoiceCallPeer | null => call.peer;
  const cancelledTurn = (turn: CallTurnState): boolean => turn.cancelled;
  const speechAborted = (speech: SpeechState): boolean => speech.abort.signal.aborted;
  const hasSpeechFailed = (speech: SpeechState): boolean => speech.failed;
  const replyAborted = (turn: CallTurnState): boolean => turn.replyAbort.signal.aborted;

  function failureMessage(error: unknown, fallback: string): string {
    const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    const safe = safeMessage(raw);
    return safe.length > 0 ? safe : fallback;
  }

  function defaultFailureMessage(code: VoiceCallErrorCode): string {
    switch (code) {
      case "no_stt":
        return "No speech-to-text engine is ready.";
      case "no_tts":
        return "No text-to-speech engine is ready.";
      case "stt_failed":
        return "Speech recognition failed.";
      case "tts_failed":
        return "Speech playback failed.";
      case "model_failed":
        return "The reply model failed.";
      case "failed":
        return "The voice call failed.";
    }
  }

  function detachBotWatch(turn: CallTurnState): void {
    const stop = turn.botWatch;
    turn.botWatch = null;
    if (stop !== null) stop();
  }

  function abortSpeech(turn: CallTurnState): void {
    for (const speech of turn.speeches) speech.abort.abort();
  }

  function clearDefer(turn: CallTurnState): void {
    if (turn.deferTimer !== null) {
      clearTimeout(turn.deferTimer);
      turn.deferTimer = null;
    }
  }

  function sealLive(turn: CallTurnState): void {
    const live = turn.live;
    turn.live = null;
    live?.seal();
  }

  function stopTurnForEnd(turn: CallTurnState): void {
    turn.listening = false;
    turn.chunks.length = 0;
    turn.sttBytes = 0;
    if (turn.sttAbort !== null) {
      turn.sttAbort.abort();
      turn.sttAbort = null;
    }
    sealLive(turn);
    clearDefer(turn);
    abortSpeech(turn);
    detachBotWatch(turn);
  }

  function closeCodeOf(how: EndReason): readonly [number, string] {
    switch (how) {
      case "close":
        return [1000, "closed"];
      case "lost":
        return [1000, "disconnected"];
      case "revoked":
        return [1008, "revoked"];
      case "failed":
        return [1008, "failed"];
      case "shutdown":
        return [1001, "going away"];
      case "expired":
        return [1000, "expired"];
    }
  }

  function handOverOnShutdown(call: ActiveCall): void {
    let host: LoopHost;
    try {
      host = hostOf();
    } catch {
      return;
    }
    for (const turn of [...call.turns.values()]) {
      if (!turn.committed || turn.botTurnId !== null || turn.userMessageId === null) continue;
      if (!pendingTranscript(host.db, turn.userMessageId)) continue;
      turn.replyAbort.abort();
      try {
        const started = startSpokenTurn(host, { conversationId: call.conversationId, messageId: turn.userMessageId });
        turn.botTurnId = started.turn;
      } catch {
        continue;
      }
    }
  }

  function endCall(call: ActiveCall, how: EndReason): void {
    if (call.ended) return;
    call.ended = true;
    call.endedAt = clock();
    endDuplex(call, how);
    if (how === "shutdown") handOverOnShutdown(call);
    if (callsById.get(call.id) === call) callsById.delete(call.id);
    if (callsByDevice.get(call.device) === call.id) callsByDevice.delete(call.device);
    call.closeAbort.abort();
    if (call.commitTimer !== null) {
      clearTimeout(call.commitTimer);
      call.commitTimer = null;
    }
    for (const turn of call.pending) {
      turn.cancelled = true;
      turn.ownCancelled = true;
      turn.ownResolved = true;
      turn.ownText = "";
    }
    call.pending.length = 0;
    for (const turn of [...call.turns.values()]) stopTurnForEnd(turn);
    call.turns.clear();
    call.queuedFrames.length = 0;
    call.queuedBytes = 0;
    const release = call.warmRelease;
    call.warmRelease = null;
    release?.();
    const peer = call.peer;
    call.peer = null;
    if (peer !== null) {
      const [code, reason] = closeCodeOf(how);
      peer.close(code, reason);
    }
    options.log?.("info", "voice-call", { outcome: how });
    finishRecap(call);
  }

  function committedTurnRunning(host: LoopHost, messageId: string): boolean {
    const row = host.db
      .prepare(
        `SELECT 1 AS found FROM turns
         WHERE status = 'running'
           AND (id = (SELECT turn_id FROM messages WHERE id = ?) OR json_extract(team, '$.post') = ?)
         LIMIT 1`,
      )
      .get(messageId, messageId);
    return row !== undefined;
  }

  function recapReadySync(call: ActiveCall, host: LoopHost): boolean {
    for (const entry of call.committed.values()) {
      if (!entry.settled || committedTurnRunning(host, entry.messageId)) return false;
    }
    return true;
  }

  function writeRecap(call: ActiveCall): void {
    if (call.recapWritten) return;
    call.recapWritten = true;
    if (call.committed.size === 0 || call.endedAt === null) return;
    let host: LoopHost;
    try {
      host = hostOf();
    } catch {
      return;
    }
    try {
      storeCallRecap(host, {
        conversationId: call.conversationId,
        botId: call.botId,
        callId: call.id,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        committedMessageIds: [...call.committed.keys()],
      });
    } catch {
      options.log?.("error", "voice-call", { outcome: "recap-failed" });
    }
  }

  async function writeRecapAfterSettle(call: ActiveCall): Promise<void> {
    try {
      await Promise.all([...call.committed.values()].map((entry) => entry.promise));
      for (;;) {
        let host: LoopHost;
        try {
          host = hostOf();
        } catch {
          return;
        }
        if (![...call.committed.keys()].some((messageId) => committedTurnRunning(host, messageId))) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, RECAP_POLL_MS);
          timer.unref();
        });
      }
      writeRecap(call);
    } catch {
      options.log?.("error", "voice-call", { outcome: "recap-failed" });
    }
  }

  function finishRecap(call: ActiveCall): void {
    if (call.recapWritten) return;
    if (call.committed.size === 0) {
      call.recapWritten = true;
      return;
    }
    let ready: boolean;
    try {
      ready = recapReadySync(call, hostOf());
    } catch {
      ready = false;
    }
    if (ready) writeRecap(call);
    else void writeRecapAfterSettle(call);
  }

  function fatalFailure(call: ActiveCall, code: VoiceCallErrorCode, message: string): void {
    const peer = call.peer;
    if (peer !== null && peer.isOpen()) {
      const frame: VoiceCallServerFrame = {
        type: "error",
        turn: null,
        code,
        message: failureMessage(message, defaultFailureMessage(code)),
        fatal: true,
      };
      try {
        peer.sendControl(JSON.stringify(frame));
      } catch {
        endCall(call, "failed");
        return;
      }
    }
    endCall(call, "failed");
  }

  async function waitWritable(call: ActiveCall, signal: AbortSignal): Promise<boolean> {
    for (;;) {
      const peer = call.peer;
      if (peer === null || call.ended || !peer.isOpen() || signal.aborted) return false;
      if (peer.bufferedBytes() <= sendHighWaterBytes) return true;
      await peer.waitForWritable(signal);
    }
  }

  function sendControlInOrder(call: ActiveCall, allowed: () => boolean, frame: VoiceCallServerFrame): Promise<boolean> {
    if (!allowed()) return Promise.resolve(false);
    const deliver = (): boolean => {
      const peer = call.peer;
      if (peer === null || !allowed()) return false;
      try {
        peer.sendControl(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    };
    const peer = call.peer;
    if (call.controlWaiting === 0 && peer !== null && peer.isOpen() && peer.bufferedBytes() <= sendHighWaterBytes) {
      return Promise.resolve(deliver());
    }
    call.controlWaiting += 1;
    const sent = call.controlTail.then(async () => {
      const writable = await waitWritable(call, call.closeAbort.signal);
      call.controlWaiting -= 1;
      return writable && deliver();
    });
    call.controlTail = sent.then(() => undefined);
    return sent;
  }

  function sendCallControl(call: ActiveCall, frame: VoiceCallServerFrame): Promise<boolean> {
    return sendControlInOrder(call, () => !call.ended && call.peer !== null, frame);
  }

  function sendTurnControl(turn: CallTurnState, frame: VoiceCallServerFrame): Promise<boolean> {
    return sendControlInOrder(turn.call, () => canSendControl(turn), frame);
  }

  async function sendTurnAudio(turn: CallTurnState, speech: SpeechState, frame: Uint8Array): Promise<boolean> {
    if (!canSendControl(turn) || isStaleAudioTurn(turn.call, turn.number)) return false;
    const call = turn.call;
    const signal = AbortSignal.any([call.closeAbort.signal, speech.abort.signal]);
    const writable = await waitWritable(call, signal);
    if (!writable || !canSendControl(turn) || isStaleAudioTurn(call, turn.number)) return false;
    const peer = call.peer;
    if (peer === null) return false;
    try {
      peer.sendAudio(frame);
      return true;
    } catch {
      return false;
    }
  }

  async function setTurnPhase(turn: CallTurnState, phase: VoiceCallPhase): Promise<boolean> {
    if (turn.phase === phase) return true;
    const sent = await sendTurnControl(turn, { type: "state", turn: turn.number, phase });
    if (sent) turn.phase = phase;
    return sent;
  }

  function newSpeech(turn: CallTurnState): SpeechState {
    const speech: SpeechState = {
      abort: new AbortController(),
      pending: "",
      segmentOpen: false,
      segmentRate: null,
      failed: false,
      withdrawn: false,
      done: null,
    };
    turn.speeches.push(speech);
    return speech;
  }

  function queueSpeechTask(turn: CallTurnState, task: () => Promise<void> | void): Promise<void> {
    const next = turn.speechQueue.then(task).catch(() => undefined);
    turn.speechQueue = next;
    return next;
  }

  function speechEnqueue(turn: CallTurnState, speech: SpeechState, sentences: readonly string[]): void {
    for (const sentence of sentences) {
      void queueSpeechTask(turn, () => synthesizeSentence(turn, speech, sentence));
    }
  }

  function speechPushText(turn: CallTurnState, speech: SpeechState, value: string): void {
    if (speechAborted(speech) || hasSpeechFailed(speech) || speech.withdrawn) return;
    speech.pending += value;
    const part = splitSpeakableStream(speech.pending);
    speech.pending = part.rest;
    speechEnqueue(turn, speech, part.sentences);
  }

  function speechFlush(turn: CallTurnState, speech: SpeechState): void {
    if (speechAborted(speech) || hasSpeechFailed(speech) || speech.withdrawn) return;
    if (speech.pending.trim().length === 0) {
      speech.pending = "";
      return;
    }
    const sentences = speakableSentences(speech.pending);
    speech.pending = "";
    speechEnqueue(turn, speech, sentences);
  }

  async function closeSpeechSegment(turn: CallTurnState, speech: SpeechState): Promise<void> {
    if (!speech.segmentOpen) return;
    speech.segmentOpen = false;
    speech.segmentRate = null;
    await sendTurnControl(turn, { type: "speech.end", turn: turn.number });
  }

  function speechDone(turn: CallTurnState, speech: SpeechState): Promise<void> {
    if (speech.done === null) {
      speech.done = queueSpeechTask(turn, () => closeSpeechSegment(turn, speech));
    }
    return speech.done;
  }

  function withdrawSpeech(turn: CallTurnState, speech: SpeechState): void {
    if (speech.withdrawn || speechAborted(speech) || hasSpeechFailed(speech)) return;
    speech.withdrawn = true;
    speech.pending = "";
    void speechDone(turn, speech);
  }

  async function speechFailed(turn: CallTurnState, speech: SpeechState, error: unknown): Promise<void> {
    if (hasSpeechFailed(speech) || turn.ttsErrorSent || turn.cancelled) return;
    speech.failed = true;
    turn.ttsErrorSent = true;
    await sendTurnControl(turn, {
      type: "error",
      turn: turn.number,
      code: "tts_failed",
      message: failureMessage(error, defaultFailureMessage("tts_failed")),
      fatal: false,
    });
    speech.abort.abort();
  }

  async function openSpeechSegment(turn: CallTurnState, speech: SpeechState, rate: number): Promise<boolean> {
    if (speech.segmentOpen && speech.segmentRate === rate) return true;
    if (speech.segmentOpen) await closeSpeechSegment(turn, speech);
    if (!canSendControl(turn) || speechAborted(speech) || hasSpeechFailed(speech)) return false;
    const phase = await setTurnPhase(turn, "speaking");
    if (!phase) return false;
    const opened = await sendTurnControl(turn, { type: "speech.start", turn: turn.number, rate });
    if (!opened) return false;
    speech.segmentOpen = true;
    speech.segmentRate = rate;
    return true;
  }

  async function synthesizeSentence(turn: CallTurnState, speech: SpeechState, sentence: string): Promise<void> {
    if (speechAborted(speech) || hasSpeechFailed(speech) || speech.withdrawn || turn.cancelled) return;
    if (!canSendControl(turn)) return;
    const call = turn.call;
    const signal = AbortSignal.any([speech.abort.signal, call.closeAbort.signal]);
    let chunks;
    try {
      chunks = await speak(call.readyTts, sentence, { signal }, options.log);
    } catch (error) {
      if (speechAborted(speech) || cancelledTurn(turn) || callEnded(call)) return;
      await speechFailed(turn, speech, error);
      return;
    }
    if (speechAborted(speech) || hasSpeechFailed(speech) || cancelledTurn(turn) || callEnded(call)) return;
    for (const chunk of chunks) {
      if (speechAborted(speech) || hasSpeechFailed(speech) || cancelledTurn(turn)) return;
      if (!Number.isInteger(chunk.rate) || chunk.rate < 8_000 || chunk.rate > 192_000) {
        await speechFailed(turn, speech, "the text-to-speech engine returned an invalid sample rate");
        return;
      }
      const pcm = chunk.audio.byteLength % 2 === 0 ? chunk.audio : chunk.audio.subarray(0, chunk.audio.byteLength - 1);
      let at = 0;
      while (at < pcm.byteLength) {
        if (speechAborted(speech) || hasSpeechFailed(speech) || cancelledTurn(turn) || !canSendControl(turn)) return;
        const size = Math.min(VOICE_CALL_AUDIO_MAX_BYTES, pcm.byteLength - at);
        const even = size - (size % 2);
        if (even <= 0) break;
        const opened = await openSpeechSegment(turn, speech, chunk.rate);
        if (!opened) return;
        const audio = pcm.subarray(at, at + even);
        const frame = encodeVoiceCallAudioFrame({
          kind: VOICE_CALL_AUDIO_KIND_SPEECH,
          turn: turn.number,
          seq: turn.speechSeq,
          audio,
        });
        turn.speechSeq += 1;
        await sendTurnAudio(turn, speech, frame);
        at += even;
      }
    }
  }

  function replySpeechOf(turn: CallTurnState): SpeechState {
    if (turn.replySpeech === null) turn.replySpeech = newSpeech(turn);
    return turn.replySpeech;
  }

  async function emitReplyText(turn: CallTurnState, value: string): Promise<void> {
    if (value.length === 0 || turn.cancelled) return;
    turn.replyText += value;
    if (canSendControl(turn)) {
      for (let at = 0; at < value.length; at += REPLY_PIECE_CHARS) {
        const piece = value.slice(at, at + REPLY_PIECE_CHARS);
        if (await sendTurnControl(turn, { type: "reply", turn: turn.number, text: piece })) {
          turn.replySent = true;
          turn.streamedReply = true;
        }
      }
    }
    if (!turn.call.ended) {
      const speech = replySpeechOf(turn);
      if (!speechAborted(speech) && !hasSpeechFailed(speech)) speechPushText(turn, speech, value);
    }
  }

  function withdrawReply(turn: CallTurnState): Promise<void> {
    turn.replyText = "";
    let reset: Promise<void> = Promise.resolve();
    if (turn.streamedReply) {
      turn.streamedReply = false;
      reset = sendTurnControl(turn, { type: "reply.reset", turn: turn.number }).then(() => undefined);
    }
    const speech = turn.replySpeech;
    turn.replySpeech = null;
    if (speech !== null) withdrawSpeech(turn, speech);
    return reset;
  }

  async function reconcileReply(turn: CallTurnState, storedText: string): Promise<void> {
    if (storedText === turn.replyText) return;
    if (storedText.startsWith(turn.replyText)) {
      await emitReplyText(turn, storedText.slice(turn.replyText.length));
      return;
    }
    await withdrawReply(turn);
    if (storedText.length > 0) await emitReplyText(turn, storedText);
  }

  function cleanupTurn(turn: CallTurnState): void {
    const run = turn.call.duplex;
    if (run !== null && run.delegatedTurns.has(turn.number)) {
      run.delegatedTurns.delete(turn.number);
      if (run.state === "muted" && turn.call.mode === "duplex") {
        run.state = "withholding";
        run.owner = null;
        run.quiet = 0;
        run.requireNewerThan = Math.max(run.requireNewerThan, turn.number);
      }
    }
    detachBotWatch(turn);
    turn.listening = false;
    turn.chunks.length = 0;
    turn.sttBytes = 0;
    if (turn.sttAbort !== null) {
      turn.sttAbort.abort();
      turn.sttAbort = null;
    }
    sealLive(turn);
    clearDefer(turn);
    abortSpeech(turn);
    const call = turn.call;
    if (call.turns.get(turn.number) === turn) call.turns.delete(turn.number);
    const index = call.pending.indexOf(turn);
    if (index !== -1) call.pending.splice(index, 1);
  }

  async function finishTurn(turn: CallTurnState): Promise<void> {
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    if (!canSendControl(turn)) {
      cleanupTurn(turn);
      return;
    }
    await turn.beforeDone;
    if (cancelledTurn(turn) || !canSendControl(turn)) {
      cleanupTurn(turn);
      return;
    }
    const host = hostOf();
    const waitingFor = pendingWaitingFor(host, turn.call.conversationId);
    await sendTurnControl(turn, { type: "turn.done", turn: turn.number, waitingFor });
    cleanupTurn(turn);
  }

  async function failTurn(turn: CallTurnState, code: VoiceCallErrorCode, error: unknown): Promise<void> {
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    abortSpeech(turn);
    await withdrawReply(turn);
    if (canSendControl(turn)) {
      const host = hostOf();
      const message = failureMessage(error, defaultFailureMessage(code));
      const sent = await sendTurnControl(turn, { type: "error", turn: turn.number, code, message, fatal: false });
      if (sent) clearPendingTranscript(host.db, turn.userMessageId);
      const waitingFor = pendingWaitingFor(host, turn.call.conversationId);
      await sendTurnControl(turn, { type: "turn.done", turn: turn.number, waitingFor });
    }
    cleanupTurn(turn);
  }

  function spokenSystemPrompt(host: LoopHost, call: ActiveCall): string {
    const bot = readBot(host.db, call.botId);
    const parts = [
      "You answer a person's spoken message during a voice call.",
      "Reply in one or two short sentences, in the person's language, with plain text that a speech engine can read.",
      "You have one tool, handover. Call handover instead of answering when the request needs the bot's normal turn, tools, permissions, approvals, memory, files, the web, or a Worker, or when it needs more than a short spoken answer.",
      "Do not call handover for small talk, quick facts, or simple questions you can answer briefly.",
    ];
    if (bot !== null) parts.push(`Bot name: ${bot.name}`);
    if (host.dataDir !== undefined && bot !== null) {
      try {
        const scope = soulScope(host.dataDir, call.botId, bot.name, "");
        if (scope.length > 0) parts.push(`Bot description:\n${scope.slice(0, 2000)}`);
      } catch {} // oxlint-disable-line no-empty
    }
    return parts.join("\n");
  }

  function isCancelledError(error: unknown): boolean {
    return error instanceof Cancelled || (error instanceof Error && (error.name === "Cancelled" || error.name === "AbortError"));
  }

  async function finishBotTurn(turn: CallTurnState, botTurnId: string): Promise<void> {
    const call = turn.call;
    const host = hostOf();
    const row = host.db
      .prepare(
        `SELECT text FROM messages
         WHERE turn_id = ? AND kind = 'assistant' AND replaced_by IS NULL
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(botTurnId);
    if (row !== undefined) await reconcileReply(turn, text(row, "text"));
    const speech = turn.replySpeech;
    if (speech !== null) {
      speechFlush(turn, speech);
      await speechDone(turn, speech);
    }
    await turn.speechQueue;
    if (cancelledTurn(turn) || callEnded(call)) return;
    const turnRow = host.db.prepare("SELECT status, error FROM turns WHERE id = ?").get(botTurnId);
    const status = turnRow === undefined ? "error" : text(turnRow, "status");
    if (status === "done") {
      await finishTurn(turn);
      return;
    }
    if (status === "error") {
      await failTurn(turn, "model_failed", turnRow === undefined ? "The bot turn failed." : (text(turnRow, "error") || "The bot turn failed."));
      return;
    }
    await failTurn(turn, "failed", "The bot turn stopped.");
  }

  async function watchBotTurn(turn: CallTurnState, botTurnId: string): Promise<void> {
    const call = turn.call;
    const host = hostOf();
    let chain: Promise<void> = Promise.resolve();
    let stopped = false;
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      host.hub.remove(subscriber);
      if (turn.botWatch === stop) turn.botWatch = null;
      resolveDone();
    };
    const onFrame = async (frame: EventFrame): Promise<void> => {
      if (stopped || turn.cancelled) return;
      if (frame.event === "message.delta") {
        if (frame.data.conversation !== call.conversationId || frame.data.turn !== botTurnId) return;
        if (!canSendControl(turn)) return;
        await emitReplyText(turn, frame.data.text);
        return;
      }
      if (frame.event === "message") {
        const message = frame.data;
        if (message.conversation !== call.conversationId || message.turn !== botTurnId) return;
        if (message.kind === "step" && message.narration !== null) await withdrawReply(turn);
        return;
      }
      if (frame.event === "turn" && frame.data.id === botTurnId) {
        const row = host.db.prepare("SELECT status FROM turns WHERE id = ?").get(botTurnId);
        if (row === undefined || text(row, "status") !== "running") {
          await finishBotTurn(turn, botTurnId);
          stop();
        }
      }
    };
    const subscriber: Subscriber = {
      device: `voice-call:${call.id}`,
      sentSeq: newestSeq(host.db),
      send: (frame) => {
        chain = chain.then(() => onFrame(frame)).catch(() => undefined);
      },
      close: () => undefined,
    };
    turn.botWatch = stop;
    host.hub.add(subscriber);
    await done;
    await chain;
  }

  async function startHandover(turn: CallTurnState, transcript: string, notice?: string): Promise<void> {
    const call = turn.call;
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    const reset = withdrawReply(turn);
    let announcement: SpeechState | null = null;
    if (canSendControl(turn) && !isStaleAudioTurn(call, turn.number)) {
      void queueSpeechTask(turn, () => reset);
      announcement = newSpeech(turn);
      speechPushText(turn, announcement, notice ?? handoverAnnouncement(call.language, transcript));
      speechFlush(turn, announcement);
    }
    const host = hostOf();
    let started: { readonly turn: string };
    try {
      if (turn.userMessageId === null) throw new MethodError("conflict", "the spoken message is missing");
      started = startSpokenTurn(host, { conversationId: call.conversationId, messageId: turn.userMessageId });
    } catch (error) {
      if (announcement !== null) {
        abortSpeech(turn);
        await speechDone(turn, announcement);
      }
      await reset;
      if (cancelledTurn(turn)) cleanupTurn(turn);
      else await failTurn(turn, "failed", error);
      return;
    }
    turn.botTurnId = started.turn;
    turn.handoverStarted = true;
    if (cancelledTurn(turn)) return;
    if (call.ended || isStaleAudioTurn(call, turn.number)) {
      if (announcement !== null) void speechDone(turn, announcement);
      cleanupTurn(turn);
      return;
    }
    const noticeDone = announcement === null ? reset : speechDone(turn, announcement);
    turn.beforeDone = noticeDone.then(async () => {
      if (!cancelledTurn(turn) && !callEnded(call)) await setTurnPhase(turn, "working");
    });
    void queueSpeechTask(turn, () => turn.beforeDone);
    await watchBotTurn(turn, started.turn);
  }

  async function runSpokenReply(turn: CallTurnState, transcript: string): Promise<void> {
    const call = turn.call;
    const host = hostOf();
    const target = backgroundTarget(host.db);
    if (target === null) {
      await startHandover(turn, transcript);
      return;
    }
    let loaded;
    try {
      const load: ProviderSource =
        host.loadProvider ??
        ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now: host.now() }));
      loaded = await load(host.db, host.secrets, target.account);
    } catch {
      if (turn.cancelled || replyAborted(turn)) {
        cleanupTurn(turn);
        return;
      }
      await startHandover(turn, transcript);
      return;
    }
    if (cancelledTurn(turn) || replyAborted(turn)) {
      cleanupTurn(turn);
      return;
    }
    const history = spokenHistory(host.db, call.conversationId, turn.userMessageId);
    const request: ModelRequest = {
      model: target.model,
      system: withSummary(spokenSystemPrompt(host, call), history.summary),
      messages: [...history.messages, { role: "user", text: transcript }],
      tools: [HANDOVER_TOOL],
      maxTokens: SPOKEN_MAX_TOKENS,
      cacheTtl: "5m",
      signal: turn.replyAbort.signal,
      ...(target.effort === null || target.effort.length === 0 ? {} : { effort: target.effort }),
    };
    let handover = false;
    try {
      for await (const event of meteredStream(
        { kind: "chat", bot: call.botId, conversation: call.conversationId, db: host.db, now: host.now },
        loaded,
        request,
        { fetch: host.fetch },
      )) {
        if (cancelledTurn(turn) || replyAborted(turn)) {
          cleanupTurn(turn);
          return;
        }
        if (event.type === "text") {
          if (event.text.length > 0) await emitReplyText(turn, event.text);
        } else if (event.type === "text_taken") {
          await withdrawReply(turn);
        } else if (event.type === "tool_call") {
          if (event.call.name !== HANDOVER_TOOL_NAME) throw new Error("the spoken reply model called an unknown tool");
          handover = true;
        } else if (event.type === "done") {
          if (event.stop === "error" || event.stop === "refusal" || event.stop === "content_filter" || event.stop === "context_window") {
            throw new Error(event.error?.message ?? `the model stopped with ${event.stop}`);
          }
        }
      }
    } catch (error) {
      if (cancelledTurn(turn) || replyAborted(turn) || isCancelledError(error)) {
        cleanupTurn(turn);
        return;
      }
      if (!turn.replySent || !canSendControl(turn)) {
        await startHandover(turn, transcript);
        return;
      }
      await failTurn(turn, "model_failed", error);
      return;
    }
    if (cancelledTurn(turn) || replyAborted(turn)) {
      cleanupTurn(turn);
      return;
    }
    if (handover) {
      await startHandover(turn, transcript);
      return;
    }
    const reply = turn.replyText;
    if (reply.trim().length === 0) {
      if (!turn.replySent || !canSendControl(turn)) {
        await startHandover(turn, transcript);
        return;
      }
      await failTurn(turn, "model_failed", "The spoken reply model returned no text.");
      return;
    }
    storeAssistantMessage(host, call.conversationId, call.botId, reply, target, turn.userMessageId);
    if (call.ended) {
      abortSpeech(turn);
      cleanupTurn(turn);
      return;
    }
    const speech = turn.replySpeech;
    if (speech !== null) {
      speechFlush(turn, speech);
      await speechDone(turn, speech);
    }
    await turn.speechQueue;
    if (cancelledTurn(turn) || callEnded(call)) {
      cleanupTurn(turn);
      return;
    }
    await finishTurn(turn);
  }

  async function transcribeTurn(
    turn: CallTurnState,
    chunks: readonly Uint8Array[],
    abort: AbortController,
    live: LiveDecoder | null = null,
  ): Promise<void> {
    const call = turn.call;
    const partial = (value: Transcript): void => {
      if (value.text.length > 0 && !call.ended && !turn.ownCancelled && !turn.cancelled) {
        void sendTurnControl(turn, { type: "transcript", turn: turn.number, text: value.text, final: false });
        duplexRoutePartial(call, turn, value.text);
      }
    };
    try {
      let result: Transcript;
      if (live !== null) {
        const finished = await live.finish();
        if (call.ended || turn.ownCancelled || turn.cancelled) return;
        if (finished.ok) {
          result = { text: finished.text, engine: finished.engine };
        } else {
          const remaining = call.readyStt.filter((engine) => engine.id !== live.engine.id);
          if (remaining.length === 0) throw finished.error;
          result = await transcribe(
            remaining,
            chunks,
            { language: call.language, signal: abort.signal },
            options.log,
            partial,
          );
        }
      } else {
        result = await transcribe(
          call.readyStt,
          chunks,
          { language: call.language, signal: abort.signal },
          options.log,
          partial,
        );
      }
      if (call.ended || turn.ownCancelled || turn.cancelled) return;
      const value = result.text.trim();
      turn.ownText = value;
      turn.ownResolved = true;
      if (value.length > 0) {
        turn.preCommit = sendTurnControl(turn, { type: "transcript", turn: turn.number, text: value, final: true }).then(() => undefined);
        duplexRoutePartial(call, turn, value);
      }
      maybeCommit(call);
    } catch (error) {
      if (call.ended || turn.ownCancelled || turn.cancelled || abort.signal.aborted) return;
      turn.ownCancelled = true;
      turn.ownText = "";
      turn.ownResolved = true;
      turn.preCommit = sendTurnControl(turn, {
        type: "error",
        turn: turn.number,
        code: "stt_failed",
        message: failureMessage(error, defaultFailureMessage("stt_failed")),
        fatal: false,
      }).then(() => undefined);
      maybeCommit(call);
    }
  }

  function finalizeListening(turn: CallTurnState): void {
    if (turn.transcriptStarted) return;
    turn.listening = false;
    if (turn.ownCancelled) {
      sealLive(turn);
      turn.ownResolved = true;
      turn.ownText = "";
      return;
    }
    turn.transcriptStarted = true;
    const abort = turn.sttAbort;
    const live = turn.live;
    turn.live = null;
    if (abort === null) {
      live?.seal();
      turn.ownResolved = true;
      turn.ownText = "";
      return;
    }
    const chunks = turn.chunks;
    turn.chunks = [];
    turn.sttBytes = 0;
    live?.seal();
    void transcribeTurn(turn, chunks, abort, live);
  }

  async function finishEmptyTurn(turn: CallTurnState): Promise<void> {
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    await turn.preCommit;
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    if (canSendControl(turn)) {
      const host = hostOf();
      const waitingFor = pendingWaitingFor(host, turn.call.conversationId);
      await sendTurnControl(turn, { type: "turn.done", turn: turn.number, waitingFor });
    }
    cleanupTurn(turn);
  }

  function duplexReplyOf(run: DuplexRun, turn: number): DuplexReplyState {
    let reply = run.replies.get(turn);
    if (reply === undefined) {
      reply = {
        turn,
        text: "",
        sentText: false,
        speechOpen: false,
        seq: 0,
        withdrawn: false,
        stored: false,
        delegated: false,
        userMessageId: null,
        committedWords: "",
      };
      run.replies.set(turn, reply);
    }
    return reply;
  }

  function newestTurnNumber(call: ActiveCall): number | null {
    let newest: number | null = null;
    for (const turn of call.turns.values()) {
      if (turn.cancelled) continue;
      if (newest === null || turn.number > newest) newest = turn.number;
    }
    return newest;
  }

  async function sendDuplexAudio(call: ActiveCall, data: Uint8Array): Promise<boolean> {
    const writable = await waitWritable(call, call.closeAbort.signal);
    if (!writable || call.ended) return false;
    const peer = call.peer;
    if (peer === null) return false;
    try {
      peer.sendAudio(data);
      return true;
    } catch {
      return false;
    }
  }

  function withdrawDuplexReply(call: ActiveCall, run: DuplexRun, turnNumber: number): void {
    const reply = run.replies.get(turnNumber);
    if (reply === undefined || reply.withdrawn || reply.stored) return;
    reply.withdrawn = true;
    reply.text = "";
    if (reply.speechOpen) {
      reply.speechOpen = false;
      void sendCallControl(call, { type: "speech.end", turn: turnNumber });
    }
    if (reply.sentText) {
      reply.sentText = false;
      void sendCallControl(call, { type: "reply.reset", turn: turnNumber });
    }
  }

  async function duplexEmitFrame(call: ActiveCall, reply: DuplexReplyState, frame: DuplexOutputFrame): Promise<void> {
    if (reply.withdrawn || call.ended || call.peer === null) return;
    const stale = (): boolean => reply.withdrawn || call.ended;
    const turn = call.turns.get(reply.turn);
    if (!reply.speechOpen) {
      reply.speechOpen = true;
      if (turn !== undefined && !turn.cancelled) await setTurnPhase(turn, "speaking");
      await sendCallControl(call, { type: "speech.start", turn: reply.turn, rate: VOICE_CALL_DUPLEX_SPEECH_RATE });
    }
    if (frame.audio.byteLength > 0) {
      const pcm = frame.audio.byteLength % 2 === 0 ? frame.audio : frame.audio.subarray(0, frame.audio.byteLength - 1);
      let at = 0;
      while (at < pcm.byteLength) {
        if (stale()) return;
        const size = Math.min(VOICE_CALL_AUDIO_MAX_BYTES, pcm.byteLength - at);
        const even = size - (size % 2);
        if (even <= 0) break;
        const encoded = encodeVoiceCallAudioFrame({
          kind: VOICE_CALL_AUDIO_KIND_SPEECH,
          turn: reply.turn,
          seq: reply.seq,
          audio: pcm.subarray(at, at + even),
        });
        reply.seq += 1;
        if (!(await sendDuplexAudio(call, encoded))) return;
        at += even;
      }
    }
    if (frame.text.length > 0 && !stale()) {
      reply.sentText = true;
      reply.text += frame.text;
      for (let at = 0; at < frame.text.length; at += REPLY_PIECE_CHARS) {
        if (stale()) return;
        const piece = frame.text.slice(at, at + REPLY_PIECE_CHARS);
        if (!(await sendCallControl(call, { type: "reply", turn: reply.turn, text: piece }))) return;
      }
    }
  }

  async function finishDuplexTurn(turn: CallTurnState): Promise<void> {
    if (!canSendControl(turn)) {
      cleanupTurn(turn);
      return;
    }
    const host = hostOf();
    const waitingFor = pendingWaitingFor(host, turn.call.conversationId);
    await sendTurnControl(turn, { type: "turn.done", turn: turn.number, waitingFor });
    cleanupTurn(turn);
  }

  function duplexMarkDelegated(call: ActiveCall, turn: CallTurnState, words: string): void {
    const run = call.duplex;
    if (run === null) return;
    const reply = duplexReplyOf(run, turn.number);
    reply.delegated = true;
    if (!reply.stored) withdrawDuplexReply(call, run, turn.number);
    run.early.length = 0;
    run.state = "muted";
    run.owner = null;
    run.delegatedTurns.add(turn.number);
    const notice = (options.duplex?.notice ?? duplexNotice)(call.language, words);
    void startHandover(turn, words, notice);
  }

  async function finishDuplexOwner(call: ActiveCall, run: DuplexRun): Promise<void> {
    const owner = run.owner;
    if (owner === null) {
      run.state = "idle";
      return;
    }
    const reply = run.replies.get(owner);
    const turn = call.turns.get(owner);
    if (reply === undefined || reply.withdrawn) {
      run.state = run.state === "muted" ? "muted" : "idle";
      run.owner = null;
      return;
    }
    if (turn === undefined || turn.cancelled) {
      run.state = "idle";
      run.owner = null;
      return;
    }
    if (!turn.committed || reply.delegated || reply.stored) return;
    const text = reply.text.trim();
    if (text.length === 0 || turn.userMessageId === null) {
      if (text.length === 0 && turn.userMessageId !== null && !call.ended) {
        reply.stored = true;
        reply.delegated = true;
        run.delegatedTurns.add(owner);
        run.state = "muted";
        run.owner = null;
        duplexMarkDelegated(call, turn, reply.committedWords || turn.ownText);
        return;
      }
      if (turn.userMessageId === null) {
        run.state = "idle";
        run.owner = null;
      }
      return;
    }
    if (!call.ended) {
      const host = hostOf();
      storeAssistantMessage(host, call.conversationId, call.botId, text, null, turn.userMessageId);
    }
    reply.stored = true;
    run.state = "idle";
    run.owner = null;
    await finishDuplexTurn(turn);
  }

  async function maybeFinishDuplexOwner(call: ActiveCall, run: DuplexRun): Promise<void> {
    if (run.state === "replying" && run.quiet >= VOICE_CALL_DUPLEX_SETTLE_FRAMES) await finishDuplexOwner(call, run);
    duplexSettleIdle(call, run);
  }

  function duplexSettleIdle(call: ActiveCall, run: DuplexRun): void {
    if (run.state !== "idle" || run.quiet < VOICE_CALL_DUPLEX_SETTLE_FRAMES || call.ended || call.mode !== "duplex") return;
    const latest = newestTurnNumber(call);
    if (latest === null) return;
    const turn = call.turns.get(latest);
    if (turn === undefined || turn.cancelled || !turn.committed || turn.userMessageId === null) return;
    const reply = duplexReplyOf(run, latest);
    if (reply.stored || reply.delegated || reply.withdrawn || reply.text.trim().length > 0) return;
    reply.delegated = true;
    run.delegatedTurns.add(latest);
    run.state = "muted";
    run.owner = null;
    duplexMarkDelegated(call, turn, reply.committedWords || turn.ownText);
  }

  async function duplexEmitEarly(call: ActiveCall, run: DuplexRun, turn: number): Promise<DuplexReplyState> {
    const reply = duplexReplyOf(run, turn);
    run.state = "replying";
    run.owner = turn;
    run.quiet = 0;
    const frames = run.early.splice(0);
    for (const early of frames) {
      if (call.ended || run.stopped || call.duplex !== run || reply.withdrawn) break;
      await duplexEmitFrame(call, reply, early);
    }
    return reply;
  }

  function duplexFlushEarly(call: ActiveCall, run: DuplexRun): void {
    if (run.early.length === 0) return;
    run.queue = run.queue
      .then(async () => {
        if (call.ended || run.stopped || call.duplex !== run || run.state !== "idle") return;
        const latest = newestTurnNumber(call);
        if (latest === null) return;
        const turn = call.turns.get(latest);
        const reply = duplexReplyOf(run, latest);
        if (turn === undefined || turn.cancelled || reply.delegated || reply.withdrawn) return;
        await duplexEmitEarly(call, run, latest);
      })
      .catch(() => undefined);
  }

  async function duplexEmit(call: ActiveCall, run: DuplexRun, frame: DuplexOutputFrame): Promise<void> {
    if (call.ended || run.stopped || call.duplex !== run) return;
    if (run.state === "muted") return;
    const quiet = isQuietDuplexOutput(frame.text, frame.audio);
    if (run.state === "withholding") {
      if (quiet) {
        run.quiet += 1;
        return;
      }
      if (run.quiet < VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES) {
        run.quiet = 0;
        return;
      }
      const latest = newestTurnNumber(call);
      if (latest === null || latest <= run.requireNewerThan) {
        run.quiet = 0;
        return;
      }
      const turn = call.turns.get(latest);
      const reply = duplexReplyOf(run, latest);
      if (turn === undefined || turn.cancelled || reply.delegated || reply.withdrawn) {
        run.quiet = 0;
        return;
      }
      run.state = "replying";
      run.owner = latest;
      run.quiet = 0;
      await duplexEmitFrame(call, reply, frame);
      return;
    }
    if (run.state === "replying") {
      const owner = run.owner;
      if (owner === null) {
        run.state = "idle";
        return;
      }
      const reply = duplexReplyOf(run, owner);
      if (reply.withdrawn) {
        run.state = "withholding";
        run.owner = null;
        return;
      }
      if (quiet) {
        if (reply.speechOpen) {
          reply.speechOpen = false;
          await sendCallControl(call, { type: "speech.end", turn: owner });
        }
        run.quiet += 1;
        if (run.quiet >= VOICE_CALL_DUPLEX_SETTLE_FRAMES) await finishDuplexOwner(call, run);
        return;
      }
      run.quiet = 0;
      await duplexEmitFrame(call, reply, frame);
      return;
    }
    if (quiet) {
      if (run.early.length > 0) {
        const latest = newestTurnNumber(call);
        if (latest !== null) {
          const turn = call.turns.get(latest);
          const reply = duplexReplyOf(run, latest);
          if (turn !== undefined && !turn.cancelled && !reply.delegated && !reply.withdrawn) {
            await duplexEmitEarly(call, run, latest);
            return;
          }
        }
      }
      run.quiet = Math.min(run.quiet + 1, 100);
      duplexSettleIdle(call, run);
      return;
    }
    const latest = newestTurnNumber(call);
    if (latest === null) {
      if (call.newestStarted < 0 && call.newestInterrupted < 0) {
        if (run.early.length >= DUPLEX_EARLY_MAX_FRAMES) run.early.shift();
        run.early.push(frame);
      }
      run.quiet = 0;
      return;
    }
    const turn = call.turns.get(latest);
    const reply = duplexReplyOf(run, latest);
    if (turn === undefined || turn.cancelled || reply.delegated || reply.withdrawn) {
      run.quiet = 0;
      return;
    }
    if (run.early.length > 0) {
      await duplexEmitEarly(call, run, latest);
    } else {
      run.state = "replying";
      run.owner = latest;
      run.quiet = 0;
    }
    await duplexEmitFrame(call, reply, frame);
  }

  function duplexOnInterrupt(call: ActiveCall, turn: number): void {
    const run = call.duplex;
    if (run === null || run.stopped) return;
    run.early.length = 0;
    for (const number of [...run.replies.keys()]) {
      if (number <= turn) withdrawDuplexReply(call, run, number);
    }
    if (run.state === "muted") return;
    if (run.state === "replying" && run.owner !== null && run.owner > turn) return;
    run.state = "withholding";
    run.owner = null;
    run.quiet = 0;
    run.requireNewerThan = Math.max(run.requireNewerThan, turn);
  }

  function duplexOnNewTurn(call: ActiveCall, number: number): void {
    const run = call.duplex;
    if (run === null || run.stopped || run.state === "muted") return;
    if (run.state === "replying" && run.owner !== null && run.owner < number) {
      const previous = run.owner;
      withdrawDuplexReply(call, run, previous);
      run.state = "withholding";
      run.owner = null;
      run.quiet = 0;
      run.requireNewerThan = Math.max(run.requireNewerThan, previous);
    }
  }

  function duplexRoutePartial(call: ActiveCall, turn: CallTurnState, transcript: string): void {
    const run = call.duplex;
    if (run === null || run.stopped || call.mode !== "duplex") return;
    const route = options.duplex?.route ?? needsBotTurn;
    if (!route(transcript)) return;
    const reply = duplexReplyOf(run, turn.number);
    if (reply.delegated || reply.stored) return;
    reply.delegated = true;
    if (run.state === "muted") return;
    if (run.owner === turn.number) withdrawDuplexReply(call, run, turn.number);
    run.state = "muted";
    run.owner = null;
  }

  async function runDuplexCommittedTurn(turn: CallTurnState, words: string): Promise<void> {
    const call = turn.call;
    const run = call.duplex;
    if (run === null || call.mode !== "duplex" || call.ended) {
      await runSpokenReply(turn, words);
      return;
    }
    const reply = duplexReplyOf(run, turn.number);
    reply.userMessageId = turn.userMessageId;
    reply.committedWords = words;
    const route = options.duplex?.route ?? needsBotTurn;
    if (reply.delegated || route(words)) {
      duplexMarkDelegated(call, turn, words);
      return;
    }
    await maybeFinishDuplexOwner(call, run);
  }

  function duplexRemember(call: ActiveCall, audio: Uint8Array): DuplexLookbackEntry | null {
    const run = call.duplex;
    if (run === null || run.stopped || call.mode !== "duplex") return null;
    if (audio.byteLength === 0) return null;
    const entry: DuplexLookbackEntry = { data: audio, consumed: false };
    run.lookback.push(entry);
    let total = 0;
    for (const item of run.lookback) total += item.data.byteLength;
    while (total > LOOKBACK_BYTES_MAX && run.lookback.length > 0) {
      const first = run.lookback[0];
      if (first === undefined) break;
      const excess = total - LOOKBACK_BYTES_MAX;
      const even = excess + (excess % 2);
      if (even >= first.data.byteLength) {
        run.lookback.shift();
        total -= first.data.byteLength;
      } else {
        first.data = first.data.subarray(even);
        total -= even;
      }
    }
    return entry;
  }

  function duplexClearLookback(call: ActiveCall): void {
    const run = call.duplex;
    if (run !== null) run.lookback.length = 0;
  }

  function duplexTakeLookback(call: ActiveCall, lookbackMs: number): Uint8Array {
    const run = call.duplex;
    if (run === null) return new Uint8Array(0);
    let budget = Math.max(0, Math.min(lookbackMs, VOICE_CALL_DUPLEX_LOOKBACK_MAX_MS)) * LOOKBACK_BYTES_PER_MS;
    if (budget <= 0) return new Uint8Array(0);
    const pieces: Uint8Array[] = [];
    for (let index = run.lookback.length - 1; index >= 0 && budget > 0; index -= 1) {
      const entry = run.lookback[index];
      if (entry === undefined || entry.consumed || entry.data.byteLength === 0) continue;
      const usable = entry.data.byteLength - (entry.data.byteLength % 2);
      const take = Math.min(budget - (budget % 2), usable);
      if (take <= 0) continue;
      const cut = entry.data.byteLength - take;
      pieces.unshift(entry.data.subarray(cut));
      budget -= take;
      if (cut === 0) {
        entry.consumed = true;
        entry.data = new Uint8Array(0);
      } else {
        entry.data = entry.data.subarray(0, cut);
      }
    }
    const kept = run.lookback.filter((entry) => entry.data.byteLength > 0);
    run.lookback.length = 0;
    run.lookback.push(...kept);
    if (pieces.length === 0) return new Uint8Array(0);
    const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.byteLength, 0));
    let at = 0;
    for (const piece of pieces) {
      out.set(piece, at);
      at += piece.byteLength;
    }
    return out;
  }

  function duplexApplyLookback(call: ActiveCall, turn: CallTurnState, lookbackMs: number | undefined): void {
    const run = call.duplex;
    if (run === null || run.stopped || call.mode !== "duplex" || turn.cancelled) return;
    const audio = duplexTakeLookback(call, lookbackMs ?? VOICE_CALL_DUPLEX_LOOKBACK_DEFAULT_MS);
    if (audio.byteLength === 0) return;
    turn.chunks.push(audio);
    turn.sttBytes += audio.byteLength;
    turn.live?.push(audio);
    if (turn.sttBytes > maxTurnAudioBytes) {
      turn.listening = false;
      turn.transcriptStarted = true;
      turn.chunks.length = 0;
      turn.sttBytes = 0;
      if (turn.sttAbort !== null) {
        turn.sttAbort.abort();
        turn.sttAbort = null;
      }
      sealLive(turn);
      turn.ownCancelled = true;
      turn.ownText = "";
      turn.ownResolved = true;
      turn.preCommit = sendTurnControl(turn, {
        type: "error",
        turn: turn.number,
        code: "failed",
        message: "the turn audio is too large",
        fatal: false,
      }).then(() => undefined);
      maybeCommit(call);
    }
  }

  function duplexFeed(call: ActiveCall, audio: Uint8Array): void {
    const run = call.duplex;
    if (run === null || run.stopped || call.mode !== "duplex") return;
    if (run.pendingBytes + audio.byteLength > DUPLEX_MAX_LAG_BYTES) return;
    run.pendingBytes += audio.byteLength;
    const active = (): boolean => !run.stopped && !call.ended && call.duplex === run;
    run.queue = run.queue.then(async () => {
      try {
        if (!active()) return;
        const frames = await run.engine.push(audio);
        for (const frame of frames) {
          if (!active()) return;
          await duplexEmit(call, run, frame);
        }
      } catch {
        if (!call.ended && call.duplex === run) duplexRuntimeFailed(call);
      } finally {
        run.pendingBytes = Math.max(0, run.pendingBytes - audio.byteLength);
      }
    });
  }

  function duplexRelease(call: ActiveCall): void {
    const lifecycle = options.duplex?.lifecycle;
    if (lifecycle === undefined) return;
    const promise = lifecycle
      .release(call.id)
      .then((result) => {
        if (!result.ok) {
          options.log?.("error", "voice-call", { outcome: "duplex-release-failed" });
          if (!call.ended && result.message !== null) {
            void sendCallControl(call, { type: "fallback", mode: "default", reason: "release_failed", message: result.message });
          }
        }
      })
      .catch(() => undefined);
    duplexReleases.add(promise);
    void promise.finally(() => duplexReleases.delete(promise));
  }

  function duplexRuntimeFailed(call: ActiveCall): void {
    if (call.ended || call.duplex === null) return;
    const run = call.duplex;
    run.lookback.length = 0;
    run.early.length = 0;
    call.duplex = null;
    run.stopped = true;
    call.mode = "default";
    void sendCallControl(call, { type: "fallback", mode: "default", reason: "runtime_failed", message: DUPLEX_MESSAGES.runtimeFailed });
    void sendCallControl(call, { type: "mode", mode: "default", reason: "runtime_failed" });
    for (const reply of run.replies.values()) {
      if (reply.stored || reply.delegated) continue;
      withdrawDuplexReply(call, run, reply.turn);
    }
    duplexRelease(call);
    let host: LoopHost;
    try {
      host = hostOf();
    } catch {
      return;
    }
    for (const turn of [...call.turns.values()]) {
      if (turn.cancelled) continue;
      const reply = run.replies.get(turn.number);
      if (reply?.delegated === true || reply?.stored === true) continue;
      if (!turn.committed || turn.userMessageId === null || turn.botTurnId !== null) continue;
      if (!pendingTranscript(host.db, turn.userMessageId)) continue;
      if (reply !== undefined) {
        reply.withdrawn = true;
        reply.stored = true;
      }
      void runSpokenReply(turn, reply?.committedWords !== undefined && reply.committedWords.length > 0 ? reply.committedWords : turn.ownText);
    }
  }

  function endDuplex(call: ActiveCall, how: EndReason): void {
    const run = call.duplex;
    if (run === null) {
      if (call.requestedMode === "duplex") duplexRelease(call);
      return;
    }
    call.duplex = null;
    run.stopped = true;
    let host: LoopHost | null;
    try {
      host = hostOf();
    } catch {
      host = null;
    }
    if (host !== null) {
      for (const reply of run.replies.values()) {
        if (reply.stored || reply.withdrawn || reply.delegated) continue;
        const text = reply.text.trim();
        if (text.length === 0 || reply.userMessageId === null) continue;
        if (!pendingTranscript(host.db, reply.userMessageId)) continue;
        storeAssistantMessage(host, call.conversationId, call.botId, text, null, reply.userMessageId);
        reply.stored = true;
      }
      if (how !== "shutdown") {
        for (const turn of [...call.turns.values()]) {
          if (!turn.committed || turn.userMessageId === null || turn.botTurnId !== null || turn.cancelled) continue;
          const reply = run.replies.get(turn.number);
          if (reply?.withdrawn === true || reply?.delegated === true || reply?.stored === true) continue;
          if (!pendingTranscript(host.db, turn.userMessageId)) continue;
          try {
            const started = startSpokenTurn(host, { conversationId: call.conversationId, messageId: turn.userMessageId });
            turn.botTurnId = started.turn;
          } catch {
            continue;
          }
        }
      }
    }
    duplexRelease(call);
  }

  function scheduleCommit(call: ActiveCall): void {
    if (call.commitTimer !== null) return;
    const timer = setTimeout(() => {
      call.commitTimer = null;
      maybeCommit(call);
    }, CANCEL_BATCH_MS);
    timer.unref();
    call.commitTimer = timer;
  }

  function maybeCommit(call: ActiveCall): void {
    if (call.ended) return;
    if (call.commitTimer !== null) {
      clearTimeout(call.commitTimer);
      call.commitTimer = null;
    }
    const head = call.pending.at(-1);
    if (head === undefined) return;
    if (head.deferTimer !== null) return;
    for (const turn of call.pending) {
      if (!turn.ownResolved) return;
    }
    const words = call.pending
      .map((turn) => turn.ownText.trim())
      .filter((part) => part.length > 0)
      .join(" ");
    const pending = call.pending.splice(0);
    for (const turn of pending) {
      turn.committed = true;
      clearDefer(turn);
    }
    for (const turn of pending) {
      if (turn === head) continue;
      if (call.turns.get(turn.number) === turn) call.turns.delete(turn.number);
    }
    if (words.length === 0) {
      void finishEmptyTurn(head);
      return;
    }
    head.userMessageId = storeTranscript(hostOf(), call.conversationId, words);
    const entry: CommittedEntry = {
      messageId: head.userMessageId,
      settled: false,
      promise: Promise.resolve(),
    };
    call.committed.set(head.userMessageId, entry);
    entry.promise = runCommittedTurn(head, words)
      .catch(() => undefined)
      .then(() => {
        entry.settled = true;
      });
  }

  async function runCommittedTurn(turn: CallTurnState, words: string): Promise<void> {
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    await turn.preCommit;
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    if (turn.call.mode === "duplex" && turn.call.duplex !== null) {
      await runDuplexCommittedTurn(turn, words);
      return;
    }
    await setTurnPhase(turn, "thinking");
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    await runSpokenReply(turn, words);
  }

  function handleTurnStart(call: ActiveCall, number: number, lookbackMs?: number): void {
    if (number <= Math.max(call.newestStarted, call.newestInterrupted)) return;
    call.newestStarted = number;
    duplexOnNewTurn(call, number);
    const previous = call.pending.at(-1);
    if (previous !== undefined) {
      clearDefer(previous);
      if (previous.mergedInto === null) {
        previous.mergedInto = number;
        void sendTurnControl(previous, { type: "turn.done", turn: previous.number, waitingFor: null, mergedInto: number });
      }
      finalizeListening(previous);
    }
    for (const old of [...call.turns.values()]) {
      if (old.number >= number) continue;
      if (call.pending.includes(old)) continue;
      if (!old.committed) continue;
      abortSpeech(old);
      if (old.botTurnId !== null) detachBotWatch(old);
    }
    const turn = newTurnState(call, number);
    call.turns.set(number, turn);
    call.pending.push(turn);
    duplexApplyLookback(call, turn, lookbackMs);
    const run = call.duplex;
    if (run !== null && !run.stopped && call.mode === "duplex") duplexFlushEarly(call, run);
    void setTurnPhase(turn, "listening");
  }

  function handleTurnEnd(call: ActiveCall, number: number): void {
    const turn = call.turns.get(number);
    if (turn === undefined || turn.committed || !turn.listening) return;
    turn.listening = false;
    void setTurnPhase(turn, "thinking");
    finalizeListening(turn);
  }

  function duplexOnCancel(call: ActiveCall, turn: CallTurnState): void {
    const run = call.duplex;
    if (run === null || run.stopped || call.mode !== "duplex") return;
    const reply = run.replies.get(turn.number);
    if (reply !== undefined && !reply.stored) withdrawDuplexReply(call, run, turn.number);
    if (run.state === "muted") return;
    if (run.owner === turn.number || run.owner === null) {
      run.state = "withholding";
      run.owner = null;
      run.quiet = 0;
      run.requireNewerThan = Math.max(run.requireNewerThan, turn.number);
    }
  }

  function handleTurnCancel(call: ActiveCall, number: number): void {
    if (call.duplex !== null) {
      duplexClearLookback(call);
      call.duplex.early.length = 0;
    }
    const turn = call.turns.get(number);
    if (turn === undefined || turn.committed) return;
    if (!call.pending.includes(turn)) return;
    if (call.mode === "duplex" && call.duplex !== null) duplexOnCancel(call, turn);
    clearDefer(turn);
    turn.ownCancelled = true;
    turn.ownText = "";
    turn.ownResolved = true;
    turn.listening = false;
    turn.transcriptStarted = true;
    turn.chunks.length = 0;
    turn.sttBytes = 0;
    if (turn.sttAbort !== null) {
      turn.sttAbort.abort();
      turn.sttAbort = null;
    }
    sealLive(turn);
    const head = call.pending.at(-1);
    if (turn !== head && head !== undefined && head.ownResolved && head.deferTimer === null) {
      scheduleCommit(call);
    } else {
      maybeCommit(call);
    }
  }

  function handleClientFrame(call: ActiveCall, frame: VoiceCallClientFrame): void {
    if (frame.type === "turn.start") {
      handleTurnStart(call, frame.turn, frame.lookbackMs);
      return;
    }
    if (frame.type === "turn.end") {
      handleTurnEnd(call, frame.turn);
      return;
    }
    handleTurnCancel(call, frame.turn);
  }

  function processAudioFrame(call: ActiveCall, data: Uint8Array): void {
    const parsed = decodeVoiceCallAudioFrame(data);
    if (!parsed.ok) {
      fatalFailure(call, "failed", "audio frame is malformed");
      return;
    }
    const frame = parsed.value;
    if (frame.kind !== VOICE_CALL_AUDIO_KIND_MICROPHONE) {
      fatalFailure(call, "failed", "the client sent a speech audio frame");
      return;
    }
    let lookbackEntry: DuplexLookbackEntry | null = null;
    if (call.mode === "duplex" && call.duplex !== null) {
      duplexFeed(call, frame.audio);
      lookbackEntry = duplexRemember(call, frame.audio);
    }
    if (isStaleAudioTurn(call, frame.turn)) return;
    const turn = call.turns.get(frame.turn);
    if (turn === undefined || !turn.listening || turn.transcriptStarted || turn.committed || turn.cancelled) return;
    if (turn.sttBytes + frame.audio.byteLength > maxTurnAudioBytes) {
      duplexClearLookback(call);
      turn.listening = false;
      turn.transcriptStarted = true;
      turn.chunks.length = 0;
      turn.sttBytes = 0;
      if (turn.sttAbort !== null) {
        turn.sttAbort.abort();
        turn.sttAbort = null;
      }
      sealLive(turn);
      turn.ownCancelled = true;
      turn.ownText = "";
      turn.ownResolved = true;
      turn.preCommit = sendTurnControl(turn, {
        type: "error",
        turn: turn.number,
        code: "failed",
        message: "the turn audio is too large",
        fatal: false,
      }).then(() => undefined);
      maybeCommit(call);
      return;
    }
    turn.chunks.push(frame.audio);
    turn.sttBytes += frame.audio.byteLength;
    turn.live?.push(frame.audio);
    if (lookbackEntry !== null) lookbackEntry.consumed = true;
  }

  function processFrame(call: ActiveCall, isBinary: boolean, data: Uint8Array): void {
    if (call.ended) return;
    if (isBinary) {
      processAudioFrame(call, data);
      return;
    }
    if (data.byteLength > VOICE_CALL_CONTROL_MAX_BYTES) {
      fatalFailure(call, "failed", "control frame is too large");
      return;
    }
    let value: string;
    try {
      value = UTF8.decode(data);
    } catch {
      fatalFailure(call, "failed", "control frame is not UTF-8");
      return;
    }
    const json = parseJson(value);
    if (!json.ok) {
      fatalFailure(call, "failed", "control frame is not JSON");
      return;
    }
    const frame = parseVoiceCallClientFrame(json.value);
    if (!frame.ok) {
      fatalFailure(call, "failed", "control frame is malformed");
      return;
    }
    handleClientFrame(call, frame.value);
  }

  async function initialize(call: ActiveCall, peer: VoiceCallPeer): Promise<void> {
    try {
      const [sttSurveyed, ttsSurveyed] = await Promise.all([
        survey(options.stt, options.chosen()),
        survey(options.tts, options.chosen()),
      ]);
      if (callEnded(call) || callPeer(call) !== peer) return;
      const stt = readyEngines(sttSurveyed);
      const tts = readyEngines(ttsSurveyed);
      if (stt.length === 0) {
        fatalFailure(call, "no_stt", noEngineError(sttSurveyed).message);
        return;
      }
      if (tts.length === 0) {
        fatalFailure(call, "no_tts", noEngineError(ttsSurveyed, "text-to-speech").message);
        return;
      }
      call.readyStt = stt;
      call.readyTts = tts;
      const live = liveEngineOf(stt);
      if (live !== null) {
        const warm = live.warm();
        call.warmRelease = () => {
          warm.release();
        };
        void warm.ready.catch(() => undefined);
      }
      let duplexFallback: { readonly reason: string; readonly message: string } | null = null;
      if (call.requestedMode === "duplex") {
        const duplex = options.duplex;
        if (duplex === undefined) {
          duplexFallback = { reason: "not_configured", message: DUPLEX_MESSAGES.notConfigured };
        } else {
          const card = duplex.card(hostOf(), call.botId, call.conversationId);
          const prepared = await duplex.lifecycle.prepare(call.id, call.device, card, call.closeAbort.signal, (progress) => {
            if (call.ended) return;
            void sendCallControl(call, {
              type: "prepare",
              phase: progress.phase,
              ...(progress.reason === undefined || progress.reason === null ? {} : { reason: progress.reason }),
            });
          });
          if (callEnded(call) || callPeer(call) !== peer) {
            await duplex.lifecycle.release(call.id);
            return;
          }
          if (prepared.ok) {
            call.duplex = {
              engine: prepared.engine,
              state: "idle",
              owner: null,
              quiet: 0,
              requireNewerThan: -1,
              queue: Promise.resolve(),
              pendingBytes: 0,
              lookback: [],
              early: [],
              replies: new Map(),
              delegatedTurns: new Set(),
              stopped: false,
            };
            call.mode = "duplex";
          } else if (prepared.cancelled === true) {
            duplexFallback = { reason: "start_failed", message: DUPLEX_MESSAGES.startFailed };
          } else {
            duplexFallback = { reason: prepared.reason ?? "start_failed", message: prepared.message };
          }
        }
      }
      if (duplexFallback !== null) {
        await sendCallControl(call, { type: "fallback", mode: "default", reason: duplexFallback.reason, message: duplexFallback.message });
        if (callEnded(call) || callPeer(call) !== peer) return;
      }
      await sendCallControl(call, { type: "ready", call: call.id });
      if (callEnded(call) || callPeer(call) !== peer) return;
      await sendCallControl(call, { type: "state", turn: 0, phase: "listening" });
      if (callEnded(call) || callPeer(call) !== peer) return;
      if (call.requestedMode === "duplex") {
        await sendCallControl(call, {
          type: "mode",
          mode: call.mode,
          reason: call.mode === "duplex" ? null : duplexFallback?.reason ?? "start_failed",
        });
        if (callEnded(call) || callPeer(call) !== peer) return;
      }
      const queued = call.queuedFrames.splice(0);
      call.queuedBytes = 0;
      call.initializing = false;
      for (const frame of queued) {
        if (callEnded(call)) break;
        processFrame(call, frame.isBinary, frame.data);
      }
    } catch (error) {
      if (!call.ended) fatalFailure(call, "failed", error instanceof Error ? error.message : "the voice engines cannot be checked");
    }
  }

  function bind(grant: VoiceCallGrant, peer: VoiceCallPeer): boolean {
    const call = callsById.get(grant.call);
    if (call === undefined || call.ended || call.device !== grant.device || call.peer !== null) return false;
    call.peer = peer;
    call.initializing = true;
    call.queuedFrames = [];
    call.queuedBytes = 0;
    void initialize(call, peer);
    return true;
  }

  function receive(callId: string, peer: VoiceCallPeer, isBinary: boolean, data: Uint8Array): void {
    const call = callsById.get(callId);
    if (call === undefined || call.ended || call.peer !== peer) return;
    if (call.initializing) {
      if (isBinary && call.requestedMode === "duplex") return;
      call.queuedFrames.push({ isBinary, data });
      call.queuedBytes += data.byteLength;
      if (call.queuedFrames.length > MAX_QUEUED_FRAMES || call.queuedBytes > VOICE_CALL_WS_MAX_PAYLOAD) {
        fatalFailure(call, "failed", "too many frames before the call is ready");
      }
      return;
    }
    processFrame(call, isBinary, data);
  }

  function lost(callId: string, peer: VoiceCallPeer): void {
    const call = callsById.get(callId);
    if (call === undefined || call.ended || call.peer !== peer) return;
    endCall(call, "lost");
  }

  function socketPeer(ws: WebSocket): VoiceCallPeer {
    return {
      isOpen: () => ws.readyState === WebSocket.OPEN,
      sendControl: (value) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(value);
      },
      sendAudio: (data) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: true });
      },
      bufferedBytes: () => ws.bufferedAmount,
      waitForWritable: (signal) =>
        new Promise<void>((resolve) => {
          let timer: NodeJS.Timeout | undefined;
          const finish = (): void => {
            if (timer !== undefined) clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const tick = (): void => {
            if (signal.aborted || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount <= sendHighWaterBytes) {
              finish();
              return;
            }
            timer = setTimeout(tick, SOCKET_DRAIN_MS);
            timer.unref();
          };
          signal.addEventListener("abort", finish, { once: true });
          tick();
        }),
      close: (code, reason) => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(code, reason);
      },
    };
  }

  function refuse(socket: Duplex, status: string): void {
    socket.once("finish", () => {
      socket.destroy();
    });
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  function bytesOf(data: RawData): Uint8Array {
    if (Buffer.isBuffer(data)) return data;
    if (Array.isArray(data)) return Buffer.concat(data);
    return new Uint8Array(data);
  }

  function redeemTicket(ticket: string): VoiceCallGrant | null {
    return tickets.redeem(ticket);
  }

  function open(deviceId: string, params: VoiceCallOpenParams): VoiceCallOpenResult {
    const host = hostOf();
    const startedAt = clock();
    const device = readDevice(host.db, deviceId);
    if (device === null || device.revoked) throw new MethodError("forbidden", "this device cannot open a voice call");
    const conversation = readConversation(host.db, params.conversation);
    if (conversation === null) throw new MethodError("not_found", `no conversation ${params.conversation}`);
    if (conversation.kind !== "main" && conversation.kind !== "team") {
      throw new MethodError("invalid_params", "voice calls support direct chats and teams only");
    }
    let botId = conversation.bot;
    if (conversation.kind === "team") {
      const leaders = host.db
        .prepare("SELECT bot_id FROM team_members WHERE conversation_id = ? AND role = 'leader'")
        .all(conversation.id)
        .map((row) => text(row, "bot_id"));
      if (leaders.length === 0) throw new MethodError("invalid_params", "this team has no leader");
      botId = leaders.includes(conversation.bot) ? conversation.bot : (leaders[0] ?? conversation.bot);
    }
    const currentId = callsByDevice.get(deviceId);
    if (currentId !== undefined) {
      const existing = callsById.get(currentId);
      if (existing !== undefined && !existing.ended) {
        if (existing.peer !== null && !existing.peer.isOpen()) endCall(existing, "lost");
        else if (existing.peer === null && clock().getTime() >= existing.ticketExpiresAt) endCall(existing, "expired");
        else throw new MethodError("conflict", "this device already has an open call");
      } else {
        callsByDevice.delete(deviceId);
      }
    }
    if (callsByDevice.has(deviceId)) throw new MethodError("conflict", "this device already has an open call");
    const id = `call-${randomUUID()}`;
    const issued = tickets.issue({ device: deviceId, call: id });
    const ticketExpiresAt = Date.parse(issued.expiresAt);
    const requestedMode: VoiceCallMode = params.mode === "duplex" ? "duplex" : "default";
    const call = newCall(id, deviceId, conversation.id, botId, params.language, ticketExpiresAt, requestedMode, startedAt);
    callsById.set(id, call);
    callsByDevice.set(deviceId, id);
    const delay = Math.max(0, ticketExpiresAt - clock().getTime());
    const timer = setTimeout(() => {
      if (call.ended || call.peer !== null) return;
      if (callsById.get(call.id) !== call) return;
      endCall(call, "expired");
    }, delay);
    timer.unref();
    options.log?.("info", "voice-call", { outcome: "opened" });
    return { call: id, ticket: issued.ticket, path: `${VOICE_CALL_PATH_PREFIX}${issued.ticket}`, expiresAt: issued.expiresAt };
  }

  function interruptCommitted(turn: CallTurnState): void {
    if (cancelledTurn(turn)) return;
    turn.cancelled = true;
    abortSpeech(turn);
    detachBotWatch(turn);
    if (turn.botTurnId === null) {
      turn.replyAbort.abort();
      clearPendingTranscript(hostOf().db, turn.userMessageId);
    }
  }

  function interrupt(deviceId: string, callId: string, turn: number): void {
    const call = callsById.get(callId);
    if (call === undefined || call.ended) return;
    if (call.device !== deviceId) throw new MethodError("forbidden", "only the device that opened the call may interrupt it");
    call.newestInterrupted = Math.max(call.newestInterrupted, turn);
    duplexOnInterrupt(call, turn);
    for (const current of [...call.turns.values()]) {
      if (current.number > turn) continue;
      if (!call.pending.includes(current)) {
        if (current.committed) interruptCommitted(current);
        continue;
      }
      if (current === call.pending.at(-1)) {
        if (current.listening) {
          void setTurnPhase(current, "thinking");
          finalizeListening(current);
        }
        if (current.deferTimer === null) {
          const timer = setTimeout(() => {
            current.deferTimer = null;
            maybeCommit(call);
          }, interruptWaitMs);
          timer.unref();
          current.deferTimer = timer;
        }
      } else {
        finalizeListening(current);
      }
    }
  }

  function closeCall(deviceId: string, callId: string): void {
    const call = callsById.get(callId);
    if (call === undefined || call.ended) return;
    if (call.device !== deviceId) throw new MethodError("forbidden", "only the device that opened the call may close it");
    endCall(call, "close");
  }

  function endDevice(deviceId: string): void {
    for (const call of [...callsById.values()]) {
      if (call.device === deviceId) endCall(call, "revoked");
    }
  }

  function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const drop = (): void => {
      socket.destroy();
    };
    socket.on("error", drop);
    const ticket = voiceCallTicketOf(request.url);
    const grant = ticket === null ? null : redeemTicket(ticket);
    if (grant === null) {
      refuse(socket, "403 Forbidden");
      return;
    }
    const call = callsById.get(grant.call);
    if (call === undefined || call.ended || call.device !== grant.device || call.peer !== null) {
      refuse(socket, "403 Forbidden");
      return;
    }
    socket.off("error", drop);
    sockets.handleUpgrade(request, socket, head, (ws) => {
      const peer = socketPeer(ws);
      if (!bind(grant, peer)) {
        ws.close(1008, "call ended");
        return;
      }
      clients.add(ws);
      ws.on("close", () => {
        clients.delete(ws);
        lost(grant.call, peer);
      });
      ws.on("error", () => {
        clients.delete(ws);
        lost(grant.call, peer);
      });
      ws.on("message", (data, isBinary) => {
        receive(grant.call, peer, isBinary, bytesOf(data));
      });
    });
  }

  function shutdown(): Promise<void> {
    if (closing !== undefined) return closing;
    for (const call of [...callsById.values()]) endCall(call, "shutdown");
    for (const ws of [...clients]) ws.close(1001, "going away");
    void Promise.allSettled([...duplexReleases]);
    const timer = setTimeout(() => {
      for (const ws of [...clients]) ws.terminate();
    }, CLOSE_HANDSHAKE_MS);
    timer.unref();
    closing = new Promise<void>((resolve) => {
      sockets.close(() => {
        clearTimeout(timer);
        void Promise.allSettled([...duplexReleases]).then(() => {
          resolve();
        });
      });
    });
    return closing;
  }

  return {
    open,
    interrupt,
    closeCall,
    endDevice,
    redeemTicket,
    bind,
    receive,
    lost,
    handleUpgrade,
    shutdown,
  };
}
