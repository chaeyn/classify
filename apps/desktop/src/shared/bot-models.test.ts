import { describe, expect, it } from 'vitest'
import { emptyTaskModels } from './task-models'
import { parseModelApplyInput, tierChain } from './bot-models'

describe('parseModelApplyInput', () => {
  it('parses a bots scope with an effort', () => {
    expect(
      parseModelApplyInput({
        scope: 'bots',
        ids: ['a', 'b'],
        model: '@auto/claude-sonnet',
        effort: 'high',
        keepFallbacks: true,
        includesNewBotDefault: false,
      }),
    ).toEqual({
      ok: true,
      input: {
        scope: 'bots',
        ids: ['a', 'b'],
        model: '@auto/claude-sonnet',
        effort: 'high',
        keepFallbacks: true,
        includesNewBotDefault: false,
      },
    })
  })

  it('parses an overrides scope that clears model and effort', () => {
    expect(
      parseModelApplyInput({
        scope: 'overrides',
        conversations: ['c1'],
        model: null,
        effort: null,
      }),
    ).toEqual({
      ok: true,
      input: {
        scope: 'overrides',
        conversations: ['c1'],
        model: null,
        effort: null,
      },
    })
  })

  it('parses session-key overrides and rejects a mixed target', () => {
    expect(
      parseModelApplyInput({
        scope: 'overrides',
        sessionKeys: ['agent:scout:seat-desk', 'agent:lead:group-desk'],
        model: '@auto/claude-sonnet',
        effort: 'high',
      }),
    ).toEqual({
      ok: true,
      input: {
        scope: 'overrides',
        sessionKeys: ['agent:scout:seat-desk', 'agent:lead:group-desk'],
        model: '@auto/claude-sonnet',
        effort: 'high',
      },
    })
    expect(
      parseModelApplyInput({
        scope: 'overrides',
        sessionKeys: ['agent:scout:seat-desk'],
        conversations: ['scout-main'],
        model: null,
      }).ok,
    ).toBe(false)
    expect(parseModelApplyInput({ scope: 'overrides', model: null }).ok).toBe(false)
  })

  it('rejects empty batches, duplicates, and unknown scopes', () => {
    expect(
      parseModelApplyInput({
        scope: 'bots',
        ids: [],
        model: '@auto/claude-sonnet',
        keepFallbacks: true,
        includesNewBotDefault: true,
      }).ok,
    ).toBe(false)
    expect(
      parseModelApplyInput({
        scope: 'overrides',
        conversations: ['c1', 'c1'],
        model: null,
      }).ok,
    ).toBe(false)
    expect(parseModelApplyInput({ scope: 'other' }).ok).toBe(false)
  })
})

describe('tierChain', () => {
  it('starts from the tier model and drops exact duplicate entries', () => {
    const tasks = {
      ...emptyTaskModels(),
      standard: {
        ...emptyTaskModels().standard,
        model: { account: 'work', model: 'claude-sonnet' },
        chain: [
          { account: 'work', model: 'claude-sonnet' },
          { account: 'work', model: 'claude-haiku' },
          { model: 'claude-opus' },
        ],
      },
    }
    expect(tierChain(tasks, 'standard')).toEqual([
      { account: 'work', model: 'claude-sonnet' },
      { account: 'work', model: 'claude-haiku' },
      { model: 'claude-opus' },
    ])
  })
})
