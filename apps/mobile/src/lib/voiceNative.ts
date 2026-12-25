import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import type { ClassifySpeechNativeModule } from '../../modules/classify-speech/src/contract';
import { decodeBase64 } from './base64';
import type { VoiceCaptureApi, VoiceDeviceApi } from './voiceInput';

const nativeModule =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<ClassifySpeechNativeModule>('ClassifySpeech')
    : null;

export async function supportedSpeechLocales(): Promise<string[]> {
  if (!nativeModule || typeof nativeModule.supportedLocales !== 'function') return [];
  try {
    const locales = await nativeModule.supportedLocales();
    if (!Array.isArray(locales)) return [];
    return locales.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0);
  } catch {
    return [];
  }
}

export const speechDevice: VoiceDeviceApi | null = nativeModule
  ? {
      available: () => {
        try {
          return nativeModule.available() === true;
        } catch {
          return false;
        }
      },
      start: (locale) => nativeModule.start(locale),
      stop: () => nativeModule.stop(),
      cancel: () => nativeModule.cancel(),
      onPartial(listener) {
        const subscription = nativeModule.addListener('onPartial', (event) => {
          if (typeof event?.text === 'string' && event.text.length > 0) listener(event.text);
        });
        return () => subscription.remove();
      },
    }
  : null;

export const speechCapture: VoiceCaptureApi | null = nativeModule
  ? {
      async start(onAudio) {
        const subscription = nativeModule.addListener('onAudio', (event) => {
          if (typeof event?.audio === 'string' && event.audio.length > 0) {
            onAudio(decodeBase64(event.audio));
          }
        });
        try {
          await nativeModule.startCapture();
        } catch (error) {
          subscription.remove();
          throw error;
        }
        return {
          stop: async () => {
            subscription.remove();
            await nativeModule.stopCapture();
          },
        };
      },
    }
  : null;
