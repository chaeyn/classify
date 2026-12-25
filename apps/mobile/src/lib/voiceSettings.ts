import type { T } from '../i18n';
import {
  VOICE_LOCALE_AUTO,
  parseVoiceLocalePreference,
  voiceLanguageCode,
} from './voiceLanguage.ts';

export type VoiceEngineRow = {
  readonly engine: string;
  readonly backend: string;
  readonly remote: boolean;
  readonly ready: boolean;
  readonly reason: string | null;
};

export type VoiceBuiltinStateLike = {
  readonly phase: string;
  readonly done?: number;
  readonly total?: number;
  readonly error?: string;
};

export type VoiceGpuState = {
  readonly available: boolean;
  readonly name: string | null;
  readonly state: VoiceBuiltinStateLike;
};

export type VoiceTone = 'success' | 'warning' | 'danger' | 'neutral';

export type GpuTtsView = {
  readonly label: string;
  readonly detail: string;
  readonly tone: VoiceTone;
  readonly percent: number | null;
};

export function iosMajorVersion(
  platformOS: string,
  version: string | number | undefined,
): number | null {
  if (platformOS !== 'ios') return null;
  const parsed = typeof version === 'number' ? version : Number.parseInt(version ?? '', 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.trunc(parsed);
}

export function onDeviceSpeechStatus(
  platformOS: string,
  version: string | number | undefined,
  available: boolean,
): { readonly available: boolean } | null {
  const major = iosMajorVersion(platformOS, version);
  return major !== null && major >= 26 ? { available } : null;
}

export type OnDeviceSpeechView = {
  readonly available: boolean;
  readonly label: string;
  readonly detail: string;
  readonly tone: VoiceTone;
};

export function onDeviceSpeechView(
  platformOS: string,
  version: string | number | undefined,
  available: boolean,
  tr: T,
): OnDeviceSpeechView | null {
  const status = onDeviceSpeechStatus(platformOS, version, available);
  if (status === null) return null;
  return {
    available: status.available,
    label: tr('voice.onDevice.stt'),
    detail: status.available ? tr('voice.onDevice.available') : tr('voice.onDevice.unavailable'),
    tone: status.available ? 'success' : 'neutral',
  };
}

export type VoiceLocaleOption = { readonly value: string; readonly label: string };

export function voiceLocaleOptions(
  supportedLocales: readonly string[],
  tr: T,
): VoiceLocaleOption[] {
  const options: VoiceLocaleOption[] = [
    { value: VOICE_LOCALE_AUTO, label: tr('voice.language.auto') },
    { value: 'ko-KR', label: tr('voice.language.ko') },
    { value: 'en-US', label: tr('voice.language.en') },
  ];
  const seen = new Set(['ko-kr', 'en-us']);
  const extras: string[] = [];
  for (const raw of supportedLocales) {
    const tag = raw.trim();
    if (tag.length === 0) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    if (parseVoiceLocalePreference(tag) === VOICE_LOCALE_AUTO) continue;
    seen.add(key);
    extras.push(tag);
  }
  extras.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  for (const tag of extras) options.push({ value: tag, label: tag });
  return options;
}

export function voiceLocaleShortLabel(locale: string, tr: T): string {
  const code = voiceLanguageCode(locale);
  if (code === 'ko') return tr('voice.language.ko');
  if (code === 'en') return tr('voice.language.en');
  return locale;
}

function reasonText(reason: string | null, tr: T): string {
  switch (reason) {
    case 'not_installed':
      return tr('voice.reason.not_installed');
    case 'no_model':
      return tr('voice.reason.no_model');
    case 'not_chosen':
      return tr('voice.reason.not_chosen');
    case 'unreachable':
      return tr('voice.reason.unreachable');
    case 'no_gpu':
      return tr('voice.reason.no_gpu');
    case null:
      return tr('voice.notReady');
    default:
      return reason;
  }
}

export function engineDetail(engine: VoiceEngineRow, tr: T): string {
  const status = engine.ready ? tr('voice.ready') : reasonText(engine.reason, tr);
  return [engine.backend, engine.remote ? tr('voice.remote') : null, status]
    .filter(Boolean)
    .join(' · ');
}

export function formatVoiceMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

export function gpuTtsView(gpu: VoiceGpuState, tr: T): GpuTtsView {
  const state = gpu.state;
  const label = gpu.available && gpu.name ? gpu.name : tr('voice.gpuTts.noGpu');
  switch (state.phase) {
    case 'installed':
      return {
        label,
        detail: tr('voice.gpuTts.state.installed'),
        tone: gpu.available ? 'success' : 'neutral',
        percent: null,
      };
    case 'installing': {
      const done = state.done ?? 0;
      const total = state.total ?? 0;
      if (total > 0) {
        return {
          label,
          detail: tr('voice.gpuTts.state.progress', {
            done: formatVoiceMb(done),
            total: formatVoiceMb(total),
          }),
          tone: 'warning',
          percent: Math.min(100, Math.round((done / total) * 100)),
        };
      }
      return { label, detail: tr('voice.gpuTts.state.installing'), tone: 'warning', percent: null };
    }
    case 'failed':
      return {
        label,
        detail: state.error
          ? tr('voice.gpuTts.state.failedWith', { error: state.error })
          : tr('voice.gpuTts.state.failed'),
        tone: 'danger',
        percent: null,
      };
    case 'unsupported':
      return {
        label,
        detail: tr('voice.gpuTts.state.unsupported'),
        tone: 'neutral',
        percent: null,
      };
    default:
      return { label, detail: tr('voice.gpuTts.state.missing'), tone: 'neutral', percent: null };
  }
}
