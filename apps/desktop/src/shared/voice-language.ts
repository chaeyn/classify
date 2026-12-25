import type { Language } from './i18n/core'

export const VOICE_LANGUAGE_STORAGE_KEY = 'classify.voiceLanguage'
export const VOICE_LANGUAGE_CHANNEL = 'voice-language:set'
export const VOICE_LANGUAGE_AUTO = 'auto'

export type VoiceLanguagePreference = string

export type VoiceLanguageApi = {
  set(preference: VoiceLanguagePreference): Promise<void>
}

const LOCALE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i

export function canonicalVoiceLocale(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/_/g, '-')
  if (!LOCALE_TAG.test(trimmed)) return null
  try {
    const [tag] = Intl.getCanonicalLocales(trimmed)
    return tag ?? null
  } catch {
    return null
  }
}

export function parseVoiceLanguagePreference(value: unknown): VoiceLanguagePreference | null {
  if (value === VOICE_LANGUAGE_AUTO) return VOICE_LANGUAGE_AUTO
  return canonicalVoiceLocale(value)
}

export function speechLocale(language: Language): string {
  return language === 'ko' ? 'ko-KR' : 'en-US'
}

export function resolveVoiceLocale(
  preference: VoiceLanguagePreference,
  language: Language,
): string {
  return preference === VOICE_LANGUAGE_AUTO ? speechLocale(language) : preference
}

export function voiceLanguageCode(locale: string): string | null {
  const primary = locale.split('-')[0]?.toLowerCase() ?? ''
  return /^[a-z]{2}$/.test(primary) ? primary : null
}

export function voiceLocaleShortLabel(locale: string): string {
  const primary = voiceLanguageCode(locale)
  if (primary === 'ko') return '한국어'
  if (primary === 'en') return 'English'
  return locale
}

export function voiceLanguageDisplayName(locale: string, display: Language): string {
  const primary = locale.split('-')[0]?.toLowerCase() ?? ''
  try {
    return (
      new Intl.DisplayNames([display], { type: 'language', fallback: 'code' }).of(primary) ?? locale
    )
  } catch {
    return locale
  }
}

export function voiceLanguageLabel(locale: string, display: Language): string {
  const primary = locale.split('-')[0]?.toLowerCase() ?? ''
  if (primary === 'ko') return '한국어'
  if (primary === 'en') return 'English'
  try {
    return (
      new Intl.DisplayNames([display], { type: 'language', fallback: 'code' }).of(primary) ?? locale
    )
  } catch {
    return locale
  }
}
