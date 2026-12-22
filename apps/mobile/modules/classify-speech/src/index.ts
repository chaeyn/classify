import { requireOptionalNativeModule } from 'expo-modules-core';
import type { ClassifySpeechNativeModule } from './contract';

export * from './contract';

export const classifySpeechNative = requireOptionalNativeModule<ClassifySpeechNativeModule>('ClassifySpeech');

export default classifySpeechNative;
