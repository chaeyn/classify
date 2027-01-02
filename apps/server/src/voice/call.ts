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
  VOICE_CALL_PATH_PREFIX,
  VOICE_CALL_SEND_HIGH_WATER_BYTES,
  VOICE_CALL_TURN_AUDIO_MAX_BYTES,
  VOICE_CALL_WS_MAX_PAYLOAD,
  voiceCallTicketOf,
  type EventFrame,
  type VoiceCallClientFrame,
  type VoiceCallErrorCode,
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
import { handoverAnnouncement, spokenHistory } from "./call-context.js";
import { clearPendingTranscript, pendingTranscript, pendingWaitingFor, storeAssistantMessage, storeTranscript } from "./call-store.js";
import { speakableSentences, splitSpeakableStream } from "./speakable.js";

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

interface ActiveCall {
  readonly id: string;
  readonly device: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly language: string | null;
  readonly ticketExpiresAt: number;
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
  const sockets = new WebSocketServer({ noServer: true, maxPayload: VOICE_CALL_WS_MAX_PAYLOAD, perMessageDeflate: false });
  const clients = new Set<WebSocket>();
  sockets.on("error", () => undefined);
  let closing: Promise<void> | undefined;

  const hostOf = (): LoopHost => options.host();

  function newCall(id: string, device: string, conversationId: string, botId: string, language: string | null, ticketExpiresAt: number): ActiveCall {
    return {
      id,
      device,
      conversationId,
      botId,
      language,
      ticketExpiresAt,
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

  async function startHandover(turn: CallTurnState, transcript: string): Promise<void> {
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
      speechPushText(turn, announcement, handoverAnnouncement(call.language, transcript));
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
    void runCommittedTurn(head, words);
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
    await setTurnPhase(turn, "thinking");
    if (cancelledTurn(turn)) {
      cleanupTurn(turn);
      return;
    }
    await runSpokenReply(turn, words);
  }

  function handleTurnStart(call: ActiveCall, number: number): void {
    if (number <= Math.max(call.newestStarted, call.newestInterrupted)) return;
    call.newestStarted = number;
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
    void setTurnPhase(turn, "listening");
  }

  function handleTurnEnd(call: ActiveCall, number: number): void {
    const turn = call.turns.get(number);
    if (turn === undefined || turn.committed || !turn.listening) return;
    turn.listening = false;
    void setTurnPhase(turn, "thinking");
    finalizeListening(turn);
  }

  function handleTurnCancel(call: ActiveCall, number: number): void {
    const turn = call.turns.get(number);
    if (turn === undefined || turn.committed) return;
    if (!call.pending.includes(turn)) return;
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
      handleTurnStart(call, frame.turn);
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
    if (isStaleAudioTurn(call, frame.turn)) return;
    const turn = call.turns.get(frame.turn);
    if (turn === undefined || !turn.listening || turn.transcriptStarted || turn.committed || turn.cancelled) return;
    if (turn.sttBytes + frame.audio.byteLength > maxTurnAudioBytes) {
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
      await sendCallControl(call, { type: "ready", call: call.id });
      if (callEnded(call) || callPeer(call) !== peer) return;
      await sendCallControl(call, { type: "state", turn: 0, phase: "listening" });
      if (callEnded(call) || callPeer(call) !== peer) return;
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
    const device = readDevice(host.db, deviceId);
    if (device === null || device.revoked) throw new MethodError("forbidden", "this device cannot open a voice call");
    const conversation = readConversation(host.db, params.conversation);
    if (conversation === null) throw new MethodError("not_found", `no conversation ${params.conversation}`);
    if (conversation.kind !== "main") throw new MethodError("invalid_params", "voice calls support direct chats only");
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
    const call = newCall(id, deviceId, conversation.id, conversation.bot, params.language, ticketExpiresAt);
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
    const timer = setTimeout(() => {
      for (const ws of [...clients]) ws.terminate();
    }, CLOSE_HANDSHAKE_MS);
    timer.unref();
    closing = new Promise<void>((resolve) => {
      sockets.close(() => {
        clearTimeout(timer);
        resolve();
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
