import { requireOptionalNativeModule } from 'expo-modules-core';
import type { ClassifyLiveActivityNativeModule } from './contract';

export * from './contract';

export const classifyLiveActivityNative =
  requireOptionalNativeModule<ClassifyLiveActivityNativeModule>('ClassifyLiveActivity');

export default classifyLiveActivityNative;
