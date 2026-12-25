import { describe, expect, it, vi } from 'vitest'
import type { VoiceDevicePartial } from '../../shared/voice'
import { resolveVoiceLocale, voiceLanguageCode } from '../../shared/voice-language'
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
    locales: async () =>
      JSON.stringify([
        { locale: 'ko-KR', installed: true },
        { locale: 'en-US', installed: false },
      ]),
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

  it('follows the app language only when the voice language is auto', () => {
    expect(resolveVoiceLocale('auto', 'ko')).toBe('ko-KR')
    expect(resolveVoiceLocale('auto', 'en')).toBe('en-US')
    expect(resolveVoiceLocale('ko-KR', 'en')).toBe('ko-KR')
    expect(resolveVoiceLocale('en-US', 'ko')).toBe('en-US')
  })

  it('keeps the two-letter server language code', () => {
    expect(voiceLanguageCode('ko-KR')).toBe('ko')
    expect(voiceLanguageCode('en-US')).toBe('en')
    expect(voiceLanguageCode('ja-JP')).toBe('ja')
    expect(voiceLanguageCode('fil-PH')).toBeNull()
  })

  it('sends the resolved language code for the server even on auto', () => {
    expect(voiceLanguageCode(resolveVoiceLocale('auto', 'ko'))).toBe('ko')
    expect(voiceLanguageCode(resolveVoiceLocale('auto', 'en'))).toBe('en')
    expect(voiceLanguageCode(resolveVoiceLocale('ko-KR', 'en'))).toBe('ko')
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
    const older = addon()
    delete older.locales
    expect(loadNativeSpeech({ platform: 'darwin', load: () => older })).toBe(older)
  })
})

describe('speech device service', () => {
  it('reports availability from the native module', async () => {
    expect(await createSpeechDevice({ addon: null, locale: () => 'ko-KR' }).available()).toBe(false)
    expect(
      await createSpeechDevice({
        addon: addon({ isSupported: () => false }),
        locale: () => 'ko-KR',
      }).available(),
    ).toBe(false)
    const broken = addon({
      isSupported: () => {
        throw new Error('check failed')
      },
    })
    expect(await createSpeechDevice({ addon: broken, locale: () => 'ko-KR' }).available()).toBe(
      false,
    )
    const ready = addon()
    expect(await createSpeechDevice({ addon: ready, locale: () => 'ko-KR' }).available()).toBe(true)
  })

  it('lists supported and installed locales and falls back when the addon cannot list them', async () => {
    const ready = createSpeechDevice({ addon: addon(), locale: () => 'ko-KR' })
    expect(await ready.locales()).toEqual([
      { locale: 'ko-KR', installed: true },
      { locale: 'en-US', installed: false },
    ])
    const older = addon()
    delete older.locales
    expect(await createSpeechDevice({ addon: older, locale: () => 'ko-KR' }).locales()).toEqual([])
    expect(await createSpeechDevice({ addon: null, locale: () => 'ko-KR' }).locales()).toEqual([])
    const malformed = addon({ locales: async () => '{nope' })
    expect(await createSpeechDevice({ addon: malformed, locale: () => 'ko-KR' }).locales()).toEqual(
      [],
    )
    const failing = addon({
      locales: async () => {
        throw new Error('locale list failed')
      },
    })
    expect(await createSpeechDevice({ addon: failing, locale: () => 'ko-KR' }).locales()).toEqual(
      [],
    )
  })

  it('opens a device session with the resolved locale, forwards partials, pushes audio, and returns the final text', async () => {
    const hooks: { partial: ((text: string) => void) | null } = { partial: null }
    const native = addon({
      start: vi.fn(async (_locale, onPartial) => {
        hooks.partial = onPartial
        return { ok: true as const, session: 'native-1' }
      }),
      finish: vi.fn(async () => ({ ok: true as const, text: 'device transcript' })),
    })
    const service = createSpeechDevice({
      addon: native,
      locale: () => resolveVoiceLocale('ko-KR', 'en'),
    })
    const partials: VoiceDevicePartial[] = []
    service.onPartial?.((event) => partials.push(event))

    expect(await service.open()).toEqual({ ok: true, value: { session: 'speech-1' } })
    expect(native.start).toHaveBeenCalledWith('ko-KR', expect.any(Function))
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

  it('uses the app locale when the voice language follows the app', async () => {
    const start = vi.fn(async () => ({ ok: true as const, session: 'native-1' }))
    const native = addon({ start })
    const service = createSpeechDevice({
      addon: native,
      locale: () => resolveVoiceLocale('auto', 'ko'),
    })
    await service.open()
    expect(start).toHaveBeenCalledWith('ko-KR', expect.any(Function))
  })

  it('reports an unsupported locale before starting', async () => {
    const start = vi.fn(async () => ({ ok: true as const, session: 'native-1' }))
    const native = addon({ localeSupported: async () => false, start })
    const service = createSpeechDevice({
      addon: native,
      locale: () => resolveVoiceLocale('ja-JP', 'en'),
    })
    expect(await service.open()).toEqual({
      ok: false,
      code: 'unavailable',
      reason: 'locale',
      error: 'Speech recognition does not support this language.',
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('reports unsupported locales and missing assets from the native start and keeps engine failures failed', async () => {
    const unsupported = createSpeechDevice({
      addon: addon({
        start: async () => ({ ok: false, reason: 'locale', error: 'unsupported locale' }),
      }),
      locale: () => 'ko-KR',
    })
    expect(await unsupported.open()).toEqual({
      ok: false,
      code: 'unavailable',
      reason: 'locale',
      error: 'unsupported locale',
    })
    const unavailable = createSpeechDevice({
      addon: addon({
        start: async () => ({ ok: false, reason: 'assets', error: 'asset install failed' }),
      }),
      locale: () => 'ko-KR',
    })
    expect(await unavailable.open()).toEqual({
      ok: false,
      code: 'unavailable',
      reason: 'assets',
      error: 'asset install failed',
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
    const unsupportedEngine = createSpeechDevice({
      addon: addon({ isSupported: () => false }),
      locale: () => 'ko-KR',
    })
    expect(await unsupportedEngine.open()).toEqual({
      ok: false,
      code: 'unavailable',
      reason: 'unsupported',
      error: 'On-device speech recognition is not available.',
    })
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
