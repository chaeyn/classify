import { useCallback, useSyncExternalStore } from 'react'
import { isFake } from '../assistant/demoMode'
import { claimCallAudio, releaseCallAudio } from './audioOwner'
import { createLegacyCallTransport } from './callAdapter'
import { createSwitchingCallTransport } from './callSwitch'
import { callMediaDeps } from './client'
import { teamSessionKey } from '../../shared/teams'
import type { VoiceCallDuplexStatusResult, VoiceCallMode } from '../../shared/voice'
import { CALL_IDLE, type CallState } from './callMachine'
import { reportCallPresence } from './callPresence'
import { createCallController, type CallController } from './callController'
import { webSpeechOutput } from './speaker'

export type SharedCall = {
  getState(): CallState
  subscribe(listener: () => void): () => void
  sessionKey?(): string | null
  start(sessionKey: string, mode?: VoiceCallMode): void
  end(): Promise<void>
  mute(muted: boolean): void
  toggleMute(): void
  duplexStatus?(): Promise<VoiceCallDuplexStatusResult>
}

function presenceFor(state: CallState, sessionKey: string | null) {
  return {
    active: state.phase !== 'idle' && state.failure === null,
    failed: state.failure !== null,
    sessionKey,
  }
}

function fakeCallVariant(): string | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (!isFake(query.get('fake'))) return null
  return query.get('fakeCall')
}

function fakeCallState(variant: string): CallState {
  const running = { ...CALL_IDLE, run: 1, startedAt: Date.now() - 18_000 }
  switch (variant) {
    case 'starting':
      return { ...running, phase: 'starting' }
    case 'listening':
      return { ...running, phase: 'listening', partial: 'What is on my calendar today?' }
    case 'team-listening':
      return { ...running, phase: 'listening', partial: 'What is on the launch checklist?' }
    case 'thinking':
      return {
        ...running,
        phase: 'thinking',
        turn: 1,
        partial: 'Summarize the design review notes',
      }
    case 'speaking':
      return {
        ...running,
        phase: 'speaking',
        turn: 1,
        partial: 'What is on my calendar today?',
        replyText: 'You have a design review at 10 and lunch at noon.',
      }
    case 'working':
      return {
        ...running,
        phase: 'working',
        turn: 1,
        partial: 'Move lunch to 12:30',
      }
    case 'muted':
      return { ...running, phase: 'listening', muted: true }
    case 'waiting':
      return { ...running, phase: 'listening', turn: 1, waitingFor: 'choice' }
    case 'preparing':
      return { ...running, phase: 'starting', prepare: { phase: 'loading' } }
    case 'duplex':
      return {
        ...running,
        phase: 'listening',
        turn: 1,
        mode: 'duplex',
        partial: 'What is on my calendar today?',
        replyText: 'Here is the short version from the local voice model.',
      }
    case 'fallback':
      return {
        ...running,
        phase: 'listening',
        turn: 1,
        mode: 'default',
        fallback: {
          reason: 'runtime_failed',
          message: 'The local voice model stopped, so this call uses the default mode.',
        },
      }
    case 'error-disconnected':
      return {
        ...CALL_IDLE,
        failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
      }
    case 'error-stt':
      return {
        ...CALL_IDLE,
        failure: { kind: 'stt-failed', error: 'engine stalled' },
      }
    case 'error-mic':
      return { ...CALL_IDLE, failure: { kind: 'microphone' } }
    case 'error-tts':
      return {
        ...CALL_IDLE,
        failure: { kind: 'tts-unready', notice: { kind: 'no-engine' } },
      }
    default:
      return CALL_IDLE
  }
}

function fakeDuplexStatus(variant: string) {
  if (variant === 'mode-menu-available') {
    return { available: true, reason: null, message: null } as const
  }
  if (variant === 'mode-menu-unavailable') {
    return {
      available: false,
      reason: 'not_installed',
      message: 'The local voice model is not installed.',
    } as const
  }
  return null
}

const FAKE_TEAM_CALL_KEY = teamSessionKey('chief', 'conv-launch-desk')

function createFakeCall(variant: string): SharedCall {
  let state = fakeCallState(variant)
  const teamCall = variant.startsWith('team-')
  let sessionKey: string | null =
    state.phase !== 'idle' || state.failure !== null
      ? teamCall
        ? FAKE_TEAM_CALL_KEY
        : 'agent:chief:main'
      : null
  const duplexStatus = fakeDuplexStatus(variant)
  const listeners = new Set<() => void>()
  const set = (next: CallState) => {
    state = next
    reportCallPresence(presenceFor(next, sessionKey))
    for (const listener of listeners) listener()
  }
  reportCallPresence(presenceFor(state, sessionKey))
  const call: SharedCall = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    sessionKey: () => sessionKey,
    start(nextSessionKey, mode) {
      if (state.phase !== 'idle') return
      sessionKey = nextSessionKey
      set({
        ...CALL_IDLE,
        phase: 'listening',
        run: state.run + 1,
        turn: state.turn,
        startedAt: Date.now(),
        partial: 'What is on my calendar today?',
        ...(mode === 'duplex' ? { mode: 'duplex' as const } : {}),
      })
    },
    async end() {
      if (state.phase === 'idle' && state.failure === null) return
      sessionKey = null
      set({ ...CALL_IDLE, run: state.run, turn: state.turn })
    },
    mute(muted) {
      if (state.phase === 'idle' || state.muted === muted) return
      set({ ...state, muted, partial: '' })
    },
    toggleMute() {
      call.mute(!state.muted)
    },
    ...(duplexStatus
      ? {
          duplexStatus: async () => ({
            ok: true as const,
            value: { ...duplexStatus },
          }),
        }
      : {}),
  }
  return call
}

function createRealCall(): SharedCall | null {
  if (!callMediaDeps()) return null
  let generation = 0
  let controller: CallController | null = null
  let unsubscribe: (() => void) | null = null
  let state: CallState = CALL_IDLE
  let currentSessionKey: string | null = null
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }
  const voiceCall = typeof window === 'undefined' ? undefined : window.classify?.voiceCall
  const duplexStatus = voiceCall?.duplexStatus
  const call: SharedCall = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    sessionKey: () => currentSessionKey,
    ...(duplexStatus && voiceCall ? { duplexStatus: () => duplexStatus.call(voiceCall) } : {}),
    start(sessionKey, mode) {
      if (state.phase !== 'idle') return
      const media = callMediaDeps()
      const assistant = typeof window === 'undefined' ? undefined : window.classify?.assistant
      const connection =
        typeof window === 'undefined' ? undefined : window.classify?.connection?.classifyServer
      if (!media || !assistant) return
      currentSessionKey = sessionKey
      unsubscribe?.()
      unsubscribe = null
      const id = ++generation
      const next = createCallController({
        createTransport: () =>
          createSwitchingCallTransport({
            createLegacy: () =>
              createLegacyCallTransport({
                voice: media.voice,
                ...(media.device ? { device: media.device } : {}),
                assistant,
                ...(connection ? { connection } : {}),
                sessionKey,
              }),
            createServer: async () => {
              const voiceCall =
                typeof window === 'undefined' ? undefined : window.classify?.voiceCall
              if (!voiceCall) return null
              const { createServerCallTransport } = await import('./callServer')
              return createServerCallTransport({
                call: voiceCall,
                sessionKey,
                microphone: () => media.voice.microphone(),
              })
            },
            status: () => media.voice.status(),
          }),
        capture: media.capture,
        output: webSpeechOutput,
        claimAudio: () => {
          claimCallAudio()
        },
        releaseAudio: () => {
          if (id === generation) releaseCallAudio()
        },
      })
      controller = next
      state = next.getState()
      reportCallPresence(presenceFor(state, currentSessionKey))
      unsubscribe = next.subscribe(() => {
        if (controller !== next || id !== generation) return
        state = next.getState()
        reportCallPresence(presenceFor(state, currentSessionKey))
        notify()
      })
      void next.start(mode)
    },
    async end() {
      if (!controller) return
      await controller.end()
      currentSessionKey = null
      reportCallPresence(presenceFor(state, currentSessionKey))
    },
    mute(muted) {
      controller?.mute(muted)
    },
    toggleMute() {
      controller?.toggleMute()
    },
  }
  return call
}

let shared: SharedCall | null | undefined

export function sharedCall(): SharedCall | null {
  if (shared !== undefined) return shared
  const variant = fakeCallVariant()
  shared = variant ? createFakeCall(variant) : createRealCall()
  return shared
}

export function useSharedCall(call?: SharedCall | null): {
  call: SharedCall | null
  state: CallState
} {
  const resolved = call === undefined ? sharedCall() : call
  const subscribe = useCallback(
    (listener: () => void) => resolved?.subscribe(listener) ?? (() => undefined),
    [resolved],
  )
  const getState = useCallback(() => resolved?.getState() ?? CALL_IDLE, [resolved])
  const state = useSyncExternalStore(subscribe, getState, getState)
  return { call: resolved, state }
}
