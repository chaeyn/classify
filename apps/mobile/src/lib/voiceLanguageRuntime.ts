import { getLocales } from 'expo-localization';
import { useSyncExternalStore } from 'react';
import { currentLanguage } from '../i18n';
import { readPref, writePref } from './prefs';
import {
  applyVoiceLanguagePreference,
  getVoiceLanguagePreference,
  readVoiceLanguagePreference,
  resolveVoiceLanguage,
  subscribeVoiceLanguage,
  voiceLocaleFor,
  writeVoiceLanguagePreference,
  type VoiceLanguage,
  type VoiceLanguagePreference,
} from './voiceLanguage';

export function setVoiceLanguagePreference(next: VoiceLanguagePreference): void {
  applyVoiceLanguagePreference(next);
  void writeVoiceLanguagePreference(writePref, next);
}

export async function loadVoiceLanguagePreference(): Promise<void> {
  applyVoiceLanguagePreference(await readVoiceLanguagePreference(readPref));
}

function preferredLocales(): ReturnType<typeof getLocales> {
  try {
    return getLocales();
  } catch {
    return [];
  }
}

export function voiceLanguage(): VoiceLanguage {
  return resolveVoiceLanguage(getVoiceLanguagePreference(), preferredLocales(), currentLanguage());
}

export function voiceLocale(): string {
  return voiceLocaleFor(voiceLanguage());
}

export function useVoiceLanguage(): VoiceLanguage {
  const preference = useSyncExternalStore(
    subscribeVoiceLanguage,
    getVoiceLanguagePreference,
    getVoiceLanguagePreference,
  );
  return resolveVoiceLanguage(preference, preferredLocales(), currentLanguage());
}
