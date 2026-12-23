// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { LanguagePicker } from '../assistant/SettingsModal'
import { LANGUAGE_STORAGE_KEY, languageStore, useT } from './index'

function Probe() {
  const t = useT()
  return <p>{t('common.cancel')}</p>
}

let stop: (() => void) | null = null

beforeEach(() => {
  window.localStorage.clear()
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
})

afterEach(() => {
  cleanup()
  stop?.()
  stop = null
  languageStore.set('system')
  window.localStorage.clear()
  vi.restoreAllMocks()
  setCurrentLanguage('en', [])
})

describe('language store', () => {
  it('defaults to System and follows a Korean system language', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ko-KR', 'en-US'])
    stop = languageStore.start()
    expect(languageStore.get()).toBe('system')
    render(<Probe />)
    expect(screen.getByText('취소')).toBeTruthy()
    expect(document.documentElement.lang).toBe('ko')
  })

  it('switches rendered text at once and stores the choice', () => {
    stop = languageStore.start()
    render(<Probe />)
    expect(screen.getByText('Cancel')).toBeTruthy()
    act(() => languageStore.set('ko'))
    expect(screen.getByText('취소')).toBeTruthy()
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ko')
    act(() => languageStore.set('en'))
    expect(screen.getByText('Cancel')).toBeTruthy()
  })

  it('follows a change made in another window', () => {
    stop = languageStore.start()
    render(<Probe />)
    act(() => {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'ko')
      window.dispatchEvent(
        new StorageEvent('storage', { key: LANGUAGE_STORAGE_KEY, newValue: 'ko' }),
      )
    })
    expect(screen.getByText('취소')).toBeTruthy()
  })

  it('tells the main process about the choice', () => {
    const set = vi.fn(() => Promise.resolve())
    Object.defineProperty(window, 'classify', {
      value: { language: { set } },
      configurable: true,
    })
    try {
      stop = languageStore.start()
      act(() => languageStore.set('ko'))
      expect(set).toHaveBeenLastCalledWith('ko')
    } finally {
      Reflect.deleteProperty(window, 'classify')
    }
  })
})

describe('LanguagePicker', () => {
  it('offers System, English, and Korean and applies the pick', () => {
    stop = languageStore.start()
    render(<LanguagePicker />)
    const group = screen.getByRole('radiogroup', { name: 'Language' })
    expect(
      Array.from(group.querySelectorAll('[role="radio"]')).map((item) => item.textContent),
    ).toEqual(['System', 'English', '한국어'])
    expect(screen.getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: '한국어' }))
    expect(languageStore.get()).toBe('ko')
    expect(screen.getByRole('radiogroup', { name: '언어' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: '시스템' })).toBeTruthy()
  })
})
