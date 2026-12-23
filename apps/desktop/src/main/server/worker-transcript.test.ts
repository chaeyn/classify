import { describe, expect, it } from 'vitest'
import type { Bot, Conversation, EventFrame, Turn } from '@chaeyn/classify-protocol'
import type { AssistantPush } from '../../shared/assistant'
import {
  conversationSessionKey,
  createServerAssistant,
  type ServerAssistantDeps,
} from './assistant'
import { conversationSessionKey as rosterSessionKey } from './roster'

const CONVERSATION = 'conv-worker'
const TURN = 'turn-1'
const MESSAGE = 'msg-1'

const bot: Bot = {
  id: 'bot-1',
  name: 'Ada',
  appearance: {},
  orchestrator: false,
  chain: [],
  effort: null,
  permission: null,
  allowlist: [],
  device: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}

const conversation: Conversation = {
  id: CONVERSATION,
  bot: bot.id,
  kind: 'worker',
  title: 'Stream',
  model: null,
  effort: null,
  permission: null,
  lastSeq: 0,
  readSeq: 0,
  unread: 0,
}

function turn(state: Turn['state'], partial: Turn['partial']): EventFrame {
  return {
    event: 'turn',
    seq: 1,
    data: {
      id: TURN,
      conversation: CONVERSATION,
      trigger: 'worker-stream',
      state,
      status: null,
      attempts: [],
      partial,
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: state === 'done' ? '2026-01-01T00:00:02.000Z' : null,
    },
  }
}

describe('a Worker transcript on the desktop', () => {
  it('keeps worker chats out of the sidebar and grows the assistant draft', () => {
    expect(conversationSessionKey(conversation)).toBe(`worker:${CONVERSATION}`)
    expect(rosterSessionKey(conversation)).toBeNull()

    const pushes: AssistantPush[] = []
    const chat = createServerAssistant({
      call: (() => Promise.reject(new Error('unused'))) as ServerAssistantDeps['call'],
      roster: () => ({ bots: [bot], conversations: [conversation] }),
      emit: (push) => pushes.push(push),
    })
    chat.apply(turn('running', null))
    chat.apply({
      event: 'message.delta',
      seq: 1,
      data: { conversation: CONVERSATION, turn: TURN, message: MESSAGE, text: 'Hel' },
    })
    chat.apply({
      event: 'message.delta',
      seq: 1,
      data: { conversation: CONVERSATION, turn: TURN, message: MESSAGE, text: 'lo' },
    })
    chat.apply({
      event: 'message',
      seq: 2,
      data: {
        kind: 'assistant',
        id: MESSAGE,
        conversation: CONVERSATION,
        seq: 1,
        turn: TURN,
        createdAt: '2026-01-01T00:00:02.000Z',
        replaced: false,
        text: 'Hello',
        post: 'reply',
        attachments: [],
        model: null,
      },
    })
    chat.apply(turn('done', null))

    const runs = pushes.flatMap((push) => (push.type === 'run' ? [push.run] : []))
    expect(runs.map((run) => run.draft)).toEqual(['', 'Hel', '', ''])
    expect(runs.at(-1)?.state).toBe('done')
    const messages = pushes.flatMap((push) => (push.type === 'message' ? [push.message] : []))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ role: 'assistant', text: 'Hello' })
    expect(
      pushes.find((push) => push.type === 'message' && push.message.text === 'Hello'),
    ).toMatchObject({
      sessionKey: `worker:${CONVERSATION}`,
    })
    expect(chat.runs()).toEqual([])
  })
})
