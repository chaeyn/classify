// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { WorkerView } from '@chaeyn/classify-jobs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  DraftCard,
  Message,
  Run,
  RunStep,
} from '../../shared/assistant'
import { languageStore } from '../i18n'
import { AssistantContext } from './context'
import { resetBotOrderCache } from './botOrder'
import { botComputerStore } from './botComputerModel'
import { resetHiddenBotsCache, saveHiddenBots } from './hiddenBots'
import { SIDEBAR_WIDTH } from './panelWidths'
import { pinBot, resetPinnedBotsCache } from './pinnedBots'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { resetBotTeamsCache } from './teams'
import { seedGroup } from './teamFixture.test-util'
import { resetTeamOrderCache } from './teamOrder'
import { resetToasts } from './toasts'
import { teamBotStatus } from './teamRowStatus'
import { UiProvider } from './ui'

const here = dirname(fileURLToPath(import.meta.url))

const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
  ...extra,
})

function makeIndex(agentIds: readonly string[]): AssistantIndex {
  return {
    server: { kind: 'connected' },
    agents: agentIds.map((id) => agent(id)),
    sessions: agentIds.map((id) => ({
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
}

function stubApi(
  index: AssistantIndex,
  onPush: (listener: (event: AssistantPush) => void) => void,
): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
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

function step(tool: string, status: RunStep['status'] = 'running'): RunStep {
  return {
    id: `step-${tool}`,
    tool,
    title: `${tool} step`,
    status,
    startedAt: 1_000,
    endedAt: status === 'running' ? null : 2_000,
    input: null,
    output: null,
  }
}

function run(agentId: string, state: Run['state'], steps: RunStep[] = []): Run {
  return {
    runId: `run-${agentId}`,
    sessionKey: `agent:${agentId}:main`,
    agentId,
    state,
    startedAt: 1_000,
    endedAt: state === 'running' ? null : 2_000,
    progress: null,
    draft: '',
    error: null,
    steps,
  }
}

function said(extra: Partial<Message>): Message {
  return {
    id: `m-${Object.keys(extra).join('-')}`,
    role: 'assistant',
    text: '',
    timestamp: 2_000,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

const choiceMessage = said({
  id: 'choice-1',
  choice: { question: 'Which?', options: [], answer: null },
})

const draftMessage = said({
  id: 'draft-1',
  draft: {
    approval: 'a',
    state: 'pending',
    address: 'test@example.com',
    tool: null,
    review: null,
    expiresAt: 9_000,
    preview: { form: 'table', rows: [] },
  } satisfies DraftCard,
})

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

const members = [agent('chief'), agent('research'), agent('writing')]

function stateOf(input: {
  runs?: Run[]
  transcripts?: Record<string, { status: 'ready'; messages: Message[] }>
}) {
  return {
    runs: Object.fromEntries((input.runs ?? []).map((item) => [item.runId, item])),
    transcripts: input.transcripts ?? {},
  }
}

describe('teamBotStatus', () => {
  it('is idle when no member is working or waiting', () => {
    expect(teamBotStatus(['chief', 'research'], members, stateOf({}), {}, 5_000)).toBe('idle')
    expect(teamBotStatus([], members, stateOf({}), {}, 5_000)).toBe('idle')
  })

  it('is working when a member has a running computer step, a plain running turn, or a live worker', () => {
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({ runs: [run('research', 'running', [step('browser')])] }),
        {},
        5_000,
      ),
    ).toBe('working')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({ runs: [run('research', 'running')] }),
        {},
        5_000,
      ),
    ).toBe('working')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({ runs: [run('research', 'running', [step('read')])] }),
        {},
        5_000,
      ),
    ).toBe('working')
    expect(
      teamBotStatus(['chief', 'research'], members, stateOf({}), { research: [worker] }, 5_000),
    ).toBe('working')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({ runs: [run('research', 'running', [step('read')])] }),
        { research: [{ ...worker, status: 'waiting' }] },
        5_000,
      ),
    ).toBe('waiting')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({}),
        { research: [{ ...worker, stale: true }] },
        5_000,
      ),
    ).toBe('idle')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({ runs: [run('writing', 'running', [step('browser')])] }),
        {},
        5_000,
      ),
    ).toBe('idle')
  })

  it('waits on a member ask card, draft, waiting worker, or agent status over working', () => {
    const workingRun = run('chief', 'running', [step('browser')])
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({
          runs: [workingRun],
          transcripts: { 'agent:research:main': { status: 'ready', messages: [choiceMessage] } },
        }),
        {},
        5_000,
      ),
    ).toBe('waiting')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({
          runs: [workingRun],
          transcripts: { 'agent:research:main': { status: 'ready', messages: [draftMessage] } },
        }),
        {},
        5_000,
      ),
    ).toBe('waiting')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        members,
        stateOf({ runs: [workingRun] }),
        { research: [{ ...worker, status: 'waiting' }] },
        5_000,
      ),
    ).toBe('waiting')
    expect(
      teamBotStatus(
        ['chief', 'research'],
        [agent('chief'), agent('research', { status: 'waiting' })],
        stateOf({ runs: [workingRun] }),
        {},
        5_000,
      ),
    ).toBe('waiting')
  })

  it('ignores unknown member ids', () => {
    expect(
      teamBotStatus(
        ['missing', 'chief'],
        members,
        stateOf({ runs: [run('chief', 'running', [step('browser')])] }),
        {},
        5_000,
      ),
    ).toBe('working')
    expect(
      teamBotStatus(
        ['missing'],
        members,
        stateOf({ runs: [run('chief', 'running', [step('browser')])] }),
        { chief: [worker] },
        5_000,
      ),
    ).toBe('idle')
  })

  it('counts an expired ask as idle and ignores another member session', () => {
    const choice = said({
      id: 'choice-expired',
      choice: { question: 'Which?', options: [], answer: null },
    })
    const pending = said({
      id: 'secret-wait',
      secret: { label: 'Key', reason: 'r', target: 't', expiresAt: 9_000, outcome: null },
    })
    const state = stateOf({
      transcripts: { 'agent:research:main': { status: 'ready', messages: [pending] } },
    })
    expect(teamBotStatus(['chief', 'research'], members, state, {}, 8_000)).toBe('waiting')
    expect(teamBotStatus(['chief', 'research'], members, state, {}, 9_000)).toBe('idle')
    expect(
      teamBotStatus(
        ['writing'],
        members,
        stateOf({
          transcripts: { 'agent:research:main': { status: 'ready', messages: [choice] } },
        }),
        {},
        5_000,
      ),
    ).toBe('idle')
  })
})

function seedDesk() {
  seedGroup({ name: 'Desk', coordinatorId: 'chief', memberIds: ['research'] })
}

async function renderSidebar(current: AssistantIndex, options: { collapsed?: boolean } = {}) {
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
          collapsed={options.collapsed ?? false}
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
    pushRun(next: Run) {
      act(() => push({ type: 'run', run: next }))
    },
    setTranscript(sessionKey: string, messages: Message[]) {
      act(() =>
        store.dispatch({
          type: 'transcript',
          sessionKey,
          transcript: { status: 'ready', messages },
        }),
      )
    },
    store,
  }
}

describe('sidebar team row status', () => {
  beforeEach(() => {
    window.localStorage.clear()
    languageStore.set('en')
    resetBotTeamsCache()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    resetTeamOrderCache()
    resetToasts()
    botComputerStore.reset()
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    languageStore.set('en')
    resetBotTeamsCache()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    resetTeamOrderCache()
    resetToasts()
    botComputerStore.reset()
  })

  it('announces Korean activity and waiting states without a visible subtitle', async () => {
    languageStore.set('ko')
    seedDesk()
    const roster = await renderSidebar(makeIndex(['chief', 'research']))
    roster.pushRun(run('research', 'running', [step('browser')]))
    const working = screen.getByRole('button', { name: /^Desk, 작업 중, / })
    expect(working.getAttribute('aria-label')).toContain('브라우저 사용 중')
    expect(working.textContent).toBe('Desk')
    expect(working.querySelector('.team-status-mark')?.getAttribute('aria-label')).toBe('작업 중')

    roster.setTranscript('agent:chief:main', [choiceMessage])
    const waiting = screen.getByRole('button', { name: 'Desk, 응답 대기 중' })
    expect(waiting.textContent).toBe('Desk')
    expect(waiting.querySelector('.team-status-mark')?.getAttribute('aria-label')).toBe(
      '응답 대기 중',
    )
  })

  it('shows the team working mark without animating each member and keeps the name on one line', async () => {
    seedDesk()
    const roster = await renderSidebar(makeIndex(['chief', 'research']))
    const idle = screen.getByRole('button', { name: 'Desk' })
    expect(idle.textContent).toBe('Desk')
    expect(idle.dataset.status).toBe('idle')
    expect(idle.querySelector('.team-status-mark')).toBeNull()

    roster.pushRun(run('research', 'running', [step('browser')]))
    const working = screen.getByRole('button', { name: /^Desk, Working, / })
    expect(working.textContent).toBe('Desk')
    expect(working.dataset.status).toBe('working')
    expect(working.getAttribute('aria-label')).toContain('Using the browser')
    const workingMark = working.querySelector('.team-status-mark')
    expect(workingMark?.getAttribute('data-status')).toBe('working')
    expect(workingMark?.getAttribute('aria-label')).toBe('Working')
    expect(workingMark?.querySelectorAll('.status-mark-bar')).toHaveLength(3)
    expect(working.querySelectorAll('.team-status-mark')).toHaveLength(1)
    expect(workingMark?.parentElement).toBe(working)
    expect(working.querySelector('.team-row-avatar .team-status-mark')).toBeNull()
    expect(working.querySelector('.team-row-name')?.nextElementSibling).toBe(workingMark)

    roster.setTranscript('agent:chief:main', [choiceMessage])
    const waiting = screen.getByRole('button', { name: 'Desk, Waiting for you' })
    expect(waiting.textContent).toBe('Desk')
    expect(waiting.dataset.status).toBe('waiting')
    const waitingMark = waiting.querySelector('.team-status-mark')
    expect(waitingMark?.getAttribute('data-status')).toBe('waiting')
    expect(waitingMark?.getAttribute('aria-label')).toBe('Waiting for you')
    expect(waitingMark?.querySelectorAll('.status-mark-bar')).toHaveLength(0)

    roster.pushRun(run('research', 'done', [step('browser', 'done')]))
    roster.setTranscript('agent:chief:main', [])
    const back = screen.getByRole('button', { name: 'Desk' })
    expect(back.textContent).not.toContain('Waiting')
    expect(back.dataset.status).toBe('idle')
    expect(back.querySelector('.team-status-mark')).toBeNull()
  })

  it('marks a team working for a plain running turn or an active Worker', async () => {
    seedDesk()
    const roster = await renderSidebar(makeIndex(['chief', 'research']))
    roster.pushRun(run('research', 'running'))
    const turn = screen.getByRole('button', { name: /^Desk, Working/ })
    expect(turn.dataset.status).toBe('working')
    const turnMark = turn.querySelector('.team-status-mark')
    expect(turnMark?.getAttribute('data-status')).toBe('working')
    expect(turnMark?.getAttribute('aria-label')).toBe('Working')

    roster.pushRun(run('research', 'done'))
    expect(screen.getByRole('button', { name: 'Desk' }).dataset.status).toBe('idle')
    act(() => botComputerStore.reportWorkers('research', [worker]))
    const active = screen.getByRole('button', { name: /^Desk, Working/ })
    expect(active.dataset.status).toBe('working')
    const activeMark = active.querySelector('.team-status-mark')
    expect(activeMark?.getAttribute('data-status')).toBe('working')
    expect(activeMark?.getAttribute('aria-label')).toBe('Working')

    act(() => botComputerStore.reportWorkers('research', [{ ...worker, stale: true }]))
    expect(screen.getByRole('button', { name: 'Desk' }).dataset.status).toBe('idle')
  })

  it('shows only the status mark and label in the rail row and keeps the unread badge', async () => {
    seedDesk()
    const index = makeIndex(['chief', 'research'])
    const withTeamUnread: AssistantIndex = {
      ...index,
      sessions: [
        ...index.sessions,
        {
          key: 'agent:chief:group-desk',
          agentId: 'chief',
          title: 'Desk',
          preview: '',
          updatedAt: 2,
          unread: true,
          unreadCount: 2,
          readThrough: null,
          running: false,
          briefing: false,
        },
      ],
    }
    await renderSidebar(withTeamUnread, { collapsed: true })
    const idle = screen.getByRole('button', { name: 'Desk' })
    expect(idle.className).toContain('team-row-rail')
    expect(idle.querySelector('.team-status-mark')).toBeNull()
    expect(within(idle).getByLabelText('2 unread')).toBeTruthy()

    act(() => botComputerStore.reportWorkers('research', [{ ...worker, status: 'waiting' }]))
    const waiting = screen.getByRole('button', { name: 'Desk, Waiting for you' })
    const waitingMark = waiting.querySelector('.team-status-mark')
    expect(waitingMark?.getAttribute('data-status')).toBe('waiting')
    expect(waitingMark?.getAttribute('aria-label')).toBe('Waiting for you')
    expect(waitingMark?.querySelectorAll('.status-mark-bar')).toHaveLength(0)
    expect(
      waiting.querySelector('.team-rail-avatar .team-avatar-mark')?.getAttribute('data-cell'),
    ).toBe('bottom-left')
    expect(waiting.querySelectorAll('.team-avatar-cell .avatar')).toHaveLength(2)
    expect(waiting.querySelector('.team-row-status')).toBeNull()
    expect(within(waiting).getByLabelText('2 unread')).toBeTruthy()

    act(() => botComputerStore.reportWorkers('research', [worker]))
    const working = screen.getByRole('button', { name: /^Desk, Working/ })
    const workingMark = working.querySelector('.team-status-mark')
    expect(workingMark?.getAttribute('data-status')).toBe('working')
    expect(workingMark?.getAttribute('aria-label')).toBe('Working')
    expect(workingMark?.querySelectorAll('.status-mark-bar')).toHaveLength(3)
    expect(working.querySelector('.team-row-activity')).toBeNull()
    expect(within(working).getByLabelText('2 unread')).toBeTruthy()
  })

  it('keeps elapsed time in the accessible team label and on working bot rows', async () => {
    seedDesk()
    pinBot('research')
    const base = makeIndex(['chief', 'research'])
    const index: AssistantIndex = {
      ...base,
      sessions: base.sessions.map((session) =>
        session.agentId === 'chief' ? { ...session, preview: 'Latest chief reply' } : session,
      ),
    }
    const roster = await renderSidebar(index)
    const idleChief = screen.getByRole('button', { name: 'chief' })
    expect(idleChief.querySelector('.bot-row-head .bot-row-name')?.textContent).toBe('chief')
    expect(idleChief.querySelector('.bot-row-head .row-activity-time')).toBeNull()
    expect(idleChief.querySelector('.bot-row-preview')?.textContent).toBe('Latest chief reply')
    expect(idleChief.querySelectorAll('.bot-row-text > *')).toHaveLength(2)
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      vi.setSystemTime(50_000)
      act(() => {
        roster.pushRun({
          ...run('research', 'running', [step('browser')]),
          startedAt: 45_000,
          progress: 'Checking deploy',
        })
        roster.pushRun({ ...run('chief', 'running'), startedAt: 46_000 })
      })
      const pinned = screen.getByRole('button', { name: /^research, Checking deploy, 5s$/ })
      expect(pinned.textContent).toBe('research')
      expect(pinned.querySelector('.pinned-bot-name')?.textContent).toBe('research')
      expect(pinned.querySelector('.bot-status-mark')).toBeTruthy()
      expect(pinned.querySelector('.pinned-bot-activity')).toBeNull()
      expect(pinned.querySelector('.row-activity-label')).toBeNull()
      expect(pinned.querySelector('.row-activity-time')).toBeNull()
      expect(pinned.getAttribute('aria-label')).toBe('research, Checking deploy, 5s')
      const chief = screen.getByRole('button', { name: /^chief, Working, 4s$/ })
      expect(chief.querySelector('.bot-row-head .bot-row-name')?.textContent).toBe('chief')
      expect(chief.querySelector('.bot-row-head .row-activity-time')?.textContent).toBe('4s')
      expect(
        chief.querySelector('.bot-row-head .row-activity-time')?.getAttribute('aria-hidden'),
      ).toBe('true')
      expect(chief.querySelector('.bot-row-preview')?.textContent).toBe('Latest chief reply')
      expect(chief.querySelector('.bot-row-preview')?.getAttribute('data-working')).toBeNull()
      expect(chief.querySelector('.bot-row-preview .row-activity-time')).toBeNull()
      expect(chief.querySelectorAll('.bot-row-text > *')).toHaveLength(2)
      const team = screen.getByRole('button', {
        name: 'Desk, Working, Checking deploy, 5s',
      })
      expect(team.textContent).toBe('Desk')

      act(() => vi.advanceTimersByTime(1_000))
      const tickingPinned = screen.getByRole('button', {
        name: /^research, Checking deploy, 6s$/,
      })
      expect(tickingPinned.textContent).toBe('research')
      expect(tickingPinned.querySelector('.pinned-bot-activity')).toBeNull()
      expect(tickingPinned.querySelector('.row-activity-label')).toBeNull()
      expect(tickingPinned.querySelector('.row-activity-time')).toBeNull()
      expect(tickingPinned.getAttribute('aria-label')).toBe('research, Checking deploy, 6s')
      const ticking = screen.getByRole('button', { name: /^chief, Working, 5s$/ })
      expect(ticking.querySelector('.bot-row-head .row-activity-time')?.textContent).toBe('5s')
      expect(ticking.querySelector('.bot-row-preview')?.textContent).toBe('Latest chief reply')
      expect(
        screen.getByRole('button', { name: 'Desk, Working, Checking deploy, 6s' }).textContent,
      ).toBe('Desk')

      act(() => {
        roster.pushRun({ ...run('research', 'done'), startedAt: 45_000, endedAt: 51_000 })
        roster.pushRun({ ...run('chief', 'done'), startedAt: 46_000, endedAt: 51_000 })
      })
      expect(screen.getByRole('button', { name: 'Desk' })).toBeTruthy()
      expect(screen.getByRole('button', { name: /^research$/ })).toBeTruthy()
      const settledChief = screen.getByRole('button', { name: /^chief$/ })
      expect(settledChief.querySelector('.bot-row-head .row-activity-time')).toBeNull()
      expect(settledChief.querySelector('.bot-row-preview')?.textContent).toBe('Latest chief reply')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the running activity and elapsed in the working bot row tooltip without hiding the preview', async () => {
    const base = makeIndex(['chief', 'research'])
    const withPreview: AssistantIndex = {
      ...base,
      sessions: base.sessions.map((session) =>
        session.agentId === 'chief' ? { ...session, preview: 'Latest chief reply' } : session,
      ),
    }
    const roster = await renderSidebar(withPreview)
    vi.useFakeTimers()
    try {
      vi.setSystemTime(50_000)
      act(() => {
        roster.pushRun({
          ...run('chief', 'running'),
          startedAt: 46_000,
          progress: 'Checking deploy',
        })
      })
      const chief = screen.getByRole('button', { name: /^chief, Checking deploy, 4s$/ })
      expect(chief.getAttribute('aria-label')).toMatch(/Checking deploy.*4s/)
      fireEvent.pointerMove(chief)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(
        screen.getByRole('tooltip', { name: /Latest chief reply · Checking deploy \d+s/ }),
      ).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the preview line in hidden bot rows while working', async () => {
    saveHiddenBots(['writing'])
    const base = makeIndex(['chief', 'research', 'writing'])
    const withPreview: AssistantIndex = {
      ...base,
      sessions: base.sessions.map((session) =>
        session.agentId === 'writing' ? { ...session, preview: 'Hidden preview text' } : session,
      ),
    }
    const roster = await renderSidebar(withPreview)
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      vi.setSystemTime(50_000)
      act(() => {
        roster.pushRun({ ...run('writing', 'running'), startedAt: 46_000 })
      })
      fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
      const hiddenList = screen.getByRole('list', { name: 'Hidden bots list' })
      const writing = within(hiddenList).getByRole('button', { name: /^writing, Working, 4s$/ })
      expect(writing.querySelector('.bot-row-preview')?.textContent).toBe('Hidden preview text')
      expect(writing.querySelector('.bot-row-head .row-activity-time')?.textContent).toBe('4s')
      expect(writing.querySelectorAll('.bot-row-text > *')).toHaveLength(2)
      expect(writing.querySelector('.bot-row-preview')?.getAttribute('data-working')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the preview line and puts the timer on the name line without the old working preview rule', () => {
    const panel = readFileSync(resolve(here, 'panel.css'), 'utf8')
    const rule = (selector: string) => {
      const start = panel.indexOf(`${selector} {`)
      if (start < 0) throw new Error(`missing ${selector}`)
      const open = panel.indexOf('{', start)
      return panel.slice(open + 1, panel.indexOf('}', open))
    }
    expect(panel).not.toContain('.bot-row-preview[data-working]')
    expect(rule('.bot-row-head')).toContain('display: flex')
    expect(rule('.bot-row-name')).toContain('text-overflow: ellipsis')
    expect(rule('.bot-row-head .row-activity-time')).toContain('color: var(--text-quaternary)')
    expect(panel).toMatch(/\.row-activity-time \{[^}]*font-variant-numeric: tabular-nums/)
  })

  it('truncates long names, keeps the mark clear of unread badges and leaves working team avatars unframed', () => {
    const panel = readFileSync(resolve(here, 'panel.css'), 'utf8')
    const markCss = readFileSync(resolve(here, 'status-mark.css'), 'utf8')
    const rule = (css: string, selector: string) => {
      const start = css.indexOf(`${selector} {`)
      const open = css.indexOf('{', start)
      const close = css.indexOf('}', open)
      return css.slice(open + 1, close)
    }
    expect(rule(panel, '.team-row-name')).toContain('text-overflow: ellipsis')
    expect(panel).not.toContain('team-avatar-lift')
    expect(panel).not.toMatch(/team-avatar-cell[^{]*\{[^}]*animation:/)
    const mark = rule(markCss, '.bot-status-mark')
    expect(mark).toContain('left:')
    expect(mark).toContain('bottom:')
    expect(mark).not.toMatch(/\btop\s*:/)
    expect(mark).not.toMatch(/\bright\s*:/)
    expect(panel).not.toContain('.team-row-avatar .bot-status-mark')
    expect(panel).not.toContain('.team-rail-avatar .bot-status-mark')
    const workingMark = rule(panel, ".team-row > .team-status-mark[data-status='working']")
    expect(workingMark).toContain('width: calc(var(--size-dot) * 3)')
    expect(workingMark).not.toContain('position:')
    expect(workingMark).not.toContain('box-shadow')
    const waitingMark = rule(panel, ".team-row > .team-status-mark[data-status='waiting']")
    expect(waitingMark).toContain('width: calc(var(--size-dot) * 1.5)')
    expect(waitingMark).not.toContain('position:')
    expect(waitingMark).not.toContain('box-shadow')
    const markCell = rule(panel, '.team-avatar-cell.team-avatar-mark')
    expect(markCell).toContain('filter: none')
    expect(markCell).not.toContain('box-shadow')
    expect(panel).not.toContain(".team-row[data-status='working'] .team-avatar-tile")
    expect(panel).not.toMatch(
      /box-shadow:\s*0 0 0 var\(--size-avatar-ring\) var\(--text-success-primary\)/,
    )
    expect(panel).toContain(".team-row[aria-pressed='true']")
    const badge = rule(panel, '.team-row-rail > .count-badge')
    expect(badge).toContain('inset-block-end:')
    expect(badge).toContain('inset-inline-end:')
    expect(badge).not.toContain('inset-inline-start')
  })
})
