import { describe, expect, it } from 'vitest'
import { CATALOG, CATALOGS } from './catalog'
import { missingKeys, placeholders, type Message } from './core'

function texts(message: Message): string[] {
  return typeof message === 'string' ? [message] : [message.one, message.other]
}

describe('message catalogs', () => {
  it('has a Korean message for every English key', () => {
    expect(missingKeys(CATALOG)).toEqual([])
  })

  it('has no Korean message without an English key', () => {
    const extra = Object.keys(CATALOG.ko).filter((key) => !(key in CATALOG.en))
    expect(extra).toEqual([])
  })

  it('keeps keys unique across areas', () => {
    const seen = new Map<string, string>()
    const clashes: string[] = []
    for (const [area, part] of Object.entries(CATALOGS)) {
      for (const key of Object.keys(part.en)) {
        const other = seen.get(key)
        if (other) clashes.push(`${key} in ${other} and ${area}`)
        seen.set(key, area)
      }
    }
    expect(clashes).toEqual([])
  })

  it('prefixes every key with its area', () => {
    const wrong = Object.entries(CATALOGS).flatMap(([area, part]) =>
      Object.keys(part.en).filter((key) => !key.startsWith(`${area}.`)),
    )
    expect(wrong).toEqual([])
  })

  it('uses the same placeholders in both languages', () => {
    const mismatched = Object.entries(CATALOG.en).flatMap(([key, en]) => {
      const ko = CATALOG.ko[key as keyof typeof CATALOG.ko]
      if (ko === undefined) return []
      return placeholders(en).join() === placeholders(ko).join() ? [] : [key]
    })
    expect(mismatched).toEqual([])
  })

  it('keeps every message non-empty and trimmed', () => {
    const bad = Object.entries({ ...CATALOG.en, ...CATALOG.ko }).flatMap(([key, message]) =>
      texts(message as Message).some((text) => text.trim() === '' || text !== text.trim())
        ? [key]
        : [],
    )
    expect(bad).toEqual([])
  })

  it('writes Korean sentences in the polite style, not the plain or formal style', () => {
    const plain = /(?:합니다|습니다|입니다|한다|된다|있다|없다|했다)[.!?]?$/
    const bad = Object.entries(CATALOG.ko).flatMap(([key, message]) =>
      texts(message as Message).some((text) => plain.test(text)) ? [key] : [],
    )
    expect(bad).toEqual([])
  })

  it('keeps Maru product terms in English in Korean messages', () => {
    const translated = /워커|루틴|커넥터|후크|훅/
    const bad = Object.entries(CATALOG.ko).flatMap(([key, message]) =>
      texts(message as Message).some((text) => translated.test(text)) ? [key] : [],
    )
    expect(bad).toEqual([])
  })
})

describe('voice engine copy', () => {
  it('points install notices at the CLI commands, not the removed Settings page', () => {
    for (const [key, message] of Object.entries({ ...CATALOG.en, ...CATALOG.ko })) {
      for (const text of texts(message as Message)) {
        expect(text, key).not.toMatch(/Settings > Voice|설정 > 음성/)
      }
    }
    for (const language of ['en', 'ko'] as const) {
      expect(CATALOG[language]['composer.voice.installBuiltin']).toContain(
        'classify settings set --voice-install',
      )
      expect(CATALOG[language]['voice.read.installBuiltin']).toContain(
        'classify settings set --voice-install',
      )
      expect(CATALOG[language]['voice.read.installGpu']).toContain(
        'classify settings set --voice-install-gpu',
      )
    }
  })
})
