import { describe, expect, it } from 'vitest'
import type { Bot, Message as ServerMessage } from '@chaeyn/classify-protocol'
import { fromBot, toMessage } from './assistant'

const at = '2026-01-02T03:04:05.000Z'
const exchange = { id: 'ex-1', bots: ['research', 'writing'] as const }

describe('bot exchange mapping', () => {
  it('keeps exchange on the bot message and on the reply', () => {
    const event: ServerMessage = {
      kind: 'event',
      id: 'm-event',
      conversation: 'conv-main',
      seq: 1,
      turn: 'turn-1',
      createdAt: at,
      replaced: false,
      type: 'bot-message',
      text: 'Message from Research\nCan you check the draft length?',
      exchange,
    }
    const mapped = toMessage(event)
    if (mapped === null) throw new Error('event did not map')
    expect(mapped.exchange).toEqual({ id: 'ex-1', bots: ['research', 'writing'] })
    const bots = [{ id: 'research', name: 'Research' } as Bot]
    const drawn = fromBot(mapped, event, bots)
    expect(drawn.role).toBe('user')
    expect(drawn.text).toBe('Can you check the draft length?')
    expect(drawn.exchange).toEqual({ id: 'ex-1', bots: ['research', 'writing'] })
    expect(drawn.provenance?.sourceSessionKey).toBe('agent:research:main')
    expect(drawn.senderId).toBe('research')

    const reply: ServerMessage = {
      kind: 'assistant',
      id: 'm-reply',
      conversation: 'conv-main',
      seq: 2,
      turn: 'turn-1',
      createdAt: at,
      replaced: false,
      text: 'The draft is four pages.',
      post: 'reply',
      attachments: [],
      model: null,
      exchange,
    }
    expect(toMessage(reply)?.exchange).toEqual({ id: 'ex-1', bots: ['research', 'writing'] })
    const person: ServerMessage = {
      kind: 'assistant',
      id: 'm-person',
      conversation: 'conv-main',
      seq: 3,
      turn: 'turn-1',
      createdAt: at,
      replaced: false,
      text: 'For you.',
      post: 'reply',
      attachments: [],
      model: null,
    }
    expect(toMessage(person)?.exchange).toBeUndefined()
  })

  it('attributes a user handoff to the sending bot and the user', () => {
    const event: ServerMessage = {
      kind: 'event',
      id: 'm-handoff',
      conversation: 'conv-scout',
      seq: 4,
      turn: 'turn-2',
      createdAt: at,
      replaced: false,
      type: 'bot-message',
      text: 'Message from Lead\nFor the user\ncheck the dock',
      forUser: true,
      exchange,
    }
    const mapped = toMessage(event)
    if (mapped === null) throw new Error('event did not map')
    const bots = [{ id: 'lead', name: 'Lead' } as Bot]
    const drawn = fromBot(mapped, event, bots)
    expect(drawn.role).toBe('user')
    expect(drawn.text).toBe('For the user\ncheck the dock')
    expect(drawn.senderName).toBe('Lead and you')
    expect(drawn.handoffInbound).toBe(true)
    expect(drawn.exchange).toBeUndefined()
    expect(drawn.provenance?.sourceSessionKey).toBe('agent:lead:main')
  })

  it('uses the sender bot name when the header is a UUID', () => {
    const uuid = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const event: ServerMessage = {
      kind: 'event',
      id: 'm-uuid',
      conversation: 'conv-main',
      seq: 5,
      turn: 'turn-3',
      createdAt: at,
      replaced: false,
      type: 'bot-message',
      text: `Message from ${uuid}\nSee the note.`,
      exchange,
    }
    const mapped = toMessage(event)
    if (mapped === null) throw new Error('event did not map')
    const bots = [{ id: uuid, name: 'Field Notes' } as Bot]
    const drawn = fromBot(mapped, event, bots)
    expect(drawn.text).toBe('See the note.')
    expect(drawn.senderName).toBe('Field Notes')
    expect(drawn.provenance?.sourceSessionKey).toBe(`agent:${uuid}:main`)
    expect(drawn.senderName).not.toContain(uuid)
  })
})
