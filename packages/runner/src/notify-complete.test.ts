import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_LOCATION,
  NOTIFY_DEFAULTS,
  parseRunId,
  type LocationId,
  type RunId,
  type WorkspacesSettings,
} from './model.js'
import type { RunRecord } from './discovery.js'
import {
  completionIdempotencyKey,
  completionMessage,
  createCompletionNotifier,
  shouldNotify,
} from './notify-complete.js'
import type { RunsSource } from './source.js'

const settings = (overrides: Partial<WorkspacesSettings> = {}): WorkspacesSettings => ({
  local: { session: 'maru-runs', root: '~/.maru/runs' },
  remotes: [],
  defaultLocation: LOCAL_LOCATION,
  ...NOTIFY_DEFAULTS,
  ...overrides,
})

const record = (overrides: Partial<RunRecord['summary']> = {}): RunRecord => ({
  dir: '/home/test/.maru/runs/20261117-1200-fix',
  target: null,
  ownsWindow: true,
  summary: {
    id: parseRunId('20261117-1200-fix') as RunId,
    name: 'fix',
    state: 'succeeded',
    startedAt: 1,
    endedAt: 2,
    lastActivityAt: 2,
    lastLine: null,
    resultFirstLine: 'Shipped the fix.',
    reported: false,
    live: false,
    engine: 'claude-code',
    ownerSession: 'agent:chief:main',
    notifyComplete: true,
    ...overrides,
  },
})

function source(seed: RunRecord[], location: LocationId = LOCAL_LOCATION): RunsSource {
  const reported = new Set<string>()
  const live = () =>
    seed.map((run) => ({
      ...run,
      summary: { ...run.summary, reported: reported.has(run.summary.id) || run.summary.reported },
    }))
  return {
    location: {
      id: location,
      kind: location === LOCAL_LOCATION ? 'local' : 'ssh',
      label: location === LOCAL_LOCATION ? 'This computer' : 'test-box',
    },
    tmux: () => Promise.resolve({ ok: true, stdout: '' }),
    exec: () => Promise.resolve({ ok: true, stdout: '' }),
    list: () => Promise.resolve({ records: live(), problem: null }),
    find: (id) => Promise.resolve(live().find((r) => r.summary.id === id) ?? null),
    readLog: () => Promise.resolve(''),
    markStopped: () => Promise.resolve(),
    markReported: (run) => {
      if (reported.has(run.summary.id)) return Promise.resolve(false)
      reported.add(run.summary.id)
      return Promise.resolve(true)
    },
    ptyCommand: () => ['tmux', []],
    plainShell: () => ({ file: '/bin/sh', args: ['-l'] }),
    closeWindowAfterStop: true,
  }
}

describe('completionMessage', () => {
  it('names the run, location, outcome, and result path without secrets', () => {
    expect(
      completionMessage({
        id: '20261117-1200-fix',
        locationLabel: 'This Mac',
        locationId: LOCAL_LOCATION,
        state: 'succeeded',
        runDir: '/home/test/.maru/runs/20261117-1200-fix',
        resultFirstLine: 'Shipped the fix.',
      }),
    ).toBe(
      [
        'Classify run finished: 20261117-1200-fix',
        'Location: This Mac (local)',
        'Outcome: succeeded',
        'Result: /home/test/.maru/runs/20261117-1200-fix/result.md',
        'Summary: Shipped the fix.',
      ].join('\n'),
    )
  })
})

describe('shouldNotify', () => {
  it('skips when global off, per-run off, already reported, running, or no owner', () => {
    expect(shouldNotify(settings({ notifyRunComplete: false }), record().summary)).toBe(false)
    expect(shouldNotify(settings(), record({ notifyComplete: false }).summary)).toBe(false)
    expect(shouldNotify(settings(), record({ reported: true }).summary)).toBe(false)
    expect(shouldNotify(settings(), record({ state: 'running' }).summary)).toBe(false)
    expect(shouldNotify(settings(), record({ ownerSession: null }).summary)).toBe(false)
    expect(shouldNotify(settings(), record().summary)).toBe(true)
  })
})

describe('createCompletionNotifier', () => {
  it('sends exactly once and marks .reported, including after a restart scan', async () => {
    const send = vi.fn(() => Promise.resolve({ ok: true as const }))
    const finished = record()
    const runs = source([finished])
    const notifier = createCompletionNotifier({ send })

    await notifier.scan([runs], settings())
    await notifier.scan([runs], settings())

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      sessionKey: 'agent:chief:main',
      message: expect.stringContaining('Outcome: succeeded') as string,
      idempotencyKey: completionIdempotencyKey(LOCAL_LOCATION, finished.summary.id),
    })
    expect((await runs.list()).records[0]?.summary.reported).toBe(true)
    notifier.dispose()
  })

  it('does not mark reported when the Gateway send fails, so a later scan retries', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Not connected to the Gateway' })
      .mockResolvedValueOnce({ ok: true })
    const finished = record()
    const runs = source([finished])
    const notifier = createCompletionNotifier({ send })

    await notifier.scan([runs], settings())
    expect((await runs.list()).records[0]?.summary.reported).toBe(false)
    await notifier.scan([runs], settings())
    expect(send).toHaveBeenCalledTimes(2)
    expect((await runs.list()).records[0]?.summary.reported).toBe(true)
    notifier.dispose()
  })

  it('skips a run with notify=0 even when global notify is on', async () => {
    const send = vi.fn(() => Promise.resolve({ ok: true as const }))
    const notifier = createCompletionNotifier({ send })
    await notifier.scan([source([record({ notifyComplete: false })])], settings())
    expect(send).not.toHaveBeenCalled()
    notifier.dispose()
  })
})
