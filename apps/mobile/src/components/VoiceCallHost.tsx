import { useEffect, useRef } from 'react';
import { useClassify } from '../lib/store';
import { connectionLostVoiceCall } from '../lib/voiceCallRuntime';

export function VoiceCallHost() {
  const connected = useClassify((state) => state.connection?.kind === 'connected');
  const previous = useRef(connected);
  useEffect(() => {
    if (previous.current && !connected) connectionLostVoiceCall();
    previous.current = connected;
  }, [connected]);
  return null;
}
