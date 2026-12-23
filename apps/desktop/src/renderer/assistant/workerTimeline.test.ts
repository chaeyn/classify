import type { WorkerTurn, WorkerView } from '@chaeyn/classify-jobs'
import { describe, expect, it } from 'vitest'
import type { TimelineItem } from './timeline'
import { workLabel } from './work'
import { workerTimeline } from './workerTimeline'

const worker = (fields: Partial<WorkerView> = {}): WorkerView => ({
  version: 1,
  id: 'fix',
  title: 'Fix login test',
  kind: 'terminal',
  where: { kind: 'node', label: 'this computer' },
  status: 'running',
  startedAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:05:00.000Z',
  source: 'record',
  stale: false,
  capabilities: [],
  instruction: 'Fix the flaky login test.',
  ...fields,
})

const tool = (title: string, status?: 'done' | 'error'): WorkerTurn => ({
  kind: 'tool',
  tool: title.split(' ')[0] ?? title,
  title,
  ...(status ? { status } : {}),
})

function read(items: readonly TimelineItem[]): string[] {
  return items.map((item) => {
    switch (item.kind) {
      case 'bubble':
        return `${item.message.role}: ${item.message.text}`
      case 'work':
        return `${workLabel(item.work, 0)}: ${item.work.steps
          .map((step) => `${step.title} (${step.status})`)
          .join(', ')}`
      case 'streaming-run':
        return 'Thinking…'
      default:
        return item.kind
    }
  })
}

describe('workerTimeline', () => {
  it("lays a finished Worker's turns out like the bot's own turn", () => {
    const items = workerTimeline(
      worker({
        status: 'done',
        transcript: [
          tool('Read login.test.ts', 'done'),
          tool('Bash Run tests', 'error'),
          { kind: 'assistant', text: 'The test races the session cookie.' },
          tool('Edit login.test.ts'),
          { kind: 'assistant', text: 'Fixed; all 12 tests pass.' },
        ],
      }),
    )
    expect(read(items)).toEqual([
      'user: Fix the flaky login test.',
      'Worked: Read login.test.ts (done), Bash Run tests (error)',
      'assistant: The test races the session cookie.',
      'Worked: Edit login.test.ts (done)',
      'assistant: Fixed; all 12 tests pass.',
    ])
  })

  it('keeps the recorded prompt instead of repeating the instruction', () => {
    const items = workerTimeline(
      worker({
        status: 'done',
        transcript: [
          { kind: 'user', text: 'Fix it, please.' },
          { kind: 'assistant', text: 'Done.' },
        ],
      }),
    )
    expect(read(items)).toEqual(['user: Fix it, please.', 'assistant: Done.'])
  })

  it('shows only the running step while a live Worker has not replied last', () => {
    const items = workerTimeline(
      worker({ transcript: [tool('Read login.test.ts', 'done'), tool('Bash npm test')] }),
    )
    expect(read(items)).toEqual([
      'user: Fix the flaky login test.',
      'Working: Read login.test.ts (done), Bash npm test (running)',
    ])
  })

  it('shows an empty Working line right after the prompt, and stops once a live Worker has replied', () => {
    expect(read(workerTimeline(worker()))).toEqual(['user: Fix the flaky login test.', 'Working: '])
    const replied = workerTimeline(
      worker({ transcript: [tool('Bash npm test'), { kind: 'assistant', text: 'Tests pass.' }] }),
    )
    expect(read(replied)).toEqual([
      'user: Fix the flaky login test.',
      'Worked: Bash npm test (running)',
      'assistant: Tests pass.',
    ])
  })
})
