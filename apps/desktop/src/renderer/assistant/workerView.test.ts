import type { WorkerView } from '../../shared/jobs'
import { describe, expect, it } from 'vitest'
import type { Message } from '../../shared/assistant'
import type { LocatedRun, RunsListing } from '../../shared/runs'
import type { ThreadItem } from './Thread'
import type { Work } from './timeline'
import {
  isLiveWorker,
  isTeamStartedWorker,
  placeWorkerStarts,
  RECENT_WORKER_MS,
  settleWorker,
  showsWorkerDeviceChip,
  TEAM_FINISHED_WORKER_TTL_MS,
  workerActivityLine,
  workerActivityTitle,
  workerDock,
  workerEndKey,
  workerEngineLabel,
  workerKindLabel,
  workerSections,
  type TeamWorkerScope,
} from './workerView'

const worker = (id: string, fields: Partial<WorkerView> = {}): WorkerView => ({
  version: 1,
  id,
  title: id,
  kind: 'local-agent',
  where: { kind: 'node', label: 'this computer' },
  status: 'running',
  startedAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:00:00.000Z',
  source: 'record',
  stale: false,
  capabilities: [],
  ...fields,
})

const bubble = (id: string, role: Message['role'], at: string): ThreadItem => ({
  kind: 'bubble',
  key: id,
  delivery: { state: 'delivered' },
  message: {
    id,
    role,
    text: id,
    timestamp: Date.parse(at),
    attachments: [],
    error: false,
    tool: null,
  },
})

describe('showsWorkerDeviceChip', () => {
  it('shows no chip for a Worker on the main device', () => {
    expect(
      showsWorkerDeviceChip(
        worker('main', {
          deviceId: 'dev-primary',
          deviceName: 'Home server',
          devicePrimary: true,
        }),
      ),
    ).toBe(false)
  })

  it('shows the chip for a Worker on another device', () => {
    expect(
      showsWorkerDeviceChip(worker('joined', { deviceId: 'dev-mac', deviceName: 'Studio' })),
    ).toBe(true)
    expect(showsWorkerDeviceChip(worker('ssh', { deviceId: 'dev-ssh' }))).toBe(true)
  })

  it('shows no chip when the Worker has no device', () => {
    expect(showsWorkerDeviceChip(worker('local'))).toBe(false)
  })
})

describe('workerDock', () => {
  const now = Date.parse('2026-11-17T12:00:00.000Z')
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
  const ids = (list: readonly WorkerView[]) => list.map((w) => w.id)
  const none = new Set<string>()

  it('lists running Workers newest first, then unseen recent finishes, routines left out', () => {
    const dock = workerDock(
      [
        worker('older', { startedAt: at(20) }),
        worker('newer', { status: 'waiting', startedAt: at(5) }),
        worker('done', { status: 'done', updatedAt: at(2) }),
        worker('failed', { status: 'failed', updatedAt: at(1) }),
        worker('routine', { kind: 'cron', startedAt: at(1) }),
      ],
      now,
      new Set(['done:done']),
    )
    expect(dock.kind).toBe('live')
    if (dock.kind !== 'live') return
    expect(ids(dock.running)).toEqual(['newer', 'older'])
    expect(ids(dock.finished)).toEqual(['failed'])
  })

  it('groups by status: running rows are only live Workers, finishes go to the summary', () => {
    const dock = workerDock(
      [
        worker('a', { startedAt: at(9) }),
        worker('b', { status: 'blocked', startedAt: at(8) }),
        worker('c', { status: 'done', progress: 'tmux window closed', updatedAt: at(1) }),
        worker('d', { status: 'stale', stale: true, updatedAt: at(1) }),
        worker('e', { status: 'running', stale: true, updatedAt: at(1) }),
      ],
      now,
      none,
    )
    if (dock.kind !== 'live') throw new Error(`expected live, got ${dock.kind}`)
    expect(ids(dock.running)).toEqual(['b', 'a'])
    expect(dock.running.every(isLiveWorker)).toBe(true)
    expect(ids(dock.finished).sort()).toEqual(['c', 'd', 'e'])
  })

  it('folds to a finished summary once nothing runs, until each finish is seen', () => {
    const finished = [
      worker('a', { status: 'done', updatedAt: at(3) }),
      worker('b', { status: 'cancelled', updatedAt: at(1) }),
    ]
    expect(workerDock(finished, now, none)).toMatchObject({
      kind: 'finished',
      finished: [{ id: 'b' }, { id: 'a' }],
    })
    expect(workerDock(finished, now, new Set(['b:cancelled']))).toMatchObject({
      kind: 'finished',
      finished: [{ id: 'a' }],
    })
    expect(workerDock(finished, now, new Set(finished.map(workerEndKey)))).toEqual({
      kind: 'hidden',
    })
  })

  it('stays dismissed for a stale Worker whose updatedAt moves to now on every poll', () => {
    const stale = (polledAt: number) =>
      worker('lost', { status: 'stale', stale: true, updatedAt: new Date(polledAt).toISOString() })
    const seen = new Set([workerEndKey(stale(now))])
    expect(workerDock([stale(now + 3_000)], now + 3_000, seen)).toEqual({ kind: 'hidden' })
  })

  it('shows a Worker again when it ends a new way, and hides old finishes', () => {
    const seen = new Set([workerEndKey(worker('fix', { status: 'running' }))])
    expect(workerDock([worker('fix', { status: 'done', updatedAt: at(1) })], now, seen).kind).toBe(
      'finished',
    )
    const old = worker('old', {
      status: 'done',
      updatedAt: new Date(now - RECENT_WORKER_MS - 1).toISOString(),
    })
    expect(workerDock([old], now, none)).toEqual({ kind: 'hidden' })
    expect(workerDock([], now, none)).toEqual({ kind: 'hidden' })
  })
})

describe('Worker row text', () => {
  it('names the engine and model, or the kind when the record names no engine', () => {
    expect(workerEngineLabel(worker('a', { engine: 'claude' }), 'Opus 5.5')).toBe(
      'Claude Code · Opus 5.5',
    )
    expect(workerEngineLabel(worker('a', { engine: 'claude-sdk' }), 'Sonnet 5.5')).toBe(
      'Claude Agent SDK · Sonnet 5.5',
    )
    expect(
      workerEngineLabel(
        worker('a', {
          kind: 'cloud-agent',
          control: { kind: 'provider', provider: 'cursor-cloud', remoteId: 'bc-1' },
        }),
      ),
    ).toBe('Cursor Cloud')
    expect(workerEngineLabel(worker('a', { kind: 'ci' }))).toBe('CI')
    expect(workerKindLabel('command')).toBe('Command')
    expect(workerEngineLabel(worker('a', { kind: 'command' }))).toBe('Command')
  })

  it("shows the model a Worker's record names, unless the transcript names one", () => {
    const agy = worker('a', { engine: 'antigravity', model: 'gemini-4-neon-high' })
    expect(workerEngineLabel(agy)).toBe('Antigravity · gemini-4-neon-high')
    expect(workerEngineLabel(agy, 'Gemini 4 Neon')).toBe('Antigravity · Gemini 4 Neon')
  })
})

describe('workerActivityTitle', () => {
  const stepWorker = (tool: string, title: string) =>
    worker('a', { transcript: [{ kind: 'tool', tool, title }] })

  it('keeps the raw tool id for a tooltip when the line is readable', () => {
    expect(workerActivityTitle(stepWorker('mcp__brain__search', 'mcp__brain__search notes'))).toBe(
      'mcp__brain__search notes',
    )
    const gmail = stepWorker('gmail/work', 'gmail/work send_message')
    expect(workerActivityLine(gmail)).toBe('Gmail (work): send message')
    expect(workerActivityTitle(gmail)).toBe('gmail/work send_message')
  })

  it('has no tooltip when the line was already plain', () => {
    expect(workerActivityTitle(stepWorker('Edit', 'Edit launch.mjs'))).toBeUndefined()
  })
})

describe('workerActivityLine', () => {
  const steps = (...titles: [string, string][]) =>
    titles.map(([tool, title]) => ({ kind: 'tool' as const, tool, title }))

  it("words a live Worker's latest step as an action", () => {
    const line = (tool: string, title: string) =>
      workerActivityLine(worker('a', { transcript: steps([tool, title]), progress: 'p' }))
    expect(line('Edit', 'Edit launch.mjs')).toBe('Editing launch.mjs')
    expect(line('Bash', 'Bash npm run check')).toBe('Running npm run check')
    expect(line('Bash', 'Bash Run the unit tests')).toBe('Run the unit tests')
    expect(line('mcp__brain__search', 'mcp__brain__search notes')).toBe('Brain: search notes')
  })

  it('prefers live activity over a longer progress report', () => {
    expect(
      workerActivityLine(
        worker('a', { progress: '## Report\n\nModel | F1\nY5 | 0.9', activity: 'Writing eval.md' }),
      ),
    ).toBe('Writing eval.md')
  })

  it('prefers progress over the last step once the Worker is finished', () => {
    const transcript = steps(['Edit', 'Edit launch.mjs'])
    expect(workerActivityLine(worker('a', { status: 'done', transcript }))).toBe('Edit launch.mjs')
    expect(
      workerActivityLine(worker('a', { status: 'done', transcript, progress: 'Opened PR' })),
    ).toBe('Opened PR')
  })

  it('prefers one-line activity over a multi-line report in every status', () => {
    const report = '## Evaluation report\n\n| Metric | Value |\n| --- | --- |\n| F1 | 0.88 |'
    expect(
      workerActivityLine(worker('a', { progress: report, activity: 'Writing eval/report.md' })),
    ).toBe('Writing eval/report.md')
    expect(
      workerActivityLine(
        worker('a', { status: 'done', progress: report, activity: 'Writing eval/report.md' }),
      ),
    ).toBe('Writing eval/report.md')
  })

  it('falls back to the first plain line of a multi-line report when activity is missing', () => {
    const report = '## Evaluation report\n\n| Metric | Value |\n| --- | --- |\n| F1 | 0.88 |'
    expect(workerActivityLine(worker('a', { progress: report }))).toBe('Evaluation report')
    expect(workerActivityLine(worker('a', { status: 'done', progress: report }))).toBe(
      'Evaluation report',
    )
    expect(
      workerActivityLine(
        worker('a', {
          status: 'failed',
          progress: '```\nepoch 1 loss 0.9\nepoch 2 loss 0.4\n```',
        }),
      ),
    ).toBe('epoch 1 loss 0.9')
    expect(
      workerActivityLine(
        worker('a', { status: 'done', progress: '- [ ] Train the model\n- [x] Load data' }),
      ),
    ).toBe('Train the model')
  })

  it('falls back to the last output line that has real words in it', () => {
    expect(workerActivityLine(worker('a', { output: 'ready\n\necho: hi\n' }))).toBe('echo: hi')
    expect(workerActivityLine(worker('a', { output: 'all 12 tests pass\n⠋\n4\n*\n' }))).toBe(
      'all 12 tests pass',
    )
    expect(workerActivityLine(worker('a', { output: '✻ Compiling the bundle' }))).toBe(
      'Compiling the bundle',
    )
  })

  it('is empty when only spinner glyphs and TUI chrome remain', () => {
    const junk = ['*', '4', '⠙ ⠹', '✦ ✻ ✶ ✢ ·', '╭────╮', '│ > │', '  esc to interrupt  ', '']
    expect(workerActivityLine(worker('a', { output: junk.join('\n') }))).toBeNull()
    expect(workerActivityLine(worker('a', { status: 'done' }))).toBeNull()
  })
})

describe('settleWorker', () => {
  const attached = worker('fix', { attach: { kind: 'tmux', target: 'maru-jobs:fix' } })
  const run = (id: string, live: boolean) => ({ id, live }) as unknown as LocatedRun
  const listing = (...runs: LocatedRun[]): RunsListing => ({ locations: [], terminals: [], runs })

  it('finishes a running Worker whose Maru run has no tmux window left', () => {
    const settled = settleWorker(attached, listing(run('fix', false)))
    expect(settled.status).toBe('done')
    expect(isLiveWorker(settled)).toBe(false)
  })

  it('finishes a running Worker whose progress says its tmux window closed', () => {
    const closed = worker('fix', { progress: 'tmux window closed' })
    expect(settleWorker(closed, null).status).toBe('done')
    expect(settleWorker({ ...closed, status: 'failed' }, null).status).toBe('failed')
  })

  it('trusts the record while the run is live, unknown, or the Worker has no terminal', () => {
    expect(settleWorker(attached, listing(run('fix', false), run('fix', true)))).toBe(attached)
    expect(settleWorker(attached, listing(run('other', false)))).toBe(attached)
    expect(settleWorker(attached, null)).toBe(attached)
    const plain = worker('fix')
    expect(settleWorker(plain, listing(run('fix', false)))).toBe(plain)
    const failed = { ...attached, status: 'failed' as const }
    expect(settleWorker(failed, listing(run('fix', false)))).toBe(failed)
  })
})

describe('placeWorkerStarts', () => {
  const work = (key: string, at: string, steps: string[] = []): ThreadItem => {
    const startedAt = Date.parse(at)
    const trace: Work = {
      state: 'done',
      startedAt,
      endedAt: startedAt + 60_000,
      steps: steps.map((id, index) => ({
        id,
        tool: 'exec',
        title: id,
        status: 'done',
        startedAt: startedAt + index * 1_000,
        endedAt: startedAt + index * 1_000,
        input: null,
        output: null,
      })),
      subagents: [],
    }
    return { kind: 'work', key, work: trace }
  }
  const items: ThreadItem[] = [
    bubble('ask-1', 'user', '2026-11-17T10:00:00.000Z'),
    work('work-1', '2026-11-17T10:00:01.000Z', ['launch', 'check']),
    bubble('reply-1', 'assistant', '2026-11-17T10:00:30.000Z'),
    { kind: 'day-stamp', key: 'stamp', label: 'Today 11:00 AM' },
    bubble('ask-2', 'user', '2026-11-17T11:00:00.000Z'),
    work('work-2', '2026-11-17T11:00:01.000Z', ['plan']),
    work('work-3', '2026-11-17T11:00:40.000Z', ['ship']),
    bubble('reply-2', 'assistant', '2026-11-17T11:01:30.000Z'),
  ]
  const steps = (placed: ThreadItem[]) =>
    placed.flatMap((item) =>
      item.kind === 'work'
        ? [`${item.key}: ${item.work.steps.map((s) => s.title).join(', ')}`]
        : [],
    )
  const place = (...workers: WorkerView[]) => steps(placeWorkerStarts(items, workers, 'chat'))

  it('adds a Started Worker step to the trace running when it started, in time order', () => {
    const placed = placeWorkerStarts(
      items,
      [worker('first', { title: 'Fix login test', startedAt: '2026-11-17T10:00:01.500Z' })],
      'chat',
    )
    expect(placed.map((item) => item.key)).toEqual(items.map((item) => item.key))
    expect(steps(placed)).toEqual([
      'work-1: launch, Started Worker: Fix login test, check',
      'work-2: plan',
      'work-3: ship',
    ])
  })

  it('picks the trace covering the start among several in a turn, allowing clock skew', () => {
    expect(place(worker('late', { startedAt: '2026-11-17T11:00:42.000Z' }))).toContain(
      'work-3: ship, Started Worker: late',
    )
    expect(place(worker('early', { startedAt: '2026-11-17T10:59:58.000Z' }))).toContain(
      'work-2: Started Worker: early, plan',
    )
  })

  it('leaves alone Workers no trace covers, other chats, routines, and subagents', () => {
    expect(
      place(
        worker('after', { startedAt: '2026-11-17T10:30:00.000Z' }),
        worker('elsewhere', { parentSessionKey: 'other', startedAt: '2026-11-17T10:00:05.000Z' }),
        worker('routine', { kind: 'cron', startedAt: '2026-11-17T10:00:05.000Z' }),
        worker('sub', { kind: 'subagent', startedAt: '2026-11-17T10:00:05.000Z' }),
      ),
    ).toEqual(['work-1: launch, check', 'work-2: plan', 'work-3: ship'])
  })

  it('adds the step to a running trace and to a silent system-event trace', () => {
    const trace = (at: string, state: Work['state']): Work => ({
      state,
      startedAt: Date.parse(at),
      endedAt: state === 'running' ? null : Date.parse(at) + 60_000,
      steps: [],
      subagents: [],
    })
    const traces: ThreadItem[] = [
      { kind: 'work', key: 'live', work: trace('2026-11-17T12:00:00.000Z', 'running') },
      {
        kind: 'system-event',
        key: 'wake',
        message: {
          id: 'wake',
          role: 'user',
          text: '[cron:daily]',
          timestamp: Date.parse('2026-11-17T13:00:00.000Z'),
          attachments: [],
          error: false,
          tool: null,
        },
        event: { kind: 'routine', label: 'Routine ran', rawText: '' },
        work: trace('2026-11-17T13:00:00.000Z', 'done'),
        handledSilently: true,
      },
    ]
    const placed = placeWorkerStarts(
      traces,
      [
        worker('a', { startedAt: '2026-11-17T12:30:00.000Z' }),
        worker('b', { startedAt: '2026-11-17T13:00:30.000Z' }),
      ],
      null,
    )
    expect(
      placed.map((item) =>
        item.kind === 'work' || item.kind === 'system-event'
          ? item.work?.steps.map((step) => step.title)
          : null,
      ),
    ).toEqual([['Started Worker: a'], ['Started Worker: b']])
  })
})

describe('workerSections', () => {
  const now = Date.parse('2026-11-20T12:00:00.000Z')
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString()

  it('puts live Workers on top and finished ones below, newest first', () => {
    const sections = workerSections(
      [
        worker('old-run', { updatedAt: at(5) }),
        worker('done', { status: 'done', updatedAt: at(2) }),
        worker('needs-input', { status: 'waiting', updatedAt: at(1) }),
        worker('failed', { status: 'failed', updatedAt: at(1) }),
        worker('stopped', { status: 'cancelled', updatedAt: at(3) }),
        worker('stale', { stale: true, updatedAt: at(4) }),
      ],
      now,
    )
    expect(sections.running.map((w) => w.id)).toEqual(['needs-input', 'old-run'])
    expect(sections.finished.map((w) => w.id)).toEqual(['failed', 'done', 'stopped', 'stale'])
  })

  it('drops finished Workers last updated more than three days ago, never live ones', () => {
    const sections = workerSections(
      [
        worker('just-in', { status: 'done', updatedAt: at(72) }),
        worker('too-old', { status: 'failed', updatedAt: at(72.1) }),
        worker('long-runner', { updatedAt: at(24 * 10) }),
      ],
      now,
    )
    expect(sections.finished.map((w) => w.id)).toEqual(['just-in'])
    expect(sections.running.map((w) => w.id)).toEqual(['long-runner'])
  })

  it('orders team Workers with team-started first, then newest start time, and drops finishes older than one day', () => {
    const scope: TeamWorkerScope = {
      teamId: 'team-1',
      sessionKeys: new Set(['agent:chief:group-team-1', 'agent:writer:seat-team-1']),
    }
    const startAt = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString()
    const workers = [
      worker('member-1on1-newer', {
        agentId: 'writer',
        startedAt: startAt(0.5),
        updatedAt: startAt(0.5),
      }),
      worker('seat-older', {
        agentId: 'writer',
        parentSessionKey: 'agent:writer:seat-team-1',
        startedAt: startAt(2),
        updatedAt: startAt(2),
      }),
      worker('team-newest', {
        agentId: 'chief',
        teamId: 'team-1',
        startedAt: startAt(1),
        updatedAt: startAt(1),
      }),
      worker('done-team', {
        agentId: 'chief',
        teamId: 'team-1',
        status: 'done',
        startedAt: startAt(5),
        updatedAt: startAt(4),
      }),
      worker('done-1on1', {
        agentId: 'scout',
        status: 'done',
        startedAt: startAt(2),
        updatedAt: startAt(1),
      }),
      worker('done-stale-day', {
        agentId: 'scout',
        status: 'done',
        startedAt: startAt(30),
        updatedAt: new Date(now - TEAM_FINISHED_WORKER_TTL_MS - 1_000).toISOString(),
      }),
    ]
    const [member1on1, seatOlder] = workers
    if (!member1on1 || !seatOlder) throw new Error('expected workers')
    expect(isTeamStartedWorker(seatOlder, scope)).toBe(true)
    expect(isTeamStartedWorker(member1on1, scope)).toBe(false)

    const sections = workerSections(workers, now, scope)
    expect(sections.running.map((w) => w.id)).toEqual([
      'team-newest',
      'seat-older',
      'member-1on1-newer',
    ])
    expect(sections.finished.map((w) => w.id)).toEqual(['done-team', 'done-1on1'])

    const dock = workerDock(workers, now, new Set(), scope)
    expect(dock.kind).toBe('live')
    if (dock.kind === 'live') {
      expect(dock.running.map((w) => w.id)).toEqual([
        'team-newest',
        'seat-older',
        'member-1on1-newer',
      ])
      expect(dock.finished.map((w) => w.id)).toEqual(['done-team', 'done-1on1'])
    }
  })
})
