import { afterEach, describe, expect, it } from 'vitest'
import type { WorkerView } from '@chaeyn/classify-jobs'
import type { TeamPlan } from '@chaeyn/classify-protocol'
import type { Agent, DraftCard, Message, Run, RunStep } from '../../shared/assistant'
import type { Transcript } from './store'
import {
  botComputerStore,
  botStatus,
  botStatusDetail,
  classifyComputerTool,
  isComputerActive,
  resolveBotComputer,
} from './botComputerModel'

const agent: Agent = {
  id: 'test-bot',
  name: 'Test Bot',
  emoji: null,
  title: null,
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
}

function step(tool: string, input: string | null = null): RunStep {
  return {
    id: `step-${tool}`,
    tool,
    title: `${tool} step`,
    status: 'running',
    startedAt: 1_000,
    endedAt: null,
    input,
    output: null,
  }
}

function run(steps: RunStep[], state: Run['state'] = 'running'): Run {
  return {
    runId: 'run-1',
    sessionKey: 'agent:test-bot:main',
    agentId: agent.id,
    state,
    startedAt: 1_000,
    endedAt: null,
    progress: null,
    draft: '',
    error: null,
    steps,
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

const screenshot: Message = {
  id: 'm1',
  role: 'assistant',
  text: '',
  timestamp: 2_000,
  attachments: [
    { name: 'shot.png', mimeType: 'image/png', size: 10, url: 'data:image/png;base64,AA' },
  ],
  error: false,
  tool: null,
}

describe('classifyComputerTool', () => {
  it('maps computer, browser, and exec tools and ignores the rest', () => {
    expect(classifyComputerTool('browser')).toBe('browser')
    expect(classifyComputerTool('mcp__playwright__browser_navigate')).toBe('browser')
    expect(classifyComputerTool('computer.screenshot')).toBe('desktop')
    expect(classifyComputerTool('exec')).toBe('terminal')
    expect(classifyComputerTool('memory_search')).toBeNull()
  })
})

describe('isComputerActive', () => {
  it('is off for an idle bot with no computer work', () => {
    expect(isComputerActive(agent, [run([step('read')])], [])).toBe(false)
    expect(isComputerActive(agent, [run([])], [])).toBe(false)
  })

  it('turns on for a running computer step, a live worker, or a browsing activity', () => {
    expect(isComputerActive(agent, [run([step('browser')])], [])).toBe(true)
    expect(isComputerActive(agent, [run([step('browser')], 'done')], [])).toBe(false)
    expect(isComputerActive(agent, [], [worker])).toBe(true)
    expect(isComputerActive(agent, [], [{ ...worker, stale: true }])).toBe(false)
    expect(
      isComputerActive({ ...agent, status: 'working', activity: 'Browsing docs' }, [], []),
    ).toBe(true)
  })
})

function said(extra: Partial<Message>): Message {
  return { ...screenshot, id: `m-${Object.keys(extra).join('-')}`, attachments: [], ...extra }
}

function chats(...entries: [string, Message[]][]): Record<string, Transcript> {
  return Object.fromEntries(entries.map(([key, messages]) => [key, { status: 'ready', messages }]))
}

function statusOf(
  input: {
    runs?: Run[]
    transcripts?: Record<string, Transcript>
    workers?: WorkerView[]
    who?: Agent
  },
  now = 5_000,
): string {
  const runs = Object.fromEntries((input.runs ?? []).map((item) => [item.runId, item]))
  return botStatus(
    input.who ?? agent,
    { runs, transcripts: input.transcripts ?? {} },
    input.workers ?? [],
    now,
  )
}

function detailOf(
  input: {
    runs?: Run[]
    transcripts?: Record<string, Transcript>
    workers?: WorkerView[]
    who?: Agent
  },
  now = 5_000,
): string {
  const runs = Object.fromEntries((input.runs ?? []).map((item) => [item.runId, item]))
  return botStatusDetail(
    input.who ?? agent,
    { runs, transcripts: input.transcripts ?? {} },
    input.workers ?? [],
    now,
  )
}

const MAIN = 'agent:test-bot:main'

const plan = (state: TeamPlan['steps'][number]['state'], bot = agent.id): TeamPlan => ({
  answerer: 'lead-bot',
  state: 'running',
  source: 'leader',
  steps: [{ id: 's1', bot, task: 'Check the numbers', after: [], state }],
})

describe('botStatus', () => {
  it('is idle with no work and no open question', () => {
    expect(statusOf({})).toBe('idle')
    expect(statusOf({ runs: [run([step('read')], 'done')] })).toBe('idle')
    expect(statusOf({ workers: [{ ...worker, stale: true }] })).toBe('idle')
    expect(statusOf({ transcripts: chats([MAIN, [screenshot]]) })).toBe('idle')
  })

  it('is working for a running turn even without a computer step', () => {
    expect(statusOf({ runs: [run([])] })).toBe('working')
    expect(statusOf({ runs: [run([step('read')])] })).toBe('working')
    expect(statusOf({ runs: [run([step('read')], 'done')] })).toBe('idle')
  })

  it('is working on the computer rule and for an active Worker', () => {
    expect(statusOf({ runs: [run([step('browser')])] })).toBe('working')
    expect(statusOf({ workers: [worker] })).toBe('working')
    expect(statusOf({ who: { ...agent, status: 'working', activity: 'Browsing docs' } })).toBe(
      'working',
    )
  })

  it('waits on an unanswered ask card or a pending approval', () => {
    const choice = said({ choice: { question: 'Which?', options: [], answer: null } })
    expect(statusOf({ transcripts: chats([MAIN, [choice]]) })).toBe('waiting')
    const answered = said({ choice: { question: 'Which?', options: [], answer: { by: 'text' } } })
    expect(statusOf({ transcripts: chats([MAIN, [answered]]) })).toBe('idle')
    const runCard = said({
      run: {
        command: 'ls',
        reason: 'look',
        binding: 'b',
        approval: 'a',
        outcome: null,
        device: null,
        exec: null,
      },
    })
    expect(statusOf({ transcripts: chats([MAIN, [runCard]]) })).toBe('waiting')
    const secret = said({
      secret: { label: 'Key', reason: 'r', target: 't', expiresAt: 9_000, outcome: null },
    })
    expect(statusOf({ transcripts: chats([MAIN, [secret]]) })).toBe('waiting')
    expect(statusOf({ transcripts: chats([MAIN, [secret]]) }, 9_000)).toBe('idle')
    const pending: DraftCard = {
      approval: 'a',
      state: 'pending',
      address: 'test@example.com',
      tool: null,
      review: null,
      expiresAt: 9_000,
      preview: { form: 'table', rows: [] },
    }
    expect(statusOf({ transcripts: chats([MAIN, [said({ draft: pending })]]) })).toBe('waiting')
    const sent = said({ draft: { ...pending, state: 'allowed' } })
    expect(statusOf({ transcripts: chats([MAIN, [sent]]) })).toBe('idle')
  })

  it("counts ask cards only in the bot's own chats", () => {
    const choice = said({ choice: { question: 'Which?', options: [], answer: null } })
    expect(statusOf({ transcripts: chats(['agent:other-bot:main', [choice]]) })).toBe('idle')
    expect(statusOf({ transcripts: { [MAIN]: { status: 'loading' } } })).toBe('idle')
  })

  it('waits on a waiting Worker and on its blocked step in an open team plan', () => {
    expect(statusOf({ workers: [{ ...worker, status: 'waiting' }] })).toBe('waiting')
    const team = 'agent:lead-bot:team-t1'
    expect(statusOf({ transcripts: chats([team, [said({ teamPlan: plan('blocked') })]]) })).toBe(
      'waiting',
    )
    expect(statusOf({ transcripts: chats([team, [said({ teamPlan: plan('running') })]]) })).toBe(
      'idle',
    )
    expect(
      statusOf({ transcripts: chats([team, [said({ teamPlan: plan('blocked', 'other-bot') })]]) }),
    ).toBe('idle')
    const stopped = { ...plan('blocked'), state: 'stopped' as const }
    expect(statusOf({ transcripts: chats([team, [said({ teamPlan: stopped })]]) })).toBe('idle')
  })

  it('shows waiting over working', () => {
    const choice = said({ choice: { question: 'Which?', options: [], answer: null } })
    expect(statusOf({ runs: [run([step('browser')])], transcripts: chats([MAIN, [choice]]) })).toBe(
      'waiting',
    )
    expect(statusOf({ runs: [run([])], transcripts: chats([MAIN, [choice]]) })).toBe('waiting')
    expect(
      statusOf({ runs: [run([])], workers: [worker], transcripts: chats([MAIN, [choice]]) }),
    ).toBe('waiting')
    expect(statusOf({ workers: [worker, { ...worker, id: 'w2', status: 'waiting' }] })).toBe(
      'waiting',
    )
  })
})

describe('botStatusDetail', () => {
  it('separates plain running turns from computer work and keeps waiting first', () => {
    expect(detailOf({})).toBe('idle')
    expect(detailOf({ runs: [run([step('read')], 'done')] })).toBe('idle')
    expect(detailOf({ runs: [run([])] })).toBe('working')
    expect(detailOf({ runs: [run([step('read')])] })).toBe('working')
    expect(detailOf({ runs: [run([step('browser')])] })).toBe('computer')
    expect(detailOf({ workers: [worker] })).toBe('computer')
    expect(detailOf({ who: { ...agent, status: 'working', activity: 'Browsing docs' } })).toBe(
      'computer',
    )
    expect(detailOf({ workers: [{ ...worker, stale: true }] })).toBe('idle')
    const choice = said({ choice: { question: 'Which?', options: [], answer: null } })
    expect(detailOf({ runs: [run([step('browser')])], transcripts: chats([MAIN, [choice]]) })).toBe(
      'waiting',
    )
    expect(
      detailOf({ runs: [run([step('browser')])], workers: [{ ...worker, status: 'waiting' }] }),
    ).toBe('waiting')
  })
})

describe('resolveBotComputer', () => {
  const base = {
    agent,
    runs: [] as Run[],
    messages: null,
    workers: [] as WorkerView[],
    workerId: null,
  }

  it('shows the running browser step with its URL and the latest bot screenshot', () => {
    const computer = resolveBotComputer({
      ...base,
      runs: [run([step('browser', '{"url":"https://example.com/docs"}')])],
      messages: [screenshot],
    })
    expect(computer).toMatchObject({
      source: 'tool',
      kind: 'browser',
      live: true,
      where: 'example.com',
      url: 'https://example.com/docs',
      imageUrl: 'data:image/png;base64,AA',
    })
  })

  it('does not use images the user sent as the screen', () => {
    const computer = resolveBotComputer({
      ...base,
      runs: [run([step('exec')])],
      messages: [{ ...screenshot, role: 'user' }],
    })
    expect(computer).toMatchObject({ source: 'tool', kind: 'terminal', imageUrl: null })
  })

  it('opens the worker the user picked, even over a running tool step', () => {
    const computer = resolveBotComputer({
      ...base,
      runs: [run([step('browser')])],
      workers: [worker],
      workerId: 'w1',
    })
    expect(computer).toMatchObject({ source: 'worker', worker: { id: 'w1' } })
  })

  it('falls back to a live worker, then to the last computer step marked not live', () => {
    expect(resolveBotComputer({ ...base, workers: [worker] })).toMatchObject({ source: 'worker' })
    expect(resolveBotComputer({ ...base, runs: [run([step('computer')], 'done')] })).toMatchObject({
      source: 'tool',
      kind: 'desktop',
      live: false,
    })
    expect(resolveBotComputer(base)).toBeNull()
  })
})

describe('botComputerStore', () => {
  afterEach(() => botComputerStore.reset())

  it('moves status → preview → takeover, and Esc-style exit returns to preview', () => {
    expect(botComputerStore.get().view).toBeNull()
    botComputerStore.togglePreview('test-bot')
    expect(botComputerStore.get().view).toEqual({
      agentId: 'test-bot',
      level: 'preview',
      focus: { kind: 'computer' },
    })
    botComputerStore.open('test-bot', 'takeover', { kind: 'worker', workerId: 'w1' })
    expect(botComputerStore.get().view?.level).toBe('takeover')
    botComputerStore.exitTakeover()
    expect(botComputerStore.get().view).toEqual({
      agentId: 'test-bot',
      level: 'preview',
      focus: { kind: 'worker', workerId: 'w1' },
    })
    botComputerStore.togglePreview('test-bot')
    expect(botComputerStore.get().view).toBeNull()
  })

  it("closes a bot's pane and forgets its Workers when the conversation leaves that bot", () => {
    botComputerStore.reportWorkers('test-bot', [])
    botComputerStore.reportWorkers('other-bot', [])
    botComputerStore.open('test-bot', 'preview', { kind: 'workers' })
    botComputerStore.leave('test-bot')
    expect(botComputerStore.get().view).toBeNull()
    expect(Object.keys(botComputerStore.get().workers)).toEqual(['other-bot'])
  })

  it('keeps team Workers views separate from a member bot computer view', () => {
    botComputerStore.open('chief', 'preview', { kind: 'workers' }, 'team-1')
    expect(botComputerStore.get().view).toEqual({
      agentId: 'chief',
      teamId: 'team-1',
      level: 'preview',
      focus: { kind: 'workers' },
    })
    botComputerStore.leave('chief')
    expect(botComputerStore.get().view?.teamId).toBe('team-1')
    botComputerStore.leaveTeam('other-team')
    expect(botComputerStore.get().view?.teamId).toBe('team-1')
    botComputerStore.leaveTeam('team-1')
    expect(botComputerStore.get().view).toBeNull()
  })
})
