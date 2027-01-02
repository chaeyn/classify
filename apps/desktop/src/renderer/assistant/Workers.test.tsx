// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex, Message, Run, Subagent } from '../../shared/assistant'
import type {
  WorkerPstack,
  WorkerStartOptions,
  WorkerView,
  WorkersApi,
  WorkersControlResult,
  WorkersDismissInput,
  WorkersListInput,
  WorkersSnapshot,
  WorkersStartInput,
  WorkersStartResult,
} from '../../shared/jobs'
import { AssistantApp } from './AssistantPanel'
import { botComputerStore } from './botComputerModel'
import { useEffect } from 'react'
import type { LocatedRun, LocationId, RunControl, SessionKey } from '../../shared/runs'
import { onRunControlRequest } from '../runs/controlRequests'
import { refreshRuns } from '../runs/useRuns'
import { setWorkerViewMode } from './workerViewMode'
import { getWorkspaceState, resetWorkspaceState } from '../workspace/workspaceStore'
import { listPanes } from '../workspace/splitTree'
import { parseWorkerPaneRef } from '../workspace/workerPaneRef'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import { createFakeSubscriptions } from './fakeSubscriptions'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'

const terminalControl = vi.fn<(key: SessionKey, control: RunControl) => void>()
const serverTerminalModes = vi.fn<(workerId: string, control: RunControl) => void>()

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

vi.mock('../runs/SessionTerminal', () => ({
  SessionTerminal: ({ sessionKey, label }: { sessionKey: SessionKey; label: string }) => {
    useEffect(
      () => onRunControlRequest(sessionKey, (control) => terminalControl(sessionKey, control)),
      [sessionKey],
    )
    return <section aria-label={label} data-session={sessionKey} />
  },
}))

vi.mock('./ServerWorkerTerminal', () => ({
  ServerWorkerTerminal: ({
    workerId,
    label,
    controlRequest,
    onControlChange,
  }: {
    workerId: string
    label: string
    controlRequest: RunControl
    onControlChange(control: RunControl): void
  }) => {
    useEffect(() => {
      serverTerminalModes(workerId, controlRequest)
    }, [workerId, controlRequest])
    return (
      <section aria-label={label} data-server-worker={workerId} data-control={controlRequest}>
        <button
          type="button"
          onClick={() => onControlChange(controlRequest === 'control' ? 'watching' : 'control')}
        >
          {controlRequest === 'control' ? 'Release control' : 'Take control now'}
        </button>
      </section>
    )
  },
}))

afterEach(() => {
  cleanup()
  botComputerStore.reset()
  resetWorkspaceState()
  resetBotTeamsCache()
  setWorkerViewMode('conversation')
  terminalControl.mockClear()
  serverTerminalModes.mockClear()
})

const now = Date.now()
const iso = (msAgo: number) => new Date(now - msAgo).toISOString()
const CHIEF = 'agent:chief:main'
const WRITER = 'agent:writer:main'
const RESEARCH = 'agent:chief:subagent:research'

const agent = (id: string, name: string, isDefault: boolean) => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle' as const,
  unread: 0,
  activity: null,
})

const session = (key: string, agentId: string, title: string) => ({
  key,
  agentId,
  title,
  preview: '',
  updatedAt: now,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('chief', 'Chief', true), agent('writer', 'Writer', false)],
  sessions: [session(CHIEF, 'chief', 'Chief desk'), session(WRITER, 'writer', 'Writer desk')],
  routines: [],
}

const message = (id: string, role: Message['role'], text: string, msAgo: number): Message => ({
  id,
  role,
  text,
  timestamp: now - msAgo,
  attachments: [],
  error: false,
  tool: null,
})

const research: Subagent = {
  sessionKey: RESEARCH,
  parentSessionKey: CHIEF,
  label: 'Research',
  model: 'Opus 5.5',
  activity: null,
  state: 'done',
  startedAt: now - 50_000,
  endedAt: now - 40_000,
}

const worker = (id: string, fields: Partial<WorkerView>): WorkerView => ({
  version: 1,
  id,
  title: id,
  kind: 'local-agent',
  where: { kind: 'node', label: 'this computer' },
  status: 'running',
  startedAt: iso(55_000),
  updatedAt: iso(1_000),
  source: 'record',
  stale: false,
  capabilities: [],
  ...fields,
})

const fixWorker = worker('fix', {
  title: 'Fix login test',
  agentId: 'chief',
  instruction: 'Fix the flaky login test.',
  engine: 'claude',
  output: 'ready\nall 12 tests pass',
  capabilities: ['steer', 'stop', 'takeControl', 'release'],
  attach: { kind: 'tmux', target: 'jobs:fix' },
  control: { kind: 'file', path: 'work/jobs/fix.control.json' },
})

const researchWorker = worker('subagent:research', {
  title: 'Research',
  kind: 'subagent',
  agentId: 'chief',
  status: 'done',
  source: 'subagent',
  capabilities: ['steer'],
  control: { kind: 'session', sessionKey: RESEARCH },
})

const heartbeat = worker('cron:heartbeat:1', {
  title: 'heartbeat-chief',
  kind: 'cron',
  agentId: 'chief',
  status: 'cancelled',
  source: 'cron',
})

const draftWorker = worker('draft', {
  title: 'Draft outline',
  agentId: 'writer',
  status: 'done',
  progress: 'Outline saved',
})

function stubApi(shown: AssistantIndex = index) {
  return {
    snapshot: vi.fn(async () => ({ index: shown, runs: [] as Run[], subagents: [research] })),
    openSession: vi.fn(async (key: string | null) =>
      key === WRITER
        ? [message('w1', 'user', 'Outline the essay.', 70_000)]
        : [
            message('c1', 'user', 'Fix the login test and research it.', 60_000),
            message('c2', 'assistant', 'On it with two Workers.', 58_000),
          ],
    ),
    readSession: vi.fn(async (key: string) =>
      key === RESEARCH
        ? [
            message('r1', 'user', 'Find three sources.', 50_000),
            message('r2', 'assistant', 'Here are three sources.', 41_000),
          ]
        : key === 'worker:conv-worker'
          ? [
              message('wc1', 'user', 'Trace the job.', 50_000),
              message('wc2', 'assistant', 'Step one finished.', 41_000),
            ]
          : [],
    ),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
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
  } satisfies AssistantApi
}

const defaultServerStartOptions: WorkerStartOptions = {
  devices: [
    { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
    { id: 'dev-gpu', name: 'GPU box', kind: 'ssh', self: false },
  ],
  engines: [
    { id: 'claude', label: 'Claude Code', status: 'ready' },
    { id: 'codex', label: 'Codex', status: 'signed-out', reason: 'Signed out on Classify Server' },
    { id: 'grok', label: 'Grok Build', status: 'unavailable', reason: 'Not installed' },
  ],
  accounts: [],
  defaultDevice: 'dev-primary',
  defaultFolder: '~/work',
}

function fakeWorkers(
  byAgent: Record<string, WorkerView[]>,
  options: { startOptions?: WorkerStartOptions } = {},
) {
  const snapshot = (input: WorkersListInput): WorkersSnapshot => {
    const workers =
      input.teamId && input.memberIds
        ? input.memberIds.flatMap((id) => byAgent[id] ?? [])
        : (byAgent[input.agentId] ?? [])
    return {
      agentId: input.agentId,
      sessionKey: input.sessionKey ?? null,
      ...(input.teamId ? { teamId: input.teamId } : {}),
      workers,
      gaps: [],
      fetchedAt: now,
    }
  }
  const watches: {
    input: WorkersListInput
    callback: (snap: WorkersSnapshot) => void
    open: boolean
  }[] = []
  const ok = { ok: true as const }
  const update = (agentId: string, workers: WorkerView[]) => {
    byAgent[agentId] = workers
    for (const watch of watches.filter(
      (w) =>
        w.open &&
        (w.input.teamId && w.input.memberIds
          ? w.input.memberIds.includes(agentId)
          : w.input.agentId === agentId),
    )) {
      act(() => watch.callback(snapshot(watch.input)))
    }
  }
  const api = {
    list: vi.fn(async (input: WorkersListInput) => snapshot(input)),
    watch: vi.fn((input: WorkersListInput, callback: (snap: WorkersSnapshot) => void) => {
      const watch = { input, callback, open: true }
      watches.push(watch)
      callback(snapshot(input))
      return () => {
        watch.open = false
      }
    }),
    dismiss: vi.fn(async (_input: WorkersDismissInput) => ok),
    steer: vi.fn(async () => ok),
    stop: vi.fn(async (): Promise<WorkersControlResult> => ok),
    takeControl: vi.fn(async () => ({
      ok: true as const,
      attach: { kind: 'tmux' as const, target: 'jobs:fix' },
      where: { kind: 'node' as const, label: 'this computer' },
    })),
    release: vi.fn(async () => ok),
    rerun: vi.fn(async () => ok),
    startOptions: vi.fn(async () => options.startOptions ?? defaultServerStartOptions),
    start: vi.fn(async (input: WorkersStartInput): Promise<WorkersStartResult> => {
      const created = worker('started-1', {
        agentId: input.agentId,
        title: input.title?.trim() || input.prompt.slice(0, 80),
        instruction: input.prompt,
        engine: input.engine,
        deviceId: input.device ?? 'dev-primary',
        deviceName: input.device === 'dev-gpu' ? 'GPU box' : 'Home server',
        ...(input.device === undefined || input.device === 'dev-primary'
          ? { devicePrimary: true }
          : {}),
        placement: input.device ? 'pinned for this job' : 'the primary device',
        where: {
          kind: input.device === 'dev-gpu' ? 'node' : 'unknown',
          label: input.device === 'dev-gpu' ? 'GPU box' : 'Home server',
        },
        attach: { kind: 'tmux', target: 'maru-runs:started-1' },
        serverTerminal: true,
        capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
        seen: true,
        stopRequested: false,
      })
      update(input.agentId, [...(byAgent[input.agentId] ?? []), created])
      return { ok: true, worker: created }
    }),
    terminalAttach: vi.fn(async () => ({
      ok: true as const,
      sessionId: 'term-1',
      mode: 'watch' as const,
    })),
    terminalInput: vi.fn(),
    terminalResize: vi.fn(),
    terminalDetach: vi.fn(),
    onTerminalData: vi.fn(() => () => undefined),
    onTerminalStatus: vi.fn(() => () => undefined),
  } satisfies WorkersApi
  return { api, watches, update, snapshot }
}

async function renderApp(
  chief: WorkerView[] = [fixWorker, researchWorker, heartbeat],
  shown: AssistantIndex = index,
  extra: {
    writer?: WorkerView[]
    startOptions?: WorkerStartOptions
    subscriptions?: SubscriptionsApi
    platform?: string
  } = {},
) {
  const workers = fakeWorkers(
    { chief, writer: extra.writer ?? [draftWorker] },
    { startOptions: extra.startOptions },
  )
  const api = stubApi(shown)
  render(
    <AssistantApp
      api={api}
      platform={extra.platform ?? 'linux'}
      versions={null}
      hasApprovals={false}
      connection={null}
      workers={workers.api}
      subscriptions={extra.subscriptions ?? null}
    />,
  )
  const conversation = await screen.findByRole('log', { name: 'Conversation' })
  await within(conversation).findByText('On it with two Workers.')
  return { api, workers, conversation }
}

const pane = () => screen.getByRole('complementary', { name: 'Workers' })

function activeWorkerPane() {
  const state = getWorkspaceState()
  const paneNode = listPanes(state.tree).find((entry) => entry.id === state.focusedPaneId)
  return paneNode?.kind === 'worker' ? parseWorkerPaneRef(paneNode.ref) : null
}

const outsideRoster = (text: string) =>
  screen.queryAllByText(text).filter((element) => !element.closest('.sidebar'))

const dock = () => screen.getByRole('region', { name: 'Workers in this chat' })

function switchTo(name: RegExp) {
  const button = screen
    .getAllByRole('button', { name })
    .find((candidate) => candidate.closest('.sidebar'))
  if (!button) throw new Error(`no sidebar button ${String(name)}`)
  fireEvent.click(button)
}

async function openWorker(title: RegExp) {
  fireEvent.click(within(dock()).getByRole('button', { name: title }))
  return pane()
}

describe('Workers in the chat', () => {
  it('signs Codex in on the device from a Worker that waits for it, then starts the Worker', async () => {
    const waiting = worker('codex-wait', {
      title: 'Codex fix',
      agentId: 'chief',
      engine: 'codex',
      status: 'waiting',
      progress:
        'Codex is not signed in on Home server. Sign in to Codex on Home server, and the Worker starts.',
      deviceId: 'home-primary',
      deviceName: 'Home server',
      codexSignIn: true,
      capabilities: ['rerun'],
    })
    const subscriptions = createFakeSubscriptions()
    const signIn = vi.spyOn(subscriptions, 'signIn')
    const { workers } = await renderApp([fixWorker, waiting], index, { subscriptions })
    const detail = await openWorker(/Codex fix/)
    fireEvent.click(
      await within(detail).findByRole('button', { name: 'Sign in to Codex on Home server' }),
    )
    await waitFor(() => expect(within(detail).getByText('WXYZ-2345')).toBeTruthy())
    expect(signIn).toHaveBeenCalledWith({
      serverId: 'home',
      accountId: 'home-primary',
      engine: 'codex',
    })
    expect(workers.api.rerun).not.toHaveBeenCalled()
    await act(async () => {
      await subscriptions.check({ serverId: 'home', accountId: 'home-primary', engine: 'codex' })
    })
    await waitFor(() =>
      expect(workers.api.rerun).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'codex-wait' }),
    )
    expect(workers.api.rerun).toHaveBeenCalledTimes(1)
  })

  it('shows no Codex sign-in on a Worker that does not wait for one', async () => {
    const subscriptions = createFakeSubscriptions()
    await renderApp([fixWorker], index, { subscriptions })
    const detail = await openWorker(/Fix login test/)
    expect(within(detail).queryByRole('button', { name: /Sign in to Codex/ })).toBeNull()
  })

  it("lists the bot's running Workers above the composer, finishes folded, routines left out", async () => {
    const { conversation, workers } = await renderApp()
    expect(within(dock()).getByRole('button', { name: /Workers\s*1 running/ })).toBeTruthy()
    const rows = within(within(dock()).getByRole('list', { name: 'Workers' })).getAllByRole(
      'button',
    )
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Fix login testall 12 tests passClaude Code\d+s$/),
    ])
    expect(within(dock()).getByRole('button', { name: '1 Worker finished' })).toBeTruthy()
    expect(screen.queryByText('heartbeat-chief')).toBeNull()
    expect(conversation.querySelectorAll('.worker-row')).toHaveLength(0)
    expect(screen.queryByText(/Running \d|Ran \d/)).toBeNull()

    workers.update('chief', [{ ...fixWorker, status: 'done' }, researchWorker, heartbeat])
    expect(within(dock()).getByRole('button', { name: '2 Workers finished' })).toBeTruthy()
    expect(within(dock()).queryByRole('list')).toBeNull()

    fireEvent.click(within(dock()).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('region', { name: 'Workers in this chat' })).toBeNull()
  })

  it('keeps a finished Worker out of the running rows so the header counts them', async () => {
    const closed = {
      ...fixWorker,
      id: 'closed-pane',
      title: 'Closing a pane keeps Worker pane + draft',
      status: 'done' as const,
      progress: 'tmux window closed',
    }
    const second = { ...fixWorker, id: 'second', title: 'Second fix' }
    const { workers } = await renderApp([fixWorker, second, closed])
    expect(within(dock()).getByRole('button', { name: /Workers\s*2 running/ })).toBeTruthy()
    const rows = within(within(dock()).getByRole('list', { name: 'Workers' })).getAllByRole(
      'button',
    )
    expect(rows).toHaveLength(2)
    expect(rows.some((row) => row.textContent?.includes('Closing a pane'))).toBe(false)
    expect(within(dock()).getByRole('button', { name: '1 Worker finished' })).toBeTruthy()

    fireEvent.click(within(dock()).getByRole('button', { name: 'Dismiss' }))
    expect(within(dock()).queryByRole('button', { name: /finished/ })).toBeNull()
    expect(within(dock()).getByRole('button', { name: /Workers\s*2 running/ })).toBeTruthy()

    workers.update('chief', [fixWorker, { ...second, progress: 'tmux window closed' }, closed])
    expect(within(dock()).getByRole('button', { name: /Workers\s*1 running/ })).toBeTruthy()
    expect(
      within(within(dock()).getByRole('list', { name: 'Workers' })).getAllByRole('button'),
    ).toHaveLength(1)
    expect(within(dock()).getByRole('button', { name: '1 Worker finished' })).toBeTruthy()
  })

  it('opens the Workers pane from the finished summary and does not show it again', async () => {
    const { workers } = await renderApp()
    workers.update('chief', [{ ...fixWorker, status: 'done' }, researchWorker])
    fireEvent.click(within(dock()).getByRole('button', { name: '2 Workers finished' }))

    expect(within(pane()).getByRole('heading', { name: 'Finished' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Workers in this chat' })).toBeNull()
  })

  it('collapses the live list to its header', async () => {
    await renderApp()
    const toggle = within(dock()).getByRole('button', { name: /Workers\s*1 running/ })
    fireEvent.click(toggle)
    expect(within(dock()).queryByRole('list', { name: 'Workers' })).toBeNull()
    fireEvent.click(toggle)
    expect(within(dock()).getByRole('list', { name: 'Workers' })).toBeTruthy()
  })

  it("names the Worker it started in that turn's Worked for steps", async () => {
    const workers = fakeWorkers({ chief: [fixWorker] })
    const api = stubApi()
    api.snapshot.mockImplementation(async () => ({
      index,
      subagents: [],
      runs: [
        {
          runId: 'run-1',
          sessionKey: CHIEF,
          agentId: 'chief',
          state: 'done' as const,
          startedAt: now - 59_000,
          endedAt: now - 52_000,
          progress: null,
          draft: '',
          error: null,
          steps: [
            {
              id: 'launch',
              tool: 'exec',
              title: 'maru-job start fix',
              status: 'done' as const,
              startedAt: now - 58_000,
              endedAt: now - 57_000,
              input: null,
              output: null,
            },
          ],
        },
      ],
    }))
    render(
      <AssistantApp
        api={api}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
        workers={workers.api}
      />,
    )
    const conversation = await screen.findByRole('log', { name: 'Conversation' })
    fireEvent.click(await within(conversation).findByRole('button', { name: /^Worked for/ }))
    const steps = within(conversation).getByRole('list', { name: 'Steps' })
    fireEvent.click(within(steps).getByRole('button', { name: 'Started Worker' }))
    const group = within(steps).getByRole('list')
    expect(
      within(group)
        .getAllByRole('listitem')
        .map((step) => step.querySelector('.step-detail-text')?.textContent ?? step.textContent),
    ).toEqual(['maru-job start fix', 'Started Worker: Fix login test'])
    expect(conversation.querySelectorAll('.worker-row')).toHaveLength(0)
  })

  it('keeps a dismissed summary away after switching bots and back', async () => {
    const { workers } = await renderApp()
    workers.update('chief', [{ ...fixWorker, status: 'done' }, researchWorker])
    fireEvent.click(within(dock()).getByRole('button', { name: 'Dismiss' }))

    switchTo(/Writer/)
    await screen.findByText('Outline the essay.')
    switchTo(/Chief/)
    await screen.findByText('On it with two Workers.')
    expect(screen.queryByRole('region', { name: 'Workers in this chat' })).toBeNull()
  })

  it('drops the subagent chip only while the dock lists that running subagent', async () => {
    const workers = fakeWorkers({ chief: [{ ...researchWorker, status: 'running' }] })
    const api = stubApi()
    api.snapshot.mockImplementation(async () => ({
      index,
      runs: [],
      subagents: [{ ...research, state: 'running' as const, endedAt: null }],
    }))
    render(
      <AssistantApp
        api={api}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
        workers={workers.api}
      />,
    )
    await screen.findByRole('log', { name: 'Conversation' })
    await waitFor(() =>
      expect(within(dock()).getByRole('button', { name: /Workers\s*1 running/ })).toBeTruthy(),
    )
    expect(screen.queryByRole('button', { name: '1 subagent' })).toBeNull()

    workers.update('chief', [])
    expect(screen.getByRole('button', { name: '1 subagent' })).toBeTruthy()
  })

  it('shows Workers finishing together as one summary, with no rows in the thread', async () => {
    const eight = Array.from({ length: 8 }, (_, index) =>
      worker(`batch-${index}`, { title: `Batch ${index}`, agentId: 'chief' }),
    )
    const { conversation, workers } = await renderApp(eight)
    expect(within(dock()).getByRole('button', { name: /Workers\s*8 running/ })).toBeTruthy()

    workers.update(
      'chief',
      eight.map((each) => ({ ...each, status: 'done' as const })),
    )
    await act(async () => undefined)
    expect(screen.getAllByRole('region', { name: 'Workers in this chat' })).toHaveLength(1)
    expect(within(dock()).getByRole('button', { name: '8 Workers finished' })).toBeTruthy()
    expect(within(conversation).queryByText(/Batch|Worker (finished|failed)/)).toBeNull()
    expect(conversation.querySelectorAll('.system-event')).toHaveLength(0)
  })

  it('adds nothing to the thread when a Worker from an earlier turn is reconciled', async () => {
    const earlier = worker('old', { title: 'Old sweep', agentId: 'chief', startedAt: iso(590_000) })
    const workers = fakeWorkers({ chief: [earlier] })
    const api = stubApi()
    api.openSession.mockImplementation(async () => [
      message('c0', 'user', 'Sweep the old branches.', 600_000),
      message('c0r', 'assistant', 'Sweeping.', 595_000),
      message('c1', 'user', 'Now fix the login test.', 60_000),
      message('c2', 'assistant', 'On it.', 58_000),
    ])
    render(
      <AssistantApp
        api={api}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
        workers={workers.api}
      />,
    )
    const conversation = await screen.findByRole('log', { name: 'Conversation' })
    await within(conversation).findByText('On it.')
    workers.update('chief', [{ ...earlier, status: 'done' }])
    await act(async () => undefined)

    expect(within(dock()).getByRole('button', { name: '1 Worker finished' })).toBeTruthy()
    expect(within(conversation).queryByText(/Old sweep|Worker/)).toBeNull()
    expect(conversation.querySelectorAll('.system-event')).toHaveLength(0)
  })
})

describe('Workers pane', () => {
  it("opens a Worker's own record and goes back to the bot's Workers", async () => {
    await renderApp()
    const opened = await openWorker(/Fix login test/)

    expect(within(opened).getByRole('heading', { name: 'Fix login test' })).toBeTruthy()
    const log = within(opened).getByRole('region', { name: 'Fix login test record' })
    expect(within(log).queryByText('Fix the flaky login test.')).toBeNull()
    expect(within(log).getByText(/^Working for /)).toBeTruthy()
    expect(within(log).getByText(/all 12 tests pass/)).toBeTruthy()

    fireEvent.click(within(opened).getByRole('button', { name: 'Back to Workers' }))
    expect(within(pane()).getByRole('heading', { name: 'Workers' })).toBeTruthy()
    expect(within(pane()).getByRole('heading', { name: 'Running' })).toBeTruthy()
    expect(within(pane()).getByRole('heading', { name: 'Finished' })).toBeTruthy()
    const toggle = within(pane()).getByRole('button', { name: 'Running' })
    fireEvent.click(toggle)
    expect(within(pane()).queryByRole('list', { name: 'Running Workers' })).toBeNull()
    expect(within(pane()).getByRole('list', { name: 'Finished Workers' })).toBeTruthy()
    fireEvent.click(toggle)
    const titles = (name: string) =>
      within(within(pane()).getByRole('list', { name }))
        .getAllByRole('button')
        .map((row) => row.textContent?.split('·')[0])
    expect(titles('Running Workers')).toEqual([expect.stringMatching(/^Fix login test/)])
    expect(titles('Finished Workers')).toEqual([expect.stringMatching(/^Research/)])
    const runningRow = within(
      within(pane()).getByRole('list', { name: 'Running Workers' }),
    ).getByRole('button')
    expect(runningRow.textContent).toMatch(/\d+s/)
    expect(runningRow.textContent).not.toContain('just now')
    const finishedRow = within(
      within(pane()).getByRole('list', { name: 'Finished Workers' }),
    ).getByRole('button')
    expect(finishedRow.textContent).toContain('just now')
  })

  it("reads a subagent Worker's conversation from its session", async () => {
    const { api } = await renderApp()
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    const finished = within(pane()).getByRole('list', { name: 'Finished Workers' })
    fireEvent.click(within(finished).getByRole('button', { name: /^Research/ }))
    const opened = pane()
    const log = await within(opened).findByRole('log', { name: 'Research conversation' })
    expect(within(log).getByText('Find three sources.')).toBeTruthy()
    expect(within(log).getByText('Here are three sources.')).toBeTruthy()
    expect(api.readSession).toHaveBeenCalledWith(RESEARCH)
  })

  it("reads a Worker's transcript once and not again when the Worker updates", async () => {
    const trace = worker('trace', {
      title: 'Trace job',
      agentId: 'chief',
      instruction: 'Trace the job.',
      engine: 'claude',
      transcriptConversation: 'conv-worker',
    })
    const { api, workers } = await renderApp([trace])
    const opened = await openWorker(/Trace job/)
    const log = await within(opened).findByRole('log', { name: 'Trace job conversation' })
    expect(within(log).getByText('Step one finished.')).toBeTruthy()
    const reads = () =>
      api.readSession.mock.calls.filter(([key]) => key === 'worker:conv-worker').length
    expect(reads()).toBe(1)

    workers.update('chief', [{ ...trace, updatedAt: iso(0), progress: 'Step two' }])
    await act(async () => undefined)

    expect(reads()).toBe(1)
    expect(within(log).getByText('Step one finished.')).toBeTruthy()
  })

  it('has one header row with one menu, no stacked chrome', async () => {
    await renderApp()
    const opened = await openWorker(/Fix login test/)
    expect(opened.querySelectorAll('header')).toHaveLength(1)
    expect(within(opened).getAllByRole('button', { name: 'Close Workers' })).toHaveLength(1)
    expect(within(opened).getAllByRole('button', { name: 'Worker actions' })).toHaveLength(1)
    const header = opened.querySelector('header')
    if (!header) throw new Error('no Worker pane header')
    expect(
      within(header).queryByRole('button', { name: /Full screen|Stop|Take control/ }),
    ).toBeNull()
  })

  it('turns the follow-up composer Stop into Stopping and back to Send when the Worker ends', async () => {
    const { workers } = await renderApp()
    const opened = await openWorker(/Fix login test/)
    const stop = within(opened).getByRole('button', { name: 'Stop' })
    expect(stop.dataset.variant).toBe('stop')
    expect(within(opened).getByRole('button', { name: 'Send' })).toBeTruthy()
    expect(within(opened).queryByRole('button', { name: 'Queue message' })).toBeNull()

    fireEvent.click(stop)
    await waitFor(() =>
      expect(workers.api.stop).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        workerId: 'fix',
      }),
    )
    const stopping = within(opened).getByRole('button', { name: 'Stopping…' })
    expect(stopping).toHaveProperty('disabled', true)
    expect(stopping.dataset.state).toBe('stopping')
    fireEvent.click(stopping)
    expect(workers.api.stop).toHaveBeenCalledTimes(1)

    workers.update('chief', [{ ...fixWorker, status: 'cancelled' }, researchWorker, heartbeat])
    expect(within(opened).queryByRole('button', { name: /^Stop/ })).toBeNull()
    expect(within(opened).getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('offers Stop again when the stop control fails', async () => {
    const { workers } = await renderApp()
    workers.api.stop.mockResolvedValueOnce({ ok: false, error: 'Stop failed: no control inbox' })
    const opened = await openWorker(/Fix login test/)
    fireEvent.click(within(opened).getByRole('button', { name: 'Stop' }))
    await waitFor(() =>
      expect(within(opened).getByRole('status').textContent).toBe('Stop failed: no control inbox'),
    )
    expect(within(opened).getByRole('button', { name: 'Stop' })).toHaveProperty('disabled', false)
  })

  it('shows no Stop in the composer for a Worker without the stop capability', async () => {
    await renderApp([{ ...fixWorker, capabilities: ['steer'] }, researchWorker])
    const opened = await openWorker(/Fix login test/)
    expect(within(opened).getByRole('textbox', { name: 'Send follow-up to worker' })).toBeTruthy()
    expect(within(opened).queryByRole('button', { name: /^Stop/ })).toBeNull()
    expect(within(opened).getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('goes back to Send when the Worker finishes on its own', async () => {
    const { workers } = await renderApp()
    const opened = await openWorker(/Fix login test/)
    expect(within(opened).getByRole('button', { name: 'Stop' })).toBeTruthy()
    workers.update('chief', [{ ...fixWorker, status: 'done' }, researchWorker, heartbeat])
    expect(within(opened).queryByRole('button', { name: /^Stop/ })).toBeNull()
    expect(within(opened).getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('sends a follow-up to the worker and clears the composer', async () => {
    const { workers } = await renderApp()
    const opened = await openWorker(/Fix login test/)
    const input = within(opened).getByRole('textbox', { name: 'Send follow-up to worker' })
    fireEvent.change(input, { target: { value: 'Also run the e2e suite.' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(workers.api.steer).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        workerId: 'fix',
        text: 'Also run the e2e suite.',
      }),
    )
    expect((input as HTMLTextAreaElement).value).toBe('')
  })

  it('takes control and stops from the header menu', async () => {
    const { workers } = await renderApp()
    const opened = await openWorker(/Fix login test/)
    const menu = async () => {
      fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
        key: 'Enter',
      })
      await act(async () => undefined)
    }

    await menu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Take control' }))
    await waitFor(() =>
      expect(within(opened).getByRole('status').textContent).toBe(
        'Attach on this computer: tmux attach -t jobs:fix',
      ),
    )
    expect(workers.api.takeControl).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'fix' })

    await menu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop' }))
    await waitFor(() =>
      expect(workers.api.stop).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'fix' }),
    )
  })
})

describe('Workers of a Classify Server bot', () => {
  const serverIndex: AssistantIndex = {
    ...index,
    server: { kind: 'connected' },
    agents: index.agents.map((row) => (row.id === 'chief' ? { ...row } : row)),
  }
  const serverWorker = (id: string, fields: Partial<WorkerView>) =>
    worker(id, {
      agentId: 'chief',
      where: { kind: 'unknown', label: 'Classify Server' },
      engine: 'claude',
      instruction: `Work on ${id}`,
      capabilities: ['steer', 'stop', 'rerun'],
      seen: true,
      stopRequested: false,
      ...fields,
    })
  const running = serverWorker('fix', { title: 'Fix login test', progress: 'Editing login.ts' })
  const fresh = serverWorker('docs', {
    title: 'Write docs',
    status: 'done',
    progress: 'Docs written',
    seen: false,
  })
  const overnight = serverWorker('audit', {
    title: 'Audit deps',
    status: 'failed',
    updatedAt: iso(8 * 60 * 60 * 1000),
    seen: false,
  })
  const seenBefore = serverWorker('lint', { title: 'Lint', status: 'done', seen: true })

  it('counts finished Workers from the seen flag, not from this window', async () => {
    await renderApp([running, fresh, overnight, seenBefore], serverIndex)
    expect(within(dock()).getByRole('button', { name: /Workers\s*1 running/ })).toBeTruthy()
    expect(within(dock()).getByRole('button', { name: '2 Workers finished' })).toBeTruthy()
  })

  it('dismisses finishes on the server and hides them once the rows say seen', async () => {
    const { workers } = await renderApp([running, fresh, overnight, seenBefore], serverIndex)
    fireEvent.click(within(dock()).getByRole('button', { name: 'Dismiss' }))
    expect(workers.api.dismiss.mock.calls.map(([input]) => input)).toEqual([
      { agentId: 'chief', workerId: 'docs' },
      { agentId: 'chief', workerId: 'audit' },
    ])
    expect(within(dock()).getByRole('button', { name: '2 Workers finished' })).toBeTruthy()
    workers.update('chief', [
      running,
      { ...fresh, seen: true },
      { ...overnight, seen: true },
      seenBefore,
    ])
    expect(within(dock()).queryByRole('button', { name: /finished/ })).toBeNull()
  })

  it('steers, stops and re-runs from the Worker pane, showing Stopping from the row', async () => {
    const { workers } = await renderApp([running, fresh], serverIndex)
    const opened = await openWorker(/Fix login test/)
    expect(within(opened).getByText('Running · Claude Code')).toBeTruthy()
    const input = within(opened).getByRole('textbox', { name: 'Send follow-up to worker' })
    fireEvent.change(input, { target: { value: 'Also run lint.' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(workers.api.steer).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        workerId: 'fix',
        text: 'Also run lint.',
      }),
    )

    workers.update('chief', [{ ...running, stopRequested: true }, fresh])
    expect(within(opened).getByRole('button', { name: 'Stopping…' })).toHaveProperty(
      'disabled',
      true,
    )
    workers.update('chief', [{ ...running, status: 'cancelled', stopRequested: true }, fresh])
    expect(within(opened).queryByRole('button', { name: /^Stop/ })).toBeNull()

    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
    expect(screen.queryByRole('menuitem', { name: 'Take control' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Re-run' }))
    await waitFor(() =>
      expect(workers.api.rerun).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'fix' }),
    )
  })

  it('stops a running Worker from the pane composer', async () => {
    const { workers } = await renderApp([running], serverIndex)
    const opened = await openWorker(/Fix login test/)
    fireEvent.click(within(opened).getByRole('button', { name: 'Stop' }))
    await waitFor(() =>
      expect(workers.api.stop).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        workerId: 'fix',
      }),
    )
  })

  it('shows only the device name on the chip, with the reason in the tooltip and the Worker pane', async () => {
    const placed = serverWorker('placed', {
      title: 'Deploy service',
      deviceId: 'dev-gpu',
      deviceName: 'GPU box',
      placement: 'pinned for this job',
      where: { kind: 'node', label: 'GPU box' },
    })
    const blockedPin = serverWorker('blocked-pin', {
      title: 'Backup check',
      status: 'waiting',
      deviceId: 'dev-laptop',
      deviceName: 'Laptop',
      placement: 'pinned to the workspace, but the device Laptop is revoked',
      capabilities: [],
    })
    await renderApp([placed, blockedPin], serverIndex)
    expect(within(dock()).getByText('GPU box')).toBeTruthy()
    expect(within(dock()).queryByText('pinned for this job')).toBeNull()
    expect(
      within(dock()).getByText('GPU box').closest('.worker-device-chip')?.getAttribute('title'),
    ).toBe('GPU box · pinned for this job')
    const blockedChip = within(dock()).getByText('Laptop').closest('.worker-device-chip')
    expect(blockedChip?.getAttribute('data-blocked')).toBe('true')
    expect(blockedChip?.textContent).toBe('Laptop')
    expect(blockedChip?.getAttribute('title')).toContain(
      'pinned to the workspace, but the device Laptop is revoked',
    )

    const opened = await openWorker(/Deploy service/)
    expect(within(opened).getByText('GPU box')).toBeTruthy()
    expect(within(opened).getByText('pinned for this job')).toBeTruthy()
  })

  it('shows no device chip for a Worker on the main device', async () => {
    const onMain = serverWorker('on-main', {
      title: 'Deploy release',
      deviceId: 'dev-primary',
      deviceName: 'Home server',
      placement: 'the main device',
      devicePrimary: true,
    })
    await renderApp([onMain], serverIndex)
    expect(within(dock()).queryByText('Home server')).toBeNull()
    const opened = await openWorker(/Deploy release/)
    expect(within(opened).queryByText('Home server')).toBeNull()
    expect(within(opened).queryByText('the main device')).toBeTruthy()
    expect(opened.querySelector('.worker-device-chip')).toBeNull()
  })

  it('starts a Worker from the app naming the bot, device and engine, disabling unavailable or signed-out engines', async () => {
    const { workers } = await renderApp([fresh], serverIndex)
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    expect(within(dialog).getByText('Runs under Chief')).toBeTruthy()
    expect(within(dialog).getByRole('radio', { name: /Automatic/ })).toBeTruthy()
    expect(within(dialog).getByRole('radio', { name: /Home server/ })).toBeTruthy()
    const gpuChoice = within(dialog).getByRole('radio', { name: /GPU box/ })
    const claudeChoice = within(dialog).getByRole('radio', { name: /Claude Code/ })
    const codexChoice = within(dialog).getByRole('radio', { name: /Codex/ })
    const grokChoice = within(dialog).getByRole('radio', { name: /Grok Build/ })

    expect(claudeChoice).toHaveProperty('disabled', false)
    expect(codexChoice).toHaveProperty('disabled', true)
    expect(codexChoice.textContent).toContain('Signed out on Classify Server')
    expect(grokChoice).toHaveProperty('disabled', true)
    expect(grokChoice.textContent).toContain('Not installed')

    const startButton = within(dialog).getByRole('button', { name: 'Start Worker' })
    expect(startButton).toHaveProperty('disabled', true)

    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run the integration tests' },
    })
    fireEvent.click(gpuChoice)
    expect(startButton).toHaveProperty('disabled', false)
    fireEvent.click(startButton)

    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run the integration tests',
        engine: 'claude',
        device: 'dev-gpu',
        folder: '~/work',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New Worker' })).toBeNull())
    expect(within(pane()).getByRole('heading', { name: 'Run the integration tests' })).toBeTruthy()
    expect(within(pane()).getByText('GPU box')).toBeTruthy()
    expect(within(pane()).getByText('pinned for this job')).toBeTruthy()
  })

  it("names this app's machine This Mac in New Worker and starts there on its daemon", async () => {
    const { workers } = await renderApp([fresh], serverIndex, {
      platform: 'darwin',
      startOptions: {
        ...defaultServerStartOptions,
        devices: [
          { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
          { id: 'dev-studio', name: 'Studio', kind: 'joined', self: true },
        ],
      },
    })
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    const mine = within(dialog).getByRole('radio', { name: /This Mac/ })
    expect(mine.textContent).toContain('Joined')
    expect(within(dialog).queryByRole('radio', { name: /Studio/ })).toBeNull()
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run the integration tests' },
    })
    fireEvent.click(mine)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))

    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run the integration tests',
        engine: 'claude',
        device: 'dev-studio',
        folder: '~/work',
      }),
    )
  })

  it('starts a Claude Worker on a chosen account, which keeps it on the primary', async () => {
    const { workers } = await renderApp([fresh], serverIndex, {
      startOptions: {
        ...defaultServerStartOptions,
        accounts: [
          { id: 'claude-a', label: 'Claude', signedIn: true },
          { id: 'claude-b', label: 'Claude 2', signedIn: true },
          { id: 'claude-c', label: 'Claude 3', signedIn: false },
        ],
      },
    })
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    const accounts = within(dialog).getByRole('radiogroup', { name: 'Claude account' })
    expect(within(accounts).getByRole('radio', { name: /Claude 3/ })).toHaveProperty(
      'disabled',
      true,
    )
    fireEvent.click(within(dialog).getByRole('radio', { name: /GPU box/ }))
    fireEvent.click(within(accounts).getByRole('radio', { name: /Claude 2/ }))
    expect(within(dialog).getByRole('radio', { name: /GPU box/ })).toHaveProperty('disabled', true)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run the integration tests' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))

    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run the integration tests',
        engine: 'claude',
        folder: '~/work',
        account: 'claude-b',
      }),
    )
  })

  it('disables starting when every engine from the server is signed out or unavailable', async () => {
    await renderApp([fresh], serverIndex, {
      startOptions: {
        devices: [{ id: 'dev-primary', name: 'Home server', kind: 'primary', self: false }],
        engines: [
          { id: 'claude', label: 'Claude Code', status: 'signed-out', reason: 'Signed out' },
          { id: 'codex', label: 'Codex', status: 'unavailable', reason: 'Not installed' },
        ],
        accounts: [],
        defaultDevice: 'dev-primary',
        defaultFolder: null,
      },
    })
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    expect(within(dialog).getByText('No Worker engine is ready on Classify Server.')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Try starting anyway' },
    })
    expect(within(dialog).getByRole('button', { name: 'Start Worker' })).toHaveProperty(
      'disabled',
      true,
    )
  })

  it('shows pstack load notes, hides the opt-out on joined and ssh targets, and keeps engine reasons', async () => {
    const startOptions: WorkerStartOptions = {
      ...defaultServerStartOptions,
      devices: [
        { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
        { id: 'dev-gpu', name: 'GPU box', kind: 'ssh', self: false },
        { id: 'dev-studio', name: 'Studio', kind: 'joined', self: false },
      ],
      engines: [
        { id: 'claude', label: 'Claude Code', status: 'ready' },
        { id: 'claude-sdk', label: 'Claude Agent SDK', status: 'ready' },
        { id: 'codex', label: 'Codex', status: 'ready' },
        { id: 'grok', label: 'Grok Build', status: 'unavailable', reason: 'Not installed' },
      ],
      pstack: {
        engines: ['claude', 'claude-code', 'claude-sdk'],
        primaryOnly: true,
        version: '0.15.51',
      },
    }
    const { workers } = await renderApp([fresh], serverIndex, { startOptions })
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    const claudeChoice = within(dialog).getByRole('radio', { name: /Claude Code/ })
    expect(claudeChoice.textContent).toContain('Ready')
    expect(claudeChoice.textContent).toContain(
      'Loads pstack 0.15.51 and prepends /pstack:poteto-mode by default',
    )
    expect(within(dialog).getByRole('radio', { name: /Claude Agent SDK/ }).textContent).toContain(
      'Loads pstack 0.15.51 and prepends /pstack:poteto-mode by default',
    )
    const codexChoice = within(dialog).getByRole('radio', { name: /Codex/ })
    expect(codexChoice.textContent).toContain('pstack not supported for this engine')
    const grokChoice = within(dialog).getByRole('radio', { name: /Grok Build/ })
    expect(grokChoice.textContent).toContain('Not installed')
    expect(grokChoice.textContent).toContain('pstack not supported for this engine')

    expect(
      within(dialog).getByRole('checkbox', { name: 'Load pstack and poteto-mode' }),
    ).toHaveProperty('checked', true)
    fireEvent.click(codexChoice)
    expect(
      within(dialog).queryByRole('checkbox', { name: 'Load pstack and poteto-mode' }),
    ).toBeNull()
    fireEvent.click(claudeChoice)
    expect(
      within(dialog).getByRole('checkbox', { name: 'Load pstack and poteto-mode' }),
    ).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run checks' },
    })

    const gpuChoice = within(dialog).getByRole('radio', { name: /GPU box/ })
    fireEvent.click(gpuChoice)
    expect(
      within(dialog).queryByRole('checkbox', { name: 'Load pstack and poteto-mode' }),
    ).toBeNull()
    expect(within(dialog).getByText('pstack is unavailable on this device')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('radio', { name: /Studio/ }))
    expect(
      within(dialog).queryByRole('checkbox', { name: 'Load pstack and poteto-mode' }),
    ).toBeNull()
    expect(within(dialog).getByText('pstack is unavailable on this device')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run checks',
        engine: 'claude',
        device: 'dev-studio',
        folder: '~/work',
      }),
    )
  })

  it('unchecks the pstack default on the primary target and sends withoutPstack true', async () => {
    const { workers } = await renderApp([fresh], serverIndex, {
      startOptions: {
        ...defaultServerStartOptions,
        pstack: {
          engines: ['claude', 'claude-code', 'claude-sdk'],
          primaryOnly: true,
          version: '0.15.51',
        },
      },
    })
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /Home server/ }))
    const toggle = within(dialog).getByRole('checkbox', {
      name: 'Load pstack and poteto-mode',
    }) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    expect(toggle.checked).toBe(false)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run checks' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))

    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run checks',
        engine: 'claude',
        device: 'dev-primary',
        folder: '~/work',
        withoutPstack: true,
      }),
    )
  })

  it('keeps the automatic target eligible for the default-on pstack opt-out', async () => {
    const { workers } = await renderApp([fresh], serverIndex, {
      startOptions: {
        ...defaultServerStartOptions,
        pstack: {
          engines: ['claude', 'claude-code', 'claude-sdk'],
          primaryOnly: true,
          version: '0.15.51',
        },
      },
    })
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    const toggle = within(dialog).getByRole('checkbox', {
      name: 'Load pstack and poteto-mode',
    }) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run checks' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))

    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run checks',
        engine: 'claude',
        folder: '~/work',
        withoutPstack: true,
      }),
    )
  })

  it('hides pstack controls and omits withoutPstack without server metadata', async () => {
    const { workers } = await renderApp([fresh], serverIndex)
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'New Worker' }))

    const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    expect(within(dialog).queryByText(/pstack/i)).toBeNull()
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Run checks' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))

    await waitFor(() =>
      expect(workers.api.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Run checks',
        engine: 'claude',
        folder: '~/work',
      }),
    )
  })

  it('takes control of and releases a server Worker terminal from the pane', async () => {
    const liveServer = serverWorker('live-term', {
      title: 'Build container',
      deviceId: 'dev-gpu',
      deviceName: 'GPU box',
      placement: 'pinned for this job',
      attach: { kind: 'tmux', target: 'maru-runs:live-term' },
      serverTerminal: true,
      capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
    })
    await renderApp([liveServer], serverIndex)
    const opened = await openWorker(/Build container/)

    const terminalTab = within(opened).getByRole('radio', { name: 'Terminal' })
    expect(terminalTab).toHaveProperty('disabled', false)
    fireEvent.click(terminalTab)
    const terminal = await within(opened).findByRole('region', {
      name: 'Terminal for Build container',
    })
    expect(terminal.dataset.serverWorker).toBe('live-term')
    expect(terminal.dataset.control).toBe('watching')

    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Take control' }))
    await waitFor(() =>
      expect(serverTerminalModes).toHaveBeenLastCalledWith('live-term', 'control'),
    )

    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Release' }))
    await waitFor(() =>
      expect(serverTerminalModes).toHaveBeenLastCalledWith('live-term', 'watching'),
    )
  })

  it('shows each Worker status label and respects every capability flag', async () => {
    const cases: readonly {
      id: string
      status: WorkerView['status']
      stale?: boolean
      expected: string
    }[] = [
      { id: 's-queued', status: 'queued', expected: 'Queued' },
      { id: 's-running', status: 'running', expected: 'Running' },
      { id: 's-waiting', status: 'waiting', expected: 'Waiting' },
      { id: 's-blocked', status: 'blocked', expected: 'Blocked' },
      { id: 's-done', status: 'done', expected: 'Done' },
      { id: 's-failed', status: 'failed', expected: 'Failed' },
      { id: 's-cancelled', status: 'cancelled', expected: 'Stopped' },
      { id: 's-stale', status: 'stale', stale: true, expected: 'No recent update' },
    ]
    const list = cases.map((entry) =>
      serverWorker(entry.id, {
        title: `Status ${entry.id}`,
        status: entry.status,
        stale: entry.stale ?? false,
        seen: false,
        capabilities:
          entry.id === 's-running'
            ? ['steer', 'stop', 'rerun', 'takeControl', 'release', 'open']
            : [],
        links: entry.id === 's-running' ? { url: 'https://example.com/run/1' } : undefined,
        ...(entry.id === 's-running'
          ? {
              attach: { kind: 'tmux' as const, target: 'maru-runs:s-running' },
              serverTerminal: true,
            }
          : {}),
      }),
    )
    await renderApp(list, serverIndex)
    fireEvent.click(within(dock()).getByRole('button', { name: /4 Workers finished/ }))
    for (const entry of cases) {
      fireEvent.click(
        within(pane()).getByRole('button', { name: new RegExp(`Status ${entry.id}`) }),
      )
      expect(within(pane()).getByText(`${entry.expected} · Claude Code`)).toBeTruthy()
      if (entry.id === 's-running') {
        expect(
          within(pane()).getByRole('textbox', { name: 'Send follow-up to worker' }),
        ).toBeTruthy()
        expect(within(pane()).getByRole('button', { name: 'Stop' })).toBeTruthy()
        fireEvent.keyDown(within(pane()).getByRole('button', { name: 'Worker actions' }), {
          key: 'Enter',
        })
        await act(async () => undefined)
        expect(screen.getByRole('menuitem', { name: 'Take control' })).toBeTruthy()
        expect(screen.getByRole('menuitem', { name: 'Release' })).toBeTruthy()
        expect(screen.getByRole('menuitem', { name: 'Re-run' })).toBeTruthy()
        expect(screen.getByRole('menuitem', { name: 'Open link' })).toBeTruthy()
        expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeTruthy()
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      } else {
        expect(
          within(pane()).queryByRole('textbox', { name: 'Send follow-up to worker' }),
        ).toBeNull()
        expect(within(pane()).queryByRole('button', { name: /^Stop/ })).toBeNull()
        fireEvent.keyDown(within(pane()).getByRole('button', { name: 'Worker actions' }), {
          key: 'Enter',
        })
        await act(async () => undefined)
        expect(screen.queryByRole('menuitem', { name: 'Take control' })).toBeNull()
        expect(screen.queryByRole('menuitem', { name: 'Release' })).toBeNull()
        expect(screen.queryByRole('menuitem', { name: 'Re-run' })).toBeNull()
        expect(screen.queryByRole('menuitem', { name: 'Open link' })).toBeNull()
        expect(screen.queryByRole('menuitem', { name: 'Stop' })).toBeNull()
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      }
      fireEvent.click(within(pane()).getByRole('button', { name: 'Back to Workers' }))
    }
  })

  it('keeps two server bots docks isolated to their own Workers', async () => {
    const twoServerBots: AssistantIndex = {
      ...index,
      server: { kind: 'connected' },
      agents: index.agents.map((row) => ({ ...row })),
    }
    const chiefJob = serverWorker('chief-only', {
      agentId: 'chief',
      title: 'Chief server job',
      deviceId: 'dev-primary',
      deviceName: 'Home server',
      placement: 'the main device',
      devicePrimary: true,
    })
    const writerJob = serverWorker('writer-only', {
      agentId: 'writer',
      title: 'Writer server job',
      deviceName: 'GPU box',
      placement: 'pinned for this job',
    })
    await renderApp([chiefJob], twoServerBots, { writer: [writerJob] })

    expect(within(dock()).getByRole('button', { name: /Chief server job/ })).toBeTruthy()
    expect(within(dock()).queryByText('Home server')).toBeNull()
    expect(within(dock()).queryByText('Writer server job')).toBeNull()
    expect(outsideRoster('Writer server job')).toEqual([])

    switchTo(/Writer/)
    await screen.findByText('Outline the essay.')
    expect(within(dock()).getByRole('button', { name: /Writer server job/ })).toBeTruthy()
    expect(within(dock()).getByText('GPU box')).toBeTruthy()
    expect(within(dock()).queryByText('Chief server job')).toBeNull()
    expect(outsideRoster('Chief server job')).toEqual([])
  })

  it('shows each pstack state, never calls loaded active, and ignores absent or unknown state', async () => {
    const active = serverWorker('pstack-active', {
      title: 'Active pstack',
      pstack: { state: 'active', version: '0.15.51', entry: 'default' },
    })
    const { workers } = await renderApp([active], serverIndex)
    const opened = await openWorker(/Active pstack/)
    expect(within(opened).getByText('pstack 0.15.51 active · default entry')).toBeTruthy()

    workers.update('chief', [
      { ...active, pstack: { state: 'active', version: '0.15.51', entry: 'explicit' } },
    ])
    expect(within(opened).getByText('pstack 0.15.51 active · explicit entry')).toBeTruthy()

    workers.update('chief', [{ ...active, pstack: { state: 'loaded', version: '0.15.51' } }])
    const loaded = within(opened).getByText(
      'pstack 0.15.51 loaded · skill invocation not confirmed',
    )
    expect(loaded.textContent).not.toMatch(/\bactive\b/i)

    workers.update('chief', [
      { ...active, pstack: { state: 'missing', reason: 'pstack plugin not installed' } },
    ])
    expect(within(opened).getByText('pstack missing · pstack plugin not installed')).toBeTruthy()

    workers.update('chief', [
      { ...active, pstack: { state: 'unsupported', reason: 'engine codex' } },
    ])
    expect(within(opened).getByText('pstack unsupported · engine codex')).toBeTruthy()

    workers.update('chief', [{ ...active, pstack: { state: 'disabled', reason: 'withoutPstack' } }])
    const disabled = within(opened).getByText('Started without pstack')
    expect(disabled.textContent).not.toContain('unsupported')

    workers.update('chief', [{ ...active, pstack: undefined }])
    expect(opened.querySelector('.worker-pane-pstack')).toBeNull()
    expect(within(opened).getByRole('heading', { name: 'Active pstack' })).toBeTruthy()

    workers.update('chief', [{ ...active, pstack: { state: 'future' } as unknown as WorkerPstack }])
    expect(opened.querySelector('.worker-pane-pstack')).toBeNull()
    expect(within(opened).getByRole('textbox', { name: 'Send follow-up to worker' })).toBeTruthy()
  })

  it('shows the pstack row only for local-agent and terminal Workers', async () => {
    const pstack: WorkerPstack = { state: 'active', version: '0.15.51', entry: 'default' }
    const terminal = serverWorker('pstack-terminal', {
      title: 'Terminal pstack',
      kind: 'terminal',
      pstack,
    })
    const command = serverWorker('pstack-command', {
      title: 'Command pstack',
      kind: 'command',
      pstack,
    })
    await renderApp([terminal, command], serverIndex)

    const terminalPane = await openWorker(/Terminal pstack/)
    expect(within(terminalPane).getByText('pstack 0.15.51 active · default entry')).toBeTruthy()
    fireEvent.click(within(terminalPane).getByRole('button', { name: 'Back to Workers' }))

    const commandPane = await openWorker(/Command pstack/)
    expect(commandPane.querySelector('.worker-pane-pstack')).toBeNull()
  })

  it('refreshes the pstack state after Re-run replaces the Worker', async () => {
    const rerunWorker = serverWorker('rerun-pstack', {
      title: 'Rerun pstack',
      pstack: { state: 'loaded', version: '0.15.51' },
    })
    const { workers } = await renderApp([rerunWorker], serverIndex)
    const opened = await openWorker(/Rerun pstack/)
    expect(
      within(opened).getByText('pstack 0.15.51 loaded · skill invocation not confirmed'),
    ).toBeTruthy()

    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Re-run' }))
    await waitFor(() =>
      expect(workers.api.rerun).toHaveBeenCalledWith({
        agentId: 'chief',
        workerId: 'rerun-pstack',
      }),
    )
    workers.update('chief', [
      {
        ...rerunWorker,
        pstack: { state: 'active', version: '0.15.51', entry: 'explicit' },
      },
    ])
    expect(within(opened).getByText('pstack 0.15.51 active · explicit entry')).toBeTruthy()
  })

  it('names a DeepSeek Harness Worker, shows its server model, and keeps loaded pstack distinct', async () => {
    const dsh = serverWorker('dsh-worker', {
      title: 'DeepSeek review',
      engine: 'dsh',
      model: 'deepseek-v4',
      pstack: { state: 'loaded', version: '0.15.51' },
    })
    await renderApp([dsh], serverIndex)
    expect(within(dock()).getByRole('button', { name: /DeepSeek review/ }).textContent).toContain(
      'DeepSeek Harness · deepseek-v4',
    )
    const opened = await openWorker(/DeepSeek review/)
    expect(within(opened).getByText('Running · DeepSeek Harness · deepseek-v4')).toBeTruthy()
    const pstack = opened.querySelector('.worker-pane-pstack')
    expect(pstack?.getAttribute('data-state')).toBe('loaded')
    expect(pstack?.textContent).toBe('pstack 0.15.51 loaded · skill invocation not confirmed')
    expect(pstack?.textContent).not.toContain('active')
  })

  it('shows a DeepSeek Harness launch error from the server in the Worker pane', async () => {
    const error =
      'DeepSeek Harness 0.4.0-rc.2 needs Node.js ^24.22.3 || >=26.13.1; this server runs Node.js v25.0.0.'
    const failed = serverWorker('dsh-failed', {
      title: 'DeepSeek failed',
      engine: 'dsh',
      status: 'failed',
      progress: error,
      seen: false,
      updatedAt: iso(1000),
    })
    await renderApp([failed], serverIndex)
    fireEvent.click(within(dock()).getByRole('button', { name: '1 Worker finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: /DeepSeek failed/ }))
    expect(await within(pane()).findByText(error)).toBeTruthy()
  })
})

describe('A terminal Worker in the Workers pane', () => {
  const key = 'run/local/fix' as SessionKey
  const fixTranscript = {
    ...fixWorker,
    transcript: [
      { kind: 'user' as const, text: 'Fix the flaky login test.' },
      { kind: 'tool' as const, tool: 'Bash', title: 'Bash Run tests', status: 'error' as const },
      { kind: 'assistant' as const, text: 'Found the race; all 12 tests pass now.' },
    ],
  }

  const located = (id: string): LocatedRun => ({
    id: id as LocatedRun['id'],
    key: `run/local/${id}` as SessionKey,
    location: 'local' as LocationId,
    name: id,
    state: 'running',
    startedAt: now,
    endedAt: null,
    lastActivityAt: now,
    lastLine: null,
    resultFirstLine: null,
    reported: false,
    live: true,
    engine: 'claude-code',
    ownerSession: null,
    notifyComplete: false,
  })
  const liveRuns = [located('other'), located('fix')]

  afterEach(async () => {
    await withRuns([])
    Reflect.deleteProperty(window, 'classify')
  })

  async function withRuns(runs: readonly LocatedRun[]) {
    Object.assign(window, {
      classify: {
        runs: {
          list: vi.fn(async () => ({
            locations: [],
            terminals: [],
            runs,
          })),
          onChanged: () => () => undefined,
        },
      },
    })
    await act(async () => {
      refreshRuns()
      await Promise.resolve()
    })
  }

  const menu = async (opened: HTMLElement) => {
    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
  }

  const terminalTab = (opened: HTMLElement) =>
    waitFor(() => {
      const radio = within(opened).getByRole('radio', { name: 'Terminal' })
      expect(radio).toHaveProperty('disabled', false)
      return radio
    })

  it('opens on the record view, and Take control and Release switch to the live terminal', async () => {
    const { workers } = await renderApp()
    await withRuns(liveRuns)
    const opened = await openWorker(/Fix login test/)

    expect(within(opened).getByRole('radio', { name: 'Conversation' })).toHaveProperty(
      'disabled',
      false,
    )
    const log = within(opened).getByRole('region', { name: 'Fix login test record' })
    expect(within(log).getByText(/all 12 tests pass/)).toBeTruthy()
    fireEvent.click(await terminalTab(opened))
    const terminal = await within(opened).findByRole('region', {
      name: 'Terminal for Fix login test',
    })
    expect(terminal.dataset.session).toBe(key)
    expect(within(opened).getByText('Running · Claude Code')).toBeTruthy()
    expect(within(opened).getByRole('textbox', { name: 'Send follow-up to worker' })).toBeTruthy()

    await menu(opened)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Take control' }))
    await waitFor(() => expect(terminalControl).toHaveBeenCalledWith(key, 'control'))
    expect(workers.api.takeControl).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'fix' })

    await menu(opened)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Release' }))
    await waitFor(() =>
      expect(workers.api.release).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'fix' }),
    )
    expect(terminalControl).toHaveBeenLastCalledWith(key, 'watching')
  })

  it("shows the agent's own conversation as the bot's turn and remembers a switch to Terminal", async () => {
    const { workers } = await renderApp()
    await withRuns(liveRuns)
    workers.update('chief', [fixTranscript, researchWorker, heartbeat])
    const opened = await openWorker(/Fix login test/)

    const log = within(opened).getByRole('log', { name: 'Fix login test conversation' })
    expect(within(log).getByText('Fix the flaky login test.')).toBeTruthy()
    expect(await within(log).findByText('Found the race; all 12 tests pass now.')).toBeTruthy()
    expect(within(log).queryByText('Thinking…')).toBeNull()
    fireEvent.click(within(log).getByRole('button', { name: 'Worked' }))
    expect(
      within(log).getByRole('button', { name: 'Ran a command' }).getAttribute('aria-description'),
    ).toBe('Failed')
    expect(within(log).getByText('Run tests')).toBeTruthy()

    fireEvent.click(await terminalTab(opened))
    expect(within(opened).getByRole('region', { name: 'Terminal for Fix login test' })).toBeTruthy()
    expect(localStorage.getItem('maru.worker.view.v1')).toBe('terminal')

    fireEvent.click(within(opened).getByRole('button', { name: 'Back to Workers' }))
    fireEvent.click(within(pane()).getByRole('button', { name: /Fix login test/ }))
    expect(within(pane()).getByRole('region', { name: 'Terminal for Fix login test' })).toBeTruthy()
  })

  it('shows the live step and no second thinking row while the Worker is at work', async () => {
    const { workers } = await renderApp()
    await withRuns(liveRuns)
    workers.update('chief', [
      { ...fixWorker, transcript: [{ kind: 'tool', tool: 'Bash', title: 'Bash npm test' }] },
    ])
    const opened = await openWorker(/Fix login test/)
    const log = within(opened).getByRole('log', { name: 'Fix login test conversation' })
    expect(within(log).queryByText('Thinking…')).toBeNull()
    expect(within(log).getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe(
      'true',
    )
    const steps = within(log).getByRole('list', { name: 'Steps' })
    const command = within(steps).getByRole('button', { name: 'Running a command' })
    expect(within(steps).getByText('npm test')).toBeTruthy()
    expect(command.getAttribute('aria-description')).toBe('In progress')
  })

  it('keeps terminal instructions accessible without a visible footer', async () => {
    setWorkerViewMode('terminal')
    await renderApp()
    await withRuns([located('other')])
    const opened = await openWorker(/Fix login test/)
    const log = await within(opened).findByRole('region', { name: 'Fix login test record' })
    expect(within(log).getByText(/all 12 tests pass/)).toBeTruthy()

    const tab = within(opened).getByRole('radio', { name: 'Terminal' })
    expect(tab).toHaveProperty('disabled', true)
    const hint = document.getElementById(tab.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toBe(
      'Add this computer as a location in Settings → Workspaces to watch this terminal, or run tmux attach -t jobs:fix there.',
    )
    expect(opened.contains(hint)).toBe(true)
    expect(hint?.hidden).toBe(true)
  })

  it('treats a Worker as finished once its run has no tmux window, whatever its record says', async () => {
    await renderApp()
    await withRuns([{ ...located('fix'), live: false, state: 'stopped' }])
    await waitFor(() =>
      expect(within(dock()).getByRole('button', { name: '2 Workers finished' })).toBeTruthy(),
    )
    fireEvent.click(within(dock()).getByRole('button', { name: '2 Workers finished' }))
    fireEvent.click(within(pane()).getByRole('button', { name: /Fix login test/ }))
    expect(within(pane()).getByText('Done · Claude Code')).toBeTruthy()
  })
})

describe('Worker record transcript output and links', () => {
  const openExternal = vi.fn(async () => true)

  beforeEach(() => {
    resetWorkspaceState()
    openExternal.mockClear()
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        browser: {
          openExternal,
          defaultBrowserName: async () => 'Chrome',
          historyList: async () => [],
          onHistoryChange: () => () => undefined,
          onAppShortcut: () => () => undefined,
          onDownload: () => () => undefined,
          onGuestCrashed: () => () => undefined,
        },
        clipboard: {
          writeText: vi.fn(async () => undefined),
          readText: vi.fn(async () => ''),
        },
        runs: {
          onChanged: () => () => undefined,
          list: async () => {
            throw new Error('unused')
          },
        },
      },
    })
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'classify')
  })

  const reportWorker = (fields: Partial<WorkerView> = {}) =>
    worker('report', {
      title: 'Release report',
      agentId: 'chief',
      instruction: 'Summarize the release checks.',
      engine: 'claude',
      output: [
        '## Checks',
        '',
        '**All 12 tests pass.**',
        '',
        '- lint',
        '- unit tests',
        '',
        '| Suite | Result |',
        '| --- | --- |',
        '| unit | pass |',
        '| e2e | pass |',
        '',
        'Run `npm test` locally.',
        '',
        '```text',
        '12 passing',
        '```',
        '',
        'Read the [release notes](https://example.com/notes).',
      ].join('\n'),
      capabilities: ['steer', 'stop', 'open'],
      links: { url: 'https://example.com/run/1', prUrl: 'https://example.com/pull/2' },
      ...fields,
    })

  const browserPanes = () =>
    listPanes(getWorkspaceState().tree).filter((pane) => pane.kind === 'browser')

  const openReport = async (workerFields: Partial<WorkerView> = {}) => {
    await renderApp([reportWorker(workerFields), researchWorker, heartbeat])
    const opened = await openWorker(/Release report/)
    return within(opened).getByRole('region', { name: 'Release report record' })
  }

  it('renders the output as Markdown with a GFM table', async () => {
    const log = await openReport()
    await waitFor(() => {
      if (log.querySelector('.worker-transcript-output .markdown') === null) {
        throw new Error('waiting for Markdown output')
      }
    })
    const markdown = log.querySelector('.worker-transcript-output .markdown')
    if (!(markdown instanceof HTMLElement)) throw new Error('expected Markdown output')
    expect(within(markdown).getByRole('heading', { name: 'Checks' }).tagName).toBe('H2')
    expect(within(markdown).getByText('All 12 tests pass.').tagName).toBe('STRONG')
    expect(
      within(markdown)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['lint', 'unit tests'])
    const table = markdown.querySelector('.markdown-table table')
    if (!(table instanceof HTMLElement)) throw new Error('expected a table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Suite', 'Result'])
    expect(
      within(table)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['unit', 'pass', 'e2e', 'pass'])
    expect(markdown.querySelector('p code')?.textContent).toBe('npm test')
    expect(markdown.querySelector('pre code')?.textContent).toBe('12 passing\n')
    expect(log.querySelector('pre.worker-transcript-output')).toBeNull()
  })

  it('opens Markdown and bare links in the output in the browser pane', async () => {
    const log = await openReport({
      output:
        'See the [release notes](https://example.com/notes).\n\nBare link: https://example.com/raw-log',
    })
    const notes = await within(log).findByRole('link', { name: 'release notes' })
    const raw = within(log).getByRole('link', { name: 'https://example.com/raw-log' })
    expect(notes.getAttribute('target')).toBeNull()
    expect(raw.getAttribute('target')).toBeNull()
    fireEvent.click(notes)
    fireEvent.click(raw)
    expect(openExternal).not.toHaveBeenCalled()
    expect(browserPanes().map((pane) => pane.ref)).toEqual([
      'https://example.com/notes',
      'https://example.com/raw-log',
    ])
  })

  it('opens links list items in the browser pane and routes modifier clicks to Aside', async () => {
    const log = await openReport()
    const list = log.querySelector('.worker-transcript-links')
    if (!(list instanceof HTMLElement)) throw new Error('expected the links list')
    const pull = within(list).getByRole('link', { name: 'https://example.com/pull/2' })
    const run = within(list).getByRole('link', { name: 'https://example.com/run/1' })
    expect(pull.getAttribute('target')).toBeNull()
    expect(run.getAttribute('target')).toBeNull()

    fireEvent.contextMenu(pull)
    expect(await screen.findByText('Open in browser pane')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    fireEvent.click(pull, { shiftKey: true })
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/pull/2')
    expect(browserPanes()).toHaveLength(0)

    openExternal.mockClear()
    fireEvent.click(run)
    expect(openExternal).not.toHaveBeenCalled()
    expect(browserPanes().map((pane) => pane.ref)).toEqual(['https://example.com/run/1'])
  })

  it('opens the Worker menu link in the browser pane', async () => {
    await renderApp([reportWorker(), researchWorker, heartbeat])
    const opened = await openWorker(/Release report/)
    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Worker actions' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open link' }))
    expect(openExternal).not.toHaveBeenCalled()
    expect(browserPanes().map((pane) => pane.ref)).toEqual(['https://example.com/run/1'])
  })

  const progressReportText = [
    '## Evaluation report',
    '',
    'Compared **three** checkpoints on the validation split.',
    '',
    '모델 | F1 | Recall',
    'checkpoint-40 | 0.883 | 0.91',
    'checkpoint-32 | 0.871 | 0.90',
    '',
    'See the [results](https://example.com/eval/report).',
  ].join('\n')

  const progressWorker = (progress: string, fields: Partial<WorkerView> = {}) =>
    worker('progress-report', {
      title: 'Release report',
      agentId: 'chief',
      instruction: 'Summarize the release checks.',
      engine: 'claude',
      progress,
      capabilities: ['steer', 'stop', 'open'],
      links: { url: 'https://example.com/run/1', prUrl: 'https://example.com/pull/2' },
      ...fields,
    })

  const openProgress = async (progress: string, fields: Partial<WorkerView> = {}) => {
    await renderApp([progressWorker(progress, fields), researchWorker, heartbeat])
    const opened = await openWorker(/Release report/)
    return within(opened).getByRole('region', { name: 'Release report record' })
  }

  it('renders a multi-line progress report as Markdown with a delimiter-less pipe table', async () => {
    const log = await openProgress(progressReportText)
    await waitFor(() => {
      if (log.querySelector('.worker-transcript-output .markdown') === null) {
        throw new Error('waiting for Markdown progress')
      }
    })
    const markdown = log.querySelector('.worker-transcript-output .markdown')
    if (!(markdown instanceof HTMLElement)) throw new Error('expected Markdown progress')
    expect(within(markdown).getByRole('heading', { name: 'Evaluation report' }).tagName).toBe('H2')
    expect(markdown.querySelector('strong')?.textContent).toBe('three')
    expect(markdown.querySelectorAll('p').length).toBeGreaterThanOrEqual(2)
    expect(markdown.querySelectorAll('br')).toHaveLength(0)
    const table = markdown.querySelector('.markdown-table table')
    if (!(table instanceof HTMLElement)) throw new Error('expected a table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['모델', 'F1', 'Recall'])
    expect(
      within(table)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['checkpoint-40', '0.883', '0.91', 'checkpoint-32', '0.871', '0.90'])
    expect(within(log).queryByText('Summarize the release checks.')).toBeNull()
    expect(log.querySelector('.message')).toBeNull()
    expect(log.querySelector('.worker-transcript-worked')).not.toBeNull()
    expect(log.querySelector('.worker-transcript-links')).not.toBeNull()
    expect(log.querySelector('.worker-transcript-meta')).toBeNull()
    expect(log.querySelector('.worker-transcript-note')).toBeNull()
  })

  it('keeps a short single-line progress update as a plain note', async () => {
    const log = await openProgress('Editing login.ts')
    expect(log.querySelector('.worker-transcript-note')?.textContent).toBe('Editing login.ts')
    expect(log.querySelector('.worker-transcript-output')).toBeNull()
    expect(log.querySelector('.markdown')).toBeNull()
  })

  it('opens links in a Markdown progress report in the browser pane', async () => {
    const log = await openProgress(
      [
        '## Links',
        '',
        'Read the [evaluation report](https://example.com/eval/report).',
        '',
        'Raw log: https://example.com/eval/raw',
      ].join('\n'),
    )
    const report = await within(log).findByRole('link', { name: 'evaluation report' })
    const raw = within(log).getByRole('link', { name: 'https://example.com/eval/raw' })
    expect(report.getAttribute('target')).toBeNull()
    expect(raw.getAttribute('target')).toBeNull()
    fireEvent.click(report)
    fireEvent.click(raw)
    expect(openExternal).not.toHaveBeenCalled()
    expect(browserPanes().map((pane) => pane.ref)).toEqual([
      'https://example.com/eval/report',
      'https://example.com/eval/raw',
    ])
  })

  it('does not turn ordinary prose with a pipe into a table', async () => {
    const log = await openProgress('## Notes\n\nUse the pipe | to split fields.')
    await waitFor(() => {
      if (log.querySelector('.worker-transcript-output .markdown') === null) {
        throw new Error('waiting for Markdown progress')
      }
    })
    const markdown = log.querySelector('.worker-transcript-output .markdown')
    if (!(markdown instanceof HTMLElement)) throw new Error('expected Markdown progress')
    expect(markdown.querySelector('table')).toBeNull()
    expect(within(markdown).getByText('Use the pipe | to split fields.')).toBeTruthy()
  })

  it('shows the full progress report while a live Worker also reports activity', async () => {
    const log = await openProgress(progressReportText, { activity: 'Writing eval/report.md' })
    await waitFor(() => {
      if (log.querySelector('.worker-transcript-output .markdown table') === null) {
        throw new Error('waiting for the progress report table')
      }
    })
    expect(within(log).getByRole('heading', { name: 'Evaluation report' })).toBeTruthy()
    expect(within(dock()).getByText('Writing eval/report.md')).toBeTruthy()
  })
})

describe('Workers belong to their bot', () => {
  it("keeps the open Worker tab on a bot switch and shows only the new bot's Workers", async () => {
    await renderApp()
    expect(screen.getByRole('button', { name: 'Computer in use · Show preview' })).toBeTruthy()
    await openWorker(/Fix login test/)

    switchTo(/Writer/)
    const writerLog = await screen.findByRole('log', { name: 'Conversation' })
    await within(writerLog).findByText('Outline the essay.')

    expect(screen.getByRole('complementary', { name: 'Workers' })).toBeTruthy()
    expect(within(pane()).getByRole('heading', { name: 'Fix login test' })).toBeTruthy()
    expect(within(dock()).getByRole('button', { name: '1 Worker finished' })).toBeTruthy()

    switchTo(/Chief/)
    await within(await screen.findByRole('log', { name: 'Conversation' })).findByText(
      'On it with two Workers.',
    )
    expect(screen.getByRole('complementary', { name: 'Workers' })).toBeTruthy()
  })
})

describe('Workers in a team chat', () => {
  it("lists every member's Workers with owner avatars and routes actions to the owner bot", async () => {
    const teamId = 'team-launch'
    const teamKey = teamSessionKey('chief', teamId)
    const writerSeat = seatSessionKey('writer', teamId)
    const scoutSeat = seatSessionKey('scout', teamId)
    const team: ServerTeam = {
      id: teamId,
      name: 'Launch team',
      coordinatorId: 'chief',
      memberIds: ['chief', 'writer', 'scout'],
      sessionKey: teamKey,
      createdAt: now - 120_000,
      updatedAt: now - 10_000,
      backend: SERVER_TEAM,
      seatKeys: { writer: writerSeat, scout: scoutSeat },
    }
    seedBotTeams([team])

    const teamIndex: AssistantIndex = {
      server: { kind: 'connected' },
      agents: [
        agent('chief', 'Chief', true),
        agent('writer', 'Writer', false),
        agent('scout', 'Scout', false),
      ],
      sessions: [
        session(CHIEF, 'chief', 'Chief desk'),
        session(WRITER, 'writer', 'Writer desk'),
        session('agent:scout:main', 'scout', 'Scout desk'),
        session(teamKey, 'chief', 'Launch team'),
      ],
      routines: [],
      serverTeams: [team],
    }
    const leadWorker = worker('w-lead', {
      title: 'Lead release check',
      agentId: 'chief',
      teamId,
      engine: 'claude',
      progress: 'Checking CI',
      startedAt: iso(90_000),
      updatedAt: iso(1_000),
      capabilities: ['steer', 'stop'],
      seen: true,
    })
    const writerRunning = worker('w-writer-run', {
      title: 'Draft changelog',
      agentId: 'writer',
      parentSessionKey: writerSeat,
      engine: 'claude',
      progress: 'Editing CHANGELOG.md',
      startedAt: iso(30_000),
      updatedAt: iso(1_000),
      capabilities: ['steer', 'stop'],
      seen: true,
    })
    const scoutRunning = worker('w-scout-run', {
      title: 'Check server metrics',
      agentId: 'scout',
      engine: 'grok',
      progress: 'Reading latency logs',
      startedAt: iso(10_000),
      updatedAt: iso(1_000),
      capabilities: ['steer', 'stop'],
      seen: true,
    })
    const writerDone = worker('w-writer-done', {
      title: 'Polish README',
      agentId: 'writer',
      parentSessionKey: writerSeat,
      status: 'done',
      engine: 'claude',
      progress: 'Updated README.md',
      startedAt: iso(600_000),
      updatedAt: iso(120_000),
      capabilities: [],
      seen: false,
    })

    const teamAssistant: AssistantApi = {
      ...stubApi(teamIndex),
      openSession: vi.fn(async (key: string | null) =>
        key === teamKey
          ? [message('t1', 'user', 'Ship the release.', 60_000)]
          : key === CHIEF
            ? [message('c1', 'assistant', 'Chief 1:1 chat.', 60_000)]
            : [],
      ),
      readSession: vi.fn(async () => []),
    }
    const workers = fakeWorkers({
      chief: [leadWorker],
      writer: [writerRunning, writerDone],
      scout: [scoutRunning],
    })

    render(
      <AssistantApp
        api={teamAssistant}
        workers={workers.api}
        platform="darwin"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    await screen.findByText('Chief 1:1 chat.')

    const sidebar = screen.getByRole('navigation', { name: 'Bots' })
    fireEvent.click(within(sidebar).getByRole('button', { name: /Launch team/ }))
    await screen.findByText('Ship the release.')

    const teamDock = dock()
    expect(within(teamDock).getByText('3 running')).toBeTruthy()
    const dockButtons = within(teamDock)
      .getAllByRole('button')
      .filter((btn) => btn.classList.contains('worker-row'))
    expect(dockButtons.map((btn) => btn.textContent)).toEqual([
      expect.stringContaining('Draft changelog'),
      expect.stringContaining('Lead release check'),
      expect.stringContaining('Check server metrics'),
    ])
    expect(dockButtons[0]?.textContent).toContain('Writer')
    expect(dockButtons[1]?.textContent).toContain('Chief')
    expect(dockButtons[2]?.textContent).toContain('Scout')
    expect(dockButtons.every((btn) => btn.querySelector('.avatar') !== null)).toBe(true)

    fireEvent.click(within(teamDock).getByRole('button', { name: 'Dismiss' }))
    expect(workers.api.dismiss).toHaveBeenCalledWith({
      agentId: 'writer',
      workerId: 'w-writer-done',
    })

    const firstDockButton = dockButtons[0]
    if (!firstDockButton) throw new Error('expected first worker row')
    fireEvent.click(firstDockButton)
    const detailPane = screen.getByRole('complementary', { name: 'Launch team Workers' })
    expect(activeWorkerPane()).toMatchObject({
      agentId: 'chief',
      teamId,
      workerId: 'w-writer-run',
    })

    const followUp = within(detailPane).getByPlaceholderText('Send follow-up to worker')
    fireEvent.change(followUp, { target: { value: 'Include PR links' } })
    fireEvent.click(within(detailPane).getByRole('button', { name: 'Send' }))
    expect(workers.api.steer).toHaveBeenCalledWith({
      agentId: 'writer',
      workerId: 'w-writer-run',
      text: 'Include PR links',
    })

    fireEvent.click(within(detailPane).getByRole('button', { name: 'Stop' }))
    expect(workers.api.stop).toHaveBeenCalledWith({
      agentId: 'writer',
      workerId: 'w-writer-run',
    })

    fireEvent.click(within(detailPane).getByRole('button', { name: 'Back to Workers' }))
    expect(activeWorkerPane()).toMatchObject({ agentId: 'chief', teamId, workerId: null })

    const listPane = screen.getByRole('complementary', { name: 'Launch team Workers' })
    const filterGroup = within(listPane).getByRole('group', {
      name: 'Filter Workers by member',
    })
    expect(within(filterGroup).getByRole('button', { name: /All/ })).toBeTruthy()
    fireEvent.click(within(filterGroup).getByRole('button', { name: /Scout/ }))
    const filteredRows = within(listPane)
      .getAllByRole('button')
      .filter((btn) => btn.classList.contains('worker-row'))
    expect(filteredRows).toHaveLength(1)
    expect(filteredRows[0]?.textContent).toContain('Check server metrics')

    switchTo(/Chief/)
    await screen.findByText('Chief 1:1 chat.')
    expect(screen.getByRole('complementary', { name: 'Launch team Workers' })).toBeTruthy()
    const chiefDock = dock()
    expect(within(chiefDock).getByText('1 running')).toBeTruthy()
    const chiefRows = within(chiefDock)
      .getAllByRole('button')
      .filter((btn) => btn.classList.contains('worker-row'))
    expect(chiefRows).toHaveLength(1)
    expect(chiefRows[0]?.textContent).toContain('Lead release check')
    expect(chiefRows[0]?.querySelector('.avatar')).toBeNull()
  })
})

describe('Command Workers in the pane', () => {
  const report = [
    '## Training report',
    '',
    '`[██████░░░░░░░░] 47%` step 470/1000',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    '| loss | 0.41 |',
    '',
    '- [x] Load data',
    '- [ ] Train',
  ].join('\n')

  const commandWorker = (fields: Partial<WorkerView> = {}) =>
    worker('train', {
      title: 'Train baseline',
      kind: 'command',
      agentId: 'chief',
      status: 'running',
      where: { kind: 'node', label: 'GPU box' },
      progress: report,
      activity: 'Training epoch 3',
      instruction: 'Run command: python train.py --config configs/base.yaml',
      attach: { kind: 'tmux', target: 'maru-runs:train' },
      serverTerminal: true,
      capabilities: ['stop', 'rerun', 'takeControl', 'release'],
      links: { logPath: 'work/jobs/train/output.log' },
      seen: true,
      stopRequested: false,
      ...fields,
    })

  const openCommand = async (fields: Partial<WorkerView> = {}) => {
    const result = await renderApp([commandWorker(fields), researchWorker, heartbeat])
    const opened = await openWorker(/Train baseline/)
    const log = within(opened).getByRole('region', { name: 'Train baseline record' })
    await waitFor(() => {
      if (log.querySelector('.worker-transcript-output .markdown') === null) {
        throw new Error('waiting for the command Worker report')
      }
    })
    return { ...result, opened, log }
  }

  it('opens on the Markdown report even when Terminal is the saved view, with Terminal one click away', async () => {
    setWorkerViewMode('terminal')
    const { opened, log } = await openCommand()
    expect(
      within(log).queryByText('Run command: python train.py --config configs/base.yaml'),
    ).toBeNull()
    expect(log.querySelector('.message')).toBeNull()
    expect(within(opened).queryByRole('region', { name: 'Terminal for Train baseline' })).toBeNull()
    const markdown = log.querySelector('.worker-transcript-output .markdown')
    if (!(markdown instanceof HTMLElement)) throw new Error('expected Markdown output')
    expect(within(markdown).getByRole('heading', { name: 'Training report' }).tagName).toBe('H2')
    expect(markdown.querySelector('p code')?.textContent).toBe('[██████░░░░░░░░] 47%')
    const table = markdown.querySelector('.markdown-table table')
    if (!(table instanceof HTMLElement)) throw new Error('expected a table')
    expect(
      within(table)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['loss', '0.41'])
    const tasks = [...markdown.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(tasks.map((task) => task.checked)).toEqual([true, false])
    expect(within(opened).queryByRole('textbox', { name: 'Send follow-up to worker' })).toBeNull()

    const terminalTab = within(opened).getByRole('radio', { name: 'Terminal' })
    expect(terminalTab).toHaveProperty('disabled', false)
    fireEvent.click(terminalTab)
    const terminal = await within(opened).findByRole('region', {
      name: 'Terminal for Train baseline',
    })
    expect(terminal.dataset.serverWorker).toBe('train')
    fireEvent.click(within(opened).getByRole('radio', { name: 'Conversation' }))
    expect(within(opened).getByRole('region', { name: 'Train baseline record' })).toBeTruthy()
  })

  it('shows the command Worker record as an information panel without the instruction bubble', async () => {
    const { opened, log } = await openCommand()
    expect(log.matches('section.worker-record')).toBe(true)
    expect(log.classList.contains('thread')).toBe(false)
    expect(log.querySelector('.message')).toBeNull()
    expect(
      within(opened).queryByText('Run command: python train.py --config configs/base.yaml'),
    ).toBeNull()
    expect(opened.querySelector('.worker-pane .message[data-role="user"]')).toBeNull()
    expect(log.querySelector('.worker-transcript-worked')).not.toBeNull()
    expect(log.querySelector('.worker-transcript-output .markdown')).not.toBeNull()
  })

  it('updates the report on a live worker event and keeps it after the Worker ends', async () => {
    const { workers, opened, log } = await openCommand()
    expect(within(opened).queryByRole('textbox', { name: 'Send follow-up to worker' })).toBeNull()
    workers.update('chief', [
      commandWorker({
        progress: [
          '## Training report',
          '',
          '`[██████████░░░░] 78%` step 780/1000',
          '',
          '| Metric | Value |',
          '| --- | --- |',
          '| loss | 0.36 |',
        ].join('\n'),
        activity: 'Training epoch 5',
        updatedAt: iso(0),
      }),
      researchWorker,
      heartbeat,
    ])
    await waitFor(() =>
      expect(log.querySelector('.worker-transcript-output code')?.textContent).toBe(
        '[██████████░░░░] 78%',
      ),
    )
    expect(within(log).getByText('0.36')).toBeTruthy()

    workers.update('chief', [
      commandWorker({ status: 'done', capabilities: ['rerun'], updatedAt: iso(0) }),
      researchWorker,
      heartbeat,
    ])
    await waitFor(() => expect(within(opened).getByText('Done · Command')).toBeTruthy())
    expect(log.querySelector('.worker-transcript-output .markdown table')).not.toBeNull()
    expect(log.querySelector('.worker-transcript-note')).toBeNull()
    expect(within(opened).queryByRole('textbox', { name: 'Send follow-up to worker' })).toBeNull()
  })

  it('hides the follow-up composer for a command Worker even when a row lists steer', async () => {
    const { workers, opened } = await openCommand({
      capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
    })
    expect(within(opened).queryByRole('textbox', { name: 'Send follow-up to worker' })).toBeNull()
    expect(opened.querySelector('.worker-pane-composer')).toBeNull()

    workers.update('chief', [
      commandWorker({ status: 'cancelled', capabilities: ['steer', 'rerun'] }),
      researchWorker,
      heartbeat,
    ])
    await waitFor(() => expect(within(opened).getByText('Stopped · Command')).toBeTruthy())
    expect(within(opened).queryByRole('textbox', { name: 'Send follow-up to worker' })).toBeNull()
    expect(opened.querySelector('.worker-pane-composer')).toBeNull()
  })
})
