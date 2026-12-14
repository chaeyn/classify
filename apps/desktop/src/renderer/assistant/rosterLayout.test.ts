import { describe, expect, it } from 'vitest'
import { ROSTER_MEDIUM_MIN, rosterLayout } from './rosterLayout'

describe('rosterLayout', () => {
  it('returns rail when collapsed regardless of width', () => {
    expect(ROSTER_MEDIUM_MIN).toBe(160)
    expect(rosterLayout(420, true)).toBe('rail')
    expect(rosterLayout(160, true)).toBe('rail')
  })

  it('splits expanded widths into wide and medium', () => {
    expect(rosterLayout(272, false)).toBe('wide')
    expect(rosterLayout(260, false)).toBe('wide')
    expect(rosterLayout(259, false)).toBe('medium')
    expect(rosterLayout(160, false)).toBe('medium')
  })
})
