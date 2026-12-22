import { useEffect, useMemo, useState } from 'react';
import { useT } from '../i18n';
import {
  createReadAloud,
  readAloudNoticeText,
  type ReadAloud,
  type ReadAloudNotice,
  type SpeechOutput,
} from './readAloud';
import { createReadAloudOutput } from './readAloudOutput';
import { voiceServer } from './voiceServer';

export type ReadAloudHandle = {
  reader: ReadAloud | null;
  notice: string | null;
};

export function useReadAloud(conversation: string): ReadAloudHandle {
  const { t: tr } = useT();
  const [notice, setNotice] = useState<ReadAloudNotice | null>(null);
  const reader = useMemo(() => {
    const output: SpeechOutput | null = createReadAloudOutput();
    if (!output) return null;
    const base = createReadAloud({ api: voiceServer, output }, setNotice);
    return {
      getState: base.getState,
      subscribe: base.subscribe,
      play: base.play,
      stop: base.stop,
      leave: base.leave,
      toggle(reply: string, text: string) {
        setNotice(null);
        base.toggle(reply, text);
      },
    } satisfies ReadAloud;
  }, []);
  useEffect(() => {
    setNotice(null);
    return () => reader?.stop();
  }, [reader, conversation]);
  return {
    reader,
    notice: notice ? readAloudNoticeText(tr, notice) : null,
  };
}
