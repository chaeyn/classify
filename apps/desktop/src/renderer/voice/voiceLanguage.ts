import { useSyncExternalStore } from 'react'
import {
  parseVoiceLanguagePreference,
  resolveVoiceLocale,
  VOICE_LANGUAGE_AUTO,
  VOICE_LANGUAGE_STORAGE_KEY,
  type VoiceLanguagePreference,
} from '../../shared/voice-language'
import { useLanguage } from '../i18n'

function load(): VoiceLanguagePreference {
  try {
    return (
      parseVoiceLanguagePreference(window.localStorage.getItem(VOICE_LANGUAGE_STORAGE_KEY)) ??
      VOICE_LANGUAGE_AUTO
    )
  } catch {
    return VOICE_LANGUAGE_AUTO
  }
}

function mirror(next: VoiceLanguagePreference): void {
  const api = window.classify?.voiceLanguage
  if (!api) return
  void api.set(next).catch(() => undefined)
}

let current: VoiceLanguagePreference | null = null
const listeners = new Set<() => void>()
let listening = false

function notify(): void {
  for (const listener of listeners) listener()
}

function listen(): void {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('storage', (event) => {
    if (event.key !== VOICE_LANGUAGE_STORAGE_KEY) return
    current = load()
    mirror(current)
    notify()
  })
}

export const voiceLanguageStore = {
  get(): VoiceLanguagePreference {
    current ??= load()
    return current
  },
  set(next: string): void {
    const parsed = parseVoiceLanguagePreference(next)
    if (!parsed) return
    current = parsed
    try {
      window.localStorage.setItem(VOICE_LANGUAGE_STORAGE_KEY, parsed)
    } catch {} // oxlint-disable-line no-empty
    mirror(parsed)
    notify()
  },
  subscribe(listener: () => void): () => void {
    listen()
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  start(): () => void {
    listen()
    mirror(voiceLanguageStore.get())
    return () => undefined
  },
  reset(): void {
    current = null
  },
}

export function useVoiceLanguagePreference(): VoiceLanguagePreference {
  return useSyncExternalStore(
    voiceLanguageStore.subscribe,
    voiceLanguageStore.get,
    voiceLanguageStore.get,
  )
}

export function useVoiceLocale(): string {
  const preference = useVoiceLanguagePreference()
  const language = useLanguage()
  return resolveVoiceLocale(preference, language)
}
