import {
  METHODS,
  parse,
  parseVoiceCallClientFrame,
  VOICE_CALL_AUDIO_MAX_BYTES,
  VOICE_CALL_CONTROL_MAX_BYTES,
  VOICE_CALL_TEAM_FEATURE,
  VOICE_PUSH_MAX_BYTES,
  voiceCallTurn,
  type FeatureMissing,
  type Params,
  type Result,
  type SttPartial,
  type SttTranscript,
  type VoiceCallClientFrame,
  type VoiceCallErrorCode,
  type VoiceCallPhase,
  type VoiceCallWaitingFor,
  type VoiceTtsVoice,
} from '@chaeyn/classify-protocol'

export const VOICE_CHANNELS = {
  status: 'voice:status',
  open: 'voice:open',
  push: 'voice:push',
  close: 'voice:close',
  cancel: 'voice:cancel',
  microphone: 'voice:microphone',
  ttsOpen: 'voice:tts-open',
  ttsRead: 'voice:tts-read',
  ttsCancel: 'voice:tts-cancel',
  setExternal: 'voice:external-set',
  install: 'voice:install',
  setVoice: 'voice:tts-voice-set',
  partial: 'voice:partial',
} as const

export const SPEECH_CHANNELS = {
  available: 'speech:available',
  locales: 'speech:locales',
  open: 'speech:open',
  push: 'speech:push',
  close: 'speech:close',
  cancel: 'speech:cancel',
  partial: 'speech:partial',
} as const

export type VoiceStatus = Result<'voice.status'>

export type VoiceSpeech = { audio: Uint8Array; rate: number; done: boolean }

export type VoicePartial = SttPartial

export type VoiceExternalInput = Params<'voice.external.set'>

export type VoiceResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'offline' | 'failed' | 'unspeakable'; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type VoiceCallDuplexStatusResult = VoiceResult<VoiceCallDuplexStatus>

export type VoiceDevicePartial = { readonly session: string; readonly text: string }

export type VoiceDeviceLocale = { readonly locale: string; readonly installed: boolean }

export type VoiceDeviceFailReason = 'unsupported' | 'locale' | 'assets'

export type VoiceDeviceResult<T> =
  | { ok: true; value: T }
  | {
      ok: false
      code: 'unavailable' | 'failed'
      error: string
      reason?: VoiceDeviceFailReason
    }

export type VoiceDeviceApi = {
  available(): Promise<boolean>
  locales(): Promise<VoiceDeviceLocale[]>
  open(): Promise<VoiceDeviceResult<{ session: string }>>
  push(session: string, audio: Uint8Array): Promise<VoiceDeviceResult<null>>
  close(session: string): Promise<VoiceDeviceResult<{ text: string }>>
  cancel(session: string): Promise<VoiceDeviceResult<null>>
  onPartial?(listener: (partial: VoiceDevicePartial) => void): () => void
}

export type VoiceApi = {
  status(): Promise<VoiceResult<VoiceStatus>>
  open(): Promise<VoiceResult<{ session: string }>>
  push(session: string, audio: Uint8Array): Promise<VoiceResult<null>>
  close(session: string): Promise<VoiceResult<SttTranscript>>
  cancel(session: string): Promise<VoiceResult<null>>
  microphone(): Promise<boolean>
  ttsOpen(text: string): Promise<VoiceResult<{ session: string }>>
  ttsRead(session: string): Promise<VoiceResult<VoiceSpeech>>
  ttsCancel(session: string): Promise<VoiceResult<null>>
  setExternal(input: VoiceExternalInput): Promise<VoiceResult<VoiceStatus>>
  install(): Promise<VoiceResult<VoiceStatus>>
  setVoice(voice: VoiceTtsVoice): Promise<VoiceResult<VoiceStatus>>
  onPartial?(listener: (partial: VoicePartial) => void): () => void
}

export function parseVoiceSession(raw: unknown): string | null {
  const parsed = parse(METHODS['voice.stt.cancel'].params, { session: raw })
  return parsed.ok ? parsed.value.session : null
}

export function parseVoiceAudio(raw: unknown): Uint8Array | null {
  return raw instanceof Uint8Array && raw.byteLength > 0 && raw.byteLength <= VOICE_PUSH_MAX_BYTES
    ? raw
    : null
}

export function parseSpeechText(raw: unknown): string | null {
  const parsed = parse(METHODS['voice.tts.open'].params, { text: raw })
  return parsed.ok ? parsed.value.text : null
}

export function parseVoiceExternal(raw: unknown): VoiceExternalInput | null {
  const parsed = parse(METHODS['voice.external.set'].params, raw)
  return parsed.ok ? parsed.value : null
}

export function parseTtsVoice(raw: unknown): VoiceTtsVoice | null {
  const parsed = parse(METHODS['voice.tts.voice.set'].params, { voice: raw })
  return parsed.ok ? parsed.value.voice : null
}

export const VOICE_CALL_CHANNELS = {
  open: 'voice-call:open',
  close: 'voice-call:close',
  interrupt: 'voice-call:interrupt',
  control: 'voice-call:control',
  audio: 'voice-call:audio',
  event: 'voice-call:event',
  duplexStatus: 'voice-call:duplex-status',
} as const

export const VOICE_CALL_DUPLEX_FEATURE = 'voice-call-duplex'

export { VOICE_CALL_TEAM_FEATURE }

export function supportsVoiceCallTeam(features: readonly string[] | null | undefined): boolean {
  return features?.includes(VOICE_CALL_TEAM_FEATURE) === true
}

const VOICE_CALL_MODES = ['default', 'duplex'] as const

export type VoiceCallMode = (typeof VOICE_CALL_MODES)[number]

export type VoiceCallDuplexStatus = {
  readonly available: boolean
  readonly reason: string | null
  readonly message: string | null
}

export type VoiceCallOpenInput = {
  readonly session: string
  readonly sessionKey: string
  readonly mode?: VoiceCallMode
}

export type VoiceCallOpenErrorCode =
  'outdated' | 'offline' | 'conflict' | 'no-stt' | 'no-tts' | 'failed'

export type VoiceCallOpenResult =
  | { readonly ok: true; readonly value: { readonly session: string } }
  | { readonly ok: false; readonly code: VoiceCallOpenErrorCode; readonly error: string }

export type VoiceCallEventBody =
  | { readonly kind: 'prepare'; readonly phase: string; readonly reason?: string }
  | { readonly kind: 'mode'; readonly mode: VoiceCallMode; readonly reason: string | null }
  | { readonly kind: 'fallback'; readonly reason: string; readonly message: string }
  | { readonly kind: 'state'; readonly turn: number; readonly phase: VoiceCallPhase }
  | {
      readonly kind: 'transcript'
      readonly turn: number
      readonly text: string
      readonly final: boolean
    }
  | { readonly kind: 'reply'; readonly turn: number; readonly text: string }
  | { readonly kind: 'reply-reset'; readonly turn: number }
  | { readonly kind: 'speech-start'; readonly turn: number; readonly rate: number }
  | { readonly kind: 'speech-audio'; readonly turn: number; readonly audio: Uint8Array }
  | { readonly kind: 'speech-end'; readonly turn: number }
  | {
      readonly kind: 'turn-done'
      readonly turn: number
      readonly waitingFor: VoiceCallWaitingFor | null
      readonly mergedInto?: number
    }
  | {
      readonly kind: 'error'
      readonly turn: number | null
      readonly code: VoiceCallErrorCode
      readonly message: string
      readonly fatal: boolean
    }
  | { readonly kind: 'disconnected' }

export type VoiceCallEvent = VoiceCallEventBody & { readonly session: string }

export type VoiceCallControl = VoiceCallClientFrame

export type VoiceCallApi = {
  open(input: VoiceCallOpenInput): Promise<VoiceCallOpenResult>
  close(session: string): Promise<void>
  interrupt(session: string, turn: number): Promise<void>
  endTurn(session: string, turn: number): void
  cancelTurn(session: string, turn: number): void
  startTurn(session: string, turn: number, lookbackMs?: number): void
  pushAudio(session: string, turn: number, audio: Uint8Array): void
  duplexStatus?(): Promise<VoiceCallDuplexStatusResult>
  onEvent(listener: (event: VoiceCallEvent) => void): () => void
}

const VOICE_CALL_SESSION_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const VOICE_CALL_SESSION_KEY_PATTERN = /^[A-Za-z0-9:._-]{1,256}$/

export function parseVoiceCallSession(raw: unknown): string | null {
  return typeof raw === 'string' && VOICE_CALL_SESSION_PATTERN.test(raw) ? raw : null
}

function parseVoiceCallMode(raw: unknown): VoiceCallMode | null | undefined {
  if (raw === undefined) return undefined
  if (raw === 'default' || raw === 'duplex') return raw
  return null
}

export function parseVoiceCallOpenInput(raw: unknown): VoiceCallOpenInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const session = parseVoiceCallSession(record.session)
  const sessionKey = record.sessionKey
  if (!session || typeof sessionKey !== 'string') return null
  if (!VOICE_CALL_SESSION_KEY_PATTERN.test(sessionKey)) return null
  const mode = parseVoiceCallMode(record.mode)
  if (mode === null) return null
  return mode === undefined ? { session, sessionKey } : { session, sessionKey, mode }
}

export function parseVoiceCallTurn(raw: unknown): number | null {
  const parsed = parse(voiceCallTurn, raw)
  return parsed.ok ? parsed.value : null
}

export function parseVoiceCallControl(raw: unknown): VoiceCallControl | null {
  const parsed = parseVoiceCallClientFrame(raw)
  if (!parsed.ok) return null
  const bytes = new TextEncoder().encode(JSON.stringify(parsed.value)).byteLength
  return bytes <= VOICE_CALL_CONTROL_MAX_BYTES ? parsed.value : null
}

export function parseVoiceCallAudio(raw: unknown): Uint8Array | null {
  if (!(raw instanceof Uint8Array)) return null
  if (raw.byteLength === 0 || raw.byteLength % 2 !== 0) return null
  if (raw.byteLength > VOICE_CALL_AUDIO_MAX_BYTES) return null
  return raw
}
