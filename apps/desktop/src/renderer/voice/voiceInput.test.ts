import { describe, expect, it, vi } from 'vitest'
import { VOICE_PUSH_MAX_BYTES, VOICE_SESSION_MAX_BYTES } from '@chaeyn/classify-protocol'
import type { VoiceApi } from '../../shared/voice'
import type { VoiceCapture } from './capture'
import { createVoiceInput, type VoiceInputApi } from './voiceInput'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup() {
  const pushed: Uint8Array[] = []
  const waiting: (() => void)[] = []
  let onAudio: (chunk: Uint8Array) => void = () => undefined
  const api: VoiceInputApi = {
    status: async () => ({
      ok: true,
      value: {
        stt: [
          { engine: 'cohere-nano', backend: 'builtin', remote: false, ready: true, reason: null },
        ],
      },
    }),
    microphone: async () => true,
    open: async () => ({ ok: true, value: { session: 'stt-1' } }),
    push: (_session, audio) => {
      pushed.push(audio.slice())
      return new Promise((resolve) => waiting.push(() => resolve({ ok: true, value: null })))
    },
    close: vi.fn<VoiceApi['close']>(async () => ({
      ok: true,
      value: { text: 'heard', engine: 'cohere-nano' },
    })),
    cancel: async () => ({ ok: true, value: null }),
  }
  const capture: VoiceCapture = {
    start: async (listener) => {
      onAudio = listener
      return { stop: async () => undefined }
    },
  }
  const onTranscript = vi.fn()
  const voice = createVoiceInput({ api, capture }, vi.fn())
  voice.onTranscript(onTranscript)
  const answerPushes = async () => {
    while (waiting.length > 0) {
      waiting.shift()?.()
      await flush()
    }
  }
  return {
    voice,
    api,
    pushed,
    onTranscript,
    answerPushes,
    speak: (chunk: Uint8Array) => onAudio(chunk),
  }
}

function bytes(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index + seed) % 251)
}

function joined(chunks: readonly Uint8Array[]): number[] {
  return chunks.flatMap((chunk) => Array.from(chunk))
}

describe('voice input uploads', () => {
  it('sends audio in order, one push at a time, with at most 131,072 bytes in each', async () => {
    const { voice, pushed, speak, answerPushes } = setup()
    voice.toggle()
    await flush()
    const spoken = [bytes(8_192, 1), bytes(200_000, 2), bytes(8_192, 3), bytes(100, 4)]
    for (const chunk of spoken) speak(chunk)
    await answerPushes()
    expect(pushed.map((chunk) => chunk.byteLength)).toEqual([8_192, VOICE_PUSH_MAX_BYTES, 77_220])
    expect(pushed.every((chunk) => chunk.byteLength <= VOICE_PUSH_MAX_BYTES)).toBe(true)
    expect(joined(pushed)).toEqual(joined(spoken))
  })

  it('stops by itself after five minutes of audio and transcribes exactly that much', async () => {
    const { voice, api, pushed, speak, answerPushes, onTranscript } = setup()
    voice.toggle()
    await flush()
    const chunk = new Uint8Array(VOICE_PUSH_MAX_BYTES)
    for (
      let sent = 0;
      sent < VOICE_SESSION_MAX_BYTES + VOICE_PUSH_MAX_BYTES;
      sent += chunk.byteLength
    ) {
      speak(chunk)
    }
    expect(voice.getState().phase).toBe('transcribing')
    await answerPushes()
    await flush()
    expect(pushed.reduce((sum, item) => sum + item.byteLength, 0)).toBe(VOICE_SESSION_MAX_BYTES)
    expect(api.close).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('heard')
    expect(voice.getState().phase).toBe('idle')
  })

  it('sends the chunk flushed while stopping before it closes', async () => {
    const events: string[] = []
    let onAudio: (chunk: Uint8Array) => void = () => undefined
    const api: VoiceInputApi = {
      status: async () => ({
        ok: true,
        value: {
          stt: [
            { engine: 'cohere-nano', backend: 'builtin', remote: false, ready: true, reason: null },
          ],
        },
      }),
      microphone: async () => true,
      open: async () => ({ ok: true, value: { session: 'stt-1' } }),
      push: async (_session, audio) => {
        events.push(`push:${String(audio.byteLength)}`)
        return { ok: true, value: null }
      },
      close: async () => {
        events.push('close')
        return { ok: true, value: { text: 'heard', engine: 'cohere-nano' } }
      },
      cancel: async () => ({ ok: true, value: null }),
    }
    const capture: VoiceCapture = {
      start: async (listener) => {
        onAudio = listener
        return {
          stop: async () => {
            onAudio(bytes(100, 7))
          },
        }
      },
    }
    const voice = createVoiceInput({ api, capture }, vi.fn())
    voice.toggle()
    await flush()
    voice.toggle()
    await flush()
    await flush()
    expect(events).toEqual(['push:100', 'close'])
  })

  it('shows live partials while recording and carries them into transcription', async () => {
    const hooks: {
      emitPartial: ((partial: { session: string; text: string; engine: string }) => void) | null
      finishClose: ((value: { ok: true; value: { text: string; engine: string } }) => void) | null
    } = { emitPartial: null, finishClose: null }
    const api: VoiceInputApi = {
      status: async () => ({
        ok: true,
        value: {
          stt: [
            { engine: 'cohere-nano', backend: 'builtin', remote: false, ready: true, reason: null },
          ],
        },
      }),
      microphone: async () => true,
      open: async () => ({ ok: true, value: { session: 'stt-live' } }),
      push: async () => ({ ok: true, value: null }),
      close: () =>
        new Promise((resolve) => {
          hooks.finishClose = resolve
        }),
      cancel: async () => ({ ok: true, value: null }),
      onPartial(listener) {
        hooks.emitPartial = listener
        return () => {
          hooks.emitPartial = null
        }
      },
    }
    const capture: VoiceCapture = { start: async () => ({ stop: async () => undefined }) }
    const voice = createVoiceInput({ api, capture }, vi.fn())
    const transcripts: string[] = []
    voice.onTranscript((text) => transcripts.push(text))

    voice.toggle()
    await flush()
    hooks.emitPartial?.({ session: 'stt-live', text: '안녕', engine: 'cohere-nano' })
    expect(voice.getState()).toMatchObject({ phase: 'recording', partial: '안녕' })

    voice.toggle()
    await flush()
    expect(voice.getState()).toMatchObject({ phase: 'transcribing', partial: '안녕' })

    hooks.finishClose?.({ ok: true, value: { text: '안녕하세요', engine: 'cohere-nano' } })
    await flush()
    expect(voice.getState().phase).toBe('idle')
    expect(transcripts).toEqual(['안녕하세요'])
  })

  it('tracks live partial transcripts for the active session while transcribing', async () => {
    const hooks: {
      emitPartial: ((partial: { session: string; text: string; engine: string }) => void) | null
      finishClose: ((value: { ok: true; value: { text: string; engine: string } }) => void) | null
    } = { emitPartial: null, finishClose: null }
    const api: VoiceInputApi = {
      status: async () => ({
        ok: true,
        value: {
          stt: [
            { engine: 'external', backend: 'external', remote: true, ready: true, reason: null },
          ],
        },
      }),
      microphone: async () => true,
      open: async () => ({ ok: true, value: { session: 'stt-live' } }),
      push: async () => ({ ok: true, value: null }),
      close: () =>
        new Promise((resolve) => {
          hooks.finishClose = resolve
        }),
      cancel: async () => ({ ok: true, value: null }),
      onPartial(listener) {
        hooks.emitPartial = listener
        return () => {
          hooks.emitPartial = null
        }
      },
    }
    const capture: VoiceCapture = { start: async () => ({ stop: async () => undefined }) }
    const voice = createVoiceInput({ api, capture }, vi.fn())
    const transcripts: string[] = []
    voice.onTranscript((text) => transcripts.push(text))

    voice.toggle()
    await flush()
    voice.toggle()
    await flush()
    expect(voice.getState().phase).toBe('transcribing')

    hooks.emitPartial?.({ session: 'stt-other', text: 'wrong', engine: 'external' })
    expect(voice.getState()).toMatchObject({ phase: 'transcribing' })
    expect((voice.getState() as { partial?: string }).partial).toBeUndefined()

    hooks.emitPartial?.({ session: 'stt-live', text: '안녕', engine: 'external' })
    expect(voice.getState()).toMatchObject({ phase: 'transcribing', partial: '안녕' })

    hooks.finishClose?.({ ok: true, value: { text: '안녕하세요', engine: 'external' } })
    await flush()
    expect(voice.getState().phase).toBe('idle')
    expect(transcripts).toEqual(['안녕하세요'])
  })
})
