import Constants, { ExecutionEnvironment } from 'expo-constants';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import {
  isLiveActivityAvailable,
  type ClassifyLiveActivityNativeModule,
} from '../../modules/classify-live-activity/src/contract';
import type { LiveActivityNative } from './liveActivity';

const nativeModule =
  Platform.OS === 'ios' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient
    ? requireOptionalNativeModule<ClassifyLiveActivityNativeModule>('ClassifyLiveActivity')
    : null;

export const liveActivityNative: LiveActivityNative | null = nativeModule
  ? {
      available: () =>
        isLiveActivityAvailable(Platform.OS, Constants.executionEnvironment, nativeModule),
      start: (snapshot) => nativeModule.start(snapshot),
      update: (snapshot) => nativeModule.update(snapshot),
      end: () => nativeModule.end(),
    }
  : null;
