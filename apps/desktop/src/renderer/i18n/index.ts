import { useSyncExternalStore } from 'react'
import {
  isLanguagePreference,
  resolveLanguage,
  type Language,
  type LanguagePreference,
} from '../../shared/i18n/core'
import { currentLanguage, onLanguageChange, setCurrentLanguage, t, type T } from '../../shared/i18n'

export { formatDateTime, formatList, formatNumber, formatRelativeTime, t } from '../../shared/i18n'
export type { Language, LanguagePreference, MessageKey, T } from '../../shared/i18n'

export const LANGUAGE_STORAGE_KEY = 'maru.language'

function systemLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return []
  if (navigator.languages?.length) return navigator.languages
  return navigator.language ? [navigator.language] : []
}

function loadPreference(): LanguagePreference {
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    return isLanguagePreference(raw) ? raw : 'system'
  } catch {
    return 'system'
  }
}

let preference: LanguagePreference | null = null
const listeners = new Set<() => void>()

function apply(next: LanguagePreference): void {
  const languages = systemLanguages()
  setCurrentLanguage(resolveLanguage(next, languages), languages)
  if (typeof document !== 'undefined') document.documentElement.lang = currentLanguage()
  void window.classify?.language?.set(next).catch(() => undefined)
}

function notify(): void {
  for (const listener of listeners) listener()
}

export const languageStore = {
  get(): LanguagePreference {
    preference ??= loadPreference()
    return preference
  },
  set(next: LanguagePreference): void {
    preference = next
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next)
    } catch {} // oxlint-disable-line no-empty
    apply(next)
    notify()
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  start(): () => void {
    apply(languageStore.get())
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LANGUAGE_STORAGE_KEY) return
      preference = loadPreference()
      apply(preference)
      notify()
    }
    const onSystem = () => {
      if (languageStore.get() !== 'system') return
      apply('system')
      notify()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('languagechange', onSystem)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('languagechange', onSystem)
    }
  },
}

export function useLanguagePreference(): LanguagePreference {
  return useSyncExternalStore(languageStore.subscribe, languageStore.get, languageStore.get)
}

export function useLanguage(): Language {
  return useSyncExternalStore(onLanguageChange, currentLanguage, currentLanguage)
}

const bound = new Map<Language, T>()

export function useT(): T {
  const language = useLanguage()
  let translate = bound.get(language)
  if (!translate) {
    translate = (key, params) => t(key, params)
    bound.set(language, translate)
  }
  return translate
}
