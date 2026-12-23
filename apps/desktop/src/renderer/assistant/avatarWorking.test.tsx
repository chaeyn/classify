// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { WorkerView } from '@chaeyn/classify-jobs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Run,
  RunStep,
} from '../../shared/assistant'
import { AssistantContext } from './context'
import { resetBotOrderCache } from './botOrder'
import { botComputerStore } from './botComputerModel'
import { resetHiddenBotsCache } from './hiddenBots'
import { SIDEBAR_WIDTH } from './panelWidths'
import { resetPinnedBotsCache } from './pinnedBots'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const here = dirname(fileURLToPath(import.meta.url))

const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  name: id,
  emoji: null,
  title: `${id} title`,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
  ...extra,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    agent('chief', { name: 'Chief', status: 'working', activity: 'Reading notes' }),
    agent('research', { name: 'Research', status: 'thinking' }),
    agent('writing', { name: 'Writing' }),
  ],
  sessions: [
    {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Main',
      preview: 'Draft the weekly note.',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: true,
      briefing: false,
    },
    {
      key: 'agent:research:main',
      agentId: 'research',
      title: 'Main',
      preview: 'Found three sources on the topic.',
      updatedAt: 2,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
    {
      key: 'agent:writing:main',
      agentId: 'writing',
      title: 'Main',
      preview: 'Outline ready for review.',
      updatedAt: 3,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

const withUnread: AssistantIndex = {
  ...index,
  sessions: [
    ...index.sessions,
    {
      key: 'agent:writing:notes',
      agentId: 'writing',
      title: 'Notes',
      preview: '',
      updatedAt: 4,
      unread: true,
      unreadCount: 1,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
}

function stubApi(
  current: AssistantIndex,
  onPush: (listener: (event: AssistantPush) => void) => void,
): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index: current, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
      onPush(listener)
      return () => undefined
    }),
  } satisfies AssistantApi
}

function turn(agentId: string, state: Run['state'], steps: RunStep[] = []): Run {
  return {
    runId: `run-${agentId}`,
    sessionKey: `agent:${agentId}:notes`,
    agentId,
    state,
    startedAt: 1,
    endedAt: state === 'running' ? null : 2,
    progress: null,
    draft: '',
    error: null,
    steps,
  }
}

function browserStep(status: RunStep['status']): RunStep {
  return {
    id: 'step-browser',
    tool: 'browser',
    title: 'Open page',
    status,
    startedAt: 1,
    endedAt: status === 'running' ? null : 2,
    input: null,
    output: null,
  }
}

const worker: WorkerView = {
  version: 1,
  id: 'w1',
  title: 'Refactor parser',
  kind: 'local-agent',
  where: { kind: 'node', label: 'test-box' },
  status: 'running',
  startedAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:01:00.000Z',
  source: 'record',
  stale: false,
  capabilities: ['steer', 'takeControl', 'release'],
}

function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

async function renderRoster(current: AssistantIndex = index) {
  let push: (event: AssistantPush) => void = () => {
    throw new Error('store has not subscribed')
  }
  const store = createAssistantStore(
    stubApi(current, (listener) => {
      push = listener
    }),
  )
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <Sidebar
          collapsed={false}
          onOpenSettings={() => {}}
          width={272}
          widthMin={SIDEBAR_WIDTH.min}
          widthMax={SIDEBAR_WIDTH.max}
          onWidthChange={() => {}}
          onWidthReset={() => {}}
          onCollapseToRail={() => {}}
          onResizeDragChange={() => {}}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return {
    pushRun(run: Run) {
      act(() => push({ type: 'run', run }))
    },
  }
}

describe('sidebar avatar activity', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    botComputerStore.reset()
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    botComputerStore.reset()
  })

  it('draws nothing while idle, even when the roster status or session says running', async () => {
    await renderRoster()
    expect(document.querySelector('.status-dot')).toBeNull()
    expect(document.querySelector('.avatar-working-ring')).toBeNull()
    const chief = screen.getByRole('button', { name: /Chief/ })
    expect(chief.querySelector('.avatar-working-ring')).toBeNull()
    expect(chief.getAttribute('aria-label')).toMatch(/Reading notes/)
    expect(chief.getAttribute('aria-label')).not.toMatch(/Working/)
  })

  it('draws no ring on the avatar and says Working only in the label while a turn runs', async () => {
    const roster = await renderRoster()
    const writing = () => screen.getByRole('button', { name: /Writing/ })
    expect(writing().querySelector('.avatar-working-ring')).toBeNull()

    roster.pushRun(turn('writing', 'running'))
    expect(writing().querySelector('.avatar-working-ring')).toBeNull()
    expect(writing().getAttribute('aria-label')).toMatch(/Working/)
    expect(
      screen.getByRole('button', { name: /Chief/ }).querySelector('.avatar-working-ring'),
    ).toBeNull()

    roster.pushRun(turn('writing', 'done'))
    expect(writing().querySelector('.avatar-working-ring')).toBeNull()
    expect(writing().getAttribute('aria-label')).not.toMatch(/Working/)
  })

  it('shows the online dot only while a session is live, opposite the unread badge', async () => {
    const roster = await renderRoster(withUnread)
    const writing = () => screen.getByRole('button', { name: /Writing/ })

    act(() => botComputerStore.reportWorkers('writing', [worker]))
    expect(writing().querySelector('.count-badge')?.getAttribute('aria-label')).toBe('1 unread')
    expect(writing().querySelector('.bot-status-dot')).toBeTruthy()
    expect(writing().querySelector('.avatar-working-ring')).toBeNull()

    expect(writing().querySelector('.bot-status-dot')?.getAttribute('aria-label')).toBe(
      'Computer in use',
    )

    act(() =>
      botComputerStore.reportWorkers('writing', [
        worker,
        { ...worker, id: 'w2', status: 'waiting' },
      ]),
    )
    const waiting = writing().querySelector('.bot-status-dot')
    expect(waiting?.getAttribute('data-status')).toBe('waiting')
    expect(waiting?.getAttribute('aria-label')).toBe('Waiting for you')

    act(() => botComputerStore.reportWorkers('writing', [{ ...worker, stale: true }]))
    expect(writing().querySelector('.bot-status-dot')).toBeNull()
    expect(writing().querySelector('.count-badge')).toBeTruthy()

    act(() => botComputerStore.reportWorkers('writing', []))
    roster.pushRun(turn('writing', 'done', [browserStep('done')]))
    expect(writing().querySelector('.bot-status-dot')).toBeNull()

    roster.pushRun(turn('writing', 'running', [browserStep('running')]))
    expect(writing().querySelector('.bot-status-dot')).toBeTruthy()
    expect(writing().querySelector('.avatar-working-ring')).toBeNull()
    expect(writing().querySelector('.count-badge')).toBeTruthy()

    roster.pushRun(turn('writing', 'done', [browserStep('done')]))
    expect(writing().querySelector('.bot-status-dot')).toBeNull()
    expect(writing().querySelector('.avatar-working-ring')).toBeNull()
    expect(writing().querySelector('.count-badge')).toBeTruthy()
  })

  it('places the unread badge at the top right and the status dot at the bottom left', () => {
    const panel = readFileSync(resolve(here, 'panel.css'), 'utf8')
    const computer = readFileSync(resolve(here, 'bot-computer.css'), 'utf8')
    expect(panel).not.toContain('.status-dot')
    expect(panel).not.toContain('.avatar-working-ring')
    const badge = rule(panel, '.bot-row-avatar .count-badge')
    expect(badge).toContain('top:')
    expect(badge).toContain('right:')
    expect(badge).toContain('z-index: 1')
    expect(badge).not.toMatch(/\bleft\s*:/)
    expect(badge).not.toMatch(/\bbottom\s*:/)
    const mark = rule(computer, '.bot-status-dot')
    expect(mark).toContain('width: var(--size-dot)')
    expect(mark).toContain('background: var(--text-success-primary)')
    expect(mark).toContain('box-shadow: 0 0 0 2px var(--bg-sidebar)')
    expect(rule(computer, ".bot-status-dot[data-status='waiting']")).toContain(
      'background: var(--text-warn-primary)',
    )
    expect(mark).toContain('left:')
    expect(mark).toContain('bottom:')
    expect(mark).toContain('z-index: 1')
    expect(mark).not.toMatch(/\btop\s*:/)
    expect(mark).not.toMatch(/\bright\s*:/)
  })
})
