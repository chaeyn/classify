export const SPEECH_MODULE_NAME = 'ClassifySpeech';

export const SPEECH_METHODS = [
  'available',
  'supportedLocales',
  'start',
  'stop',
  'cancel',
  'startCapture',
  'stopCapture',
] as const;

export const SPEECH_EVENTS = ['onPartial', 'onAudio'] as const;

export const SPEECH_ERROR_CODES = {
  unsupported: 'ERR_SPEECH_UNSUPPORTED',
  locale: 'ERR_SPEECH_LOCALE',
  asset: 'ERR_SPEECH_ASSET',
  permission: 'ERR_SPEECH_PERMISSION',
  failed: 'ERR_SPEECH_FAILED',
} as const;

export type SpeechPartialEvent = { text: string };
export type SpeechAudioEvent = { audio: string };

export type SpeechEventMap = {
  onPartial: (event: SpeechPartialEvent) => void;
  onAudio: (event: SpeechAudioEvent) => void;
};

export type SpeechSubscription = { remove(): void };

export type ClassifySpeechNativeModule = {
  available(): boolean;
  supportedLocales(): Promise<string[]>;
  start(locale: string): Promise<void>;
  stop(): Promise<string>;
  cancel(): Promise<void>;
  startCapture(): Promise<void>;
  stopCapture(): Promise<void>;
  addListener<K extends keyof SpeechEventMap>(event: K, listener: SpeechEventMap[K]): SpeechSubscription;
};

export type SpeechFailureKind = 'permission' | 'device-fallback' | 'fallback';

export function errorCodeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

export function isPermissionError(error: unknown): boolean {
  return errorCodeOf(error) === SPEECH_ERROR_CODES.permission;
}

export function speechFailureKind(error: unknown): SpeechFailureKind {
  const code = errorCodeOf(error);
  if (code === SPEECH_ERROR_CODES.permission) return 'permission';
  if (code === SPEECH_ERROR_CODES.locale || code === SPEECH_ERROR_CODES.asset) return 'device-fallback';
  return 'fallback';
}

export function isClassifySpeechAvailable(platformOS: string, nativeModule: unknown): boolean {
  if (platformOS !== 'ios' || nativeModule === null || typeof nativeModule !== 'object') return false;
  const module = nativeModule as { available?: unknown; start?: unknown };
  return typeof module.available === 'function' && typeof module.start === 'function' && module.available() === true;
}
