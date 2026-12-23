import type { Bot, Conversation } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import { conversationSessionKey as assistantKey } from './assistant'
import {
  conversationSessionKey,
  serverSessions,
  serverTeams,
  withSeatConversations,
} from './roster'

function bot(id: string): Bot {
  return {
    id,
    name: id,
    appearance: {},
    orchestrator: false,
    chain: [],
    effort: null,
    permission: null,
    allowlist: [],
    device: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function conversation(id: string, botId: string, kind: Conversation['kind']): Conversation {
  return {
    id,
    bot: botId,
    kind,
    title: kind === 'team' ? 'Desk' : null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 0,
    readSeq: 0,
    unread: 0,
  }
}

const team: Conversation = {
  ...conversation('desk', 'lead', 'team'),
  members: [
    { bot: 'lead', role: 'leader' },
    { bot: 'ada', role: 'member' },
  ],
  seats: [
    {
      bot: 'ada',
      conversation: 'seat-ada',
      model: { account: 'work', model: 'model-a' },
      effort: 'high',
    },
  ],
}

describe('team seats in the roster', () => {
  const conversations = withSeatConversations([
    conversation('lead-main', 'lead', 'main'),
    conversation('ada-main', 'ada', 'main'),
    team,
  ])
  const roster = { bots: [bot('lead'), bot('ada')], conversations }

  it('adds each seat as a conversation with its own key, apart from the member main', () => {
    const seat = conversations.find((item) => item.id === 'seat-ada')
    expect(seat).toMatchObject({
      kind: 'seat',
      bot: 'ada',
      team: 'desk',
      model: { account: 'work', model: 'model-a' },
      effort: 'high',
    })
    if (!seat) throw new Error('no seat')
    expect(conversationSessionKey(seat)).toBe('agent:ada:seat-desk')
    expect(assistantKey(seat)).toBe('agent:ada:seat-desk')
    expect(conversationSessionKey(conversation('ada-main', 'ada', 'main'))).toBe('agent:ada:main')
  })

  it('keeps seats out of the session list and gives the team its seat keys', () => {
    expect(serverSessions(roster).map((session) => session.key)).toEqual([
      'agent:lead:main',
      'agent:ada:main',
      'agent:lead:group-desk',
    ])
    expect(serverTeams(roster)[0]?.seatKeys).toEqual({ ada: 'agent:ada:seat-desk' })
  })

  it('leaves seat keys unset for a server from before seats', () => {
    const { seats: _seats, ...old } = team
    const oldRoster = { bots: roster.bots, conversations: withSeatConversations([old]) }
    expect(oldRoster.conversations).toHaveLength(1)
    expect(serverTeams(oldRoster)[0]?.seatKeys).toBeUndefined()
  })
})
