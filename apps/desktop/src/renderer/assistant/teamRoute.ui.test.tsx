// @vitest-environment jsdom
import type { TeamPlan, TeamRoute } from '@chaeyn/classify-protocol'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../shared/assistant'
import type { TeamMemberName } from '../../shared/teamRouting'
import { noteTypesafe } from '../typesafe/client'
import { AssistantContext, type AssistantEnvironment } from './context'
import { Bubble } from './MessageBubble'
import { bindSettingsNav } from './settingsNav'
import type { AssistantStore } from './store'
import { EMPTY_ARTIFACT_VERSIONS, ThreadContext, type ThreadServices } from './thread-context'
import { listToasts, resetToasts } from './toasts'
import { UiProvider } from './ui'

const MEMBERS: TeamMemberName[] = [
  { id: 'lead', name: 'Lead', displayName: 'Lead' },
  { id: 'ada', name: 'Ada', displayName: 'Ada' },
  { id: 'scout', name: 'Scout', displayName: 'Scout' },
]

const ROUTE: TeamRoute = {
  backend: 'jev',
  roles: [
    { bot: 'ada', role: 'answer' },
    { bot: 'scout', role: 'work' },
    { bot: 'lead', role: 'read' },
  ],
  done: ['ada', 'lead'],
}

const RUNNING_ROUTE: TeamRoute = {
  ...ROUTE,
  done: [],
}

function teamPost(teamRoute?: TeamRoute): Message {
  return {
    id: 'post-1',
    role: 'user',
    text: 'Which format should lead the launch?',
    timestamp: Date.parse('2026-12-06T10:00:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
    ...(teamRoute ? { teamRoute } : {}),
  }
}

beforeEach(() => {
  resetToasts()
})

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

function renderMessage(message: Message, reroute = vi.fn(), dispatch = vi.fn()) {
  const state = {
    index: {
      agents: [
        { id: 'lead', name: 'Lead' },
        { id: 'ada', name: 'Ada' },
        { id: 'scout', name: 'Scout' },
      ],
    },
  }
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
    rerouteTeamPost: reroute,
    dispatch,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: false,
    mentionMembers: MEMBERS,
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const view = render(
    <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
      <UiProvider container={null}>
        <ThreadContext.Provider value={services}>
          <Bubble
            message={message}
            delivery={{ state: 'delivered' }}
            active
            onActivate={() => undefined}
          />
        </ThreadContext.Provider>
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { ...view, reroute, dispatch }
}

function renderPost(teamRoute?: TeamRoute, reroute = vi.fn()) {
  const state = { index: { agents: [] } }
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
    rerouteTeamPost: reroute,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: false,
    mentionMembers: MEMBERS,
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const view = render(
    <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
      <UiProvider container={null}>
        <ThreadContext.Provider value={services}>
          <Bubble
            message={teamPost(teamRoute)}
            delivery={{ state: 'delivered' }}
            active
            onActivate={() => undefined}
          />
        </ThreadContext.Provider>
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { ...view, reroute }
}

async function openMoreMenu() {
  const article = document.querySelector('article')
  if (!article) throw new Error('missing message')
  fireEvent.contextMenu(article, { clientX: 40, clientY: 40 })
  return screen.findByRole('menu')
}

async function openRerouteSubmenu() {
  const menu = await openMoreMenu()
  const trigger = within(menu).getByRole('menuitem', { name: 'Let another bot answer' })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowRight' })
  await waitFor(() => {
    expect(screen.getAllByRole('menu').length).toBeGreaterThanOrEqual(2)
  })
  const submenu = screen.getAllByRole('menu').at(-1)
  if (!submenu) throw new Error('missing reroute submenu')
  return submenu
}

describe('team post routing UI', () => {
  it('renders no routing row under a team post while running or after', () => {
    const running = renderPost(RUNNING_ROUTE)
    expect(running.container.querySelector('.team-route')).toBeNull()
    expect(screen.queryByText(/answers/i)).toBeNull()
    expect(screen.queryByRole('img', { name: /Read by/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Let another bot answer' })).toBeNull()
    cleanup()

    const finished = renderPost(ROUTE)
    expect(finished.container.querySelector('.team-route')).toBeNull()
    expect(screen.queryByText(/answers/i)).toBeNull()
    expect(screen.queryByRole('img', { name: /Read by/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Let another bot answer' })).toBeNull()
  })

  it('lets another member answer from the message context menu', async () => {
    const rerouted: TeamRoute = {
      ...ROUTE,
      roles: [
        { bot: 'lead', role: 'answer' },
        { bot: 'ada', role: 'read' },
        { bot: 'scout', role: 'work' },
      ],
      corrections: [{ bot: 'lead', at: '2026-12-06T10:01:00.000Z' }],
    }
    const { reroute } = renderPost(ROUTE, vi.fn().mockResolvedValue({ ok: true, route: rerouted }))

    const submenu = await openRerouteSubmenu()
    expect(within(submenu).queryByRole('menuitem', { name: 'Let Ada answer instead' })).toBeNull()
    expect(within(submenu).getByRole('menuitem', { name: 'Let Scout answer instead' })).toBeTruthy()
    fireEvent.click(within(submenu).getByRole('menuitem', { name: 'Let Lead answer instead' }))

    await waitFor(() => {
      expect(reroute).toHaveBeenCalledWith('post-1', 'lead')
    })

    const updated = await openRerouteSubmenu()
    expect(within(updated).queryByRole('menuitem', { name: 'Let Lead answer instead' })).toBeNull()
    expect(within(updated).getByRole('menuitem', { name: 'Let Ada answer instead' })).toBeTruthy()
  })

  it('offers Jev setup on a post the leader routed while no TypeSafe key is set', async () => {
    noteTypesafe({ status: 'none' })
    const opened = vi.fn()
    const unbind = bindSettingsNav(opened)
    renderPost({ ...ROUTE, backend: 'leader' })
    const submenu = await openRerouteSubmenu()
    fireEvent.click(within(submenu).getByRole('menuitem', { name: 'Jev routing is off · Set up' }))
    expect(opened).toHaveBeenCalledWith('keys')
    unbind()
  })

  it('offers no Jev setup on a post Jev routed or once a key is set', async () => {
    noteTypesafe({ status: 'none' })
    renderPost(ROUTE)
    let submenu = await openRerouteSubmenu()
    expect(within(submenu).queryByRole('menuitem', { name: /Jev routing is off/ })).toBeNull()
    cleanup()
    noteTypesafe({ status: 'set', last4: '7f3a' })
    renderPost({ ...ROUTE, backend: 'rules' })
    submenu = await openRerouteSubmenu()
    expect(within(submenu).queryByRole('menuitem', { name: /Jev routing is off/ })).toBeNull()
  })

  it('toasts when rerouting fails', async () => {
    renderPost(ROUTE, vi.fn().mockResolvedValue({ ok: false, error: 'Server offline' }))

    const submenu = await openRerouteSubmenu()
    fireEvent.click(within(submenu).getByRole('menuitem', { name: 'Let Lead answer instead' }))

    await waitFor(() => {
      expect(listToasts().map((toast) => toast.message)).toEqual([
        "Couldn't change who answers: Server offline",
      ])
    })
  })

  it('hides Let another bot answer when the server lacks team.reroute', async () => {
    const get = vi.fn().mockResolvedValue({
      configured: true,
      url: 'http://127.0.0.1:4242',
      deviceName: 'test-box',
      status: { kind: 'connected', version: '0.2.0', features: [] },
    })
    ;(window as { classify?: unknown }).classify = {
      connection: {
        classifyServer: {
          get,
          onChange: vi.fn(() => () => undefined),
        },
      },
    }
    renderPost(ROUTE)

    const menu = await openMoreMenu()
    await waitFor(() => {
      expect(get).toHaveBeenCalled()
    })
    expect(within(menu).queryByRole('menuitem', { name: 'Let another bot answer' })).toBeNull()
  })

  it('omits Let another bot answer on a message without teamRoute', async () => {
    renderPost(undefined)
    const menu = await openMoreMenu()
    expect(within(menu).queryByRole('menuitem', { name: 'Let another bot answer' })).toBeNull()
  })
})

describe('team plan card', () => {
  const plan: TeamPlan = {
    answerer: 'lead',
    state: 'running',
    source: 'jev',
    steps: [
      { id: 's0', bot: 'ada', task: 'write the issue', after: [], state: 'done' },
      { id: 's1', bot: 'scout', task: 'implement it', after: ['s0'], state: 'running' },
      { id: 's2', bot: 'lead', task: 'report', after: ['s1'], state: 'blocked' },
    ],
  }

  function planPost(): Message {
    return {
      ...teamPost(ROUTE),
      team: { conversation: 'team-1', post: 'post-1', turn: null },
      teamPlan: plan,
    }
  }

  it('shows each step and its state', () => {
    renderMessage(planPost())
    expect(screen.getByRole('region', { name: 'Plan' })).toBeTruthy()
    expect(screen.getByText('Ada')).toBeTruthy()
    expect(screen.getByText('Scout')).toBeTruthy()
    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.getByText('Running')).toBeTruthy()
    expect(screen.getByText('Blocked')).toBeTruthy()
  })

  it('opens the bot work for a step', () => {
    const { dispatch } = renderMessage(planPost())
    fireEvent.click(screen.getByRole('button', { name: "Open Scout's work · Running" }))
    expect(dispatch).toHaveBeenCalledWith({
      type: 'select-session',
      sessionKey: 'agent:scout:seat-team-1',
    })
  })
})
