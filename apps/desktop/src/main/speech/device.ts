import type {
  VoiceDeviceApi,
  VoiceDeviceFailReason,
  VoiceDeviceLocale,
  VoiceDevicePartial,
  VoiceDeviceResult,
} from '../../shared/voice'

export { speechLocale } from '../../shared/voice-language'

type NativeSpeechStart =
  | { ok: true; session: string }
  | {
      ok: false
      reason: VoiceDeviceFailReason | 'failed'
      error: string
    }

type NativeSpeechFinish = { ok: true; text: string } | { ok: false; error: string }

export type NativeSpeechAddon = {
  isSupported(): boolean
  localeSupported(locale: string): Promise<boolean>
  locales?(): Promise<unknown>
  start(locale: string, onPartial: (text: string) => void): Promise<NativeSpeechStart>
  push(session: string, audio: Uint8Array): void
  finish(session: string): Promise<NativeSpeechFinish>
  cancel(session: string): void
}

const START_REASONS = new Set(['unsupported', 'locale', 'assets', 'failed'])

function isNativeSpeech(value: unknown): value is NativeSpeechAddon {
  if (typeof value !== 'object' || value === null) return false
  const addon = value as Record<string, unknown>
  return (
    typeof addon['isSupported'] === 'function' &&
    typeof addon['localeSupported'] === 'function' &&
    typeof addon['start'] === 'function' &&
    typeof addon['push'] === 'function' &&
    typeof addon['finish'] === 'function' &&
    typeof addon['cancel'] === 'function'
  )
}

function startResult(value: unknown): NativeSpeechStart | null {
  if (typeof value !== 'object' || value === null) return null
  const result = value as Record<string, unknown>
  if (result['ok'] === true && typeof result['session'] === 'string') {
    return { ok: true, session: result['session'] }
  }
  if (result['ok'] !== false || typeof result['error'] !== 'string') return null
  const reason = START_REASONS.has(String(result['reason'])) ? result['reason'] : 'failed'
  return {
    ok: false,
    reason: reason as Extract<NativeSpeechStart, { ok: false }>['reason'],
    error: result['error'],
  }
}

function finishResult(value: unknown): NativeSpeechFinish | null {
  if (typeof value !== 'object' || value === null) return null
  const result = value as Record<string, unknown>
  if (result['ok'] === true && typeof result['text'] === 'string') {
    return { ok: true, text: result['text'] }
  }
  if (result['ok'] !== false || typeof result['error'] !== 'string') return null
  return { ok: false, error: result['error'] }
}

function parseSpeechLocales(value: unknown): VoiceDeviceLocale[] {
  let raw: unknown = value
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const locales: VoiceDeviceLocale[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const locale = typeof record['locale'] === 'string' ? record['locale'] : null
    if (!locale || seen.has(locale)) continue
    seen.add(locale)
    locales.push({ locale, installed: record['installed'] === true })
  }
  return locales
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function loadNativeSpeech({
  platform,
  load,
  log = () => undefined,
}: {
  platform: NodeJS.Platform
  load: () => unknown
  log?: (message: string) => void
}): NativeSpeechAddon | null {
  if (platform !== 'darwin') return null
  try {
    const loaded: unknown = load()
    if (!isNativeSpeech(loaded)) {
      log('speech recognition addon has an unknown shape; using server speech-to-text')
      return null
    }
    if (!loaded.isSupported()) {
      log('on-device speech recognition needs macOS 26 or later; using server speech-to-text')
      return null
    }
    return loaded
  } catch (error) {
    log(`speech recognition addon unavailable: ${messageOf(error)}; using server speech-to-text`)
    return null
  }
}

export function createSpeechDevice({
  addon,
  locale,
  log = () => undefined,
}: {
  addon: NativeSpeechAddon | null
  locale: () => string
  log?: (message: string) => void
}): VoiceDeviceApi {
  let next = 0
  const sessions = new Map<string, string>()
  const listeners = new Set<(partial: VoiceDevicePartial) => void>()
  const unavailable = (
    error: string,
    reason?: VoiceDeviceFailReason,
  ): VoiceDeviceResult<never> => ({
    ok: false,
    code: 'unavailable',
    error,
    ...(reason ? { reason } : {}),
  })
  const failed = (error: string): VoiceDeviceResult<never> => ({
    ok: false,
    code: 'failed',
    error,
  })
  const emit = (partial: VoiceDevicePartial) => {
    for (const listener of [...listeners]) {
      try {
        listener(partial)
      } catch (error) {
        log(`speech partial listener failed: ${messageOf(error)}`)
      }
    }
  }
  return {
    async available() {
      if (!addon) return false
      try {
        return addon.isSupported()
      } catch (error) {
        log(`on-device speech check failed: ${messageOf(error)}`)
        return false
      }
    },
    async locales() {
      if (!addon?.locales) return []
      try {
        return parseSpeechLocales(await addon.locales())
      } catch (error) {
        log(`on-device speech locale list failed: ${messageOf(error)}`)
        return []
      }
    },
    async open() {
      if (!addon || !addon.isSupported()) {
        return unavailable('On-device speech recognition is not available.', 'unsupported')
      }
      const localeId = locale()
      try {
        if (!(await addon.localeSupported(localeId))) {
          return unavailable('Speech recognition does not support this language.', 'locale')
        }
      } catch (error) {
        log(`on-device speech locale check failed: ${messageOf(error)}`)
      }
      const id = `speech-${String(++next)}`
      try {
        const raw = await addon.start(localeId, (text) => {
          if (!sessions.has(id)) return
          emit({ session: id, text })
        })
        const started = startResult(raw)
        if (!started) return failed('On-device speech recognition returned an invalid result.')
        if (!started.ok) {
          log(`on-device speech unavailable: ${started.error}`)
          return started.reason === 'failed'
            ? failed(started.error)
            : unavailable(started.error, started.reason)
        }
        sessions.set(id, started.session)
        return { ok: true, value: { session: id } }
      } catch (error) {
        log(`on-device speech failed to start: ${messageOf(error)}`)
        return failed(messageOf(error))
      }
    },
    async push(session, audio) {
      const native = sessions.get(session)
      if (!addon || !native) return failed('No such speech session.')
      try {
        addon.push(native, audio)
        return { ok: true, value: null }
      } catch (error) {
        return failed(messageOf(error))
      }
    },
    async close(session) {
      const native = sessions.get(session)
      if (!addon || !native) return failed('No such speech session.')
      try {
        const raw = await addon.finish(native)
        const finished = finishResult(raw)
        if (!finished) return failed('On-device speech recognition returned an invalid result.')
        if (!finished.ok) {
          log(`on-device speech finish failed: ${finished.error}`)
          return failed(finished.error)
        }
        return { ok: true, value: { text: finished.text } }
      } catch (error) {
        log(`on-device speech finish failed: ${messageOf(error)}`)
        return failed(messageOf(error))
      } finally {
        sessions.delete(session)
      }
    },
    async cancel(session) {
      const native = sessions.get(session)
      if (!native) return { ok: true, value: null }
      sessions.delete(session)
      if (!addon) return { ok: true, value: null }
      try {
        addon.cancel(native)
        return { ok: true, value: null }
      } catch (error) {
        log(`on-device speech cancel failed: ${messageOf(error)}`)
        return failed(messageOf(error))
      }
    },
    onPartial(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
