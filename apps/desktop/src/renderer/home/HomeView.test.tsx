// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import type { ApprovalsApi } from '../../shared/approvals'
import type { ServerDevicesApi, ServerDevicesSnapshot } from '../../shared/server-devices'
import type { Todo, TodosApi } from '../../shared/todos'
import type { UsageApi } from '../../shared/usage'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantContext } from '../assistant/context'
import { appearanceStore } from '../assistant/settings'
import { createAssistantStore } from '../assistant/store'
import { resetBotTeamsCache, seedBotTeams } from '../assistant/teams'
import { UiProvider } from '../assistant/ui'
import { HomeView } from './HomeView'

const agent = (id: string, name: string, isDefault = false): Agent => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})

const INDEX: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('pm', 'Classify PM', true), agent('ui', 'Classify UI')],
  sessions: ['pm', 'ui'].map((id) => ({
    key: `agent:${id}:main`,
    agentId: id,
    title: 'Main',
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  })),
  routines: [],
}

const TODO: Todo = {
  id: 'todo-1',
  date: '2026-12-25',
  text: 'Check the build',
  done: false,
  source: 'brief',
  createdAt: '2026-12-25T00:00:00.000Z',
  doneAt: null,
}

function assistantApi(sendImpl?: AssistantApi['send']) {
  return {
    snapshot: vi.fn(async () => ({ index: INDEX, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: sendImpl ?? vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn(() => () => undefined),
  } satisfies AssistantApi
}

function stubBridge() {
  const todos: TodosApi = {
    list: vi.fn(async () => ({ date: '2026-12-25', todos: [TODO] })),
    add: vi.fn(async (text: string, source = 'home') => ({
      ...TODO,
      id: `saved-${text}`,
      text,
      source,
    })),
    set: vi.fn(async (id: string, patch: { done?: boolean }) => ({
      ...TODO,
      id,
      done: patch.done ?? false,
      doneAt: patch.done ? '2026-12-25T01:00:00.000Z' : null,
    })),
  }
  const usage: UsageApi = {
    list: vi.fn(),
    onList: vi.fn(() => () => undefined),
    tokens: vi.fn(async () => ({
      ok: true as const,
      usage: {
        since: '2026-12-25T00:00:00.000Z',
        until: '2026-12-25T15:00:00.000Z',
        rows: [
          {
            bot: 'pm',
            botName: 'Classify PM',
            model: 'model-a',
            kind: 'chat' as const,
            calls: 1,
            input: 1000,
            output: 200,
            cacheRead: 500,
            cacheWrite: 100,
            cacheInput: 1000,
            costUsd: 1.2,
          },
        ],
      },
    })),
  }
  const approvals: ApprovalsApi = {
    snapshot: vi.fn(async () => ({ state: 'connected' as const, pending: [] })),
    onChange: vi.fn(() => () => undefined),
    resolve: vi.fn(async () => ({ ok: true as const })),
    edit: vi.fn(),
  }
  const devicesSnapshot: ServerDevicesSnapshot = {
    state: 'ready',
    devices: [],
    machines: [
      {
        id: 'self',
        name: 'Home server',
        merged: true,
        state: 'online',
        version: null,
        self: true,
        app: null,
        daemon: {
          id: 'daemon-self',
          kind: 'primary',
          lastSeenAt: null,
          state: 'online',
          version: null,
          sshAlias: null,
          capacity: {
            cores: 4,
            load: 1,
            totalMemory: 8 * 1024 ** 3,
            freeMemory: 6 * 1024 ** 3,
            workers: 0,
            reportedAt: new Date().toISOString(),
            gpus: [],
            storage: { totalBytes: 100, freeBytes: 50 },
          },
        },
      },
    ],
    main: { reach: null, previous: null, handover: null, move: null },
  }
  const serverDevices: ServerDevicesApi = {
    snapshot: vi.fn(async () => devicesSnapshot),
    onChange: vi.fn(() => () => undefined),
  } as unknown as ServerDevicesApi
  ;(window as { classify?: unknown }).classify = {
    todos,
    usage,
    approvals,
    serverDevices,
    platform: 'linux',
    setWindowMaterial: vi.fn(async () => null),
    setAppIcon: vi.fn(async () => undefined),
  }
  return { todos, usage, approvals, serverDevices }
}

async function renderHome(sendImpl?: AssistantApi['send']) {
  window.localStorage.clear()
  resetBotTeamsCache()
  seedBotTeams([
    {
      id: 'alpha',
      name: 'Classify Team',
      coordinatorId: 'pm',
      memberIds: ['pm', 'ui'],
      sessionKey: 'agent:pm:group-alpha',
      createdAt: 1,
      updatedAt: 1,
    },
  ])
  const bridge = stubBridge()
  const api = assistantApi(sendImpl)
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:pm:main'))
  const onOpenSettings = vi.fn()
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: true,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <HomeView onOpenSettings={onOpenSettings} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await waitFor(() => expect(screen.getByText('Check the build')).toBeTruthy())
  return { ...bridge, store, api, onOpenSettings }
}

beforeEach(() => {
  setCurrentLanguage('en', ['en-US'])
  appearanceStore.set({ theme: 'dark', material: 'solid', appIcon: 'color' })
})

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
  delete (window as { classify?: unknown }).classify
  window.localStorage.clear()
  resetBotTeamsCache()
})

describe('HomeView', () => {
  it('renders the heading, date, cards, and a working theme pill', async () => {
    await renderHome()
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeTruthy()
    expect(screen.getByText('Friday, December 25')).toBeTruthy()
    expect(screen.getByText('Team and bot status')).toBeTruthy()
    expect(screen.getByText("Today's todos")).toBeTruthy()
    expect(screen.getByText('Nothing needs a decision.')).toBeTruthy()
    expect(screen.getByText('Token usage')).toBeTruthy()
    expect(screen.getByText('Connected devices')).toBeTruthy()

    const pill = screen.getByRole('button', { name: 'Switch to light theme' })
    fireEvent.click(pill)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeTruthy(),
    )
  })

  it('sends to the default PM, stays on Home, and opens the chat from View chat', async () => {
    const { store, api } = await renderHome()
    expect(screen.getByRole('button', { name: 'Target: Classify PM' })).toBeTruthy()
    const input = screen.getByRole('textbox', { name: 'Describe the task…' })
    fireEvent.change(input, { target: { value: 'Check the release notes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByText(/handed it to the team and bots/)).toBeTruthy())
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: 'agent:pm:main', text: 'Check the release notes' }),
    )
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
    expect(store.getState().view?.kind).toBe('agent')

    fireEvent.click(screen.getByRole('button', { name: 'View chat' }))
    expect(store.getState().view?.session?.key).toBe('agent:pm:main')
  })

  it('keeps the draft and offers retry when sending fails', async () => {
    const send = vi.fn(async () => ({ ok: false as const, error: 'offline' }))
    await renderHome(send)
    const input = screen.getByRole('textbox', { name: 'Describe the task…' })
    fireEvent.change(input, { target: { value: 'Keep me' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(
        screen.getByText('Could not send the message. Your draft is still here.'),
      ).toBeTruthy(),
    )
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Keep me')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('picks a bot target from the composer pill', async () => {
    const { api } = await renderHome()
    const pill = screen.getByRole('button', { name: 'Target: Classify PM' })
    fireEvent.keyDown(pill, { key: 'ArrowDown' })
    const ui = await screen.findByRole('menuitem', { name: 'Classify UI' })
    fireEvent.click(ui)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Target: Classify UI' })).toBeTruthy(),
    )
    const input = screen.getByRole('textbox', { name: 'Describe the task…' })
    fireEvent.change(input, { target: { value: 'Polish the card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith(
        expect.objectContaining({ sessionKey: 'agent:ui:main', text: 'Polish the card' }),
      ),
    )
    await waitFor(() => expect(screen.getByText(/Classify UI started working/)).toBeTruthy())
  })

  it('opens settings sections from the usage and device cards', async () => {
    const { onOpenSettings } = await renderHome()
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Details' })).toHaveLength(2))
    const [usageDetails, deviceDetails] = screen.getAllByRole('button', { name: 'Details' })
    fireEvent.click(usageDetails as HTMLElement)
    fireEvent.click(deviceDetails as HTMLElement)
    expect(onOpenSettings.mock.calls.map(([section]) => section)).toEqual(['usage', 'devices'])
  })
})
