import { describe, expect, it, vi } from 'vitest'
import { VOICE_TTS_TEXT_MAX, type VoiceEngineState } from '@chaeyn/classify-protocol'
import type { VoiceResult, VoiceSpeech } from '../../shared/voice'
import { createReadAloud, type ReadAloudApi, type ReadAloudNotice } from './readAloud'
import type { SpeechOutput } from './speaker'

const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const SUPERTONIC: VoiceEngineState = {
  engine: 'supertonic',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

function piece(bytes: number[], rate: number, done = false): VoiceResult<VoiceSpeech> {
  return { ok: true, value: { audio: Uint8Array.from(bytes), rate, done } }
}

function setup(reads: VoiceResult<VoiceSpeech>[] = [piece([0, 0x40], 24_000, true)]) {
  let opened = 0
  const pending = [...reads]
  const api = {
    status: vi.fn<ReadAloudApi['status']>(async () => ({
      ok: true,
      value: { stt: [], tts: [SUPERTONIC], gpuServer: null },
    })),
    ttsOpen: vi.fn<ReadAloudApi['ttsOpen']>(async () => ({
      ok: true,
      value: { session: `tts-${String(++opened)}` },
    })),
    ttsRead: vi.fn<ReadAloudApi['ttsRead']>(
      async () => pending.shift() ?? { ok: false, code: 'failed', error: 'no such session' },
    ),
    ttsCancel: vi.fn<ReadAloudApi['ttsCancel']>(async () => ({ ok: true, value: null })),
  }
  const played: { samples: number[]; rate: number }[] = []
  const ends: (() => void)[] = []
  let stopped = 0
  const output: SpeechOutput = {
    open() {
      let last = Promise.resolve()
      return {
        play(samples, rate) {
          played.push({ samples: Array.from(samples), rate })
          const before = last
          last = new Promise((resolve) => ends.push(resolve))
          return before
        },
        drain: () => last,
        stop: () => {
          stopped += 1
        },
      }
    },
  }
  const notices: ReadAloudNotice[] = []
  const reader = createReadAloud({ api, output }, (notice) => notices.push(notice))
  return {
    api,
    reader,
    played,
    notices,
    stopped: () => stopped,
    endPiece: async () => {
      ends.shift()?.()
      await flush()
    },
  }
}

describe('read aloud playback', () => {
  it('plays pieces in order at their rates, reading one piece ahead, and ends idle', async () => {
    const { api, reader, played, endPiece } = setup([
      piece([0x00, 0x40], 24_000),
      piece([0x00, 0xc0], 44_100),
      piece([0x00, 0x20], 44_100, true),
    ])
    reader.toggle('reply-1', 'Hello there. How are you?')
    expect(reader.getState()).toMatchObject({ phase: 'loading', reply: 'reply-1' })
    await flush()
    expect(api.ttsOpen).toHaveBeenCalledExactlyOnceWith('Hello there. How are you?')
    expect(reader.getState()).toMatchObject({ phase: 'playing', reply: 'reply-1' })
    expect(played).toEqual([
      { samples: [0.5], rate: 24_000 },
      { samples: [-0.5], rate: 44_100 },
    ])
    expect(api.ttsRead).toHaveBeenCalledTimes(2)
    await endPiece()
    expect(api.ttsRead).toHaveBeenCalledTimes(3)
    expect(played.at(-1)).toEqual({ samples: [0.25], rate: 44_100 })
    await endPiece()
    expect(reader.getState().phase).toBe('playing')
    await endPiece()
    expect(reader.getState().phase).toBe('idle')
    expect(api.ttsCancel).not.toHaveBeenCalled()
  })

  it('stops the sound at once and cancels the session when the same reply is pressed again', async () => {
    const { api, reader, stopped } = setup([piece([0, 0x40], 24_000), piece([0, 0x40], 24_000)])
    reader.toggle('reply-1', 'Hello')
    await flush()
    expect(reader.getState().phase).toBe('playing')
    reader.toggle('reply-1', 'Hello')
    expect(reader.getState().phase).toBe('idle')
    expect(stopped()).toBe(1)
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
  })

  it('plays one reply at a time: pressing another reply stops the first', async () => {
    const { api, reader, stopped } = setup([
      piece([0, 0x40], 24_000),
      piece([0, 0x40], 24_000),
      piece([0, 0x40], 24_000, true),
    ])
    reader.toggle('reply-1', 'First')
    await flush()
    reader.toggle('reply-2', 'Second')
    expect(stopped()).toBe(1)
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    await flush()
    expect(api.ttsOpen).toHaveBeenLastCalledWith('Second')
    expect(reader.getState()).toMatchObject({ phase: 'playing', reply: 'reply-2' })
  })

  it('stops when the person leaves the reply that is playing, and only that one', async () => {
    const { reader, stopped } = setup([piece([0, 0x40], 24_000), piece([0, 0x40], 24_000)])
    reader.toggle('reply-1', 'Hello')
    await flush()
    reader.leave('reply-2')
    expect(reader.getState().phase).toBe('playing')
    reader.leave('reply-1')
    expect(reader.getState().phase).toBe('idle')
    expect(stopped()).toBe(1)
  })

  it('cancels a session that opens after the person already stopped', async () => {
    const { api, reader, played } = setup()
    let answer: (result: VoiceResult<{ session: string }>) => void = () => undefined
    api.ttsOpen.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    reader.toggle('reply-1', 'Hello')
    reader.toggle('reply-1', 'Hello')
    answer({ ok: true, value: { session: 'tts-late' } })
    await flush()
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-late')
    expect(api.ttsRead).not.toHaveBeenCalled()
    expect(played).toEqual([])
  })

  it('sends at most 20,000 characters of a long reply', async () => {
    const { api, reader } = setup()
    reader.toggle('reply-1', 'a'.repeat(VOICE_TTS_TEXT_MAX + 50))
    await flush()
    expect(api.ttsOpen.mock.calls[0]?.[0]).toHaveLength(VOICE_TTS_TEXT_MAX)
  })

  it('starts idempotently with play, switches cleanly on a new reply, and stops with stop', async () => {
    const { api, reader, stopped } = setup([
      piece([0, 0x40], 24_000),
      piece([0, 0x40], 24_000),
      piece([0, 0x40], 24_000),
      piece([0, 0x40], 24_000),
    ])
    reader.play('reply-1', 'First reply')
    await flush()
    reader.play('reply-1', 'First reply')
    expect(api.ttsOpen).toHaveBeenCalledTimes(1)
    expect(reader.getState()).toMatchObject({ phase: 'playing', reply: 'reply-1' })

    reader.play('reply-2', 'Second reply')
    expect(stopped()).toBe(1)
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    await flush()
    expect(reader.getState()).toMatchObject({ phase: 'playing', reply: 'reply-2' })

    reader.stop()
    expect(reader.getState().phase).toBe('idle')
    expect(stopped()).toBe(2)
    expect(api.ttsCancel).toHaveBeenLastCalledWith('tts-2')
  })
})

describe('read aloud notices', () => {
  it('says the reply has nothing to read aloud', async () => {
    const { api, reader, notices } = setup()
    api.ttsOpen.mockResolvedValueOnce({ ok: false, code: 'unspeakable', error: 'nothing' })
    reader.toggle('reply-1', '```')
    await flush()
    expect(notices).toEqual([{ kind: 'unspeakable' }])
    expect(reader.getState().phase).toBe('idle')
  })

  it('names what is missing when no text-to-speech engine is ready', async () => {
    const { api, reader, notices } = setup()
    api.ttsOpen.mockResolvedValueOnce({ ok: false, code: 'failed', error: 'unavailable' })
    api.status.mockResolvedValueOnce({
      ok: true,
      value: { stt: [], tts: [{ ...SUPERTONIC, ready: false, reason: 'not_installed' }] },
    })
    reader.toggle('reply-1', 'Hello')
    await flush()
    expect(notices).toEqual([{ kind: 'not-installed', engine: 'supertonic' }])
  })

  it('treats a server without the tts list as having no engine', async () => {
    const { api, reader, notices } = setup()
    api.ttsOpen.mockResolvedValueOnce({ ok: false, code: 'failed', error: 'unavailable' })
    api.status.mockResolvedValueOnce({ ok: true, value: { stt: [] } })
    reader.toggle('reply-1', 'Hello')
    await flush()
    expect(notices).toEqual([{ kind: 'no-engine' }])
  })

  it('passes the server message on when opening fails with an engine ready', async () => {
    const { api, reader, notices } = setup()
    api.ttsOpen.mockResolvedValueOnce({ ok: false, code: 'failed', error: 'engine crashed' })
    reader.toggle('reply-1', 'Hello')
    await flush()
    expect(notices).toEqual([{ kind: 'failed', error: 'engine crashed' }])
  })

  it('stops the sound and cancels the session when a later read fails', async () => {
    const { api, reader, notices, stopped } = setup([
      piece([0, 0x40], 24_000),
      { ok: false, code: 'failed', error: 'engine crashed' },
    ])
    reader.toggle('reply-1', 'Hello')
    await flush()
    expect(notices).toEqual([{ kind: 'failed', error: 'engine crashed' }])
    expect(reader.getState().phase).toBe('idle')
    expect(stopped()).toBe(1)
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
  })

  it('asks for an update on a server without text-to-speech', async () => {
    const { api, reader, notices } = setup()
    api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'outdated',
      error: 'This needs a newer Classify Server. Update Classify Server.',
      missing: { side: 'server', feature: 'voice.tts.open' },
    })
    reader.toggle('reply-1', 'Hello')
    await flush()
    expect(notices).toEqual([{ kind: 'outdated' }])
  })
})
