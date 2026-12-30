// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import { artifactUrl } from '../../shared/artifacts'
import { fileArtifactRef } from '../../shared/artifact-ref'
import {
  createDefaultWorkspaceLayout,
  type WorkspaceLayoutApi,
  type WorkspaceLayoutDocument,
} from '../../shared/workspace-layout'
import { createPane, createTabGroup, listPanes, splitPane } from '../workspace/splitTree'
import {
  getWorkspaceState,
  openArtifactVersion,
  openNewTab,
  resetWorkspaceState,
} from '../workspace/workspaceStore'
import { SERVER_TEAM, seatSessionKey } from '../../shared/teams'
import { AssistantApp } from './AssistantPanel'
import { resetBotTeamsCache } from './teams'

let wideMatches = true
const mediaListeners = new Set<() => void>()

function setWideWindow(matches: boolean): void {
  wideMatches = matches
  for (const listener of mediaListeners) listener()
}

beforeEach(() => {
  wideMatches = true
  mediaListeners.clear()
  resetWorkspaceState()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 900px') ? wideMatches : false,
    media: query,
    onchange: null,
    addEventListener: (_event: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => mediaListeners.delete(listener),
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  resetBotTeamsCache()
  vi.unstubAllGlobals()
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'chief',
      name: 'Chief',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
    {
      id: 'research',
      name: 'Research',
      emoji: null,
      title: null,
      isDefault: false,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Weekly plan',
      preview: '',
      updatedAt: 2,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
    {
      key: 'agent:research:main',
      agentId: 'research',
      title: 'Notes',
      preview: '',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

function stubApi(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    subscribe: vi.fn(() => () => undefined),
  }
}

function savedTabsLayoutApi(): WorkspaceLayoutApi {
  const tree = splitPane(
    createPane('chat', 'agent:chief:main', 'chat-1'),
    'chat-1',
    'row',
    createTabGroup(
      [
        createPane('artifact', 'doc:plan', 'doc-1'),
        createPane('browser', 'https://example.com/', 'web-1'),
      ],
      'web-1',
      'tabs-1',
    ),
  )
  let document: WorkspaceLayoutDocument = {
    ...createDefaultWorkspaceLayout(tree),
    focusedPaneId: 'web-1',
  }
  return {
    get: async () => ({ document, notice: null }),
    set: async (patch) => {
      document = { ...document, ...patch }
      return document
    },
  }
}

const teamSession = {
  key: 'agent:chief:group-research-desk',
  agentId: 'chief',
  title: 'Research desk',
  preview: '',
  updatedAt: 3,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
}

const teamIndex: AssistantIndex = {
  ...index,
  sessions: [...index.sessions, teamSession],
  serverTeams: [
    {
      id: 'research-desk',
      name: 'Research desk',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research'],
      sessionKey: teamSession.key,
      createdAt: 1,
      updatedAt: 1,
      backend: SERVER_TEAM,
      seatKeys: { research: seatSessionKey('research', 'research-desk') },
    },
  ],
}

function renderAssistant(appIndex: AssistantIndex = index) {
  const { container } = render(
    <AssistantApp
      api={{
        ...stubApi(),
        snapshot: vi.fn(async () => ({ index: appIndex, runs: [], subagents: [] })),
      }}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  return container
}

describe('shell rail', () => {
  it('starts with the bot info rail closed on wide windows and toggles explicitly', async () => {
    const { container } = render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const root = container.querySelector('.assistant')
    expect(root?.getAttribute('data-rail')).toBe('closed')
    expect(container.querySelector('.right-rail')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show activity' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Hide activity' })).toBeNull()

    act(() => {
      setWideWindow(false)
      setWideWindow(true)
    })
    expect(root?.getAttribute('data-rail')).toBe('closed')

    fireEvent.click(within(toolbar).getByRole('button', { name: 'Chief' }))
    expect(await screen.findByRole('complementary', { name: 'Chief' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Routines' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Bot info' })).toBeNull()
  })

  it('keeps the bot info rail state when switching bots', async () => {
    const { container } = render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const root = container.querySelector('.assistant')
    expect(root?.getAttribute('data-rail')).toBe('closed')

    fireEvent.click(screen.getByRole('button', { name: /Research/ }))
    await within(toolbar).findByRole('button', { name: 'Research' })
    expect(root?.getAttribute('data-rail')).toBe('closed')

    fireEvent.click(within(toolbar).getByRole('button', { name: 'Research' }))
    expect(await screen.findByRole('complementary', { name: 'Research' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Chief/ }))
    expect(await screen.findByRole('complementary', { name: 'Chief' })).toBeTruthy()
    expect(root?.getAttribute('data-rail')).toBe('open')

    fireEvent.click(screen.getByRole('button', { name: 'Close bot info' }))
    expect(root?.getAttribute('data-rail')).toBe('closed')

    fireEvent.click(screen.getByRole('button', { name: /Research/ }))
    await within(toolbar).findByRole('button', { name: 'Research' })
    expect(root?.getAttribute('data-rail')).toBe('closed')
  })

  it('opens team settings from the title bar chip and drops model controls from the team composer', async () => {
    const teamSession = {
      key: 'agent:chief:group-research-desk',
      agentId: 'chief',
      title: 'Research desk',
      preview: '',
      updatedAt: 3,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    }
    const teamIndex: AssistantIndex = {
      ...index,
      sessions: [...index.sessions, teamSession],
      serverTeams: [
        {
          id: 'research-desk',
          name: 'Research desk',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: teamSession.key,
          createdAt: 1,
          updatedAt: 1,
          backend: SERVER_TEAM,
          seatKeys: { research: seatSessionKey('research', 'research-desk') },
        },
      ],
    }
    const { container } = render(
      <AssistantApp
        api={{
          ...stubApi(),
          snapshot: vi.fn(async () => ({ index: teamIndex, runs: [], subagents: [] })),
        }}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const root = container.querySelector('.assistant')
    await waitFor(() => expect(container.querySelector('.composer-row')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /^Research desk, / }))
    const chip = await within(toolbar).findByRole('button', { name: 'Research desk, team' })
    expect(chip.getAttribute('aria-controls')).toBe('team-info-rail')
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    expect(container.querySelector('.composer-model')).toBeNull()
    expect(container.querySelector('.composer-model-menu')).toBeNull()
    fireEvent.click(chip)
    const rail = await screen.findByRole('complementary', { name: 'Research desk' })
    expect(rail.querySelector('#team-info-rail-name')?.textContent).toBe('Research desk')
    expect(screen.queryByRole('group', { name: 'Model for Chief' })).toBeNull()
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Models' }))
    expect(await screen.findByRole('group', { name: 'Model for Chief' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Model for Research' })).toBeTruthy()
    expect(root?.getAttribute('data-rail')).toBe('open')
    expect(
      within(toolbar)
        .getByRole('button', { name: 'Research desk, team' })
        .getAttribute('aria-pressed'),
    ).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Close team settings' }))
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Research desk' })).toBeNull(),
    )
    expect(root?.getAttribute('data-rail')).toBe('closed')
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Research desk, team' }))
    expect(await screen.findByRole('complementary', { name: 'Research desk' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Chief/ }))
    await waitFor(() => expect(container.querySelector('.composer-row')).not.toBeNull())
  })

  it('renders a direct chat composer without a model picker', async () => {
    const container = renderAssistant()
    await waitFor(() => expect(container.querySelector('.composer-row')).not.toBeNull())
    expect(container.querySelector('.composer-model')).toBeNull()
    expect(container.querySelector('.composer-model-menu')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Model and effort:/ })).toBeNull()
  })

  it('launches with saved tabs collapsed and reveals them via controls, shortcuts, or artifacts', async () => {
    const { container } = render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
        workspaceLayout={savedTabsLayoutApi()}
      />,
    )
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const workspace = screen.getByRole('group', { name: 'Workspace' })
    await waitFor(() => expect(getWorkspaceState().hydrated).toBe(true))

    const root = container.querySelector('.assistant')
    expect(root?.getAttribute('data-rail')).toBe('closed')
    expect(workspace.getAttribute('data-pane-count')).toBe('1')
    expect(workspace.getAttribute('data-side-collapsed')).toBe('true')
    expect(container.querySelector('.workspace-tabs')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Research/ }))
    await within(toolbar).findByRole('button', { name: 'Research' })
    expect(workspace.getAttribute('data-side-collapsed')).toBe('true')
    expect(container.querySelector('.workspace-tabs')).toBeNull()

    fireEvent.click(within(toolbar).getByRole('button', { name: /Search documents/ }))
    await waitFor(() => expect(workspace.getAttribute('data-side-collapsed')).toBeNull())
    expect(container.querySelectorAll('.workspace-tab[data-tab-id]').length).toBe(3)
    expect(container.querySelector('.workspace-tab[data-tab-id="doc-1"]')).not.toBeNull()
    expect(container.querySelector('.workspace-tab[data-tab-id="web-1"]')).not.toBeNull()
    expect(root?.getAttribute('data-rail')).toBe('closed')

    fireEvent.click(screen.getByRole('button', { name: /Chief/ }))
    await within(toolbar).findByRole('button', { name: 'Chief' })
    expect(workspace.getAttribute('data-side-collapsed')).toBeNull()
    expect(container.querySelector('.workspace-tabs')).not.toBeNull()
  })

  it('opens the collapsed pane when a file sent from chat is opened', async () => {
    const { container } = render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
        workspaceLayout={savedTabsLayoutApi()}
      />,
    )
    const workspace = await screen.findByRole('group', { name: 'Workspace' })
    await waitFor(() => expect(getWorkspaceState().hydrated).toBe(true))
    expect(workspace.getAttribute('data-side-collapsed')).toBe('true')

    const url = artifactUrl('b'.repeat(64))
    act(() => {
      openArtifactVersion(url, [], { name: 'report' })
    })

    await waitFor(() => expect(workspace.getAttribute('data-side-collapsed')).toBeNull())
    expect(container.querySelector('.workspace-tab[data-tab-id="doc-1"]')).not.toBeNull()
    expect(container.querySelector('.workspace-tab[data-tab-id="web-1"]')).not.toBeNull()
    expect(
      listPanes(getWorkspaceState().tree).some((pane) => pane.ref === fileArtifactRef(url)),
    ).toBe(true)
  })

  it('keeps the team settings rail open when a new tab takes focus and the composer is clicked', async () => {
    const container = renderAssistant(teamIndex)
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const root = container.querySelector('.assistant')
    await waitFor(() => expect(container.querySelector('.composer-row')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /^Research desk, / }))
    const chip = await within(toolbar).findByRole('button', { name: 'Research desk, team' })
    fireEvent.click(chip)
    expect(await screen.findByRole('complementary', { name: 'Research desk' })).toBeTruthy()
    expect(root?.getAttribute('data-rail')).toBe('open')

    act(() => {
      openNewTab()
    })
    expect(root?.getAttribute('data-rail')).toBe('open')
    expect(screen.getByRole('complementary', { name: 'Research desk' })).toBeTruthy()
    expect(chip.getAttribute('aria-pressed')).toBe('true')

    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>('Message team')
    fireEvent.pointerDown(composer)
    fireEvent.click(composer)
    expect(root?.getAttribute('data-rail')).toBe('open')
    expect(screen.getByRole('complementary', { name: 'Research desk' })).toBeTruthy()
    expect(chip.getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps the team settings rail closed when a new tab takes focus and the composer is clicked', async () => {
    const container = renderAssistant(teamIndex)
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const root = container.querySelector('.assistant')
    await waitFor(() => expect(container.querySelector('.composer-row')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /^Research desk, / }))
    const chip = await within(toolbar).findByRole('button', { name: 'Research desk, team' })
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    expect(root?.getAttribute('data-rail')).toBe('closed')

    act(() => {
      openNewTab()
    })
    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>('Message team')
    fireEvent.pointerDown(composer)
    fireEvent.click(composer)
    expect(root?.getAttribute('data-rail')).toBe('closed')
    expect(screen.queryByRole('complementary', { name: 'Research desk' })).toBeNull()
    expect(chip.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the bot info rail open when a new tab takes focus and the composer is clicked', async () => {
    const container = renderAssistant()
    const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
    const root = container.querySelector('.assistant')
    await waitFor(() => expect(container.querySelector('.composer-row')).not.toBeNull())

    const chip = await within(toolbar).findByRole('button', { name: 'Chief' })
    fireEvent.click(chip)
    expect(await screen.findByRole('complementary', { name: 'Chief' })).toBeTruthy()
    expect(root?.getAttribute('data-rail')).toBe('open')

    act(() => {
      openNewTab()
    })
    expect(root?.getAttribute('data-rail')).toBe('open')
    expect(screen.getByRole('complementary', { name: 'Chief' })).toBeTruthy()

    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>('Message Chief')
    fireEvent.pointerDown(composer)
    fireEvent.click(composer)
    expect(root?.getAttribute('data-rail')).toBe('open')
    expect(screen.getByRole('complementary', { name: 'Chief' })).toBeTruthy()
    expect(chip.getAttribute('aria-pressed')).toBe('true')
  })
})
