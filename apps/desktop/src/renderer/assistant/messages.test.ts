import { afterEach, describe, expect, it, vi } from 'vitest'
import { isServerMessageId, userBubbleName, type Message } from '../../shared/assistant'
import {
  excerpt,
  replyQuote,
  markdownToPlain,
  messageTargets,
  lastPrompt,
  promptFor,
  quoteMarkdown,
  systemLineText,
  truncateAt,
} from './messages'

const message = (id: string, role: Message['role'], text = id): Message => ({
  id,
  role,
  text,
  timestamp: 1,
  attachments: [],
  error: false,
  tool: null,
})

describe('markdownToPlain', () => {
  it('drops formatting and keeps the words, links, and code', () => {
    const markdown = [
      '## Plan',
      '',
      'Read **the brief** and _the notes_ at [the site](https://example.com).',
      '> quoted line',
      '* first',
      '- second',
      'Run `npm test` ~~now~~.',
      '```ts',
      'const a = **b**',
      '```',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
    ].join('\n')
    expect(markdownToPlain(markdown)).toBe(
      [
        'Plan',
        '',
        'Read the brief and the notes at the site.',
        'quoted line',
        '- first',
        '- second',
        'Run npm test now.',
        'const a = **b**',
        'A\tB',
        '1\t2',
      ].join('\n'),
    )
  })

  it('leaves snake_case and arithmetic alone', () => {
    expect(markdownToPlain('use file_name_here and 2 * 3 * 4')).toBe(
      'use file_name_here and 2 * 3 * 4',
    )
  })
})

describe('excerpt', () => {
  it('flattens to one line and cuts at a word', () => {
    expect(excerpt('**Hello**\n\nworld')).toBe('Hello world')
    expect(excerpt('alpha beta gamma delta', 15)).toBe('alpha beta…')
  })
})

describe('replyQuote', () => {
  it('drops list markers and Markdown and folds the reply into one line', () => {
    expect(replyQuote('- Installed **the plugin**\n- Restarted  the\tservice')).toBe(
      'Installed the plugin Restarted the service',
    )
    expect(replyQuote('1. one\n2) two\n* [x] done\n  + nested')).toBe('one two done nested')
    expect(replyQuote('## Report\n\n> quoted\n\n```\nnpm ci\n```')).toBe('Report quoted npm ci')
  })

  it('keeps the whole text so CSS truncates it by width', () => {
    const long = 'word '.repeat(80).trim()
    expect(replyQuote(long)).toBe(long)
  })

  it('leaves a leading number or dash that is not a list marker', () => {
    expect(replyQuote('2024 was busy')).toBe('2024 was busy')
    expect(replyQuote('-5 degrees')).toBe('-5 degrees')
  })
})

describe('quoteMarkdown', () => {
  it('quotes every line and names the sender', () => {
    expect(quoteMarkdown({ id: 'local-1', text: 'one\n\ntwo', sender: 'Chief' })).toBe(
      '> Chief wrote:\n> one\n>\n> two\n\n',
    )
  })
})

describe('userBubbleName', () => {
  it('uses the stored name for someone else and You only for the owner', () => {
    const base = message('m', 'user')
    expect(
      userBubbleName({
        ...base,
        senderIsOwner: false,
        senderName: 'Classify PM',
        senderKind: 'bot',
      }),
    ).toBe('Classify PM')
    expect(
      userBubbleName({
        ...base,
        senderIsOwner: false,
        senderId: 'telegram:42',
        senderKind: 'human',
      }),
    ).toBe('telegram:42')
    expect(userBubbleName({ ...base, senderKind: 'bot' })).toBe('Bot')
    expect(userBubbleName({ ...base, senderIsOwner: true, senderName: 'Ada' })).toBe('You')
    expect(userBubbleName(base)).toBe('You')
  })
})

describe('isServerMessageId', () => {
  it('rejects optimistic and fallback ids', () => {
    expect(isServerMessageId('a1b2c3')).toBe(true)
    expect(isServerMessageId('local-4')).toBe(false)
    expect(isServerMessageId('assistant:1700000000000')).toBe(false)
    expect(isServerMessageId('a1:tool:0')).toBe(false)
  })
})

describe('messageTargets', () => {
  const messages = [
    message('u1', 'user'),
    message('a1', 'assistant'),
    message('u2', 'user'),
    message('t1', 'tool'),
    message('a2', 'assistant'),
    message('s1', 'system', 'Stopped'),
  ]

  it('picks the last user message and the reply after it', () => {
    expect(messageTargets(messages, false)).toEqual({ editable: 'u2', regenerable: 'a2' })
  })

  it('offers nothing while a run works', () => {
    expect(messageTargets(messages, true)).toEqual({ editable: null, regenerable: null })
  })

  it('offers no regenerate before the reply arrives, and nothing for unsent ids', () => {
    expect(messageTargets(messages.slice(0, 3), false)).toEqual({
      editable: 'u2',
      regenerable: null,
    })
    expect(messageTargets([message('local-1', 'user')], false)).toEqual({
      editable: null,
      regenerable: null,
    })
  })

  it('offers no edit on a team post that went to members', () => {
    const post = {
      ...message('p1', 'user'),
      team: { conversation: 'desk', post: 'p1', turn: null },
    }
    expect(messageTargets([...messages.slice(0, 2), post], false)).toEqual({
      editable: 'u1',
      regenerable: 'a1',
    })
  })

  it('finds the question of a reply and truncates from a message', () => {
    expect(promptFor(messages, 'a2')?.id).toBe('u2')
    expect(promptFor(messages, 'a1')?.id).toBe('u1')
    expect(truncateAt(messages, 'u2').map((m) => m.id)).toEqual(['u1', 'a1'])
    expect(truncateAt(messages, 'missing')).toBe(messages)
  })

  it('does not edit or resend a bot-authored user turn', () => {
    const bot: Message = {
      ...message('pm', 'user'),
      senderIsOwner: false,
      senderKind: 'bot',
      senderName: 'Classify PM',
    }
    const messages = [message('u1', 'user'), message('a1', 'assistant'), bot]
    expect(messageTargets(messages, false)).toEqual({ editable: 'u1', regenerable: 'a1' })
    expect(lastPrompt(messages)).toBeNull()
  })

  it('resends the newest prompt after a failed turn, but never a scheduler prompt', () => {
    expect(lastPrompt(messages)?.id).toBe('u2')
    const cron: Message = {
      ...message('c1', 'user'),
      display: false,
    }
    expect(lastPrompt([...messages, cron])).toBeNull()
  })
})

describe('systemLineText for a model fallback', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const fallback = (text: string): Message => ({
    ...message('fallback', 'system', text),
    modelFallback: true,
  })

  it('names the model and the local reset time instead of raw ids', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 2, 9, 0))
    const reset = new Date(2026, 11, 2, 13, 0).toISOString()
    const line = systemLineText(
      fallback(
        `Switched to claude-opus-5-5 because Claude usage limit reached, resets at ${reset}`,
      ),
    )
    expect(line).toContain('Claude Opus 5.5')
    expect(line).not.toContain('claude-opus-5-5')
    expect(line).not.toContain(reset)
    expect(line).toMatch(/resets at 1:00\s?PM/)
  })

  it('adds the date when the reset is on another day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 2, 9, 0))
    const reset = new Date(2026, 11, 3, 1, 0).toISOString()
    const line = systemLineText(
      fallback(
        `Switched to claude-sonnet-5-5 because Claude usage limit reached, resets at ${reset}`,
      ),
    )
    expect(line).toContain('Claude Sonnet 5.5')
    expect(line).toMatch(/resets at Dec 3/)
  })
})
