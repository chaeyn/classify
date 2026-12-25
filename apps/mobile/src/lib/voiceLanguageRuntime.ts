import { useSyncExternalStore } from 'react';
import { currentLanguage } from '../i18n';
import { readPref, writePref } from './prefs';
import {
  applyVoiceLocalePreference,
  getVoiceLocalePreference,
  readVoiceLocalePreference,
  resolveVoiceLocale,
  subscribeVoiceLocale,
  voiceLanguageCode,
  writeVoiceLocalePreference,
  type VoiceLocalePreference,
} from './voiceLanguage';

export function setVoiceLocalePreference(next: VoiceLocalePreference): void {
  applyVoiceLocalePreference(next);
  void writeVoiceLocalePreference(writePref, next);
}

export async function loadVoiceLocalePreference(): Promise<void> {
  applyVoiceLocalePreference(await readVoiceLocalePreference(readPref));
}

export function voiceLocale(): string {
  return resolveVoiceLocale(getVoiceLocalePreference(), currentLanguage());
}

export function voiceLanguage(): string {
  return voiceLanguageCode(voiceLocale());
}

export function useVoiceLocale(): string {
  const preference = useSyncExternalStore(
    subscribeVoiceLocale,
    getVoiceLocalePreference,
    getVoiceLocalePreference,
  );
  return resolveVoiceLocale(preference, currentLanguage());
}
