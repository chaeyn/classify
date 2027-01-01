import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { DEMO } from '../lib/demo';
import { createLiveActivitySync, type LiveActivitySync } from '../lib/liveActivity';
import { liveActivityNative } from '../lib/liveActivityNative';
import { useClassify } from '../lib/store';

export function LiveActivityHost() {
  const workers = useClassify((s) => s.workers);
  const syncRef = useRef<LiveActivitySync | null>(null);
  useEffect(() => {
    if (DEMO || liveActivityNative === null) return;
    const sync = createLiveActivitySync(liveActivityNative);
    syncRef.current = sync;
    return () => {
      if (syncRef.current === sync) syncRef.current = null;
      sync.dispose();
    };
  }, []);
  useEffect(() => {
    if (DEMO || liveActivityNative === null) return;
    syncRef.current?.sync(Object.values(workers), Date.now());
  }, [workers]);
  useEffect(() => {
    if (DEMO || liveActivityNative === null) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncRef.current?.sync(Object.values(workers), Date.now(), true);
    });
    return () => subscription.remove();
  }, [workers]);
  return null;
}
