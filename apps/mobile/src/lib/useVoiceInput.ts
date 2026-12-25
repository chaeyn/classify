import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useT, type T } from '../i18n';
import { useClassify } from './store';
import { speechCapture, speechDevice } from './voiceNative';
import {
  checkVoiceReady,
  createVoiceInput,
  type VoiceInputDeps,
  type VoiceInputState,
  type VoiceNotice,
} from './voiceInput';
import { voiceLanguage, voiceLocale } from './voiceLanguageRuntime';
import { voiceServer } from './voiceServer';

const deps: VoiceInputDeps = {
  device: speechDevice,
  capture: speechCapture,
  server: voiceServer,
  locale: voiceLocale,
  language: voiceLanguage,
};

function noticeText(tr: T, notice: VoiceNotice): string {
  switch (notice.kind) {
    case 'outdated':
      return tr('chat.voice.outdated');
    case 'not-installed':
      return tr('chat.voice.notInstalled', { engine: notice.engine });
    case 'no-model':
      return tr('chat.voice.noModel', { engine: notice.engine });
    case 'no-engine':
      return tr('chat.voice.noEngine');
    case 'microphone':
      return tr('chat.voice.microphone');
    case 'device-fallback':
      return tr('chat.voice.deviceFallback');
    case 'silence':
      return tr('chat.voice.silence');
    case 'failed':
      return tr('chat.voice.failed', { error: notice.error });
  }
}

export type VoiceInputHandle = {
  state: VoiceInputState;
  ready: boolean;
  notice: string | null;
  toggle: () => void;
  stop: () => void;
  cancel: () => void;
};

export function useVoiceInput(onTranscript: (text: string) => void): VoiceInputHandle {
  const { t: tr } = useT();
  const connected = useClassify((s) => s.connection?.kind === 'connected');
  const [notice, setNotice] = useState<VoiceNotice | null>(null);
  const [ready, setReady] = useState(() => Boolean(speechDevice?.available()));
  const transcript = useRef(onTranscript);
  useEffect(() => {
    transcript.current = onTranscript;
  }, [onTranscript]);
  const voice = useMemo(() => createVoiceInput(deps, setNotice), []);

  useEffect(
    () =>
      voice.onTranscript((text) => {
        setNotice(null);
        transcript.current(text);
      }),
    [voice],
  );

  useEffect(() => () => voice.cancel(), [voice]);

  useEffect(() => {
    let live = true;
    void checkVoiceReady(deps).then(
      (next) => {
        if (live) setReady(next);
      },
      () => {
        if (live) setReady(false);
      },
    );
    return () => {
      live = false;
    };
  }, [connected]);

  const state = useSyncExternalStore(voice.subscribe, voice.getState, voice.getState);

  return useMemo(
    () => ({
      state,
      ready,
      notice: notice ? noticeText(tr, notice) : null,
      toggle: () => {
        setNotice(null);
        voice.toggle();
      },
      stop: () => {
        voice.stop();
      },
      cancel: () => {
        setNotice(null);
        voice.cancel();
      },
    }),
    [state, ready, notice, tr, voice],
  );
}
