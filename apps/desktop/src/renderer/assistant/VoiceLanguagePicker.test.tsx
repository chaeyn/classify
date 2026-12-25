// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { voiceLanguageStore } from '../voice/voiceLanguage'
import { VoiceLanguagePicker } from './VoiceLanguagePicker'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', [])
  voiceLanguageStore.reset()
  window.localStorage.clear()
  delete (window as { classify?: unknown }).classify
})

function options(): string[] {
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Voice input language' })
  return Array.from(select.options).map((option) => option.textContent ?? '')
}

describe('VoiceLanguagePicker', () => {
  it('offers auto, Korean, and English when the speech layer cannot list locales', async () => {
    render(<VoiceLanguagePicker />)
    await waitFor(() =>
      expect(options()).toEqual(['Same as app language (English)', '한국어', 'English']),
    )
  })

  it('lists supported locales from the speech layer with their install state', async () => {
    Object.assign(window, {
      classify: {
        speech: {
          locales: async () => [
            { locale: 'ko-KR', installed: true },
            { locale: 'en-US', installed: false },
            { locale: 'ja-JP', installed: true },
            { locale: 'fr-FR', installed: false },
          ],
        },
      },
    })
    render(<VoiceLanguagePicker />)
    await waitFor(() =>
      expect(options()).toEqual([
        'Same as app language (English)',
        '한국어',
        'English (downloads on first use)',
        'French (downloads on first use)',
        'Japanese',
      ]),
    )
  })

  it('shows the resolved app language in the auto option', async () => {
    setCurrentLanguage('ko', ['ko-KR'])
    render(<VoiceLanguagePicker />)
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: '음성 입력 언어' })
    expect(select.options[0]?.textContent).toBe('앱 언어와 같음 (한국어)')
  })

  it('saves the choice, mirrors it to the main process, and shows the selected language', async () => {
    const set = vi.fn(() => Promise.resolve())
    Object.assign(window, { classify: { voiceLanguage: { set } } })
    render(<VoiceLanguagePicker />)
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Voice input language' })
    fireEvent.change(select, { target: { value: 'ko-KR' } })

    expect(select.value).toBe('ko-KR')
    expect(voiceLanguageStore.get()).toBe('ko-KR')
    expect(window.localStorage.getItem('classify.voiceLanguage')).toBe('ko-KR')
    expect(set).toHaveBeenLastCalledWith('ko-KR')
    expect(options()).toContain('한국어')
  })
})
