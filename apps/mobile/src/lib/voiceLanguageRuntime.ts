import { getLocales } from 'expo-localization';
import { currentLanguage } from '../i18n';
import { readPref, writePref } from './prefs';
import {
  applyVoiceLanguagePreference,
  getVoiceLanguagePreference,
  readVoiceLanguagePreference,
  resolveVoiceLanguage,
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
