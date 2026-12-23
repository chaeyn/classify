import { describe, expect, it } from 'vitest'
import type { Message } from '../../shared/assistant'
import type { TeamMemberName } from '../../shared/teamRouting'
import { exchangeRecipientMention } from './teamExchangeMention'

const MEMBERS: TeamMemberName[] = [
  { id: 'chief', name: 'Chief of Staff', displayName: 'Chief of Staff' },
  { id: 'research', name: 'Research', displayName: 'Scout' },
  { id: 'writer', name: 'Writer', displayName: 'Copy Desk' },
]

const PAIR = ['research', 'writer'] as const

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    role: 'assistant',
    text: 'Please review the draft.',
    timestamp: 1_800_000,
    attachments: [],
    error: false,
    tool: null,
    exchange: { id: 'ex-1', bots: [...PAIR] },
    ...overrides,
  }
}

function resolve(
  message: Message,
  options: {
    speakerAgentId?: string | null
    teamThread?: boolean
    members?: readonly TeamMemberName[]
  } = {},
) {
  return exchangeRecipientMention({
    teamThread: options.teamThread ?? true,
    message,
    speakerAgentId: options.speakerAgentId,
    members: options.members ?? MEMBERS,
  })
}

describe('exchangeRecipientMention', () => {
  it('picks the other bot as recipient in both directions', () => {
    expect(resolve(makeMessage(), { speakerAgentId: 'research' })).toEqual({
      recipient: MEMBERS[2],
      token: '@Copy Desk',
    })
    expect(resolve(makeMessage(), { speakerAgentId: 'writer' })).toEqual({
      recipient: MEMBERS[1],
      token: '@Scout',
    })
  })

  it('falls back to the message senderId and then the provenance session key', () => {
    expect(resolve(makeMessage({ senderId: 'writer' }))).toEqual({
      recipient: MEMBERS[1],
      token: '@Scout',
    })
    expect(
      resolve(
        makeMessage({
          provenance: {
            kind: 'inter_session',
            sourceTool: 'bot.message',
            sourceSessionKey: 'agent:research:main',
          },
        }),
      ),
    ).toEqual({
      recipient: MEMBERS[2],
      token: '@Copy Desk',
    })
  })

  it('prefers the timeline speaker over message sender fields', () => {
    const message = makeMessage({
      senderId: 'writer',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:writer:main',
      },
    })
    expect(resolve(message, { speakerAgentId: 'research' })).toEqual({
      recipient: MEMBERS[2],
      token: '@Copy Desk',
    })
  })

  it('leaves the message alone outside team threads', () => {
    expect(resolve(makeMessage(), { speakerAgentId: 'research', teamThread: false })).toBeNull()
  })

  it('requires exactly two distinct exchange bot ids', () => {
    const cases: Array<Message['exchange']> = [
      undefined,
      { id: 'ex-1', bots: ['research'] },
      { id: 'ex-1', bots: ['research', 'writer', 'chief'] },
      { id: 'ex-1', bots: ['research', 'research'] },
      { id: 'ex-1', bots: ['research', ''] },
      { id: 'ex-1', bots: [] },
    ]
    for (const exchange of cases) {
      expect(resolve(makeMessage({ exchange }), { speakerAgentId: 'research' })).toBeNull()
    }
  })

  it('requires a known sender in the exchange pair', () => {
    expect(resolve(makeMessage(), { speakerAgentId: null })).toBeNull()
    expect(resolve(makeMessage(), { speakerAgentId: 'chief' })).toBeNull()
  })

  it('requires the recipient to be a known team member', () => {
    expect(
      resolve(makeMessage(), {
        speakerAgentId: 'research',
        members: MEMBERS.filter((member) => member.id !== 'writer'),
      }),
    ).toBeNull()
  })

  it('leaves person posts, bot answers, and forUser handoffs alone', () => {
    expect(
      resolve(makeMessage({ role: 'user', senderIsOwner: true }), { speakerAgentId: 'research' }),
    ).toBeNull()
    expect(
      resolve(makeMessage({ role: 'user', senderKind: 'human' }), { speakerAgentId: 'research' }),
    ).toBeNull()
    expect(resolve(makeMessage({ exchange: undefined }), { speakerAgentId: 'research' })).toBeNull()
    expect(
      resolve(
        makeMessage({
          role: 'user',
          senderIsOwner: false,
          senderKind: 'bot',
          handoffInbound: true,
          senderId: 'research',
        }),
        { speakerAgentId: 'research' },
      ),
    ).toBeNull()
  })

  it('does not add a mention when the text already mentions the recipient', () => {
    expect(
      resolve(makeMessage({ text: '@Copy Desk please review the draft.' }), {
        speakerAgentId: 'research',
      }),
    ).toBeNull()
    expect(
      resolve(makeMessage({ text: 'Please ask @writer to review.' }), {
        speakerAgentId: 'research',
      }),
    ).toBeNull()
    expect(
      resolve(makeMessage({ text: 'Please ask @Chief of Staff to review.' }), {
        speakerAgentId: 'research',
      }),
    ).toEqual({ recipient: MEMBERS[2], token: '@Copy Desk' })
  })

  it('does not add a mention when the text leads with the recipient name', () => {
    const texts = [
      'Copy Desk, can you check this?',
      'Copy Desk: can you check this?',
      'Copy Desk can you check this?',
      'Copy Desk님 확인해 주세요.',
      'Writer, please.',
      'writer: ok',
      'Copy Desk',
    ]
    for (const text of texts) {
      expect(resolve(makeMessage({ text }), { speakerAgentId: 'research' })).toBeNull()
    }
    expect(
      resolve(makeMessage({ text: 'Please ask Copy Desk to check this.' }), {
        speakerAgentId: 'research',
      }),
    ).toEqual({ recipient: MEMBERS[2], token: '@Copy Desk' })
    expect(
      resolve(makeMessage({ text: 'Copy Deskline is not the name.' }), {
        speakerAgentId: 'research',
      }),
    ).toEqual({ recipient: MEMBERS[2], token: '@Copy Desk' })
  })

  it('builds a token that tokenizes back to the recipient', () => {
    const first = '11111111-1111-4111-8111-111111111111'
    const second = '22222222-2222-4222-8222-222222222222'
    const members: TeamMemberName[] = [
      { id: first, name: 'Same', displayName: 'Same' },
      { id: second, name: 'Same', displayName: 'Same' },
    ]
    expect(
      resolve(makeMessage({ exchange: { id: 'ex-1', bots: ['research', 'writer'] } }), {
        speakerAgentId: 'research',
        members,
      }),
    ).toBeNull()
    const message = makeMessage({ exchange: { id: 'ex-1', bots: [first, second] } })
    expect(resolve(message, { speakerAgentId: first, members })).toEqual({
      recipient: members[1],
      token: `@${second}`,
    })
  })

  it('does not mutate the message text', () => {
    const text = 'Please review the draft.'
    const message = makeMessage({ text })
    resolve(message, { speakerAgentId: 'research' })
    expect(message.text).toBe(text)
  })
})
