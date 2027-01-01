import { describe, expect, it } from 'vitest'
import { parseHandoffAnswer, parseHandoffMode, parseHandoffUndo } from './handoff'
import { parseDefaultsPatch } from './server-settings'

describe('hand-off IPC arguments', () => {
  it('accepts a card answer of hand or keep for a message', () => {
    expect(parseHandoffAnswer('msg-1', 'hand')).toEqual({ message: 'msg-1', choice: 'hand' })
    expect(parseHandoffAnswer('msg-1', 'keep')).toEqual({ message: 'msg-1', choice: 'keep' })
    expect(parseHandoffAnswer('msg-1', 'undo')).toBeNull()
    expect(parseHandoffAnswer('', 'hand')).toBeNull()
    expect(parseHandoffAnswer(7, 'hand')).toBeNull()
  })

  it('accepts an undo for a message and a bot', () => {
    expect(parseHandoffUndo('msg-1', 'study')).toEqual({ message: 'msg-1', bot: 'study' })
    expect(parseHandoffUndo('msg-1', '')).toBeNull()
    expect(parseHandoffUndo('msg-1', 'x'.repeat(201))).toBeNull()
  })

  it('accepts a per-bot mode, or null to follow the default', () => {
    expect(parseHandoffMode('study', 'auto')).toEqual({ bot: 'study', mode: 'auto' })
    expect(parseHandoffMode('study', 'off')).toEqual({ bot: 'study', mode: 'off' })
    expect(parseHandoffMode('study', null)).toEqual({ bot: 'study', mode: null })
    expect(parseHandoffMode('study', 'always')).toBeNull()
    expect(parseHandoffMode('study', undefined)).toBeNull()
    expect(parseHandoffMode(null, 'ask')).toBeNull()
  })
})

describe('account hand-off default', () => {
  it('accepts ask or auto and nothing else', () => {
    expect(parseDefaultsPatch({ handoff: 'auto' })).toEqual({ handoff: 'auto' })
    expect(parseDefaultsPatch({ handoff: 'ask', soulApply: 'approve' })).toEqual({
      handoff: 'ask',
      soulApply: 'approve',
    })
    expect(parseDefaultsPatch({ handoff: 'off' })).toBeNull()
    expect(parseDefaultsPatch({ handoff: { default: 'auto' } })).toBeNull()
    expect(parseDefaultsPatch({ replySuggest: false })).toEqual({ replySuggest: false })
    expect(parseDefaultsPatch({ replySuggest: 'off' })).toBeNull()
  })

  it('accepts hand-off countdowns from 5 to 300 seconds', () => {
    expect(parseDefaultsPatch({ handoffSeconds: 5 })).toEqual({ handoffSeconds: 5 })
    expect(parseDefaultsPatch({ handoffSeconds: 100 })).toEqual({ handoffSeconds: 100 })
    expect(parseDefaultsPatch({ handoffSeconds: 300 })).toEqual({ handoffSeconds: 300 })
    expect(parseDefaultsPatch({ handoff: 'auto', handoffSeconds: 300 })).toEqual({
      handoff: 'auto',
      handoffSeconds: 300,
    })
    expect(parseDefaultsPatch({ handoffSeconds: 4 })).toBeNull()
    expect(parseDefaultsPatch({ handoffSeconds: 301 })).toBeNull()
    expect(parseDefaultsPatch({ handoffSeconds: 10.5 })).toBeNull()
  })
})
