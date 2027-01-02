import { useSyncExternalStore } from 'react';
import { call } from './server.ts';
import { getClassifyState, useClassify } from './store.ts';
import { speechCapture } from './voiceNative.ts';
import {
  createVoiceCallSession,
  type VoiceCallInfo,
  type VoiceCallServerApi,
  type VoiceCallSession,
} from './voiceCallSession.ts';
import { openVoiceCallSocket } from './voiceCallSocket.ts';
import {
  VOICE_CALL_IDLE,
  voiceCallAvailable,
  voiceCallLeaderBotId,
  voiceCallStartAvailable,
  type VoiceCallRecap,
  type VoiceCallState,
} from './voiceCall.ts';
import { createReadAloudOutput } from './readAloudOutput.ts';
import { voiceLanguage } from './voiceLanguageRuntime.ts';

export type VoiceCallSnapshot = {
  readonly state: VoiceCallState;
  readonly call: VoiceCallInfo | null;
  readonly transcriptOpen: boolean;
  readonly recaps: Readonly<Record<string, readonly VoiceCallRecap[]>>;
};

const api: VoiceCallServerApi = {
  open: (input) => call('voice.call.open', input),
  close: async (callId) => {
    await call('voice.call.close', { call: callId });
  },
  interrupt: async (callId, turn) => {
    await call('voice.call.interrupt', { call: callId, turn });
  },
};

let transcriptOpen = true;
let recaps: Record<string, readonly VoiceCallRecap[]> = {};
const listeners = new Set<() => void>();

function refresh(): void {
  snapshot = {
    state: session.getState(),
    call: session.getCall(),
    transcriptOpen,
    recaps,
  };
  for (const listener of listeners) listener();
}

const session: VoiceCallSession = createVoiceCallSession({
  api,
  hasFeature: (feature) => {
    const state = getClassifyState();
    return state.connection?.kind === 'connected' && state.features?.includes(feature) === true;
  },
  isConnected: () => getClassifyState().connection?.kind === 'connected',
  serverUrl: () => getClassifyState().pairing?.url ?? null,
  headers: () => getClassifyState().pairing?.headers,
  language: () => {
    const code = voiceLanguage();
    return /^[a-z]{2}$/.test(code) ? code : null;
  },
  capture: speechCapture,
  output: () => createReadAloudOutput(),
  openSocket: openVoiceCallSocket,
  onRecap: (conversation, recap) => {
    recaps = { ...recaps, [conversation]: [...(recaps[conversation] ?? []), recap] };
  },
});

session.subscribe(refresh);

let snapshot: VoiceCallSnapshot = {
  state: VOICE_CALL_IDLE,
  call: null,
  transcriptOpen,
  recaps,
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): VoiceCallSnapshot {
  return snapshot;
}

export function useVoiceCall(): VoiceCallSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useVoiceCallAvailable(): boolean {
  const connected = useClassify((state) => state.connection?.kind === 'connected');
  const features = useClassify((state) => state.features);
  return voiceCallAvailable(connected, features);
}

export function useVoiceCallStartAvailable(conversationId: string): boolean {
  const connected = useClassify((state) => state.connection?.kind === 'connected');
  const features = useClassify((state) => state.features);
  const kind = useClassify((state) => state.conversations[conversationId]?.kind);
  return voiceCallStartAvailable(kind, connected, features);
}

export async function startVoiceCall(conversation: string): Promise<void> {
  if (session.getState().phase !== 'idle') return;
  const target = getClassifyState().conversations[conversation];
  const botId = target ? voiceCallLeaderBotId(target) : '';
  await session.start({
    conversation,
    botId,
    ...(target?.kind === 'team' ? { team: true } : {}),
  });
}

export async function endVoiceCall(): Promise<void> {
  await session.end();
}

export async function retryVoiceCall(): Promise<void> {
  await session.retry();
}

export function toggleVoiceCallMute(): void {
  session.toggleMute();
}

export function setVoiceCallMuted(muted: boolean): void {
  session.mute(muted);
}

export function setVoiceCallTranscriptOpen(next: boolean): void {
  if (transcriptOpen === next) return;
  transcriptOpen = next;
  refresh();
}

export function toggleVoiceCallTranscript(): void {
  setVoiceCallTranscriptOpen(!transcriptOpen);
}

export function connectionLostVoiceCall(): void {
  session.connectionLost();
}
