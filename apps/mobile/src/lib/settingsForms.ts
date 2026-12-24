import type { T } from '../i18n';

export const WEB_SEARCH_PROVIDER_NAMES = ['exa', 'brave', 'tavily', 'google', 'searxng'] as const;
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDER_NAMES)[number];

export const WEB_SEARCH_KEY_PROVIDER_NAMES = ['exa', 'brave', 'tavily'] as const;
export type WebSearchKeyProviderId = (typeof WEB_SEARCH_KEY_PROVIDER_NAMES)[number];

export const WEB_SEARCH_NAMES: Readonly<Record<WebSearchProviderId, string>> = {
  exa: 'Exa',
  brave: 'Brave Search',
  tavily: 'Tavily',
  google: 'Google',
  searxng: 'SearXNG',
};

export const VOICE_TTS_VOICE_IDS = ['seoyeon', 'minjun'] as const;
export type VoiceTtsVoiceId = (typeof VOICE_TTS_VOICE_IDS)[number];

export const VOICE_INSTALL_TARGET_IDS = ['builtin', 'gpu-tts'] as const;
export type VoiceInstallTargetId = (typeof VOICE_INSTALL_TARGET_IDS)[number];

export type SettingsTone = 'success' | 'warning' | 'danger' | 'neutral';

export type Validation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

const HTTP_URL = /^https?:\/\/\S+$/;
const REDACTED = '[redacted]';

export function isHttpUrl(value: string): boolean {
  return HTTP_URL.test(value.trim());
}

export function scrubSecret(text: string, secret: string): string {
  const trimmed = secret.trim();
  if (trimmed === '') return text;
  return text.split(trimmed).join(REDACTED);
}

export function scrubSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((clean, secret) => scrubSecret(clean, secret), text);
}

export function validateWebSearchKey(raw: string, tr: T): Validation<string> {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: tr('settings.error.secretRequired') };
  if (value.length > 4096) return { ok: false, error: tr('settings.error.secretTooLong') };
  return { ok: true, value };
}

export function validateHttpUrl(
  raw: string,
  tr: T,
  requiredKey: 'settings.error.urlRequired' | 'settings.error.baseUrlRequired' = 'settings.error.urlRequired',
): Validation<string> {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: tr(requiredKey) };
  if (value.length > 2048 || !isHttpUrl(value)) return { ok: false, error: tr('settings.error.urlInvalid') };
  return { ok: true, value };
}

export function validateVoiceApiKey(raw: string, tr: T): Validation<string> {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: tr('settings.error.secretRequired') };
  if (value.length > 512) return { ok: false, error: tr('settings.error.secretTooLong') };
  return { ok: true, value };
}

export function addableWebSearchProviders(configured: readonly string[]): WebSearchProviderId[] {
  const set = new Set(configured);
  return WEB_SEARCH_PROVIDER_NAMES.filter((provider) => !set.has(provider));
}

export function moveProvider<P extends string>(
  providers: readonly P[],
  index: number,
  delta: -1 | 1,
): P[] | null {
  const target = index + delta;
  if (index < 0 || index >= providers.length || target < 0 || target >= providers.length) return null;
  const next = [...providers];
  const [moved] = next.splice(index, 1);
  if (moved === undefined) return null;
  next.splice(target, 0, moved);
  return next;
}

export type TypesafeView = {
  readonly label: string;
  readonly detail: string | null;
  readonly tone: SettingsTone;
  readonly hasKey: boolean;
};

export function typesafeView(
  state: { readonly status: 'none' | 'set' | 'invalid'; readonly last4?: string } | null | undefined,
  tr: T,
): TypesafeView {
  const last4 = state?.last4 ?? '';
  const masked = last4.length > 0 ? tr('settings.maskedKey', { last4 }) : '';
  if (state === null || state === undefined || state.status === 'none') {
    return { label: tr('typesafe.status.none'), detail: null, tone: 'neutral', hasKey: false };
  }
  if (state.status === 'invalid') {
    return {
      label: masked ? tr('typesafe.status.invalidMasked', { last4 }) : tr('typesafe.status.invalid'),
      detail: tr('typesafe.invalidHint'),
      tone: 'danger',
      hasKey: true,
    };
  }
  return {
    label: masked ? tr('typesafe.status.setMasked', { last4 }) : tr('typesafe.status.set'),
    detail: null,
    tone: 'success',
    hasKey: true,
  };
}

export type VoiceBuiltinLike = {
  readonly phase: string;
  readonly done?: number;
  readonly total?: number;
  readonly error?: string;
};

export type VoiceBuiltinView = {
  readonly label: string;
  readonly detail: string;
  readonly tone: SettingsTone;
  readonly percent: number | null;
  readonly canInstall: boolean;
};

function voiceMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

export function voiceBuiltinView(builtin: VoiceBuiltinLike | null | undefined, tr: T): VoiceBuiltinView {
  const label = tr('voice.builtin.label');
  const phase = builtin?.phase ?? 'missing';
  if (phase === 'installing') {
    const done = builtin?.done ?? 0;
    const total = builtin?.total ?? 0;
    if (total > 0) {
      return {
        label,
        detail: tr('voice.builtin.progress', { done: voiceMb(done), total: voiceMb(total) }),
        tone: 'warning',
        percent: Math.min(100, Math.round((done / total) * 100)),
        canInstall: false,
      };
    }
    return { label, detail: tr('voice.builtin.installing'), tone: 'warning', percent: null, canInstall: false };
  }
  if (phase === 'installed') {
    return { label, detail: tr('voice.builtin.installed'), tone: 'success', percent: null, canInstall: false };
  }
  if (phase === 'failed') {
    return {
      label,
      detail: builtin?.error
        ? tr('voice.builtin.failedWith', { error: builtin.error })
        : tr('voice.builtin.failed'),
      tone: 'danger',
      percent: null,
      canInstall: true,
    };
  }
  if (phase === 'unsupported') {
    return { label, detail: tr('voice.builtin.unsupported'), tone: 'neutral', percent: null, canInstall: false };
  }
  return { label, detail: tr('voice.builtin.missing'), tone: 'neutral', percent: null, canInstall: true };
}

export function voiceGpuCanInstall(gpu: { readonly available: boolean; readonly state?: VoiceBuiltinLike } | null | undefined): boolean {
  if (!gpu?.available) return false;
  const phase = gpu.state?.phase ?? 'missing';
  return phase === 'missing' || phase === 'failed';
}

export function voiceBusyInstalling(state: {
  readonly builtin?: VoiceBuiltinLike;
  readonly gpu?: { readonly state?: VoiceBuiltinLike };
} | null | undefined): boolean {
  return state?.builtin?.phase === 'installing' || state?.gpu?.state?.phase === 'installing';
}

export type VoiceExternalSavePlan =
  | { readonly ok: true; readonly mode: 'gpu' | 'external'; readonly url: string; readonly apiKey?: string | null }
  | { readonly ok: false; readonly error: string };

export function planVoiceExternalSave(
  rawUrl: string,
  rawApiKey: string,
  hasSavedKey: boolean,
  tr: T,
): VoiceExternalSavePlan {
  const url = validateHttpUrl(rawUrl, tr);
  if (!url.ok) return { ok: false, error: url.error };
  const secret = rawApiKey.trim();
  if (secret.length > 0) {
    const key = validateVoiceApiKey(secret, tr);
    if (!key.ok) return { ok: false, error: key.error };
    return { ok: true, mode: 'external', url: url.value, apiKey: key.value };
  }
  if (hasSavedKey) return { ok: true, mode: 'external', url: url.value };
  return { ok: true, mode: 'gpu', url: url.value };
}

export function voiceTtsVoiceLabel(voice: string, tr: T): string {
  if (voice === 'seoyeon') return tr('voice.speaker.seoyeon');
  if (voice === 'minjun') return tr('voice.speaker.minjun');
  return voice;
}
