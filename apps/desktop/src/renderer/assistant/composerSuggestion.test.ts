// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  SUGGESTION_KEYCAP,
  fit,
  matchesPrefix,
  readSuggestionTabUses,
  recordSuggestionTabUse,
  showSuggestionKeycap,
} from './composerSuggestion'

const lengthMeasure = (text: string) => text.length

afterEach(() => {
  window.localStorage.clear()
})

describe('fit', () => {
  it('picks the longest cut that fits on one line', () => {
    const text = 'Ship the beta without #1901.'
    const cuts = [19, text.length]
    expect(fit(text, cuts, '', 100, lengthMeasure)).toBe(text)
  })

  it('shortens to a shorter cut at a narrower width', () => {
    const text = 'Ship the beta. Make the profile page separate.'
    const cuts = [14, text.length]
    const fullWidth = text.length + SUGGESTION_KEYCAP.length
    const shortWidth = 14 + SUGGESTION_KEYCAP.length
    expect(fit(text, cuts, '', fullWidth, lengthMeasure)).toBe(text)
    expect(fit(text, cuts, '', shortWidth, lengthMeasure)).toBe('Ship the beta.')
    expect(fit(text, cuts, '', shortWidth - 1, lengthMeasure)).toBeNull()
  })

  it('returns null when no cut fits', () => {
    const measure = () => 100
    expect(fit('베타 올려', [5], '', 50, measure)).toBeNull()
  })

  it('does not cut below the typed prefix', () => {
    const text = 'Ship the beta. Make the profile page separate.'
    const cuts = [14, text.length]
    expect(fit(text, cuts, 'Ship the beta. Make', 20, lengthMeasure)).toBeNull()
    const fitsFull = text.length + SUGGESTION_KEYCAP.length
    expect(fit(text, cuts, 'Ship the beta. Make', fitsFull, lengthMeasure)).toBe(text)
  })

  it('measures the keycap after the candidate', () => {
    const seen: string[] = []
    const measure = (text: string) => {
      seen.push(text)
      return text.length
    }
    const text = '베타 올려'
    expect(fit(text, [5], '', 20, measure)).toBe(text)
    expect(seen.at(-1)).toBe(`${text}${SUGGESTION_KEYCAP}`)
  })
})

describe('matchesPrefix', () => {
  it('compares Hangul and other scripts exactly', () => {
    expect(matchesPrefix('베타 올려', '베타')).toBe(true)
    expect(matchesPrefix('베타 올려', '베타 ')).toBe(true)
    expect(matchesPrefix('베타 올려', '배타')).toBe(false)
    expect(matchesPrefix('베타 올려', '베타 올려요')).toBe(false)
  })

  it('ignores caller case for Latin letters only', () => {
    expect(matchesPrefix('Ship the beta', 'ship')).toBe(true)
    expect(matchesPrefix('Ship the beta', 'SHIP the')).toBe(true)
    expect(matchesPrefix('Ship the beta', 'shipping')).toBe(false)
    expect(matchesPrefix('베타 Ship', '베타 ship')).toBe(true)
  })

  it('treats an empty draft as a prefix', () => {
    expect(matchesPrefix('베타 올려', '')).toBe(true)
  })
})

describe('keycap uses', () => {
  it('shows the keycap until five uses and survives a failed read', () => {
    expect(readSuggestionTabUses()).toBe(0)
    expect(showSuggestionKeycap(readSuggestionTabUses())).toBe(true)
    for (let use = 1; use <= 5; use += 1) {
      expect(recordSuggestionTabUse()).toBe(use)
    }
    expect(readSuggestionTabUses()).toBe(5)
    expect(showSuggestionKeycap(readSuggestionTabUses())).toBe(false)
  })
})
