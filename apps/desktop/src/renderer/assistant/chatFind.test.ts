import { describe, expect, it } from 'vitest'
import type { Message, Run } from '../../shared/assistant'
import type { ThreadItem } from './Thread'
import {
  FIND_WINDOW_SIZE,
  buildFindMatches,
  collectFindEntries,
  findWindowMessages,
  matchFindShortcut,
} from './chatFind'

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0)

function message(id: string, role: Message['role'], text: string): Message {
  return {
    id,
    role,
    text,
    timestamp: NOW,
    attachments: [],
    error: false,
    tool: null,
  }
}

function bubble(id: string, role: Message['role'], text: string): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: message(id, role, text),
    delivery: { state: 'delivered' },
  }
}

function streaming(draft: string, runId = 'run-1'): ThreadItem {
  const run: Run = {
    runId,
    sessionKey: 'agent:test:main',
    agentId: 'test',
    state: 'running',
    startedAt: NOW,
    endedAt: null,
    progress: null,
    draft,
    error: null,
    steps: [],
  }
  return { kind: 'streaming-run', key: `run-${runId}`, run }
}

describe('collectFindEntries', () => {
  it('keeps only user and assistant bubbles and streaming text in order', () => {
    const items: ThreadItem[] = [
      { kind: 'day-stamp', key: 'day-1', label: 'Today' },
      bubble('u1', 'user', 'First question'),
      { kind: 'system-line', key: 's1', message: message('s1', 'system', 'System notice') },
      {
        kind: 'work',
        key: 'work-1',
        work: { state: 'done', startedAt: NOW, endedAt: NOW, steps: [], subagents: [] },
      },
      bubble('a1', 'assistant', 'First answer'),
      bubble('tool', 'tool', 'Tool text'),
      streaming('Streaming draft'),
    ]

    expect(collectFindEntries(items).map((entry) => [entry.id, entry.role, entry.text])).toEqual([
      ['u1', 'user', 'First question'],
      ['a1', 'assistant', 'First answer'],
      ['run-run-1', 'assistant', 'Streaming draft'],
    ])
  })

  it('strips the team preamble from user bubbles and includes team replies', () => {
    const items: ThreadItem[] = [
      bubble('u1', 'user', '[Classify group: Design review]\nUser message:\nShip it'),
      {
        kind: 'bubble',
        key: 'a1',
        message: message('a1', 'assistant', 'Team reply text'),
        delivery: { state: 'delivered' },
        speakerAgentId: 'research',
      },
    ]
    const entries = collectFindEntries(items)
    expect(entries[0]?.text).toBe('Ship it')
    expect(entries[1]?.text).toBe('Team reply text')
  })
})

describe('findWindowMessages and buildFindMatches', () => {
  it('uses only the newest 100 messages by default', () => {
    const items: ThreadItem[] = Array.from({ length: 120 }, (_, index) =>
      bubble(
        `m${String(index)}`,
        index % 2 === 0 ? 'user' : 'assistant',
        index === 0 ? 'oldest token' : index === 119 ? 'newest token' : `Message ${String(index)}`,
      ),
    )
    const entries = collectFindEntries(items)
    const window = findWindowMessages(entries, FIND_WINDOW_SIZE)
    expect(window).toHaveLength(100)
    expect(window[0]?.id).toBe('m20')
    expect(buildFindMatches(window, 'oldest token')).toEqual([])
    expect(buildFindMatches(window, 'NEWEST TOKEN')).toHaveLength(1)
  })

  it('orders matches newest message first and text order within a message', () => {
    const messages = findWindowMessages(
      collectFindEntries([
        bubble('m1', 'user', 'alpha beta ALPHA'),
        bubble('m2', 'assistant', 'Alpha only'),
      ]),
      FIND_WINDOW_SIZE,
    )
    const matches = buildFindMatches(messages, 'alpha')
    expect(matches.map((match) => [match.messageId, match.start, match.ordinal])).toEqual([
      ['m2', 0, 0],
      ['m1', 0, 0],
      ['m1', 11, 1],
    ])
  })

  it('returns no matches for an empty query or non-matching text', () => {
    const messages = findWindowMessages(collectFindEntries([bubble('m1', 'user', 'Hello')]), 100)
    expect(buildFindMatches(messages, '')).toEqual([])
    expect(buildFindMatches(messages, 'missing')).toEqual([])
  })
})

describe('matchFindShortcut', () => {
  const base = {
    key: 'f',
    code: 'KeyF',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  }

  it('matches Cmd+F on macOS and Ctrl+F elsewhere', () => {
    expect(matchFindShortcut({ ...base, metaKey: true }, 'darwin')).toBe(true)
    expect(matchFindShortcut({ ...base, ctrlKey: true }, 'darwin')).toBe(false)
    expect(matchFindShortcut({ ...base, ctrlKey: true }, 'linux')).toBe(true)
    expect(matchFindShortcut({ ...base, metaKey: true }, 'linux')).toBe(false)
  })

  it('ignores other modifiers and keys', () => {
    expect(matchFindShortcut({ ...base, metaKey: true, shiftKey: true }, 'darwin')).toBe(false)
    expect(matchFindShortcut({ ...base, ctrlKey: true, altKey: true }, 'linux')).toBe(false)
    expect(matchFindShortcut({ ...base, ctrlKey: true, key: 'g', code: 'KeyG' }, 'linux')).toBe(
      false,
    )
  })
})
