import { describe, expect, it } from 'vitest'
import {
  emptyTaskModels,
  parseTaskImage,
  parseTaskMenuId,
  parseTaskPatch,
  taskMenuId,
  taskProviderIcon,
} from './task-models'

describe('task model menu ids', () => {
  it('round-trips an account and a model', () => {
    const id = taskMenuId({ account: 'acct-claude', model: 'claude-sonnet-4-6' })
    expect(id).toBe('acct-claude\tclaude-sonnet-4-6')
    expect(parseTaskMenuId(id)).toEqual({ account: 'acct-claude', model: 'claude-sonnet-4-6' })
  })

  it('rejects an id without both parts', () => {
    expect(parseTaskMenuId('only-account')).toBeNull()
    expect(parseTaskMenuId('\tmodel')).toBeNull()
    expect(parseTaskMenuId('account\t')).toBeNull()
  })
})

describe('task model patches', () => {
  it('accepts a reset and a model choice', () => {
    expect(parseTaskPatch({ tier: 'fast', reset: true })).toEqual({ tier: 'fast', reset: true })
    expect(
      parseTaskPatch({
        tier: 'deep',
        model: { account: 'acct-claude', model: 'claude-opus-4-6' },
        effort: 'medium',
      }),
    ).toEqual({
      tier: 'deep',
      model: { account: 'acct-claude', model: 'claude-opus-4-6' },
      effort: 'medium',
    })
  })

  it('rejects an unknown tier', () => {
    expect(parseTaskPatch({ tier: 'document', reset: true })).toBeNull()
    expect(parseTaskPatch(null)).toBeNull()
  })

  it('parses an image model and a clear', () => {
    expect(parseTaskImage(null)).toBeNull()
    expect(parseTaskImage({ account: 'acct-openai', model: 'gpt-4o' })).toEqual({
      account: 'acct-openai',
      model: 'gpt-4o',
    })
    expect(parseTaskImage({ account: 'acct-openai' })).toBeUndefined()
  })
})

describe('task provider icons', () => {
  it('uses a neutral key mark for API-key accounts and provider marks for subscriptions', () => {
    expect(
      taskProviderIcon({
        kind: 'api-key',
        id: 'acct-claude',
        label: 'Claude',
        skipUntil: null,
        error: null,
        status: 'unknown',
        provider: 'anthropic',
        baseUrl: null,
      }),
    ).toBe('providerApiKey')
    expect(
      taskProviderIcon({
        kind: 'chatgpt',
        id: 'acct-chatgpt',
        label: 'ChatGPT',
        skipUntil: null,
        error: null,
        status: 'signed-in',
        clientId: 'client',
      }),
    ).toBe('providerChatgpt')
    expect(
      taskProviderIcon({
        kind: 'subscription',
        id: 'acct-codex',
        label: 'Codex',
        skipUntil: null,
        error: null,
        status: 'signed-in',
        engine: 'codex',
      }),
    ).toBe('providerChatgpt')
  })
})

describe('empty task models', () => {
  it('follows the last chat model only on Default', () => {
    const tasks = emptyTaskModels()
    expect(tasks.default.followChat).toBe(true)
    expect(tasks.fast.followChat).toBe(false)
    expect(tasks.imageTool).toBe(false)
    expect(tasks.deep.model).toBeNull()
  })
})
