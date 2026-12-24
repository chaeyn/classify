import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentLanguage, setCurrentLanguage } from '../shared/i18n'
import { createLanguageService, readLanguagePreference } from './language'
import { buildAppMenuTemplate } from './app-menu'

afterEach(() => setCurrentLanguage('en', []))

function file(): string {
  return join(mkdtempSync(join(tmpdir(), 'classify-language-')), 'language.json')
}

describe('language service', () => {
  it('follows the system language until a choice is stored', () => {
    const path = file()
    const onChange = vi.fn()
    const service = createLanguageService({
      file: path,
      systemLanguages: () => ['ko-KR'],
      onChange,
    })
    expect(service.preference()).toBe('system')
    expect(currentLanguage()).toBe('ko')
    service.set('en')
    expect(currentLanguage()).toBe('en')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(readLanguagePreference(path)).toBe('en')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ language: 'en' })
  })

  it('reads a stored choice and ignores a broken file', () => {
    const path = file()
    writeFileSync(path, JSON.stringify({ language: 'ko' }))
    createLanguageService({ file: path, systemLanguages: () => ['en-US'], onChange: () => {} })
    expect(currentLanguage()).toBe('ko')
    writeFileSync(path, '{nope')
    expect(readLanguagePreference(path)).toBe('system')
  })

  it('labels the app menu in Korean', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    const template = buildAppMenuTemplate({ platform: 'darwin', getMainWindow: () => null })
    const labels = template.map((item) => item.label)
    expect(labels).toEqual(['Classify', '파일', '편집', '윈도우', '도움말'])
    const file = template.find((item) => item.label === '파일')
    const submenu = Array.isArray(file?.submenu) ? file.submenu : []
    expect(submenu.map((item) => item.label)).toEqual(['새 탭', '탭 닫기', '닫은 탭 다시 열기'])
  })
})
