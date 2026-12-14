// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent, AssistantIndex, Message, Session } from '../../shared/assistant'
import type { ConversationItem } from './conversationFeed'
import { AssistantContext, type AssistantEnvironment } from './context'
import { ExchangeRow } from './ExchangeRow'
import { resetBotTeamsCache } from './teams'
import { SystemEvent } from './SystemEvent'
import {
  applyPush,
  initialState,
  selectTimeline,
  type AssistantState,
  type StoreEvent,
} from './store'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
})

function agent(id: string, name: string, isDefault = false): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault,
    status: 'idle',
    unread: 0,
    activity: null,
  }
}

function session(key: string, agentId: string): Session {
  return {
    key,
    agentId,
    title: key,
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  }
}

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('writing', 'Writing', true), agent('research', 'Research')],
  sessions: [session('agent:writing:main', 'writing')],
  routines: [],
}

const bots = { id: 'ex-1', bots: ['research', 'writing'] }

function message(
  id: string,
  role: Message['role'],
  text: string,
  timestamp: number,
  extra: Partial<Message> = {},
): Message {
  return { id, role, text, timestamp, attachments: [], error: false, tool: null, ...extra }
}

function fromResearch(id: string, text: string, timestamp: number): Message {
  return message(id, 'user', text, timestamp, {
    exchange: bots,
    provenance: {
      kind: 'inter_session',
      sourceTool: 'bot.message',
      sourceSessionKey: 'agent:research:main',
    },
  })
}

function timeline(rows: Message[]): ConversationItem[] {
  const events: StoreEvent[] = [
    { type: 'index', index },
    { type: 'select-agent', agentId: 'writing' },
    {
      type: 'transcript',
      sessionKey: 'agent:writing:main',
      transcript: { status: 'ready', messages: rows },
    },
  ]
  return selectTimeline(events.reduce(applyPush, initialState), 5_000)
}

function renderRows(items: readonly ConversationItem[]) {
  const state = { index } as unknown as AssistantState
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
  }
  const environment = { store } as unknown as AssistantEnvironment
  return render(
    <AssistantContext.Provider value={environment}>
      {items.map((item) => {
        if (item.kind === 'system-event') return <SystemEvent key={item.key} event={item.event} />
        if (item.kind === 'exchange') return <ExchangeRow key={item.key} item={item} />
        return null
      })}
    </AssistantContext.Provider>,
  )
}

describe('exchange presentation', () => {
  it('shows one bot message as a delivered message with its text visible', () => {
    renderRows(timeline([fromResearch('solo', 'The figures need a caption.', 2_000)]))

    expect(document.querySelector('.exchange-row')).toBeNull()
    expect(screen.getByText('Message from Research')).toBeTruthy()
    expect(screen.getByText('The figures need a caption.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps a two-line exchange as separate messages', () => {
    renderRows(
      timeline([
        fromResearch('e1', 'The figures need a caption.', 2_000),
        message('a1', 'assistant', 'I put one under the chart.', 3_000, { exchange: bots }),
      ]),
    )

    expect(document.querySelector('.exchange-row')).toBeNull()
    expect(screen.getByText('Message from Research')).toBeTruthy()
    expect(screen.getByText('The figures need a caption.')).toBeTruthy()
  })

  it('folds an old three-line exchange into one closed row', () => {
    renderRows(
      timeline([
        fromResearch('e1', 'The figures need a caption.', 2_000),
        message('a1', 'assistant', 'I put one under the chart.', 3_000, { exchange: bots }),
        fromResearch('e2', 'Thanks, one more check.', 3_500),
        message('p1', 'user', 'How is it going?', 4_000),
      ]),
    )

    expect(screen.queryByText('Message from Research')).toBeNull()
    expect(document.querySelectorAll('.exchange-row')).toHaveLength(1)
    const toggle = screen.getByRole('button', { name: 'Research ↔ Writing' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('The figures need a caption.')).toBeNull()

    fireEvent.click(toggle)

    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('The figures need a caption.')).toBeTruthy()
    expect(screen.getByText('I put one under the chart.')).toBeTruthy()
    expect(screen.getByText('Thanks, one more check.')).toBeTruthy()
  })
})
