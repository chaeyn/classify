import { describe, expect, it } from 'vitest'
import type { Message, Run } from '../../shared/assistant'
import { initialState, selectSessionTimeline, type AssistantState } from './store'
import type { TimelineItem } from './timeline'

const SESSION = 'worker:conv-1'
const at = (seconds: number) => Date.parse('2026-01-01T00:00:00.000Z') + seconds * 1000

function message(id: string, role: Message['role'], text: string, timestamp: number): Message {
  return { id, role, text, timestamp, attachments: [], error: false, tool: null }
}

function step(id: string, turn: string, timestamp: number, title = 'Read login.test.ts'): Message {
  return {
    ...message(id, 'tool', title, timestamp),
    tool: { tool: 'read', title, input: null, output: null, status: 'done' },
    workTurn: {
      id: turn,
      state: 'done',
      startedAt: timestamp - 1000,
      endedAt: timestamp,
      background: true,
    },
  }
}

function assistant(id: string, turn: string, text: string, timestamp: number): Message {
  return { ...message(id, 'assistant', text, timestamp), serverTurnId: turn }
}

function run(id: string, state: Run['state'], startedAt: number, endedAt: number | null): Run {
  return {
    runId: id,
    sessionKey: SESSION,
    agentId: 'bot-1',
    state,
    startedAt,
    endedAt,
    progress: null,
    draft: '',
    error: null,
    steps: [],
    background: true,
    statusLine: true,
  }
}

function timeline(messages: Message[], runs: Run[] = []): TimelineItem[] {
  const state: AssistantState = {
    ...initialState,
    transcripts: { [SESSION]: { status: 'ready', messages } },
    runs: Object.fromEntries(runs.map((item) => [item.runId, item])),
  }
  return selectSessionTimeline(state, SESSION, at(60))
}

function read(items: readonly TimelineItem[]): string[] {
  return items.flatMap((item) => {
    if (item.kind === 'bubble') return [`${item.message.role}: ${item.message.text}`]
    if (item.kind === 'work')
      return [`work: ${item.work.steps.map((entry) => entry.title).join(', ')}`]
    return []
  })
}

describe('Worker session timeline', () => {
  const messages = [
    message('u1', 'user', 'Fix the flaky login test.', at(0)),
    assistant('a1', 'turn-1', 'Let me look at the test.', at(1)),
    step('s1', 'turn-1', at(2)),
    assistant('a2', 'turn-2', 'The test races the session cookie.', at(3)),
    step('s2', 'turn-2', at(4), 'Edit login.test.ts'),
    message('u2', 'user', 'Now run the suite.', at(5)),
    assistant('a3', 'turn-3', 'All 340 tests pass.', at(6)),
    step('s3', 'turn-3', at(7), 'npm test'),
  ]
  const turns = [
    run('turn-1', 'done', at(1), at(2)),
    run('turn-2', 'done', at(3), at(4)),
    run('turn-3', 'done', at(6), at(7)),
  ]

  it('keeps every finished turn’s text and steps with live runs', () => {
    expect(read(timeline(messages, turns))).toEqual([
      'user: Fix the flaky login test.',
      'assistant: Let me look at the test.',
      'work: Read login.test.ts',
      'assistant: The test races the session cookie.',
      'work: Edit login.test.ts',
      'user: Now run the suite.',
      'assistant: All 340 tests pass.',
      'work: npm test',
    ])
  })

  it('keeps every finished turn’s text and steps after reopening', () => {
    expect(read(timeline(messages))).toEqual([
      'user: Fix the flaky login test.',
      'assistant: Let me look at the test.',
      'work: Read login.test.ts',
      'assistant: The test races the session cookie.',
      'work: Edit login.test.ts',
      'user: Now run the suite.',
      'assistant: All 340 tests pass.',
      'work: npm test',
    ])
  })

  it('drops a running empty turn that only ends because a later answer exists', () => {
    const items = timeline(
      [message('u1', 'user', 'Fix it.', at(0)), assistant('a1', 'turn-1', 'Done.', at(2))],
      [run('stale', 'running', at(1), null)],
    )
    expect(read(items)).toEqual(['user: Fix it.', 'assistant: Done.'])
  })

  it('keeps a Worker turn that has steps but no assistant text', () => {
    const items = timeline([message('u1', 'user', 'Fix it.', at(0)), step('s1', 'turn-1', at(2))])
    expect(read(items)).toEqual(['user: Fix it.', 'work: Read login.test.ts'])
  })
})
