// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { voiceLanguageStore } from './voiceLanguage'

afterEach(() => {
  voiceLanguageStore.reset()
  window.localStorage.clear()
  delete (window as { classify?: unknown }).classify
})

describe('voiceLanguageStore', () => {
  it('defaults to auto and falls back for invalid stored values', () => {
    expect(voiceLanguageStore.get()).toBe('auto')
    window.localStorage.setItem('classify.voiceLanguage', 'not a locale!')
    voiceLanguageStore.reset()
    expect(voiceLanguageStore.get()).toBe('auto')
  })

  it('stores a choice, mirrors it to the main process, and announces it', () => {
    const set = vi.fn(() => Promise.resolve())
    Object.assign(window, { classify: { voiceLanguage: { set } } })
    const listener = vi.fn()
    const stop = voiceLanguageStore.subscribe(listener)

    voiceLanguageStore.set('ko-KR')
    expect(voiceLanguageStore.get()).toBe('ko-KR')
    expect(window.localStorage.getItem('classify.voiceLanguage')).toBe('ko-KR')
    expect(set).toHaveBeenLastCalledWith('ko-KR')
    expect(listener).toHaveBeenCalledTimes(1)

    voiceLanguageStore.set('invalid locale!')
    expect(voiceLanguageStore.get()).toBe('ko-KR')
    expect(set).toHaveBeenCalledTimes(1)
    stop()
  })

  it('follows a change made in another window', () => {
    const set = vi.fn(() => Promise.resolve())
    Object.assign(window, { classify: { voiceLanguage: { set } } })
    const listener = vi.fn()
    const stop = voiceLanguageStore.subscribe(listener)

    window.localStorage.setItem('classify.voiceLanguage', 'en-US')
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'classify.voiceLanguage', newValue: 'en-US' }),
    )
    expect(voiceLanguageStore.get()).toBe('en-US')
    expect(set).toHaveBeenLastCalledWith('en-US')
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
  })

  it('mirrors the stored choice to the main process when the app starts', () => {
    window.localStorage.setItem('classify.voiceLanguage', 'ko-KR')
    const set = vi.fn(() => Promise.resolve())
    Object.assign(window, { classify: { voiceLanguage: { set } } })
    voiceLanguageStore.reset()
    const stop = voiceLanguageStore.start()
    expect(set).toHaveBeenLastCalledWith('ko-KR')
    stop()
  })
})
