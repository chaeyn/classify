import { describe, expect, it } from 'vitest'
import { parseSendInput } from './inputs'
import { parseBotModelPatch, parseControlsTarget, parseSettingsPatch } from './controls'

describe('settings patch from the renderer', () => {
  it('accepts known fields and null to clear an override', () => {
    expect(parseSettingsPatch({ model: 'acme/model-a', permissionMode: null })).toEqual({
      model: 'acme/model-a',
      permissionMode: null,
    })
  })

  it('accepts only false or null for the conversation reply suggestion switch', () => {
    expect(parseSettingsPatch({ replySuggest: false })).toEqual({ replySuggest: false })
    expect(parseSettingsPatch({ replySuggest: null })).toEqual({ replySuggest: null })
    expect(parseSettingsPatch({ replySuggest: true })).toBeNull()
  })

  it.each([
    [{}],
    [{ sandboxMode: 'off' }],
    [{ permissionMode: 'everything' }],
    [{ thinkingLevel: '' }],
    [{ model: 3 }],
    ['model'],
  ])('rejects %j', (raw) => {
    expect(parseSettingsPatch(raw)).toBeNull()
  })
})

describe('send input', () => {
  const base = { sessionKey: 'agent:chief:new', text: 'hi', attachments: [] }

  it('keeps the reply and edit targets and rejects file bytes in place of an attachment', () => {
    expect(parseSendInput({ ...base, replyToId: 'm1', replaceId: 'm2' })).toEqual({
      ...base,
      replyToId: 'm1',
      replaceId: 'm2',
    })
    const bytes = { name: 'a.txt', mimeType: 'text/plain', data: new Uint8Array([1]) }
    expect(parseSendInput({ ...base, attachments: [bytes] })).toBeNull()
  })
})

describe('bot model patch', () => {
  it('accepts a model, an effort, or both', () => {
    expect(parseBotModelPatch({ model: '@auto/claude-sonnet' })).toEqual({
      model: '@auto/claude-sonnet',
    })
    expect(parseBotModelPatch({ thinkingLevel: 'high' })).toEqual({ thinkingLevel: 'high' })
    expect(parseBotModelPatch({ thinkingLevel: null })).toEqual({ thinkingLevel: null })
    expect(parseBotModelPatch({ model: 'work/claude-sonnet', thinkingLevel: null })).toEqual({
      model: 'work/claude-sonnet',
      thinkingLevel: null,
    })
  })

  it.each([
    [{ model: '' }],
    [{ model: 3 }],
    [{ thinkingLevel: '' }],
    [{ thinkingLevel: 2 }],
    [{ model: 'work/claude-sonnet', permissionMode: 'full' }],
    ['model'],
    [null],
  ])('rejects %j', (raw) => {
    expect(parseBotModelPatch(raw)).toBeNull()
  })
})

describe('controls target', () => {
  it('accepts a bot or an account-wide request without a session', () => {
    expect(parseControlsTarget({ agentId: 'chief', sessionKey: null })).toEqual({
      agentId: 'chief',
      sessionKey: null,
    })
    expect(parseControlsTarget({ agentId: null, sessionKey: null })).toEqual({
      agentId: null,
      sessionKey: null,
    })
    expect(parseControlsTarget({ agentId: null, sessionKey: 'agent:chief:x' })).toBeNull()
    expect(parseControlsTarget({ agentId: 'chief', sessionKey: '' })).toBeNull()
    expect(parseControlsTarget({ sessionKey: 'agent:chief:x' })).toBeNull()
  })
})
