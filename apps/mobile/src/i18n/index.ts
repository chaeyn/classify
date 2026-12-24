import { getLocales } from 'expo-localization';
import { useSyncExternalStore } from 'react';
import { readPref, writePref } from '../lib/prefs';
import { en, ko, type Message, type MessageKey } from './messages';

export type { MessageKey } from './messages';
export type Language = 'en' | 'ko';
export type LanguagePreference = 'system' | Language;
export type Params = Readonly<Record<string, string | number>>;
export type T = (key: MessageKey, params?: Params) => string;

const PREF_KEY = 'classify.language';
let preference: LanguagePreference = 'system';
const listeners = new Set<() => void>();

function systemLanguage(): Language {
  try {
    return getLocales()[0]?.languageCode === 'ko' ? 'ko' : 'en';
  } catch {
    return 'en';
  }
}

export function currentLanguage(): Language {
  return preference === 'system' ? systemLanguage() : preference;
}

export function localeTag(): string {
  return currentLanguage() === 'ko' ? 'ko-KR' : 'en-US';
}

function format(message: Message, params?: Params): string {
  let text = message;
  if (typeof text !== 'string') {
    const count = Number(params?.count ?? 0);
    text = count === 1 ? text.one : text.other;
  }
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

export const t: T = (key, params) => {
  const catalog = currentLanguage() === 'ko' ? ko : en;
  return format(catalog[key] ?? en[key], params);
};

export function getLanguagePreference(): LanguagePreference {
  return preference;
}

export function setLanguagePreference(next: LanguagePreference): void {
  preference = next;
  for (const listener of listeners) listener();
  void writePref(PREF_KEY, next);
}

export async function loadLanguagePreference(): Promise<void> {
  const saved = await readPref(PREF_KEY);
  if (saved === 'en' || saved === 'ko' || saved === 'system') {
    preference = saved;
    for (const listener of listeners) listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useT(): { t: T; language: Language; preference: LanguagePreference } {
  const pref = useSyncExternalStore(subscribe, getLanguagePreference, getLanguagePreference);
  return { t, language: pref === 'system' ? systemLanguage() : pref, preference: pref };
}
