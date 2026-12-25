import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createVoiceLanguageService, readVoiceLanguagePreference } from './voice-language'

function file(): string {
  return join(mkdtempSync(join(tmpdir(), 'classify-voice-language-')), 'voice-language.json')
}

describe('voice language service', () => {
  it('defaults to auto until a choice is stored', () => {
    const path = file()
    const service = createVoiceLanguageService({ file: path })
    expect(service.preference()).toBe('auto')
    expect(readVoiceLanguagePreference(path)).toBe('auto')
    expect(service.set('ko-KR')).toBe(true)
    expect(service.preference()).toBe('ko-KR')
    expect(readVoiceLanguagePreference(path)).toBe('ko-KR')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ voiceLanguage: 'ko-KR' })
    expect(service.set('ko-KR')).toBe(false)
  })

  it('reads a stored choice and falls back for broken or invalid values', () => {
    const path = file()
    writeFileSync(path, JSON.stringify({ voiceLanguage: 'en-US' }))
    expect(readVoiceLanguagePreference(path)).toBe('en-US')
    writeFileSync(path, JSON.stringify({ voiceLanguage: 'ko_KR' }))
    expect(readVoiceLanguagePreference(path)).toBe('ko-KR')
    writeFileSync(path, JSON.stringify({ voiceLanguage: 'not a locale!' }))
    expect(readVoiceLanguagePreference(path)).toBe('auto')
    writeFileSync(path, '{nope')
    expect(readVoiceLanguagePreference(path)).toBe('auto')
    const service = createVoiceLanguageService({ file: path })
    expect(service.preference()).toBe('auto')
    expect(service.set('nope!')).toBe(false)
    expect(service.preference()).toBe('auto')
  })
})
