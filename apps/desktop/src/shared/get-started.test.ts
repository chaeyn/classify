import { describe, expect, it } from 'vitest'
import {
  closedGetStarted,
  firstGetStarted,
  firstGetStartedBot,
  GET_STARTED_OPEN,
  GET_STARTED_UNSEEN,
  getStartedComplete,
  getStartedShown,
  getStartedSteps,
  normalizeGetStarted,
} from './get-started'

describe('get started prefs', () => {
  it('reads a missing or empty record as never seen', () => {
    expect(normalizeGetStarted(undefined)).toEqual(GET_STARTED_UNSEEN)
    expect(normalizeGetStarted('closed')).toEqual(GET_STARTED_UNSEEN)
    expect(normalizeGetStarted({})).toEqual(GET_STARTED_UNSEEN)
    expect(normalizeGetStarted({ flowVersion: 1, closedAt: null, outcome: null })).toEqual(
      GET_STARTED_OPEN,
    )
  })

  it('keeps a closed flow closed when one field is damaged', () => {
    expect(normalizeGetStarted({ closedAt: 'soon', outcome: 'completed' })).toEqual({
      flowVersion: 2,
      closedAt: 1,
      outcome: 'completed',
    })
    expect(normalizeGetStarted({ closedAt: 42, outcome: 'gone' })).toEqual({
      flowVersion: 2,
      closedAt: 42,
      outcome: 'dismissed',
    })
  })

  it('keeps a closed version 1 record closed and reads an open one as version 2', () => {
    expect(normalizeGetStarted({ flowVersion: 1, closedAt: 42, outcome: 'completed' })).toEqual({
      flowVersion: 2,
      closedAt: 42,
      outcome: 'completed',
    })
    expect(normalizeGetStarted({ flowVersion: 1, closedAt: null, outcome: null })).toEqual(
      GET_STARTED_OPEN,
    )
  })

  it('skips the flow on an install that already has a server', () => {
    expect(firstGetStarted(false, 5)).toEqual(GET_STARTED_OPEN)
    expect(firstGetStarted(true, 5)).toEqual(closedGetStarted('completed', 5))
  })

  it('shows only an open flow', () => {
    expect(getStartedShown(null)).toBe(false)
    expect(getStartedShown(GET_STARTED_OPEN)).toBe(true)
    expect(getStartedShown(closedGetStarted('dismissed', 5))).toBe(false)
  })
})

describe('get started steps', () => {
  const BOT = { id: 'bot-1', name: 'Test Bot' }
  const CONNECTED = {
    server: { kind: 'connected' } as const,
    accounts: [{ label: 'Claude', tone: 'ok' as const }],
    bots: [BOT],
  }

  it('starts with language done and the server step current', () => {
    const steps = getStartedSteps({ server: { kind: 'off' }, accounts: [], bots: [] })
    expect(steps.map((step) => [step.id, step.state])).toEqual([
      ['language', 'done'],
      ['server', 'current'],
      ['account', 'waiting'],
      ['bot', 'waiting'],
      ['chat', 'waiting'],
    ])
    expect(getStartedComplete(steps)).toBe(false)
  })

  it('shows the language in use on the language row', () => {
    const steps = getStartedSteps({
      server: { kind: 'off' },
      accounts: [],
      bots: [],
      language: '한국어',
    })
    expect(steps[0]).toMatchObject({ id: 'language', state: 'done', detail: '한국어' })
  })

  it('moves to the account step once the server is connected', () => {
    const steps = getStartedSteps({
      server: { kind: 'connected' },
      accounts: [{ label: 'Claude', tone: 'warn' }],
      bots: [],
    })
    expect(steps.map((step) => step.state)).toEqual([
      'done',
      'done',
      'current',
      'waiting',
      'waiting',
    ])
    expect(steps[2]?.detail).toBe('Claude is added. Finish signing in to use it.')
  })

  it('skips ahead to the first step that is not done', () => {
    const steps = getStartedSteps({
      server: { kind: 'refused', code: 'revoked', reason: 'This device was revoked.' },
      accounts: [{ label: 'OpenAI API key', tone: 'ok' }],
      bots: [BOT],
    })
    expect(steps.map((step) => step.state)).toEqual(['done', 'current', 'done', 'done', 'waiting'])
    expect(steps[1]?.detail).toBe('This device was revoked.')
  })

  it('is complete when all five steps are done', () => {
    const steps = getStartedSteps({
      ...CONNECTED,
      accounts: [
        { label: 'Claude', tone: 'muted' },
        { label: 'ChatGPT', tone: 'ok' },
      ],
      chat: {
        botId: BOT.id,
        messages: [{ role: 'assistant' }, { role: 'user' }, { role: 'assistant' }],
      },
    })
    expect(getStartedComplete(steps)).toBe(true)
    expect(steps[2]?.detail).toBe('ChatGPT is ready.')
    expect(steps[4]?.title).toBe('Say hello to Test Bot')
  })

  it('finishes the chat step only when a reply follows a person', () => {
    const withoutReply = getStartedSteps({
      ...CONNECTED,
      chat: { botId: BOT.id, messages: [{ role: 'assistant' }, { role: 'user' }] },
    })
    expect(withoutReply[4]?.state).toBe('current')
    expect(getStartedComplete(withoutReply)).toBe(false)

    const withReply = getStartedSteps({
      ...CONNECTED,
      chat: {
        botId: BOT.id,
        messages: [{ role: 'assistant' }, { role: 'user' }, { role: 'assistant' }],
      },
    })
    expect(withReply[4]?.state).toBe('done')
    expect(getStartedComplete(withReply)).toBe(true)
  })

  it('counts only a reply in the first bot chat', () => {
    const other = { id: 'bot-2', name: 'Other Bot' }
    const steps = getStartedSteps({
      ...CONNECTED,
      bots: [BOT, other],
      chat: {
        botId: other.id,
        messages: [{ role: 'user' }, { role: 'assistant' }],
      },
    })
    expect(steps[4]?.state).toBe('current')
    expect(getStartedComplete(steps)).toBe(false)
  })

  it('does not count Designer as the first bot', () => {
    const designer = { id: 'classify-designer', name: 'Designer', builtIn: 'designer' }
    const steps = getStartedSteps({
      server: { kind: 'connected' },
      accounts: [{ label: 'Claude', tone: 'ok' }],
      bots: [designer],
      chat: {
        botId: designer.id,
        messages: [{ role: 'user' }, { role: 'assistant' }],
      },
    })
    expect(steps[3]?.state).toBe('current')
    expect(steps[4]?.state).toBe('waiting')
    expect(getStartedComplete(steps)).toBe(false)
  })
})

describe('firstGetStartedBot', () => {
  it('ignores the built-in Designer', () => {
    const designer = { id: 'classify-designer', name: 'Designer', builtIn: 'designer' as const }
    const bot = { id: 'bot-1', name: 'Test Bot' }
    expect(firstGetStartedBot([designer, bot])).toEqual(bot)
    expect(firstGetStartedBot([designer])).toBeNull()
    expect(firstGetStartedBot([{ id: 'maru-designer-2', name: 'Designer' }])).toBeNull()
  })
})
