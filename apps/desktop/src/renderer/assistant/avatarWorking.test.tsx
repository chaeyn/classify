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
import { languageStore } from '../i18n'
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
    languageStore.set('en')
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    botComputerStore.reset()
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    languageStore.set('en')
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    botComputerStore.reset()
  })

  it('draws nothing while idle, even when the roster status or session says running', async () => {
    await renderRoster()
    expect(document.querySelector('.status-mark')).toBeNull()
    const chief = screen.getByRole('button', { name: /Chief/ })
    expect(chief.querySelector('.status-mark')).toBeNull()
    expect(chief.getAttribute('aria-label')).toMatch(/Reading notes/)
    expect(chief.getAttribute('aria-label')).not.toMatch(/Working/)
  })

  it('draws the three-bar working mark for a plain running turn and stops when it ends', async () => {
    const roster = await renderRoster()
    const writing = () => screen.getByRole('button', { name: /Writing/ })
    expect(writing().querySelector('.bot-status-mark')).toBeNull()

    roster.pushRun(turn('writing', 'running'))
    const mark = writing().querySelector('.bot-status-mark')
    expect(mark?.getAttribute('data-status')).toBe('working')
    expect(mark?.getAttribute('aria-label')).toBe('Working')
    expect(mark?.querySelectorAll('.status-mark-bar')).toHaveLength(3)
    expect(writing().getAttribute('aria-label')).toMatch(/Working/)
    expect(
      screen.getByRole('button', { name: /Chief/ }).querySelector('.bot-status-mark'),
    ).toBeNull()

    roster.pushRun(turn('writing', 'done'))
    expect(writing().querySelector('.bot-status-mark')).toBeNull()
    expect(writing().getAttribute('aria-label')).not.toMatch(/Working/)
  })

  it('shows the online mark only while a session is live, opposite the unread badge', async () => {
    const roster = await renderRoster(withUnread)
    const writing = () => screen.getByRole('button', { name: /Writing/ })

    act(() => botComputerStore.reportWorkers('writing', [worker]))
    expect(writing().querySelector('.count-badge')?.getAttribute('aria-label')).toBe('1 unread')
    const working = writing().querySelector('.bot-status-mark')
    expect(working?.getAttribute('data-status')).toBe('working')
    expect(working?.getAttribute('aria-label')).toBe('Computer in use')
    expect(working?.querySelectorAll('.status-mark-bar')).toHaveLength(3)

    act(() =>
      botComputerStore.reportWorkers('writing', [
        worker,
        { ...worker, id: 'w2', status: 'waiting' },
      ]),
    )
    const waiting = writing().querySelector('.bot-status-mark')
    expect(waiting?.getAttribute('data-status')).toBe('waiting')
    expect(waiting?.getAttribute('aria-label')).toBe('Waiting for you')
    expect(waiting?.querySelectorAll('.status-mark-bar')).toHaveLength(0)

    act(() => botComputerStore.reportWorkers('writing', [{ ...worker, stale: true }]))
    expect(writing().querySelector('.bot-status-mark')).toBeNull()
    expect(writing().querySelector('.count-badge')).toBeTruthy()

    act(() => botComputerStore.reportWorkers('writing', []))
    roster.pushRun(turn('writing', 'done', [browserStep('done')]))
    expect(writing().querySelector('.bot-status-mark')).toBeNull()

    roster.pushRun(turn('writing', 'running', [browserStep('running')]))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe(
      'Computer in use',
    )
    expect(
      writing().querySelector('.bot-status-mark')?.querySelectorAll('.status-mark-bar'),
    ).toHaveLength(3)
    expect(writing().querySelector('.count-badge')).toBeTruthy()

    roster.pushRun(turn('writing', 'done', [browserStep('done')]))
    expect(writing().querySelector('.bot-status-mark')).toBeNull()
    expect(writing().querySelector('.count-badge')).toBeTruthy()
  })

  it('moves the label from working to computer use and waiting as the work changes', async () => {
    const roster = await renderRoster()
    const writing = () => screen.getByRole('button', { name: /Writing/ })
    roster.pushRun(turn('writing', 'running'))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe('Working')

    roster.pushRun(turn('writing', 'running', [browserStep('running')]))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe(
      'Computer in use',
    )

    act(() => botComputerStore.reportWorkers('writing', [{ ...worker, status: 'waiting' }]))
    const waiting = writing().querySelector('.bot-status-mark')
    expect(waiting?.getAttribute('data-status')).toBe('waiting')
    expect(waiting?.getAttribute('aria-label')).toBe('Waiting for you')
    expect(waiting?.querySelectorAll('.status-mark-bar')).toHaveLength(0)

    act(() => botComputerStore.reportWorkers('writing', []))
    roster.pushRun(turn('writing', 'running'))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe('Working')

    roster.pushRun(turn('writing', 'done'))
    expect(writing().querySelector('.bot-status-mark')).toBeNull()
  })

  it('announces the localized working and computer labels in Korean', async () => {
    languageStore.set('ko')
    const roster = await renderRoster()
    const writing = () => screen.getByRole('button', { name: /Writing/ })
    roster.pushRun(turn('writing', 'running'))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe('작업 중')

    roster.pushRun(turn('writing', 'running', [browserStep('running')]))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe(
      '컴퓨터 사용 중',
    )
  })

  it('moves a bot between working, waiting and idle as its work changes', async () => {
    const roster = await renderRoster()
    const writing = () => screen.getByRole('button', { name: /Writing/ })
    roster.pushRun(turn('writing', 'running'))
    act(() => botComputerStore.reportWorkers('writing', [worker]))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('data-status')).toBe('working')

    act(() => botComputerStore.reportWorkers('writing', [{ ...worker, status: 'waiting' }]))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('data-status')).toBe('waiting')

    act(() => botComputerStore.reportWorkers('writing', []))
    expect(writing().querySelector('.bot-status-mark')?.getAttribute('data-status')).toBe('working')

    roster.pushRun(turn('writing', 'done'))
    expect(writing().querySelector('.bot-status-mark')).toBeNull()
  })

  it('keeps the unread badge at the top right, the status mark at the bottom left, and working avatars unframed', () => {
    const panel = readFileSync(resolve(here, 'panel.css'), 'utf8')
    const computer = readFileSync(resolve(here, 'bot-computer.css'), 'utf8')
    const markCss = readFileSync(resolve(here, 'status-mark.css'), 'utf8')
    expect(panel).not.toContain('.status-dot')
    expect(computer).not.toContain('.bot-status-mark')
    const badge = rule(panel, '.bot-row-avatar .count-badge')
    expect(badge).toContain('top:')
    expect(badge).toContain('right:')
    expect(badge).toContain('z-index: 1')
    expect(badge).not.toMatch(/\bleft\s*:/)
    expect(badge).not.toMatch(/\bbottom\s*:/)
    const waiting = rule(markCss, ".status-mark[data-status='waiting']")
    expect(waiting).toContain('width: var(--size-dot)')
    expect(waiting).toContain('background: var(--text-warn-primary)')
    const working = rule(markCss, ".status-mark[data-status='working']")
    expect(working).toContain('width: calc(var(--size-dot) * 2)')
    expect(working).toContain('height: calc(var(--size-dot) * 2)')
    expect(working).toContain('color: var(--text-success-primary)')
    expect(working).not.toContain('background')
    expect(working).not.toContain('border-radius')
    expect(working).not.toContain('box-shadow')
    const mark = rule(markCss, '.bot-status-mark')
    expect(mark).toContain('left:')
    expect(mark).toContain('bottom:')
    expect(mark).toContain('z-index: 1')
    expect(mark).not.toMatch(/\btop\s*:/)
    expect(mark).not.toMatch(/\bright\s*:/)
    expect(rule(markCss, ".bot-status-mark[data-status='waiting']")).toContain(
      'box-shadow: 0 0 0 var(--size-avatar-ring) var(--bg-sidebar)',
    )
    expect(markCss).not.toMatch(/\.bot-status-mark\[data-status='working'\]\s*\{/)
    expect(rule(markCss, ".bot-status-mark[data-status='working'] .status-mark-bar")).toContain(
      'box-shadow: 0 0 0 var(--hairline) var(--bg-sidebar)',
    )
    expect(panel).not.toMatch(/:has\(> \.status-mark\[data-status='working'\]\)/)
    expect(panel).not.toContain(".team-row[data-status='working'] .team-avatar-tile")
    expect(panel).not.toMatch(
      /box-shadow:\s*0 0 0 var\(--size-avatar-ring\) var\(--text-success-primary\)/,
    )
    expect(panel).toContain(".pinned-bot-row[aria-pressed='true']")
    expect(panel).toContain(".bot-row[aria-pressed='true']")
    expect(panel).toContain(".bot-rail-item[aria-pressed='true']")
    expect(panel).toContain(".team-row[aria-pressed='true']")
    expect(panel).toContain(".team-row-rail[aria-pressed='true']")
    expect(panel).not.toContain('.team-row-avatar .bot-status-mark')
    expect(panel).not.toContain('.team-rail-avatar .bot-status-mark')
    expect(panel).toContain(".team-row > .team-status-mark[data-status='working']")
    expect(panel).toContain(".team-row > .team-status-mark[data-status='waiting']")
    expect(panel).toContain('.team-avatar-cell.team-avatar-mark')
    expect(markCss).not.toContain('.team-status-mark')
    expect(panel).not.toMatch(/animation:\s*team-avatar-lift/)
  })

  it('keeps unequal static bar heights and staggers scaleY only when motion is allowed', () => {
    const markCss = readFileSync(resolve(here, 'status-mark.css'), 'utf8')
    const staticCss = markCss.slice(0, markCss.indexOf('@media'))
    expect(staticCss).not.toContain('animation:')
    expect(rule(markCss, '.status-mark-bar')).toContain('width: var(--space-0)')
    expect(rule(markCss, '.status-mark-bar')).toContain('transform-origin: center')
    expect(staticCss).toContain('.status-mark-bar:nth-child(1) {\n  height: 40%;\n}')
    expect(staticCss).toContain('.status-mark-bar:nth-child(2) {\n  height: 80%;\n}')
    expect(staticCss).toContain('.status-mark-bar:nth-child(3) {\n  height: 58%;\n}')
    const motionCss = markCss.slice(markCss.indexOf('@media'))
    expect(motionCss).toContain(
      'animation: status-mark-equalize var(--duration-1s) var(--easing-in-out) infinite',
    )
    expect(motionCss).toContain('animation-delay: calc(var(--duration-normal) * -3)')
    expect(motionCss).toContain('animation-delay: calc(var(--duration-normal) * -2)')
    expect(motionCss).toContain('animation-delay: calc(var(--duration-normal) * -1)')
    expect(markCss).toContain('@keyframes status-mark-equalize')
    expect(markCss).toMatch(/0%,\s*100%\s*\{\s*transform: scaleY\(0\.55\);/)
    expect(markCss).toMatch(/50%\s*\{\s*transform: scaleY\(1\);/)
  })

  it('keeps working-avatar bar styling off the WorkTrace running mark', () => {
    const markCss = readFileSync(resolve(here, 'status-mark.css'), 'utf8')
    expect(markCss).not.toContain("[data-status='running']")
    expect(markCss).toContain(".bot-status-mark[data-status='working'] .status-mark-bar {")
    const bar = rule(markCss, '.status-mark-bar')
    expect(bar).toContain('width: var(--space-0)')
    expect(bar).toContain('border-radius: var(--radius-full)')
    expect(bar).toContain('background: currentColor')
  })
})
