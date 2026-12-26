// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent, Message } from '../../shared/assistant'
import { withDirectTeamPreamble } from '../../shared/teamRouting'
import { AssistantContext, type AssistantEnvironment } from './context'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { SystemEvent } from './SystemEvent'
import { readSystemEvent, type SystemEvent as SystemEventModel } from './sysEvents'
import { formatTime } from './timeline'
import { formatFullDate } from './thread-context'
import type { AssistantState, AssistantStore } from './store'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
})

function environmentOf(agents: Agent[] = []): AssistantEnvironment {
  const state = {
    index: {
      agents,
      sessions: [],
      server: { kind: 'connected' },
      routines: [],
    },
  } as unknown as AssistantState
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  return { store } as AssistantEnvironment
}

function renderEvent(event: SystemEventModel, agents: Agent[] = []) {
  return render(
    <AssistantContext.Provider value={environmentOf(agents)}>
      <SystemEvent event={event} />
    </AssistantContext.Provider>,
  )
}

describe('SystemEvent', () => {
  it('shows a waiting bot message with its place in line until its turn starts', () => {
    const bot: Message = {
      id: 'bm-1',
      role: 'user',
      text: 'Check the deploy.',
      timestamp: 1,
      attachments: [],
      error: false,
      tool: null,
      senderName: 'Lead',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:lead:main',
      },
    }
    const waiting = readSystemEvent({ ...bot, queuePosition: 2 })
    if (!waiting) throw new Error('expected a system event')
    const { rerender } = renderEvent(waiting)
    expect(screen.getByText('Waiting · #2 in line')).toBeTruthy()
    expect(screen.getByText('Check the deploy.')).toBeTruthy()
    const started = readSystemEvent(bot)
    if (!started) throw new Error('expected a system event')
    rerender(
      <AssistantContext.Provider value={environmentOf()}>
        <SystemEvent event={started} />
      </AssistantContext.Provider>,
    )
    expect(screen.getByText('Check the deploy.')).toBeTruthy()
    expect(screen.queryByText(/Waiting/)).toBeNull()
  })

  it('shows a bot message text right away and clamps a long one behind Show more', () => {
    const short = renderEvent({
      kind: 'inter-session',
      label: 'Message from Lead',
      rawText: 'Check the deploy.',
    })
    expect(screen.getByText('Check the deploy.')).toBeTruthy()
    expect(document.querySelector('.system-event-body')?.hasAttribute('data-clamped')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    short.unmount()

    renderEvent({
      kind: 'inter-session',
      label: 'Message from Lead',
      rawText: 'Please review the deploy plan. '.repeat(20),
    })
    const body = () => document.querySelector('.system-event-body')
    expect(body()?.hasAttribute('data-clamped')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(body()?.hasAttribute('data-clamped')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(body()?.hasAttribute('data-clamped')).toBe(true)
  })

  it('shows a compact label and expands to the raw text', () => {
    renderEvent({
      kind: 'background-task',
      label: 'Background task finished',
      rawText: 'An async command you ran earlier has completed. Output: ok',
    })
    expect(screen.getByText('Background task finished')).toBeTruthy()
    expect(screen.queryByText(/Output: ok/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Background task finished/ }))
    expect(screen.getByText(/Output: ok/)).toBeTruthy()
  })

  it('renders no expandable detail when there is nothing to show', () => {
    const { container } = renderEvent({
      kind: 'inter-session',
      label: 'Message from research',
      rawText: '',
      sourceAgentId: 'research',
    })
    expect(screen.getByText('Message from research')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(container.querySelector('.system-event-raw')).toBeNull()
  })

  it('shows speaks-up action buttons', () => {
    renderEvent({
      kind: 'memory-speak-up',
      label: 'Memory loading is near the budget',
      rawText: 'Per-turn loading is at 85% of budget.',
      speakUpCase: 'budget',
      actions: [
        { id: 'open-memory', label: 'Open Memory' },
        { id: 'dismiss', label: 'Dismiss' },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: /Memory loading is near the budget/ }))
    expect(screen.getByRole('button', { name: 'Open Memory' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Memory loading is near the budget')).toBeNull()
  })

  it('shows the sending bot name for inter-session events, never You', () => {
    renderEvent(
      {
        kind: 'inter-session',
        label: 'Message from research',
        rawText: 'Queue depth is fine.',
        sourceAgentId: 'research',
        sourceSessionKey: 'agent:research:main',
      },
      [
        {
          id: 'research',
          name: 'Research',
          isDefault: false,
          emoji: null,
          title: null,
          status: 'idle',
          unread: 0,
          activity: null,
        },
      ],
    )
    expect(screen.getByText('Message from Research')).toBeTruthy()
    expect(screen.queryByText('You')).toBeNull()
  })

  it('shows the roster name for a UUID bot and never the id', () => {
    const uuid = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const { container } = renderEvent(
      {
        kind: 'inter-session',
        label: `Message from ${uuid}`,
        rawText: 'See the note.',
        sourceAgentId: uuid,
        sourceSessionKey: `agent:${uuid}:main`,
      },
      [
        {
          id: uuid,
          name: 'Field Notes',
          isDefault: false,
          emoji: null,
          title: null,
          status: 'idle',
          unread: 0,
          activity: null,
        },
      ],
    )
    expect(screen.getByText('Message from Field Notes')).toBeTruthy()
    expect(container.textContent).not.toContain(uuid)
  })

  it('says another bot when a UUID sender has no name', () => {
    const uuid = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const { container } = renderEvent({
      kind: 'inter-session',
      label: `Message from agent:${uuid}:main`,
      rawText: 'See the note.',
      sourceAgentId: uuid,
      sourceSessionKey: `agent:${uuid}:main`,
    })
    expect(screen.getByText('Message from another bot')).toBeTruthy()
    expect(container.textContent).not.toContain(uuid)
  })

  it('keeps an explicit sender such as Lead and you', () => {
    renderEvent(
      {
        kind: 'inter-session',
        label: 'Message from Lead and you',
        senderName: 'Lead and you',
        rawText: 'Check the dock.',
        sourceAgentId: 'lead',
        sourceSessionKey: 'agent:lead:main',
      },
      [
        {
          id: 'lead',
          name: 'Lead',
          isDefault: false,
          emoji: null,
          title: null,
          status: 'idle',
          unread: 0,
          activity: null,
        },
      ],
    )
    expect(screen.getByText('Message from Lead and you')).toBeTruthy()
  })

  it('shows a team bot message with its content and time directly', () => {
    const at = Date.UTC(2026, 11, 1, 14, 5, 0)
    const { container } = render(
      <AssistantContext.Provider value={environmentOf()}>
        <SystemEvent
          event={{
            kind: 'group-message',
            label: 'from team Desk',
            rawText: 'Deploy is green.',
            teamName: 'Desk',
          }}
          at={at}
          teamBotMessage
        />
      </AssistantContext.Provider>,
    )
    expect(screen.getByText('from team Desk')).toBeTruthy()
    expect(screen.getByText('Deploy is green.')).toBeTruthy()
    expect(container.querySelector('.system-event-time')?.textContent).toBe(formatTime(at))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('reveals the team message time on hover or focus, keeping it for assistive tech', () => {
    const at = Date.UTC(2026, 11, 1, 14, 5, 0)
    const { container } = render(
      <AssistantContext.Provider value={environmentOf()}>
        <SystemEvent
          event={{
            kind: 'group-message',
            label: 'from team Desk',
            rawText: '',
            teamName: 'Desk',
          }}
          at={at}
          teamBotMessage
        />
      </AssistantContext.Provider>,
    )
    const time = container.querySelector('.system-event-time')
    expect(time?.getAttribute('dateTime')).toBe(new Date(at).toISOString())
    expect(time?.getAttribute('title')).toBe(formatFullDate(at))
    const panel = readFileSync(resolve(__dirname, 'panel.css'), 'utf8')
    expect(panel).toMatch(/\.system-event-time\s*\{[^}]*opacity:\s*0/)
    expect(panel).toMatch(
      /\.system-event-time\s*\{[^}]*transition:\s*opacity\s+var\(--duration-fast\)\s+var\(--easing\)/,
    )
    expect(panel).toMatch(
      /\.system-event:hover \.system-event-time,\s*\.system-event:focus-within \.system-event-time\s*\{[^}]*opacity:\s*1/,
    )
  })

  it('renders a 1:1 direct team opener as a small "from team <name>" label instead of raw preamble', () => {
    seedBotTeams([
      {
        id: 'design-review',
        name: 'Design review',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
        sessionKey: 'agent:chief:group-design-review',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    const opener: Message = {
      id: 'direct-1',
      role: 'user',
      text: withDirectTeamPreamble(
        { id: 'design-review', name: 'Design review' },
        [
          { id: 'chief', name: 'Chief', displayName: 'Chief' },
          { id: 'research', name: 'Research', displayName: 'Research' },
        ],
        'p1',
        '@Research check contrast.',
      ),
      timestamp: 100,
      attachments: [],
      error: false,
      tool: null,
    }
    const event = readSystemEvent(opener)
    if (!event) throw new Error('expected group-message system event')
    renderEvent(event)
    expect(screen.getByText('from team Design review')).toBeTruthy()
    expect(screen.queryByText(/\[Classify group direct:/)).toBeNull()

    cleanup()
    const structured = readSystemEvent({
      ...opener,
      id: 'direct-2',
      text: '@Research check contrast.',
      fromGroup: 'design-review',
      groupName: 'Launch Ops',
    })
    if (!structured) throw new Error('expected structured group-message event')
    renderEvent(structured)
    expect(screen.getByText('from team Launch Ops')).toBeTruthy()
  })
})
