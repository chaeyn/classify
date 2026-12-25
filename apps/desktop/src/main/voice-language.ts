import { readFileSync, writeFileSync } from 'node:fs'
import {
  parseVoiceLanguagePreference,
  VOICE_LANGUAGE_AUTO,
  type VoiceLanguagePreference,
} from '../shared/voice-language'

type VoiceLanguageService = {
  preference(): VoiceLanguagePreference
  set(preference: VoiceLanguagePreference): boolean
}

export function readVoiceLanguagePreference(file: string): VoiceLanguagePreference {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const stored =
      typeof value === 'object' && value !== null
        ? (value as Record<string, unknown>)['voiceLanguage']
        : undefined
    return parseVoiceLanguagePreference(stored) ?? VOICE_LANGUAGE_AUTO
  } catch {
    return VOICE_LANGUAGE_AUTO
  }
}

export function createVoiceLanguageService(deps: { readonly file: string }): VoiceLanguageService {
  let preference = readVoiceLanguagePreference(deps.file)
  return {
    preference: () => preference,
    set(next) {
      const parsed = parseVoiceLanguagePreference(next)
      if (!parsed || parsed === preference) return false
      preference = parsed
      try {
        writeFileSync(deps.file, `${JSON.stringify({ voiceLanguage: parsed })}\n`)
      } catch {} // oxlint-disable-line no-empty
      return true
    },
  }
}
