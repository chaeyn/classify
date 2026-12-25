import { useEffect, useState, type ReactNode } from 'react'
import type { VoiceDeviceLocale } from '../../shared/voice'
import {
  canonicalVoiceLocale,
  resolveVoiceLocale,
  VOICE_LANGUAGE_AUTO,
  voiceLanguageLabel,
  type VoiceLanguagePreference,
} from '../../shared/voice-language'
import { useLanguage, useT, type Language, type T } from '../i18n'
import { useVoiceLanguagePreference, voiceLanguageStore } from '../voice/voiceLanguage'
import './voice-language.css'

const CORE_LOCALES = ['ko-KR', 'en-US'] as const

async function loadLocales(): Promise<VoiceDeviceLocale[]> {
  const speech = window.classify?.speech
  if (!speech || typeof speech.locales !== 'function') return []
  try {
    const listed = await speech.locales()
    return Array.isArray(listed) ? listed : []
  } catch {
    return []
  }
}

function labelFor(
  locale: string,
  known: boolean,
  installed: boolean,
  language: Language,
  t: T,
): string {
  const label = voiceLanguageLabel(locale, language)
  return known && !installed
    ? t('settings.voiceLanguage.downloadOption', { language: label })
    : label
}

function localeChoices(
  locales: readonly VoiceDeviceLocale[],
  preference: VoiceLanguagePreference,
  language: Language,
  t: T,
): { id: string; label: string }[] {
  const known = new Map<string, boolean>()
  for (const item of locales) {
    const locale = canonicalVoiceLocale(item.locale)
    if (!locale) continue
    known.set(locale, (known.get(locale) ?? false) || item.installed)
  }
  const ids: string[] = [...CORE_LOCALES]
  const extras = [...known.keys()]
    .filter((locale) => {
      if ((CORE_LOCALES as readonly string[]).includes(locale)) return false
      const primary = locale.split('-')[0]?.toLowerCase()
      return primary !== 'ko' && primary !== 'en'
    })
    .sort((left, right) =>
      voiceLanguageLabel(left, language).localeCompare(
        voiceLanguageLabel(right, language),
        language,
      ),
    )
  ids.push(...extras)
  if (preference !== VOICE_LANGUAGE_AUTO && !ids.includes(preference)) ids.push(preference)
  return ids.map((locale) => ({
    id: locale,
    label: labelFor(locale, known.has(locale), known.get(locale) ?? false, language, t),
  }))
}

export function VoiceLanguagePicker() {
  const t = useT()
  const language = useLanguage()
  const preference = useVoiceLanguagePreference()
  const [locales, setLocales] = useState<VoiceDeviceLocale[]>([])

  useEffect(() => {
    let live = true
    void loadLocales().then((listed) => {
      if (live) setLocales(listed)
    })
    return () => {
      live = false
    }
  }, [])

  const auto = voiceLanguageLabel(resolveVoiceLocale(VOICE_LANGUAGE_AUTO, language), language)
  const choices = localeChoices(locales, preference, language, t)
  const options: ReactNode[] = [
    <option key={VOICE_LANGUAGE_AUTO} value={VOICE_LANGUAGE_AUTO}>
      {t('settings.voiceLanguage.auto', { language: auto })}
    </option>,
    ...choices.map((choice) => (
      <option key={choice.id} value={choice.id}>
        {choice.label}
      </option>
    )),
  ]

  return (
    <select
      aria-label={t('settings.voiceLanguage')}
      className="text-input voice-language-select"
      value={preference}
      onChange={(event) => voiceLanguageStore.set(event.currentTarget.value)}
    >
      {options}
    </select>
  )
}
