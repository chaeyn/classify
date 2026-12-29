import { describe, expect, it } from 'vitest'
import { parseSaveModelChainInput } from './model-chains'

const chain = {
  agentId: 'scout',
  primary: 'work/claude-sonnet',
  fallbacks: ['work/claude-haiku'],
}

describe('parseSaveModelChainInput', () => {
  it('omits effort when the field is absent', () => {
    expect(parseSaveModelChainInput(chain)).toEqual({ ok: true, input: chain })
  })

  it('keeps a string effort and a null effort', () => {
    expect(parseSaveModelChainInput({ ...chain, effort: 'medium' })).toEqual({
      ok: true,
      input: { ...chain, effort: 'medium' },
    })
    expect(parseSaveModelChainInput({ ...chain, effort: null })).toEqual({
      ok: true,
      input: { ...chain, effort: null },
    })
  })

  it('rejects an effort that is not a short string', () => {
    expect(parseSaveModelChainInput({ ...chain, effort: '' })).toEqual({
      ok: false,
      error: 'Pick an effort',
    })
    expect(parseSaveModelChainInput({ ...chain, effort: 1 })).toEqual({
      ok: false,
      error: 'Pick an effort',
    })
  })

  it('parses a task tier without a chain', () => {
    expect(parseSaveModelChainInput({ agentId: 'scout', tier: 'standard' })).toEqual({
      ok: true,
      input: { agentId: 'scout', tier: 'standard' },
    })
    expect(parseSaveModelChainInput({ agentId: 'scout', tier: 'deep', effort: 'high' })).toEqual({
      ok: true,
      input: { agentId: 'scout', tier: 'deep', effort: 'high' },
    })
  })

  it('rejects an unknown tier or a mixed tier and chain', () => {
    expect(parseSaveModelChainInput({ agentId: 'scout', tier: 'huge' })).toEqual({
      ok: false,
      error: 'Invalid model chain',
    })
    expect(parseSaveModelChainInput({ ...chain, tier: 'standard' })).toEqual({
      ok: false,
      error: 'Invalid model chain',
    })
  })
})
