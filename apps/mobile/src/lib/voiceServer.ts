import { encodeBase64 } from './base64';
import { call } from './server';
import { onServerEvent } from './store';
import type { VoiceServerApi, VoiceServerResult } from './voiceInput';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

async function request<T>(work: () => Promise<T>): Promise<VoiceServerResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    const code = codeOf(error);
    return { ok: false, error: messageOf(error), ...(code ? { code } : {}) };
  }
}

function speechLanguage(language: string | null): string | null {
  return typeof language === 'string' && /^[a-z]{2}$/.test(language) ? language : null;
}

export const voiceServer: VoiceServerApi = {
  status: () =>
    request(async () => {
      const result = await call('voice.status', {});
      return { stt: result.stt };
    }),
  open: (language) =>
    request(async () => {
      const result = await call('voice.stt.open', { language: speechLanguage(language) });
      return { session: result.session };
    }),
  push: (session, audio) =>
    request(async () => {
      await call('voice.stt.push', { session, audio: encodeBase64(audio) });
      return null;
    }),
  close: (session) =>
    request(async () => {
      const result = await call('voice.stt.close', { session });
      return { text: result.text, engine: result.engine };
    }),
  cancel: (session) =>
    request(async () => {
      await call('voice.stt.cancel', { session });
      return null;
    }),
  onPartial(listener) {
    return onServerEvent((frame) => {
      if (frame.event === 'voice.stt.partial') listener(frame.data);
    });
  },
};
