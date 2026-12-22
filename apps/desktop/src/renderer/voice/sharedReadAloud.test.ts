// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { readAloudNoticeText } from './sharedReadAloud'

afterEach(() => {
  setCurrentLanguage('en', [])
})

describe('read aloud notice copy', () => {
  it('points built-in and GPU voice pack installs to the CLI commands', () => {
    expect(readAloudNoticeText({ kind: 'not-installed', engine: 'canora-korean' })).toBe(
      'Read aloud needs the built-in voice engine. Install it with `classify settings set --voice-install`, or use the setup guide.',
    )
    expect(readAloudNoticeText({ kind: 'not-installed', engine: 'gpu-tts' })).toBe(
      'Read aloud needs the GPU voice pack. Install it with `classify settings set --voice-install-gpu`, or use the setup guide.',
    )
    expect(readAloudNoticeText({ kind: 'no-model', engine: 'gpu-tts' })).toBe(
      'Read aloud needs a GPU voice pack model on Classify Server. The setup guide has the steps.',
    )
    setCurrentLanguage('ko', [])
    expect(readAloudNoticeText({ kind: 'not-installed', engine: 'canora-korean' })).toBe(
      '소리 내어 읽기에는 내장 음성 엔진이 필요해요. `classify settings set --voice-install`로 설치하거나 설정 가이드를 확인하세요.',
    )
    expect(readAloudNoticeText({ kind: 'not-installed', engine: 'gpu-tts' })).toBe(
      '소리 내어 읽기에는 GPU 음성 팩이 필요해요. `classify settings set --voice-install-gpu`로 설치하거나 설정 가이드를 확인하세요.',
    )
  })
})
