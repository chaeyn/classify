import { describe, expect, it, vi } from 'vitest'
import type { VoiceDevicePartial } from '../../shared/voice'
import {
  createSpeechDevice,
  loadNativeSpeech,
  speechLocale,
  type NativeSpeechAddon,
} from './device'

function addon(overrides: Partial<NativeSpeechAddon> = {}): NativeSpeechAddon {
  return {
    isSupported: () => true,
    localeSupported: async () => true,
    start: async () => ({ ok: true, session: 'native-1' }),
    push: vi.fn(() => undefined),
    finish: async () => ({ ok: true, text: 'hello' }),
    cancel: vi.fn(() => undefined),
    ...overrides,
  }
}

describe('speechLocale', () => {
  it('maps the app language to the speech locale', () => {
    expect(speechLocale('ko')).toBe('ko-KR')
    expect(speechLocale('en')).toBe('en-US')
  })
})

describe('loadNativeSpeech', () => {
  it('loads the addon only on macOS when it is supported and has the expected shape', () => {
    const native = addon()
    expect(loadNativeSpeech({ platform: 'linux', load: () => native })).toBeNull()
    expect(
      loadNativeSpeech({
        platform: 'darwin',
        load: () => {
          throw new Error('module missing')
        },
      }),
    ).toBeNull()
    expect(loadNativeSpeech({ platform: 'darwin', load: () => ({}) })).toBeNull()
    expect(
      loadNativeSpeech({ platform: 'darwin', load: () => addon({ isSupported: () => false }) }),
    ).toBeNull()
    expect(loadNativeSpeech({ platform: 'darwin', load: () => native })).toBe(native)
  })
})

describe('speech device service', () => {
  it('reports availability from the native module and the locale', async () => {
    expect(await createSpeechDevice({ addon: null, locale: () => 'ko-KR' }).available()).toBe(false)
    expect(
      await createSpeechDevice({
        addon: addon({ isSupported: () => false }),
        locale: () => 'ko-KR',
      }).available(),
    ).toBe(false)
    const locale = vi.fn(() => 'ko-KR')
    const unsupportedLocale = addon({ localeSupported: async () => false })
    expect(await createSpeechDevice({ addon: unsupportedLocale, locale }).available()).toBe(false)
    expect(locale).toHaveBeenCalledWith()
    const broken = addon({
      localeSupported: async () => {
        throw new Error('locale check failed')
      },
    })
    expect(await createSpeechDevice({ addon: broken, locale }).available()).toBe(false)
    const ready = addon()
    expect(await createSpeechDevice({ addon: ready, locale }).available()).toBe(true)
  })

  it('opens a device session with the app locale, forwards partials, pushes audio, and returns the final text', async () => {
    const hooks: { partial: ((text: string) => void) | null } = { partial: null }
    const native = addon({
      start: vi.fn(async (_locale, onPartial) => {
        hooks.partial = onPartial
        return { ok: true as const, session: 'native-1' }
      }),
      finish: vi.fn(async () => ({ ok: true as const, text: 'device transcript' })),
    })
    const service = createSpeechDevice({ addon: native, locale: () => 'en-US' })
    const partials: VoiceDevicePartial[] = []
    service.onPartial?.((event) => partials.push(event))

    expect(await service.open()).toEqual({ ok: true, value: { session: 'speech-1' } })
    expect(native.start).toHaveBeenCalledWith('en-US', expect.any(Function))
    hooks.partial?.('hel')
    hooks.partial?.('hello')
    expect(partials).toEqual([
      { session: 'speech-1', text: 'hel' },
      { session: 'speech-1', text: 'hello' },
    ])
    const audio = Uint8Array.of(1, 2, 3, 4)
    expect(await service.push('speech-1', audio)).toEqual({ ok: true, value: null })
    expect(native.push).toHaveBeenCalledExactlyOnceWith('native-1', audio)
    expect(await service.close('speech-1')).toEqual({
      ok: true,
      value: { text: 'device transcript' },
    })
    expect(native.finish).toHaveBeenCalledExactlyOnceWith('native-1')
    hooks.partial?.('late')
    expect(partials).toHaveLength(2)
  })

  it('reports unavailable for unsupported locales or failed asset installs and failed for engine errors', async () => {
    const unavailable = createSpeechDevice({
      addon: addon({
        start: async () => ({ ok: false, reason: 'assets', error: 'asset install failed' }),
      }),
      locale: () => 'ko-KR',
    })
    expect(await unavailable.open()).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'asset install failed',
    })
    const unsupported = createSpeechDevice({
      addon: addon({
        start: async () => ({ ok: false, reason: 'locale', error: 'unsupported locale' }),
      }),
      locale: () => 'ko-KR',
    })
    expect(await unsupported.open()).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'unsupported locale',
    })
    const failed = createSpeechDevice({
      addon: addon({
        start: async () => ({ ok: false, reason: 'failed', error: 'analyzer failed' }),
      }),
      locale: () => 'ko-KR',
    })
    expect(await failed.open()).toEqual({
      ok: false,
      code: 'failed',
      error: 'analyzer failed',
    })
    const noAddon = createSpeechDevice({ addon: null, locale: () => 'ko-KR' })
    expect(await noAddon.open()).toMatchObject({ ok: false, code: 'unavailable' })
  })

  it('cancels a session, ignores its late partials, and refuses pushes and closes for unknown sessions', async () => {
    const hooks: { partial: ((text: string) => void) | null } = { partial: null }
    const native = addon({
      start: async (_locale, onPartial) => {
        hooks.partial = onPartial
        return { ok: true, session: 'native-1' }
      },
    })
    const service = createSpeechDevice({ addon: native, locale: () => 'ko-KR' })
    const partials: VoiceDevicePartial[] = []
    service.onPartial?.((event) => partials.push(event))
    await service.open()
    expect(await service.cancel('speech-1')).toEqual({ ok: true, value: null })
    expect(native.cancel).toHaveBeenCalledExactlyOnceWith('native-1')
    hooks.partial?.('late')
    expect(partials).toEqual([])
    expect(await service.cancel('speech-1')).toEqual({ ok: true, value: null })
    expect(await service.push('speech-1', Uint8Array.of(0))).toMatchObject({ ok: false })
    expect(await service.close('speech-1')).toMatchObject({ ok: false })
    expect(await service.push('unknown', Uint8Array.of(0))).toMatchObject({ ok: false })
    expect(await service.close('unknown')).toMatchObject({ ok: false })
  })

  it('maps native push, finish, and cancel exceptions to failed results', async () => {
    const service = createSpeechDevice({
      addon: addon({
        push: () => {
          throw new Error('push failed')
        },
        finish: async () => {
          throw new Error('finish failed')
        },
        cancel: () => {
          throw new Error('cancel failed')
        },
      }),
      locale: () => 'ko-KR',
    })
    await service.open()
    expect(await service.push('speech-1', Uint8Array.of(1, 2))).toMatchObject({
      ok: false,
      code: 'failed',
    })
    expect(await service.close('speech-1')).toMatchObject({ ok: false, code: 'failed' })
    await service.open()
    expect(await service.cancel('speech-2')).toMatchObject({ ok: false, code: 'failed' })
  })
})
