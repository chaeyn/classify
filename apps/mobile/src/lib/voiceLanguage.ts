export type VoiceLocalePreference = string;
export type AppLanguage = 'en' | 'ko';

export const VOICE_LOCALE_KEY = 'classify.voiceLanguage';
export const VOICE_LOCALE_AUTO = 'auto';

const BCP47 = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

export function isVoiceLocaleTag(value: string): boolean {
  return BCP47.test(value);
}

export function parseVoiceLocalePreference(raw: string | null): VoiceLocalePreference {
  if (raw === null || raw === VOICE_LOCALE_AUTO || !BCP47.test(raw)) return VOICE_LOCALE_AUTO;
  return raw;
}

export function resolveVoiceLocale(preference: VoiceLocalePreference, appLanguage: AppLanguage): string {
  const valid = parseVoiceLocalePreference(preference);
  if (valid !== VOICE_LOCALE_AUTO) return valid;
  return appLanguage === 'ko' ? 'ko-KR' : 'en-US';
}

export function voiceLanguageCode(locale: string): string {
  return (locale.split('-')[0] ?? locale).toLowerCase();
}

export async function readVoiceLocalePreference(
  read: (key: string) => Promise<string | null>,
): Promise<VoiceLocalePreference> {
  return parseVoiceLocalePreference(await read(VOICE_LOCALE_KEY));
}

export async function writeVoiceLocalePreference(
  write: (key: string, value: string) => Promise<void>,
  preference: VoiceLocalePreference,
): Promise<void> {
  await write(VOICE_LOCALE_KEY, preference);
}

let preference: VoiceLocalePreference = VOICE_LOCALE_AUTO;
const listeners = new Set<() => void>();

export function getVoiceLocalePreference(): VoiceLocalePreference {
  return preference;
}

export function applyVoiceLocalePreference(next: VoiceLocalePreference): void {
  if (next === preference) return;
  preference = next;
  for (const listener of listeners) listener();
}

export function subscribeVoiceLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
