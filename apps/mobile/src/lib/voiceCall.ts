import type { MessageKey } from '../i18n/messages';
import {
  VOICE_CALL_TEAM_FEATURE,
  type Conversation,
  type Message,
  type VoiceCallRecap as StoredVoiceCallRecap,
  type VoiceCallServerFrame,
  type VoiceCallWaitingFor,
} from '../protocol';

export const VOICE_CALL_FEATURE = 'voice-call';
export const VOICE_CALL_DISCONNECTED_ERROR = 'Classify Server is not connected.';
export const VOICE_CALL_MIC_FRAME_SAMPLES = 3_200;
export const VOICE_CALL_MIC_FRAME_BYTES = VOICE_CALL_MIC_FRAME_SAMPLES * 2;

export type VoiceCallPhase = 'idle' | 'starting' | 'listening' | 'thinking' | 'speaking' | 'working';
export type VoiceCallWaiting = VoiceCallWaitingFor;

export type VoiceCallFailure =
  | { readonly kind: 'microphone' }
  | { readonly kind: 'outdated' }
  | { readonly kind: 'no-stt' }
  | { readonly kind: 'no-tts' }
  | { readonly kind: 'disconnected'; readonly error: string }
  | { readonly kind: 'stt-failed'; readonly error: string }
  | { readonly kind: 'tts-failed'; readonly error: string }
  | { readonly kind: 'send-failed'; readonly error: string }
  | { readonly kind: 'failed'; readonly error: string };

export type VoiceCallFallback = { readonly reason: string; readonly message: string };

export type VoiceCallState = {
  readonly phase: VoiceCallPhase;
  readonly run: number;
  readonly turn: number;
  readonly muted: boolean;
  readonly partial: string;
  readonly failure: VoiceCallFailure | null;
  readonly turnError: VoiceCallFailure | null;
  readonly waitingFor: VoiceCallWaiting | null;
  readonly startedAt?: number;
  readonly replyText?: string;
  readonly fallback?: VoiceCallFallback;
};

export type VoiceCallEvent =
  | { readonly type: 'start'; readonly at?: number }
  | { readonly type: 'started'; readonly run: number }
  | { readonly type: 'failed'; readonly run: number; readonly failure: VoiceCallFailure }
  | { readonly type: 'end' }
  | { readonly type: 'mute'; readonly run: number; readonly muted: boolean }
  | { readonly type: 'utterance'; readonly run: number; readonly turn: number }
  | { readonly type: 'barge-in'; readonly run: number; readonly turn: number }
  | { readonly type: 'partial'; readonly run: number; readonly turn: number; readonly text: string }
  | { readonly type: 'end-of-speech'; readonly run: number; readonly turn: number }
  | { readonly type: 'utterance-cancelled'; readonly run: number; readonly turn: number }
  | { readonly type: 'transcript'; readonly run: number; readonly turn: number; readonly text: string }
  | { readonly type: 'speaking'; readonly run: number; readonly turn: number }
  | { readonly type: 'working'; readonly run: number; readonly turn: number }
  | { readonly type: 'reply-done'; readonly run: number; readonly turn: number; readonly waitingFor: VoiceCallWaiting | null }
  | { readonly type: 'waiting'; readonly run: number; readonly turn: number; readonly waitingFor: VoiceCallWaiting | null }
  | { readonly type: 'turn-error'; readonly run: number; readonly turn: number; readonly failure: VoiceCallFailure }
  | { readonly type: 'reply'; readonly run: number; readonly turn: number; readonly text: string }
  | { readonly type: 'reply-reset'; readonly run: number; readonly turn: number }
  | { readonly type: 'fallback'; readonly run: number; readonly reason: string; readonly message: string };

export const VOICE_CALL_IDLE: VoiceCallState = {
  phase: 'idle',
  run: 0,
  turn: 0,
  muted: false,
  partial: '',
  failure: null,
  turnError: null,
  waitingFor: null,
};

function idle(state: VoiceCallState, failure: VoiceCallFailure | null): VoiceCallState {
  return {
    phase: 'idle',
    run: state.run,
    turn: state.turn,
    muted: false,
    partial: '',
    failure,
    turnError: null,
    waitingFor: null,
  };
}

function active(state: VoiceCallState, run: number): boolean {
  return state.phase !== 'idle' && state.run === run;
}

function currentTurn(state: VoiceCallState, run: number, turn: number): boolean {
  return state.run === run && state.turn === turn;
}

function withoutReplyText(state: VoiceCallState): VoiceCallState {
  if (state.replyText === undefined) return state;
  const next = { ...state };
  delete next.replyText;
  return next;
}

export function voiceCallReducer(state: VoiceCallState, event: VoiceCallEvent): VoiceCallState {
  switch (event.type) {
    case 'start':
      if (state.phase !== 'idle') return state;
      return {
        ...VOICE_CALL_IDLE,
        phase: 'starting',
        run: state.run + 1,
        ...(event.at === undefined ? {} : { startedAt: event.at }),
      };
    case 'started':
      return state.phase === 'starting' && state.run === event.run
        ? { ...withoutReplyText(state), phase: 'listening' }
        : state;
    case 'failed':
      return active(state, event.run) ? idle(state, event.failure) : state;
    case 'end':
      if (state.phase === 'idle') return state.failure === null ? state : idle(state, null);
      return idle(state, null);
    case 'mute':
      if (!active(state, event.run) || state.muted === event.muted) return state;
      return { ...state, muted: event.muted, partial: '' };
    case 'utterance':
      if (
        state.phase !== 'listening' ||
        state.muted ||
        state.run !== event.run ||
        event.turn !== state.turn + 1
      ) {
        return state;
      }
      return {
        ...withoutReplyText(state),
        turn: event.turn,
        partial: '',
        turnError: null,
        waitingFor: null,
      };
    case 'barge-in':
      if (
        (state.phase !== 'thinking' && state.phase !== 'speaking' && state.phase !== 'working') ||
        state.muted ||
        state.run !== event.run ||
        event.turn !== state.turn + 1
      ) {
        return state;
      }
      return {
        ...withoutReplyText(state),
        phase: 'listening',
        turn: event.turn,
        partial: '',
        turnError: null,
        waitingFor: null,
      };
    case 'partial':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking') ||
        state.muted ||
        state.partial === event.text
      ) {
        return state;
      }
      return { ...state, partial: event.text };
    case 'end-of-speech':
      if (state.phase !== 'listening' || state.muted || !currentTurn(state, event.run, event.turn)) {
        return state;
      }
      return { ...state, phase: 'thinking' };
    case 'utterance-cancelled':
      if (
        (state.phase !== 'listening' && state.phase !== 'thinking') ||
        !currentTurn(state, event.run, event.turn)
      ) {
        return state;
      }
      return { ...state, phase: 'listening', partial: '', waitingFor: null };
    case 'transcript':
      if (
        state.muted ||
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking')
      ) {
        return state;
      }
      return { ...state, phase: 'thinking', partial: event.text };
    case 'speaking':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking' && state.phase !== 'working')
      ) {
        return state;
      }
      return { ...state, phase: 'speaking', partial: '' };
    case 'working':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking' && state.phase !== 'speaking')
      ) {
        return state;
      }
      return { ...state, phase: 'working', partial: '' };
    case 'reply-done':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' &&
          state.phase !== 'thinking' &&
          state.phase !== 'speaking' &&
          state.phase !== 'working')
      ) {
        return state;
      }
      return {
        ...withoutReplyText(state),
        phase: 'listening',
        partial: '',
        waitingFor: event.waitingFor,
      };
    case 'waiting':
      if (!active(state, event.run) || event.turn > state.turn) return state;
      if (event.waitingFor === null && event.turn !== state.turn) return state;
      if (state.waitingFor === event.waitingFor) return state;
      return { ...state, waitingFor: event.waitingFor };
    case 'turn-error':
      if (!currentTurn(state, event.run, event.turn) || state.phase === 'idle') return state;
      return { ...state, turnError: event.failure };
    case 'reply':
      if (
        state.phase === 'idle' ||
        state.run !== event.run ||
        state.turn !== event.turn ||
        event.turn === 0 ||
        event.text === ''
      ) {
        return state;
      }
      return { ...state, replyText: (state.replyText ?? '') + event.text };
    case 'reply-reset':
      if (state.phase === 'idle' || state.run !== event.run || state.turn !== event.turn) {
        return state;
      }
      return withoutReplyText(state);
    case 'fallback':
      if (!active(state, event.run)) return state;
      return {
        ...withoutReplyText(state),
        fallback: { reason: event.reason, message: event.message },
      };
  }
}

export type VoiceCallViewKind =
  | 'idle'
  | 'failed'
  | 'starting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'working'
  | 'muted';

export type VoiceCallView = {
  readonly kind: VoiceCallViewKind;
  readonly botActive: boolean;
  readonly userActive: boolean;
  readonly timerVisible: boolean;
  readonly messaged: boolean;
};

export function voiceCallView(state: VoiceCallState): VoiceCallView {
  if (state.phase === 'idle') {
    const kind: VoiceCallViewKind = state.failure === null ? 'idle' : 'failed';
    return { kind, botActive: false, userActive: false, timerVisible: false, messaged: false };
  }
  const muted = state.muted && state.phase === 'listening';
  const kind: VoiceCallViewKind = muted ? 'muted' : state.phase;
  const botActive =
    state.phase === 'thinking' || state.phase === 'speaking' || state.phase === 'working';
  const userActive = state.phase === 'listening' && !state.muted;
  return {
    kind,
    botActive,
    userActive,
    timerVisible: true,
    messaged: state.phase === 'working',
  };
}

export function voiceCallElapsedMs(state: VoiceCallState, now: number): number {
  if (state.phase === 'idle' || state.failure !== null || state.startedAt === undefined) return 0;
  return Math.max(0, now - state.startedAt);
}

export function formatVoiceCallElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export type VoiceCallText = {
  readonly key: MessageKey;
  readonly params?: Readonly<Record<string, string>>;
};

export function voiceCallPhaseText(state: VoiceCallState): VoiceCallText | null {
  if (state.muted && state.phase === 'listening') return { key: 'voice.call.muted' };
  switch (state.phase) {
    case 'idle':
      return null;
    case 'starting':
      return { key: 'voice.call.starting' };
    case 'listening':
      return { key: 'voice.call.listening' };
    case 'thinking':
      return { key: 'voice.call.thinking' };
    case 'speaking':
      return { key: 'voice.call.speaking' };
    case 'working':
      return { key: 'voice.call.working' };
  }
}

export function voiceCallWaitingText(waiting: VoiceCallWaiting): VoiceCallText {
  switch (waiting) {
    case 'approval':
      return { key: 'voice.call.waiting.approval' };
    case 'choice':
      return { key: 'voice.call.waiting.choice' };
    case 'draft':
      return { key: 'voice.call.waiting.draft' };
  }
}

export function voiceCallFailureText(failure: VoiceCallFailure): VoiceCallText {
  switch (failure.kind) {
    case 'microphone':
      return { key: 'chat.voice.microphone' };
    case 'outdated':
      return { key: 'chat.voice.outdated' };
    case 'no-stt':
      return { key: 'chat.voice.noEngine' };
    case 'no-tts':
      return { key: 'chat.read.noEngine' };
    case 'disconnected':
      return { key: 'voice.call.error.disconnected', params: { error: failure.error } };
    case 'stt-failed':
      return { key: 'voice.call.error.stt', params: { error: failure.error } };
    case 'tts-failed':
      return { key: 'voice.call.error.tts', params: { error: failure.error } };
    case 'send-failed':
      return { key: 'voice.call.error.send', params: { error: failure.error } };
    case 'failed':
      return { key: 'voice.call.error.failed', params: { error: failure.error } };
  }
}

export function voiceCallFallbackText(_fallback: VoiceCallFallback): VoiceCallText {
  return { key: 'voice.call.fallback.default' };
}

export function voiceCallFailureFromErrorCode(code: string, message: string): VoiceCallFailure {
  switch (code) {
    case 'no_stt':
      return { kind: 'no-stt' };
    case 'no_tts':
      return { kind: 'no-tts' };
    case 'stt_failed':
      return { kind: 'stt-failed', error: message };
    case 'tts_failed':
      return { kind: 'tts-failed', error: message };
    case 'model_failed':
    case 'failed':
    default:
      return { kind: 'failed', error: message };
  }
}

export type VoiceCallTranscriptEntry = {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly at?: number;
};

export type VoiceCallTurnDraft = {
  readonly turn: number;
  readonly userText: string;
  readonly userFinal: boolean;
  readonly replyText: string;
  readonly done: boolean;
  readonly mergedInto?: number;
  readonly userAt?: number;
  readonly replyAt?: number;
};

export type VoiceCallTranscriptDraft = {
  readonly turns: readonly VoiceCallTurnDraft[];
};

export const EMPTY_VOICE_CALL_TRANSCRIPT: VoiceCallTranscriptDraft = { turns: [] };

export type VoiceCallTranscriptEvent =
  | { readonly type: 'transcript'; readonly turn: number; readonly text: string; readonly final: boolean }
  | { readonly type: 'reply'; readonly turn: number; readonly text: string }
  | { readonly type: 'reply-reset'; readonly turn: number }
  | { readonly type: 'turn-done'; readonly turn: number; readonly mergedInto?: number }
  | { readonly type: 'turn-cancelled'; readonly turn: number };

function withTurn(
  draft: VoiceCallTranscriptDraft,
  turn: number,
  update: (current: VoiceCallTurnDraft) => VoiceCallTurnDraft,
): VoiceCallTranscriptDraft {
  const index = draft.turns.findIndex((entry) => entry.turn === turn);
  if (index === -1) {
    const created = update({ turn, userText: '', userFinal: false, replyText: '', done: false });
    return { turns: [...draft.turns, created].sort((left, right) => left.turn - right.turn) };
  }
  const current = draft.turns[index] as VoiceCallTurnDraft;
  const next = update(current);
  if (next === current) return draft;
  const turns = draft.turns.slice();
  turns[index] = next;
  return { turns };
}

export function applyVoiceCallTranscript(
  draft: VoiceCallTranscriptDraft,
  event: VoiceCallTranscriptEvent,
  now: number,
): VoiceCallTranscriptDraft {
  switch (event.type) {
    case 'transcript':
      return withTurn(draft, event.turn, (current) => ({
        ...current,
        userText: event.text,
        userFinal: event.final,
        ...(event.final ? { userAt: now } : {}),
      }));
    case 'reply':
      if (event.text === '') return draft;
      return withTurn(draft, event.turn, (current) => ({
        ...current,
        replyText: current.replyText + event.text,
      }));
    case 'reply-reset':
      return withTurn(draft, event.turn, (current) => {
        if (current.replyText === '') return current;
        const next = { ...current, replyText: '' };
        delete next.replyAt;
        return next;
      });
    case 'turn-done':
      return withTurn(draft, event.turn, (current) => {
        const replyAt =
          event.mergedInto === undefined && current.replyText.trim() !== '' && current.replyAt === undefined
            ? now
            : current.replyAt;
        return {
          ...current,
          done: true,
          ...(event.mergedInto === undefined ? {} : { mergedInto: event.mergedInto }),
          ...(replyAt === undefined ? {} : { replyAt }),
        };
      });
    case 'turn-cancelled':
      return withTurn(draft, event.turn, (current) => {
        if (current.userFinal || current.userText === '') return current;
        const next = { ...current, userText: '' };
        delete next.userAt;
        return next;
      });
  }
}

export function voiceCallTranscriptEntries(
  draft: VoiceCallTranscriptDraft,
  fallbackAt?: number,
): VoiceCallTranscriptEntry[] {
  const entries: VoiceCallTranscriptEntry[] = [];
  for (const turn of [...draft.turns].sort((left, right) => left.turn - right.turn)) {
    if (turn.mergedInto !== undefined) continue;
    if (turn.userFinal && turn.userText.trim() !== '') {
      const at = turn.userAt ?? fallbackAt;
      entries.push({
        role: 'user',
        text: turn.userText,
        ...(at === undefined ? {} : { at }),
      });
    }
    if (turn.replyText.trim() !== '') {
      const at = turn.replyAt ?? fallbackAt;
      entries.push({
        role: 'assistant',
        text: turn.replyText,
        ...(at === undefined ? {} : { at }),
      });
    }
  }
  return entries;
}

export type VoiceCallRecap = {
  readonly callId: string;
  readonly durationMs: number;
  readonly transcript: readonly VoiceCallTranscriptEntry[];
};

export function buildVoiceCallRecap(input: {
  readonly callId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly transcript: readonly VoiceCallTranscriptEntry[];
}): VoiceCallRecap {
  return {
    callId: input.callId,
    durationMs: Math.max(0, input.endedAt - input.startedAt),
    transcript: input.transcript,
  };
}

export function voiceCallRecapTitle(recap: VoiceCallRecap): VoiceCallText {
  return {
    key: 'voice.call.recap.title',
    params: { duration: formatVoiceCallElapsed(recap.durationMs) },
  };
}

export type VoiceCallRecapTeam = {
  readonly team: string;
  readonly leader: string;
};

export function voiceCallRecapFromStored(recap: StoredVoiceCallRecap): VoiceCallRecap {
  return {
    callId: recap.callId,
    durationMs: recap.durationMs,
    transcript: recap.transcript.map((turn) => ({
      role: turn.role,
      text: turn.text,
      ...(turn.at === undefined ? {} : { at: turn.at }),
    })),
  };
}

export function voiceCallRecapOfMessage(message: Message): VoiceCallRecap | null {
  if (message.kind !== 'assistant' || message.voiceCall === undefined) return null;
  return voiceCallRecapFromStored(message.voiceCall);
}

export function dedupeVoiceCallRecaps(
  local: readonly VoiceCallRecap[],
  stored: readonly VoiceCallRecap[],
): VoiceCallRecap[] {
  const storedIds = new Set(stored.map((recap) => recap.callId));
  return local.filter((recap) => !storedIds.has(recap.callId));
}

export function voiceCallBarLabelText(teamName: string | undefined): VoiceCallText {
  const team = teamName?.trim() ?? '';
  return team === ''
    ? { key: 'voice.call.barLabel' }
    : { key: 'voice.call.inTeamLabel', params: { team } };
}

export function voiceCallCardLabelText(teamName: string | undefined): VoiceCallText {
  const team = teamName?.trim() ?? '';
  return team === ''
    ? { key: 'voice.call.cardLabel' }
    : { key: 'voice.call.inTeamLabel', params: { team } };
}

export function voiceCallTeamChipText(teamName: string | undefined): VoiceCallText | null {
  const team = teamName?.trim() ?? '';
  return team === '' ? null : { key: 'voice.call.teamChip', params: { team } };
}

export function voiceCallTeamContextText(
  name: string | undefined,
  teamName: string | undefined,
): VoiceCallText | null {
  const team = teamName?.trim() ?? '';
  if (team === '') return null;
  return { key: 'voice.call.teamContext', params: { name: name?.trim() ?? '', team } };
}

export function voiceCallRecapAssistantName(team: VoiceCallRecapTeam | undefined): string {
  return team?.leader.trim() ?? '';
}

export type VoiceCallServerEvent =
  | { readonly kind: 'phase'; readonly turn: number; readonly phase: 'listening' | 'thinking' | 'speaking' | 'working' }
  | { readonly kind: 'transcript'; readonly turn: number; readonly text: string; readonly final: boolean }
  | { readonly kind: 'reply'; readonly turn: number; readonly text: string }
  | { readonly kind: 'reply-reset'; readonly turn: number }
  | { readonly kind: 'speech-start'; readonly turn: number; readonly rate: number }
  | { readonly kind: 'speech-end'; readonly turn: number }
  | {
      readonly kind: 'turn-done';
      readonly turn: number;
      readonly waitingFor: VoiceCallWaiting | null;
      readonly mergedInto?: number;
    }
  | {
      readonly kind: 'error';
      readonly turn: number | null;
      readonly code: string;
      readonly message: string;
      readonly fatal: boolean;
    }
  | { readonly kind: 'fallback'; readonly reason: string; readonly message: string };

export function mapVoiceCallServerFrame(frame: VoiceCallServerFrame): VoiceCallServerEvent | null {
  switch (frame.type) {
    case 'ready':
    case 'prepare':
    case 'mode':
      return null;
    case 'state':
      return { kind: 'phase', turn: frame.turn, phase: frame.phase };
    case 'transcript':
      return { kind: 'transcript', turn: frame.turn, text: frame.text, final: frame.final };
    case 'reply':
      return { kind: 'reply', turn: frame.turn, text: frame.text };
    case 'reply.reset':
      return { kind: 'reply-reset', turn: frame.turn };
    case 'speech.start':
      return { kind: 'speech-start', turn: frame.turn, rate: frame.rate };
    case 'speech.end':
      return { kind: 'speech-end', turn: frame.turn };
    case 'turn.done':
      return {
        kind: 'turn-done',
        turn: frame.turn,
        waitingFor: frame.waitingFor,
        ...(frame.mergedInto === undefined ? {} : { mergedInto: frame.mergedInto }),
      };
    case 'error':
      return {
        kind: 'error',
        turn: frame.turn,
        code: frame.code,
        message: frame.message,
        fatal: frame.fatal,
      };
    case 'fallback':
      return { kind: 'fallback', reason: frame.reason, message: frame.message };
  }
}

export function voiceCallAvailable(
  connected: boolean,
  features: readonly string[] | null | undefined,
): boolean {
  return connected && features !== undefined && features !== null && features.includes(VOICE_CALL_FEATURE);
}

export function voiceCallTeamAvailable(
  connected: boolean,
  features: readonly string[] | null | undefined,
): boolean {
  return (
    connected &&
    features !== undefined &&
    features !== null &&
    features.includes(VOICE_CALL_FEATURE) &&
    features.includes(VOICE_CALL_TEAM_FEATURE)
  );
}

export function voiceCallStartAvailable(
  conversationKind: Conversation['kind'] | null | undefined,
  connected: boolean,
  features: readonly string[] | null | undefined,
): boolean {
  if (conversationKind === 'team') return voiceCallTeamAvailable(connected, features);
  if (conversationKind === 'main') return voiceCallAvailable(connected, features);
  return false;
}

export function voiceCallSocketUrl(serverUrl: string, path: string): string {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:';
  url.pathname = path;
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function voiceCallLeaderBotId(conversation: Pick<Conversation, 'kind' | 'bot' | 'members'>): string {
  if (conversation.kind !== 'team') return conversation.bot;
  const leader = conversation.members?.find((member) => member.role === 'leader');
  return leader?.bot ?? conversation.bot;
}

export function voiceCallTeamName(
  conversation: Pick<Conversation, 'kind' | 'title'> | null | undefined,
): string {
  if (!conversation || conversation.kind !== 'team') return '';
  return conversation.title?.trim() ?? '';
}

export function voiceCallRecapTeamOf(
  conversation: Pick<Conversation, 'kind' | 'bot' | 'title' | 'members'> | null | undefined,
  botName: (botId: string) => string | undefined,
): VoiceCallRecapTeam | undefined {
  if (!conversation || conversation.kind !== 'team') return undefined;
  const leaderId = voiceCallLeaderBotId(conversation);
  return {
    team: voiceCallTeamName(conversation),
    leader: botName(leaderId)?.trim() || leaderId,
  };
}
