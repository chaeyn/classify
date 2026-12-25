import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { VoiceApi, VoiceResult } from '../../shared/voice'
import { ClassifyServerCallError } from './client'
import type { ServerSettingsSource } from './settings'

type VoiceSource = Pick<ServerSettingsSource, 'isConnected' | 'call'> & {
  readonly onEvent?: ServerSettingsSource['onEvent']
}

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): VoiceResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  return {
    ok: false,
    code: 'failed',
    error: error instanceof Error ? error.message : String(error),
  }
}

function speechFailure(error: unknown): VoiceResult<never> {
  return error instanceof ClassifyServerCallError && error.code === 'invalid_params'
    ? { ok: false, code: 'unspeakable', error: error.message }
    : failure(error)
}

export function createVoiceService(
  source: VoiceSource,
  askMicrophone: () => Promise<boolean>,
  language: () => string | null = () => null,
): VoiceApi {
  const run = async <T>(
    work: () => Promise<T>,
    fail: (error: unknown) => VoiceResult<never> = failure,
  ): Promise<VoiceResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return fail(error)
    }
  }
  return {
    status: () => run(() => source.call('voice.status', {})),
    open: () => run(() => source.call('voice.stt.open', { language: language() })),
    push: (session, audio) =>
      run(async () => {
        const encoded = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)
        await source.call('voice.stt.push', { session, audio: encoded.toString('base64') })
        return null
      }),
    close: (session) => run(() => source.call('voice.stt.close', { session })),
    cancel: (session) =>
      run(async () => {
        await source.call('voice.stt.cancel', { session })
        return null
      }),
    microphone: askMicrophone,
    ttsOpen: (text) => run(() => source.call('voice.tts.open', { text }), speechFailure),
    ttsRead: (session) =>
      run(async () => {
        const piece = await source.call('voice.tts.read', { session })
        return {
          audio: new Uint8Array(Buffer.from(piece.audio, 'base64')),
          rate: piece.rate,
          done: piece.done,
        }
      }),
    ttsCancel: (session) =>
      run(async () => {
        await source.call('voice.tts.cancel', { session })
        return null
      }),
    setExternal: (input) => run(() => source.call('voice.external.set', input)),
    install: () => run(() => source.call('voice.install', {})),
    setVoice: (voice) => run(() => source.call('voice.tts.voice.set', { voice })),
    onPartial(listener) {
      if (!source.onEvent) return () => undefined
      return source.onEvent((frame) => {
        if (frame.event === 'voice.stt.partial') listener(frame.data)
      })
    },
  }
}
