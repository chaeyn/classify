// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import {
  LOCAL_LOCATION,
  sessionKey,
  sshLocation,
  type RunId,
  type RunsListing,
  type SessionKey,
} from '../../shared/runs'
import { AssistantContext } from '../assistant/context'
import { createAssistantStore } from '../assistant/store'
import { UiProvider } from '../assistant/ui'
import { PaneBody } from './PaneBodies'
import { createPane, findPane, listPanes, resetPaneIds } from './splitTree'
import { getWorkspaceState, openSessionInPane, resetWorkspaceState } from './workspaceStore'

const HOME = sshLocation('home-server')

let mockListing: RunsListing
const mockOpening = new Set<SessionKey>()
const refreshRuns = vi.fn()

vi.mock('../runs/useRuns', () => ({
  useRuns: () => ({ listing: mockListing, error: false, opening: mockOpening }),
  refreshRuns: () => refreshRuns(),
  sessionOpened: (key: SessionKey) => {
    mockOpening.add(key)
    refreshRuns()
  },
}))

vi.mock('../runs/SessionTerminal', () => ({
  SessionTerminal: () => <div data-testid="session-terminal" />,
  ConfirmAction: () => null,
}))

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const idleApi: AssistantApi = {
  snapshot: async () => ({
    index: { agents: [], sessions: [], routines: [] },
    runs: [],
    subagents: [],
  }),
  openSession: async () => [],
  readSession: async () => [],
  send: async () => ({ ok: false, error: 'offline' }),
  abort: async () => undefined,
  controls: () => new Promise<never>(() => undefined),
  patchSession: async () => ({ ok: false as const, error: 'unused' }),
  react: async () => ({ ok: true as const, reactions: [] }),
  listReactions: async () => ({}),
  setRoutineEnabled: async () => ({ ok: false, error: 'offline' }),
  updateRoutineSchedule: async () => ({ ok: false, error: 'offline' }),
  runRoutine: async () => ({ ok: false, error: 'offline' }),
  deleteAgent: async () => ({ ok: false as const, error: 'unavailable' }),
  openRoutineSession: async () => ({ ok: false, error: 'offline' }),
  subscribe: () => () => undefined,
}

function listing(extra: Partial<RunsListing> = {}): RunsListing {
  return {
    locations: [
      { id: LOCAL_LOCATION, kind: 'local', label: 'This Mac', problem: null },
      { id: HOME, kind: 'ssh', label: 'home-server', problem: null },
    ],
    runs: [],
    terminals: [],
    ...extra,
  }
}

function InPanel({ children }: { children: ReactNode }) {
  return (
    <AssistantContext.Provider
      value={{
        store: createAssistantStore(idleApi),
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>{children}</UiProvider>
    </AssistantContext.Provider>
  )
}

function renderPane(pane: ReturnType<typeof createPane>) {
  return render(
    <InPanel>
      <PaneBody pane={pane} focused maximized={false} onOpenConnection={() => undefined} />
    </InPanel>,
  )
}

afterEach(() => {
  mockOpening.clear()
  cleanup()
  resetWorkspaceState()
  resetPaneIds()
  vi.clearAllMocks()
})

beforeEach(() => {
  resetWorkspaceState()
  resetPaneIds()
  mockListing = listing()
  Object.assign(window, {
    classify: {
      runs: {
        openTerminal: vi.fn(async () => ({
          ok: true as const,
          terminal: {
            key: sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'fresh' as RunId }),
            location: LOCAL_LOCATION,
            name: 'fresh',
            cwd: '~/dev/app',
            persistent: true,
          },
        })),
        onData: () => () => undefined,
        onRemote: () => () => undefined,
      },
    },
  })
})

describe('PaneBody restore states', () => {
  it('shows ended copy and New terminal replaces the pane session', async () => {
    const oldKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'old' as RunId })
    const freshKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'fresh' as RunId })
    mockListing = listing()
    openSessionInPane(oldKey)
    const paneId = listPanes(getWorkspaceState().tree).find((pane) => pane.ref === oldKey)?.id
    expect(paneId).toBeTruthy()
    if (!paneId) throw new Error('expected terminal pane')

    renderPane(createPane('terminal', oldKey, paneId))

    expect(screen.getByText('This terminal ended when Classify quit.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(window.classify.runs.openTerminal).toHaveBeenCalledWith({
        location: LOCAL_LOCATION,
        folder: '~',
      }),
    )
    await waitFor(() => {
      expect(findPane(getWorkspaceState().tree, paneId)?.ref).toBe(freshKey)
    })
    expect(refreshRuns).toHaveBeenCalled()
  })

  it('attaches the new terminal even though the listing on screen predates it', async () => {
    const oldKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'old' as RunId })
    const freshKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'fresh' as RunId })
    mockListing = listing()
    openSessionInPane(oldKey)
    const paneId = listPanes(getWorkspaceState().tree).find((pane) => pane.ref === oldKey)?.id
    if (!paneId) throw new Error('expected terminal pane')

    const { rerender } = renderPane(createPane('terminal', oldKey, paneId))
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() => {
      expect(findPane(getWorkspaceState().tree, paneId)?.ref).toBe(freshKey)
    })
    rerender(
      <InPanel>
        <PaneBody
          pane={createPane('terminal', freshKey, paneId)}
          focused
          maximized={false}
          onOpenConnection={() => undefined}
        />
      </InPanel>,
    )

    expect(await screen.findByTestId('session-terminal')).toBeTruthy()
    expect(screen.queryByText('This terminal ended when Classify quit.')).toBeNull()
  })

  it('a terminal opened from the New pane picker attaches before the listing knows it', async () => {
    const freshKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'fresh' as RunId })
    mockListing = listing()
    const { openNewTerminal } = await import('../runs/newTerminal')
    const result = await openNewTerminal()
    expect(result).toEqual({ ok: true, key: freshKey })
    const pane = listPanes(getWorkspaceState().tree).find((entry) => entry.ref === freshKey)
    if (!pane) throw new Error('expected terminal pane')

    renderPane(pane)

    expect(await screen.findByTestId('session-terminal')).toBeTruthy()
    expect(screen.queryByText('This terminal ended when Classify quit.')).toBeNull()
  })

  it('uses the last known folder when opening a new terminal', async () => {
    const oldKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'old' as RunId })
    mockListing = listing({
      terminals: [
        {
          key: oldKey,
          location: LOCAL_LOCATION,
          name: 'old',
          cwd: '~/dev/app',
          persistent: true,
        },
      ],
    })
    openSessionInPane(oldKey)
    const paneId = listPanes(getWorkspaceState().tree).find((pane) => pane.ref === oldKey)?.id
    if (!paneId) throw new Error('expected terminal pane')

    const { rerender } = renderPane(createPane('terminal', oldKey, paneId))
    mockListing = listing()
    rerender(
      <InPanel>
        <PaneBody
          pane={createPane('terminal', oldKey, paneId)}
          focused
          maximized={false}
          onOpenConnection={() => undefined}
        />
      </InPanel>,
    )

    expect(await screen.findByText('This terminal ended when Classify quit.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(window.classify.runs.openTerminal).toHaveBeenCalledWith({
        location: LOCAL_LOCATION,
        folder: '~/dev/app',
      }),
    )
  })

  it('shows reconnecting for an unreachable remote without a New terminal action', () => {
    const key = sessionKey({ kind: 'term', location: HOME, id: 'remote' as RunId })
    mockListing = listing({
      locations: [
        { id: LOCAL_LOCATION, kind: 'local', label: 'This Mac', problem: null },
        {
          id: HOME,
          kind: 'ssh',
          label: 'home-server',
          problem: 'Permission denied (publickey).',
        },
      ],
    })

    renderPane(createPane('terminal', key, 'pane-remote'))

    expect(screen.getByText('Reconnecting to home-server')).toBeTruthy()
    expect(screen.getByText('Permission denied (publickey).')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New terminal' })).toBeNull()
  })

  it('shows unavailable when a run is gone and the location is fine', () => {
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'gone' as RunId })
    mockListing = listing()
    renderPane(createPane('run', key, 'pane-gone-run'))

    expect(screen.getByText('This run is no longer available.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New terminal' })).toBeNull()
  })
})
