import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { pcmToSamples, wavBytes } from './audio';
import type { SpeechOutput, SpeechPlayback } from './readAloud';

type Deferred = {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
};

function deferred(): Deferred {
  let settle: ((error?: Error) => void) | null = null;
  const promise = new Promise<void>((resolve, reject) => {
    settle = (error?: Error) => {
      settle = null;
      if (error) reject(error);
      else resolve();
    };
  });
  return {
    promise,
    resolve: () => settle?.(),
    reject: (error: Error) => settle?.(error),
  };
}

type Piece = { readonly audio: Uint8Array; readonly rate: number };
type Scheduled = { readonly piece: Piece; readonly ended: Deferred };

function webOutput(): SpeechOutput {
  return {
    open(): SpeechPlayback {
      const Context = globalThis.AudioContext;
      if (!Context) throw new Error('Audio playback is not available.');
      const context = new Context();
      void context.resume().catch(() => undefined);
      const sources = new Set<AudioBufferSourceNode>();
      const stops = new Map<AudioBufferSourceNode, () => void>();
      let next = 0;
      let last: Promise<void> = Promise.resolve();
      return {
        play(audio, rate) {
          if (audio.byteLength === 0) return Promise.resolve();
          const samples = pcmToSamples(audio);
          if (samples.length === 0) return Promise.resolve();
          const buffer = context.createBuffer(1, samples.length, rate);
          buffer.copyToChannel(samples, 0);
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          const at = Math.max(context.currentTime, next);
          next = at + buffer.duration;
          const before = last;
          last = new Promise<void>((resolve) => {
            const done = () => {
              stops.delete(source);
              sources.delete(source);
              source.disconnect();
              resolve();
            };
            stops.set(source, done);
            source.addEventListener(
              'ended',
              () => {
                stops.delete(source);
                done();
              },
              { once: true },
            );
          });
          sources.add(source);
          source.start(at);
          return before;
        },
        drain: () => last,
        stop() {
          for (const source of sources) {
            try {
              source.stop();
            } catch {}
          }
          for (const done of stops.values()) done();
          stops.clear();
          sources.clear();
          void context.close().catch(() => undefined);
        },
      };
    },
  };
}

function nativeOutput(): SpeechOutput {
  return {
    open(): SpeechPlayback {
      let stopped = false;
      let active: { readonly finish: (error?: Error) => void } | null = null;
      const queue: Scheduled[] = [];
      let tail: Promise<void> = Promise.resolve();
      let fileId = 0;

      const start = (scheduled: Scheduled) => {
        let file: File | null = null;
        let player: AudioPlayer | null = null;
        let subscription: { remove(): void } | null = null;
        let item: { readonly finish: (error?: Error) => void } | null = null;
        let finished = false;

        const finish = (error?: Error) => {
          if (finished) return;
          finished = true;
          try {
            subscription?.remove();
          } catch {}
          try {
            player?.remove();
          } catch {}
          try {
            if (file?.exists) file.delete();
          } catch {}
          if (item && active === item) active = null;
          if (error) scheduled.ended.reject(error);
          else scheduled.ended.resolve();
          if (!stopped && queue.length > 0) start(queue.shift()!);
        };
        item = { finish };

        try {
          file = new File(
            Paths.cache,
            `classify-read-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${++fileId}.wav`,
          );
          file.writeSync(wavBytes(scheduled.piece.audio, scheduled.piece.rate));
          player = createAudioPlayer({ uri: file.uri }, { updateInterval: 100 });
          subscription = player.addListener('playbackStatusUpdate', (status) => {
            if (status.error) finish(new Error(status.error));
            else if (status.didJustFinish) finish();
          });
          active = item;
          player.play();
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      };

      return {
        play(audio, rate) {
          if (stopped) return Promise.resolve();
          const scheduled: Scheduled = { piece: { audio, rate }, ended: deferred() };
          const before = tail;
          tail = scheduled.ended.promise;
          if (active) queue.push(scheduled);
          else start(scheduled);
          return before;
        },
        drain: () => tail,
        stop() {
          if (stopped) return;
          stopped = true;
          const current = active;
          active = null;
          current?.finish();
          for (const scheduled of queue.splice(0)) scheduled.ended.resolve();
        },
      };
    },
  };
}

export function createReadAloudOutput(): SpeechOutput | null {
  if (Platform.OS === 'web') return typeof globalThis.AudioContext === 'function' ? webOutput() : null;
  return nativeOutput();
}
