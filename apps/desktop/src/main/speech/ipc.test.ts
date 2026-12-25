import { describe, expect, it, vi } from 'vitest'
import { VOICE_PUSH_MAX_BYTES } from '@chaeyn/classify-protocol'
import { SPEECH_CHANNELS, type VoiceDeviceApi } from '../../shared/voice'
import { registerSpeechIpc } from './ipc'

function registered() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const hooks: { partial: ((event: { session: string; text: string }) => void) | null } = {
    partial: null,
  }
  const device = {
    available: vi.fn(async () => true),
    locales: vi.fn(async () => [{ locale: 'ko-KR', installed: true }]),
    open: vi.fn(async () => ({ ok: true as const, value: { session: 'speech-1' } })),
    push: vi.fn(async () => ({ ok: true as const, value: null })),
    close: vi.fn(async () => ({ ok: true as const, value: { text: 'heard' } })),
    cancel: vi.fn(async () => ({ ok: true as const, value: null })),
    onPartial: vi.fn((listener) => {
      hooks.partial = listener
      return () => {
        hooks.partial = null
      }
    }),
  } satisfies VoiceDeviceApi
  const send = vi.fn()
  const window = { sender: { getType: () => 'window' } }
  registerSpeechIpc({
    ipc: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (event: unknown, ...args: unknown[]) => unknown)
      },
      removeHandler: (channel) => {
        handlers.delete(channel)
      },
    },
    device,
    getWindow: () => ({ isDestroyed: () => false, webContents: { send } }),
  })
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(window, ...args)
  return {
    device,
    invoke,
    handlers,
    send,
    emitPartial: (event: { session: string; text: string }) => hooks.partial?.(event),
  }
}

describe('speech device IPC', () => {
  it('forwards availability, open, push, close, cancel, and partial events', async () => {
    const { device, invoke, send, emitPartial } = registered()
    expect(await invoke(SPEECH_CHANNELS.available)).toBe(true)
    expect(await invoke(SPEECH_CHANNELS.locales)).toEqual([{ locale: 'ko-KR', installed: true }])
    expect(await invoke(SPEECH_CHANNELS.open)).toEqual({ ok: true, value: { session: 'speech-1' } })
    const audio = Uint8Array.of(1, 2, 3, 4)
    expect(await invoke(SPEECH_CHANNELS.push, 'speech-1', audio)).toEqual({
      ok: true,
      value: null,
    })
    expect(device.push).toHaveBeenCalledExactlyOnceWith('speech-1', audio)
    expect(await invoke(SPEECH_CHANNELS.close, 'speech-1')).toEqual({
      ok: true,
      value: { text: 'heard' },
    })
    expect(await invoke(SPEECH_CHANNELS.cancel, 'speech-1')).toEqual({ ok: true, value: null })
    emitPartial({ session: 'speech-1', text: 'hi' })
    expect(send).toHaveBeenCalledExactlyOnceWith(SPEECH_CHANNELS.partial, {
      session: 'speech-1',
      text: 'hi',
    })
  })

  it('refuses audio that is empty or too large and refuses calls from other senders', async () => {
    const { device, invoke, handlers } = registered()
    const largest = new Uint8Array(VOICE_PUSH_MAX_BYTES)
    expect(await invoke(SPEECH_CHANNELS.push, 'speech-1', largest)).toEqual({
      ok: true,
      value: null,
    })
    expect(device.push).toHaveBeenCalledTimes(1)
    for (const audio of [new Uint8Array(VOICE_PUSH_MAX_BYTES + 1), new Uint8Array(0), 'AAAA']) {
      expect(await invoke(SPEECH_CHANNELS.push, 'speech-1', audio)).toEqual({
        ok: false,
        code: 'failed',
        error: 'Invalid audio.',
      })
    }
    const other = { sender: { getType: () => 'webview' } }
    expect(await handlers.get(SPEECH_CHANNELS.available)?.(other)).toBe(false)
    expect(await handlers.get(SPEECH_CHANNELS.locales)?.(other)).toEqual([])
    expect(await handlers.get(SPEECH_CHANNELS.open)?.(other)).toMatchObject({ ok: false })
    expect(await handlers.get(SPEECH_CHANNELS.push)?.(other, 'speech-1', largest)).toMatchObject({
      ok: false,
    })
    expect(device.open).not.toHaveBeenCalled()
    expect(device.push).toHaveBeenCalledTimes(1)
  })
})
