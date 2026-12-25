import { describe, expect, it, vi } from 'vitest'
import type { VoiceDeviceApi, VoiceDevicePartial, VoiceDeviceResult } from '../../shared/voice'
import type { VoiceCapture } from './capture'
import { createVoiceInput, type VoiceInputApi } from './voiceInput'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const settle = async () => {
  for (let index = 0; index < 12; index += 1) await flush()
}

function bytes(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index + seed) % 251)
}

function serverApi() {
  const pushes: { session: string; audio: Uint8Array }[] = []
  const microphone = vi.fn<VoiceInputApi['microphone']>(async () => true)
  const api: VoiceInputApi = {
    status: vi.fn<VoiceInputApi['status']>(async () => ({
      ok: true,
      value: {
        stt: [
          { engine: 'cohere-nano', backend: 'builtin', remote: false, ready: true, reason: null },
        ],
      },
    })),
    microphone,
    open: vi.fn<VoiceInputApi['open']>(async () => ({ ok: true, value: { session: 'stt-1' } })),
    push: vi.fn<VoiceInputApi['push']>(async (session, audio) => {
      pushes.push({ session, audio: audio.slice() })
      return { ok: true, value: null }
    }),
    close: vi.fn<VoiceInputApi['close']>(async () => ({
      ok: true,
      value: { text: 'server transcript', engine: 'cohere-nano' },
    })),
    cancel: vi.fn<VoiceInputApi['cancel']>(async () => ({ ok: true, value: null })),
  }
  return { api, pushes, microphone }
}

function deviceMock(
  options: {
    available?: boolean
    open?: () => Promise<VoiceDeviceResult<{ session: string }>>
    push?: (session: string, audio: Uint8Array) => Promise<VoiceDeviceResult<null>>
    close?: (session: string) => Promise<VoiceDeviceResult<{ text: string }>>
  } = {},
) {
  let partial: ((partial: VoiceDevicePartial) => void) | null = null
  const pushes: { session: string; audio: Uint8Array }[] = []
  const device: VoiceDeviceApi = {
    available: vi.fn(async () => options.available ?? true),
    locales: vi.fn(async () => []),
    open: vi.fn(
      options.open ?? (async () => ({ ok: true as const, value: { session: 'speech-1' } })),
    ),
    push: vi.fn(
      options.push ??
        (async (session, audio) => {
          pushes.push({ session, audio: audio.slice() })
          return { ok: true as const, value: null }
        }),
    ),
    close: vi.fn(
      options.close ??
        (async () => ({ ok: true as const, value: { text: '  device transcript  ' } })),
    ),
    cancel: vi.fn(async () => ({ ok: true as const, value: null })),
    onPartial: vi.fn((listener) => {
      partial = listener
      return () => {
        if (partial === listener) partial = null
      }
    }),
  }
  return {
    device,
    pushes,
    emitPartial: (event: VoiceDevicePartial) => partial?.(event),
  }
}

function setup(
  deviceOptions: Parameters<typeof deviceMock>[0] = {},
  serverOptions: { open?: VoiceInputApi['open'] } = {},
) {
  const server = serverApi()
  if (serverOptions.open) server.api.open = serverOptions.open
  const device = deviceMock(deviceOptions)
  let onAudio: (chunk: Uint8Array) => void = () => undefined
  const capture: VoiceCapture = {
    start: vi.fn(async (listener) => {
      onAudio = listener
      return { stop: async () => undefined }
    }),
  }
  const onTranscript = vi.fn()
  const onNotice = vi.fn()
  const voice = createVoiceInput(
    { api: server.api, capture, device: device.device, locale: () => 'ko-KR' },
    onNotice,
  )
  voice.onTranscript(onTranscript)
  return {
    voice,
    server,
    device,
    capture,
    onTranscript,
    onNotice,
    speak: (chunk: Uint8Array) => onAudio(chunk),
    emitPartial: device.emitPartial,
  }
}

describe('voice input on the device engine', () => {
  it('uses the device engine first, shows partials, and never calls the server speech methods', async () => {
    const { voice, server, device, onTranscript, speak, emitPartial } = setup()
    voice.toggle()
    await settle()
    expect(voice.getState().phase).toBe('recording')
    expect(device.device.open).toHaveBeenCalledOnce()

    emitPartial({ session: 'speech-1', text: 'hello' })
    expect(voice.getState()).toMatchObject({ phase: 'recording', partial: 'hello' })

    const chunk = bytes(8_192, 3)
    speak(chunk)
    await settle()
    expect(device.pushes.map((push) => push.audio)).toEqual([chunk])

    voice.toggle()
    await settle()
    expect(voice.getState().phase).toBe('idle')
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('device transcript')
    expect(server.api.status).not.toHaveBeenCalled()
    expect(server.api.open).not.toHaveBeenCalled()
    expect(server.api.push).not.toHaveBeenCalled()
    expect(server.api.close).not.toHaveBeenCalled()
    expect(server.api.cancel).not.toHaveBeenCalled()
    expect(server.api.microphone).toHaveBeenCalledOnce()
  })

  it('shows the microphone notice when the device engine is active and permission is refused', async () => {
    const { voice, server, device, capture, onNotice } = setup()
    server.microphone.mockResolvedValue(false)
    voice.toggle()
    await settle()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith({ kind: 'microphone' })
    expect(voice.getState().phase).toBe('idle')
    expect(device.device.cancel).toHaveBeenCalledExactlyOnceWith('speech-1')
    expect(server.api.status).not.toHaveBeenCalled()
    expect(server.api.open).not.toHaveBeenCalled()
    expect(capture.start).not.toHaveBeenCalled()
  })

  it('falls back silently to the server engine when the device engine is unavailable', async () => {
    const { voice, server, device, onNotice, onTranscript } = setup({ available: false })
    voice.toggle()
    await settle()
    expect(device.device.open).not.toHaveBeenCalled()
    expect(server.api.open).toHaveBeenCalledOnce()
    expect(voice.getState().phase).toBe('recording')
    voice.toggle()
    await settle()
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('falls back silently to the server engine when opening the device engine fails', async () => {
    const { voice, server, device, onNotice, onTranscript } = setup({
      open: async () => ({ ok: false, code: 'failed', error: 'analyzer failed' }),
    })
    voice.toggle()
    await settle()
    expect(device.device.open).toHaveBeenCalledOnce()
    expect(server.api.open).toHaveBeenCalledOnce()
    expect(voice.getState().phase).toBe('recording')
    voice.toggle()
    await settle()
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('toasts when the selected locale is unsupported and falls back to the server engine', async () => {
    const { voice, server, onNotice, onTranscript } = setup({
      open: async () => ({
        ok: false,
        code: 'unavailable',
        reason: 'locale',
        error: 'unsupported locale',
      }),
    })
    voice.toggle()
    await settle()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith({ kind: 'device-locale', locale: 'ko-KR' })
    expect(server.api.open).toHaveBeenCalledOnce()
    expect(voice.getState().phase).toBe('recording')
    voice.toggle()
    await settle()
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
  })

  it('toasts when the speech asset is missing and falls back to the server engine', async () => {
    const { voice, server, onNotice, onTranscript } = setup({
      open: async () => ({
        ok: false,
        code: 'unavailable',
        reason: 'assets',
        error: 'asset install failed',
      }),
    })
    voice.toggle()
    await settle()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith({ kind: 'device-assets', locale: 'ko-KR' })
    expect(server.api.open).toHaveBeenCalledOnce()
    expect(voice.getState().phase).toBe('recording')
    voice.toggle()
    await settle()
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
  })

  it('cancels the device session and discards audio and later partials', async () => {
    const { voice, server, device, onTranscript, speak, emitPartial } = setup()
    voice.toggle()
    await settle()
    speak(bytes(4_096, 1))
    await settle()
    emitPartial({ session: 'speech-1', text: 'partial' })
    voice.cancel()
    await settle()
    expect(device.device.cancel).toHaveBeenCalledExactlyOnceWith('speech-1')
    expect(voice.getState().phase).toBe('idle')
    emitPartial({ session: 'speech-1', text: 'late' })
    expect(voice.getState().phase).toBe('idle')
    expect(onTranscript).not.toHaveBeenCalled()
    expect(server.api.status).not.toHaveBeenCalled()
    expect(server.api.open).not.toHaveBeenCalled()
    expect(device.device.close).not.toHaveBeenCalled()
  })

  it('replays retained audio on the server when a device push fails', async () => {
    let failed = false
    const { voice, server, device, onTranscript, onNotice, speak } = setup({
      push: async (session, audio) => {
        if (!failed) {
          failed = true
          return { ok: false, code: 'failed', error: 'speech analyzer stopped' }
        }
        device.pushes.push({ session, audio: audio.slice() })
        return { ok: true, value: null }
      },
    })
    voice.toggle()
    await settle()
    const first = bytes(8_192, 1)
    const second = bytes(8_192, 2)
    speak(first)
    await settle()
    expect(server.api.open).toHaveBeenCalledOnce()
    speak(second)
    await settle()
    voice.toggle()
    await settle()
    expect(device.device.cancel).toHaveBeenCalledExactlyOnceWith('speech-1')
    expect(server.pushes.reduce((sum, push) => sum + push.audio.byteLength, 0)).toBe(
      first.byteLength + second.byteLength,
    )
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('keeps audio captured while the server fallback opens', async () => {
    const hooks: { openServer: (() => void) | null } = { openServer: null }
    const { voice, server, onTranscript, speak } = setup(
      {
        push: async () => ({ ok: false, code: 'failed', error: 'speech analyzer stopped' }),
      },
      {
        open: () =>
          new Promise((resolve) => {
            hooks.openServer = () => resolve({ ok: true, value: { session: 'stt-1' } })
          }),
      },
    )
    voice.toggle()
    await settle()
    const first = bytes(8_192, 1)
    const second = bytes(8_192, 2)
    speak(first)
    await settle()
    expect(hooks.openServer).not.toBeNull()
    speak(second)
    hooks.openServer?.()
    await settle()
    voice.toggle()
    await settle()
    expect(server.pushes.reduce((sum, push) => sum + push.audio.byteLength, 0)).toBe(
      first.byteLength + second.byteLength,
    )
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
  })

  it('closes on the server with retained audio when the device finish fails', async () => {
    const { voice, server, device, onTranscript, onNotice, speak } = setup({
      close: async () => ({ ok: false, code: 'failed', error: 'finalize failed' }),
    })
    voice.toggle()
    await settle()
    const spoken = bytes(8_192, 4)
    speak(spoken)
    await settle()
    voice.toggle()
    await settle()
    expect(device.device.close).toHaveBeenCalledOnce()
    expect(server.api.open).toHaveBeenCalledOnce()
    expect(server.pushes.map((push) => push.audio)).toEqual([spoken])
    expect(server.api.close).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('server transcript')
    expect(onNotice).not.toHaveBeenCalled()
  })
})
