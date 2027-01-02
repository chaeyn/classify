import type { VoiceBuiltinState, VoiceEngineState, VoiceTtsVoice } from '@chaeyn/classify-protocol'
import { currentLanguage } from '../../shared/i18n'
import type { VoiceApi, VoiceDeviceApi, VoiceStatus } from '../../shared/voice'
import { resolveVoiceLocale } from '../../shared/voice-language'
import { isFake } from '../assistant/demoMode'
import { microphoneCapture, type VoiceCapture } from './capture'
import type { ReadAloudDeps } from './readAloud'
import { webSpeechOutput } from './speaker'
import type { VoiceInputDeps } from './voiceInput'
import { voiceLanguageStore } from './voiceLanguage'

const FAKE_VARIANTS = [
  'ready',
  'unavailable',
  'installing',
  'failed',
  'external',
  'unsupported',
  'minjun',
] as const
type FakeVariant = (typeof FAKE_VARIANTS)[number]

const NANO: VoiceEngineState = {
  engine: 'cohere-nano',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

const CANORA: VoiceEngineState = { ...NANO, engine: 'canora-korean' }

const FAKE_SPEECH_RATE = 24_000
const FAKE_SPEECH_PIECES = 30
const FAKE_INSTALL_BYTES = 997_000_000

const FAKE_TRANSCRIPT = 'Draft a short reply to the design review'

function fakeBuiltin(variant: FakeVariant): VoiceBuiltinState {
  switch (variant) {
    case 'unavailable':
      return { phase: 'missing' }
    case 'installing':
      return { phase: 'installing', done: 418_740_000, total: FAKE_INSTALL_BYTES }
    case 'failed':
      return { phase: 'failed', error: 'encoder.int8.onnx: checksum mismatch' }
    case 'unsupported':
      return { phase: 'unsupported' }
    default:
      return { phase: 'installed' }
  }
}

function createFakeVoice(variant: FakeVariant): VoiceApi {
  let builtin = fakeBuiltin(variant)
  let external =
    variant === 'external' ? { url: 'https://speech.example.com', keySaved: true } : null
  let ttsVoice: VoiceTtsVoice = variant === 'minjun' ? 'minjun' : 'seoyeon'
  let read = 0
  const status = (): VoiceStatus => {
    const installed = builtin.phase === 'installed'
    const local = installed ? {} : ({ ready: false, reason: 'not_installed' } as const)
    const remote: VoiceEngineState = {
      engine: 'external',
      backend: 'external',
      remote: true,
      ready: external !== null,
      reason: external === null ? 'not_chosen' : null,
    }
    return {
      stt: [remote, { ...NANO, ...local }],
      tts: [remote, { ...CANORA, ...local }],
      gpuServer: external?.url ?? null,
      builtin,
      external,
      ttsVoice,
    }
  }
  const ready = () => external !== null || builtin.phase === 'installed'
  return {
    status: async () => ({ ok: true, value: status() }),
    open: async () => ({ ok: true, value: { session: 'fake-voice' } }),
    push: async () => ({ ok: true, value: null }),
    close: async () => ({ ok: true, value: { text: FAKE_TRANSCRIPT, engine: NANO.engine } }),
    cancel: async () => ({ ok: true, value: null }),
    microphone: async () => true,
    ttsOpen: async () => {
      if (!ready()) return { ok: false, code: 'failed', error: 'no text-to-speech engine is ready' }
      read = 0
      return { ok: true, value: { session: 'fake-speech' } }
    },
    ttsRead: async () => {
      read += 1
      return {
        ok: true,
        value: {
          audio: new Uint8Array(FAKE_SPEECH_RATE * 4),
          rate: FAKE_SPEECH_RATE,
          done: read >= FAKE_SPEECH_PIECES,
        },
      }
    },
    ttsCancel: async () => ({ ok: true, value: null }),
    setExternal: async ({ url, apiKey }) => {
      external =
        url === null
          ? null
          : {
              url,
              keySaved:
                apiKey === undefined ? external?.url === url && external.keySaved : apiKey !== null,
            }
      return { ok: true, value: status() }
    },
    install: async () => {
      if (builtin.phase !== 'unsupported') builtin = { phase: 'installed' }
      return { ok: true, value: status() }
    },
    setVoice: async (voice) => {
      ttsVoice = voice
      return { ok: true, value: status() }
    },
    onPartial: () => () => undefined,
  }
}

const fakeCapture: VoiceCapture = {
  start: async () => ({ stop: async () => undefined }),
}

function fakeVariant(): FakeVariant | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (!isFake(query.get('fake'))) return null
  const asked = query.get('fakeVoice')
  return FAKE_VARIANTS.find((variant) => variant === asked) ?? 'ready'
}

let fake: VoiceApi | null = null

function voiceApi(): VoiceApi | null {
  const variant = fakeVariant()
  if (variant) return (fake ??= createFakeVoice(variant))
  return typeof window === 'undefined' ? null : (window.classify?.voice ?? null)
}

export function voiceInputDeps(): VoiceInputDeps | null {
  const api = voiceApi()
  if (!api) return null
  const fake = fakeVariant()
  const device = fake ? undefined : window.classify?.speech
  return {
    api,
    capture: fake ? fakeCapture : microphoneCapture,
    locale: () => resolveVoiceLocale(voiceLanguageStore.get(), currentLanguage()),
    ...(device ? { device } : {}),
  }
}

export function readAloudDeps(): ReadAloudDeps | null {
  const api = voiceApi()
  return api ? { api, output: webSpeechOutput } : null
}

export type CallMediaDeps = {
  readonly voice: VoiceApi
  readonly device?: VoiceDeviceApi
  readonly capture: VoiceCapture
  readonly fake: boolean
}

export function callMediaDeps(): CallMediaDeps | null {
  const api = voiceApi()
  if (!api) return null
  const fake = fakeVariant()
  const device = fake ? undefined : window.classify?.speech
  return {
    voice: api,
    capture: fake ? fakeCapture : microphoneCapture,
    fake: fake !== null,
    ...(device ? { device } : {}),
  }
}
