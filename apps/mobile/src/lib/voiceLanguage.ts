export type VoiceLanguagePreference = 'auto' | 'ko' | 'en';
export type VoiceLanguage = 'ko' | 'en';

export const VOICE_LANGUAGE_KEY = 'classify.voice.language';

export type PreferredLocale = {
  readonly languageCode?: string | null;
  readonly regionCode?: string | null;
};

export function parseVoiceLanguagePreference(raw: string | null): VoiceLanguagePreference {
  return raw === 'ko' || raw === 'en' || raw === 'auto' ? raw : 'auto';
}

export function resolveVoiceLanguage(
  preference: VoiceLanguagePreference,
  locales: readonly PreferredLocale[],
  appLanguage: VoiceLanguage,
): VoiceLanguage {
  if (preference === 'ko' || preference === 'en') return preference;
  const prefersKorean = locales.some((locale) => (locale.languageCode ?? '').toLowerCase() === 'ko');
  const regionIsKorea = (locales[0]?.regionCode ?? '').toUpperCase() === 'KR';
  if (prefersKorean || regionIsKorea) return 'ko';
  return appLanguage === 'ko' ? 'ko' : 'en';
}

export function voiceLocaleFor(language: VoiceLanguage): string {
  return language === 'ko' ? 'ko-KR' : 'en-US';
}

export async function readVoiceLanguagePreference(
  read: (key: string) => Promise<string | null>,
): Promise<VoiceLanguagePreference> {
  return parseVoiceLanguagePreference(await read(VOICE_LANGUAGE_KEY));
}

export async function writeVoiceLanguagePreference(
  write: (key: string, value: string) => Promise<void>,
  preference: VoiceLanguagePreference,
): Promise<void> {
  await write(VOICE_LANGUAGE_KEY, preference);
}

let preference: VoiceLanguagePreference = 'auto';
const listeners = new Set<() => void>();

export function getVoiceLanguagePreference(): VoiceLanguagePreference {
  return preference;
}

export function applyVoiceLanguagePreference(next: VoiceLanguagePreference): void {
  if (next === preference) return;
  preference = next;
  for (const listener of listeners) listener();
}

export function subscribeVoiceLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
