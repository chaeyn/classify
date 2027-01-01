import { describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Run,
  SendInput,
  SendResult,
  Session,
  SessionHistory,
  Subagent,
} from '../../shared/assistant'
import { withDirectTeamPreamble } from '../../shared/teamRouting'
import { NO_OVERRIDES } from '../../shared/session-settings'
import type { LastChatStore } from './lastChat'
import { seedBotTeams } from './teams'
import {
  applyPush,
  createAssistantStore,
  initialState,
  MAX_CACHED_MESSAGES,
  MAX_CACHED_TRANSCRIPTS,
  selectAgents,
  selectCurrentAgent,
  selectRunningSubagentCount,
  selectSubagents,
  selectTimeline,
  type AssistantState,
  type StoreEvent,
} from './store'

const withTeamPreamble = (group: { name: string }, _agents: unknown, text: string) =>
  `[Classify group: ${group.name}]\nUser message:\n${text}`

const agent = (id: string, isDefault = false): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})

const session = (key: string, agentId: string, extra: Partial<Session> = {}): Session => ({
  key,
  agentId,
  title: key,
  preview: '',
  updatedAt: 1,
  unread: false,
  unreadCount: extra.unread ? 1 : 0,
  readThrough: null,
  running: false,
  briefing: false,
  ...extra,
})

const message = (id: string, role: Message['role'], text: string, timestamp: number): Message => ({
  id,
  role,
  text,
  timestamp,
  attachments: [],
  error: false,
  tool: null,
})

const shellStep: Run['steps'][number] = {
  id: 'step-1',
  tool: 'exec',
  title: 'Exec ls',
  status: 'done',
  startedAt: 1100,
  endedAt: 1200,
  input: 'ls',
  output: 'notes.md',
}

const run = (
  state: Run['state'],
  draft: string,
  progress: string | null = null,
  steps: Run['steps'] = [],
): Run => ({
  runId: 'run-1',
  sessionKey: 'agent:chief:main',
  agentId: 'chief',
  state,
  startedAt: 1000,
  endedAt: state === 'running' ? null : 2000,
  progress,
  draft,
  error: null,
  steps,
})

const child = (key: string, state: Subagent['state'], startedAt: number): Subagent => ({
  sessionKey: key,
  parentSessionKey: 'agent:chief:main',
  label: key,
  model: 'model-a',
  activity: null,
  state,
  startedAt,
  endedAt: state === 'running' ? null : startedAt + 1000,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('research'), agent('chief', true), agent('briefing')],
  sessions: [
    session('agent:chief:main', 'chief', { updatedAt: 30 }),
    session('agent:chief:old', 'chief', { updatedAt: 10, unread: true }),
    session('agent:research:scan', 'research', { updatedAt: 20, unread: true }),
    session('agent:research:notes', 'research', { updatedAt: 5, unread: true }),
    session('agent:briefing:cron:morning', 'briefing', { briefing: true, unread: true }),
    session('agent:briefing:cron:evening', 'briefing', { briefing: true, updatedAt: 40 }),
  ],
  routines: [],
}

function reduce(...events: StoreEvent[]): AssistantState {
  return events.reduce(applyPush, initialState)
}

const transcript = (sessionKey: string, messages: Message[]): StoreEvent => ({
  type: 'transcript',
  sessionKey,
  transcript: { status: 'ready', messages },
})

const kinds = (state: AssistantState) => selectTimeline(state, 0).map((item) => item.kind)

describe('applyPush', () => {
  it('opens the default agent on its newest session when the first index arrives', () => {
    const state = reduce({ type: 'index', index })
    expect(state.view).toMatchObject({
      kind: 'agent',
      agentId: 'chief',
      session: { key: 'agent:chief:main' },
    })
  })

  it('drops the open view when a new server reports other agents or none', () => {
    const empty: AssistantIndex = { ...index, agents: [], sessions: [] }
    expect(reduce({ type: 'index', index }, { type: 'index', index: empty }).view).toBeNull()
    const other: AssistantIndex = { ...index, agents: [agent('other', true)], sessions: [] }
    expect(reduce({ type: 'index', index }, { type: 'index', index: other }).view).toMatchObject({
      kind: 'agent',
      agentId: 'other',
    })
  })

  it('moves to the default bot when the open bot disappears from the roster', () => {
    const open = reduce({ type: 'index', index }, { type: 'select-agent', agentId: 'research' })
    expect(open.view).toMatchObject({ kind: 'agent', agentId: 'research' })
    const withoutResearch: AssistantIndex = {
      ...index,
      agents: index.agents.filter((row) => row.id !== 'research'),
      sessions: index.sessions.filter((row) => row.agentId !== 'research'),
    }
    const next = applyPush(open, { type: 'index', index: withoutResearch })
    expect(next.view).toMatchObject({ kind: 'agent', agentId: 'chief' })
    expect(selectAgents(next).map((row) => row.id)).not.toContain('research')
  })

  it('changes nothing but the runs when another token of a running reply arrives', () => {
    const first = reduce({ type: 'index', index }, { type: 'run', run: run('running', 'Here') })
    const second = applyPush(first, { type: 'run', run: run('running', 'Here is') })
    expect(second.runs).not.toBe(first.runs)
    for (const key of Object.keys(second) as (keyof typeof second)[]) {
      if (key !== 'runs') expect(second[key], key).toBe(first[key])
    }
  })

  it('appends a draft push to the running reply and ignores one for a finished run', () => {
    const first = reduce({ type: 'index', index }, { type: 'run', run: run('running', 'Here') })
    const second = applyPush(first, { type: 'draft', runId: 'run-1', text: ' is' })
    expect(second.runs['run-1']?.draft).toBe('Here is')
    for (const key of Object.keys(second) as (keyof typeof second)[]) {
      if (key !== 'runs') expect(second[key], key).toBe(first[key])
    }
    const done = applyPush(second, { type: 'run', run: run('done', '') })
    expect(applyPush(done, { type: 'draft', runId: 'run-1', text: ' late' })).toBe(done)
  })

  it('shows the streamed draft while a run is active and the final message in its place', () => {
    const key = 'agent:chief:main'
    const streaming = reduce(
      { type: 'index', index },
      transcript(key, [message('u1', 'user', 'plan my week', 500)]),
      { type: 'run', run: run('running', 'Here is', 'Reading calendar') },
    )
    expect(kinds(streaming)).toEqual(['day-stamp', 'bubble', 'work', 'streaming-run'])
    expect(selectTimeline(streaming, 0).at(-1)).toMatchObject({
      kind: 'streaming-run',
      run: { draft: 'Here is', progress: 'Reading calendar' },
    })

    const final = applyPush(streaming, {
      type: 'message',
      sessionKey: key,
      message: message('a1', 'assistant', 'Here is your week.', 1500),
    })
    expect(kinds(final)).toEqual(['day-stamp', 'bubble', 'work', 'bubble'])
    expect(selectTimeline(final, 0).at(-1)).toMatchObject({
      kind: 'bubble',
      message: { text: 'Here is your week.' },
    })

    const settled = applyPush(final, { type: 'run', run: run('done', 'Here is your week.') })
    expect(kinds(settled)).toEqual(['day-stamp', 'bubble', 'work', 'bubble'])
  })

  it('replaces the streamed draft with the stored reply after a progress note and a file post', () => {
    const key = 'agent:chief:main'
    const replyText = 'Made the worksheet.\nIt has 12 questions on 3 pages.'
    const note = {
      ...message('p1', 'assistant', 'Building the PDF now.', 1100),
      progressNote: true as const,
      serverTurnId: 'run-1',
    }
    const posted = {
      ...message('f1', 'assistant', '', 1200),
      attachments: [{ name: 'worksheet.pdf', mimeType: 'application/pdf', size: 1_024 }],
      serverTurnId: 'run-1',
    }
    const streaming = reduce(
      { type: 'index', index },
      transcript(key, [message('u1', 'user', 'make me a worksheet PDF', 500)]),
      { type: 'run', run: run('running', '') },
      { type: 'message', sessionKey: key, message: note },
      { type: 'message', sessionKey: key, message: posted },
      { type: 'run', run: run('running', replyText) },
    )
    expect(selectTimeline(streaming, 0).at(-1)).toMatchObject({
      kind: 'streaming-run',
      run: { draft: replyText },
    })

    const stored = applyPush(streaming, {
      type: 'message',
      sessionKey: key,
      message: { ...message('a1', 'assistant', replyText, 1500), serverTurnId: 'run-1' },
    })
    const settled = applyPush(stored, { type: 'run', run: run('done', replyText) })
    const items = selectTimeline(settled, 0)
    expect(items.map((item) => item.kind)).not.toContain('streaming-run')
    expect(items.map((item) => item.kind)).not.toContain('no-reply')
    expect(items.at(-1)).toMatchObject({ kind: 'bubble', message: { id: 'a1', text: replyText } })
    expect(
      items.filter((item) => item.kind === 'bubble' && item.message.text === replyText),
    ).toHaveLength(1)
  })

  it('merges a live delivered reply with its reloaded transcript row', () => {
    const key = 'agent:chief:main'
    const delivery = { toolCallId: 'toolu_final', final: true }
    const live = { ...message('assistant:1000', 'assistant', 'Build is green.', 1000), delivery }
    const mirror = {
      ...message('toolu_final-mirror', 'assistant', 'Build is green.\n', 1100),
      delivery,
    }
    const state = reduce(
      { type: 'index', index },
      transcript(key, [message('u1', 'user', 'Is the build green?', 500)]),
      { type: 'message', sessionKey: key, message: live },
      { type: 'backfill', sessionKey: key, messages: [mirror] },
    )
    const bubbles = selectTimeline(state, 0).flatMap((item) =>
      item.kind === 'bubble' && item.message.role === 'assistant' ? [item.message.id] : [],
    )
    expect(bubbles).toEqual(['toolu_final-mirror'])
  })

  it('discards only stopped traces belonging to a replaced turn', () => {
    const key = 'agent:chief:main'
    const state = reduce(
      { type: 'index', index },
      transcript(key, [
        { ...message('u1', 'user', 'first', 100), serverTurnId: 'older' },
        { ...message('u2', 'user', 'edit me', 900), serverTurnId: 'run-1' },
      ]),
      { type: 'run', run: { ...run('aborted', ''), runId: 'older' } },
      { type: 'run', run: run('aborted', '') },
      { type: 'truncate', sessionKey: key, messageId: 'u2' },
    )
    expect(Object.keys(state.runs)).toEqual(['older'])
  })

  it('keeps a finished run’s steps between the question and the reply', () => {
    const key = 'agent:chief:main'
    const state = reduce(
      { type: 'index', index },
      transcript(key, [message('u1', 'user', 'list my notes', 500)]),
      { type: 'run', run: run('running', '', null, [{ ...shellStep, status: 'running' }]) },
      { type: 'run', run: run('done', 'One file.', null, [shellStep]) },
      { type: 'message', sessionKey: key, message: message('a1', 'assistant', 'One file.', 2100) },
    )
    const items = selectTimeline(state, 0)
    expect(items.map((item) => item.kind)).toEqual(['day-stamp', 'bubble', 'work', 'bubble'])
    expect(items[2]).toMatchObject({
      kind: 'work',
      work: { state: 'done', startedAt: 1000, endedAt: 2000, steps: [{ status: 'done' }] },
    })
  })

  it('upserts subagents by session key and counts the running ones per parent', () => {
    const state = reduce(
      { type: 'index', index },
      {
        type: 'snapshot',
        index,
        runs: [],
        subagents: [
          child('agent:chief:subagent:b', 'running', 20),
          child('agent:chief:subagent:a', 'running', 10),
        ],
      },
      {
        type: 'subagent',
        subagent: { ...child('agent:research:subagent:c', 'running', 5), parentSessionKey: 'x' },
      },
      { type: 'subagent', subagent: child('agent:chief:subagent:a', 'done', 10) },
    )
    expect(selectSubagents(state, 'agent:chief:main').map((s) => [s.sessionKey, s.state])).toEqual([
      ['agent:chief:subagent:a', 'done'],
      ['agent:chief:subagent:b', 'running'],
    ])
    expect(selectRunningSubagentCount(state, 'agent:chief:main')).toBe(1)
    expect(selectRunningSubagentCount(state, 'x')).toBe(1)
  })

  it('drops the draft when the run ends without a final message', () => {
    const state = reduce(
      { type: 'index', index },
      transcript('agent:chief:main', []),
      { type: 'run', run: run('running', 'partial') },
      { type: 'run', run: run('aborted', 'partial') },
    )
    expect(kinds(state)).not.toContain('streaming-run')
  })

  it('sums unread replies per bot, routine cards included, leaving out what the open chat shows', () => {
    const counted: AssistantIndex = {
      ...index,
      sessions: [
        session('agent:research:main', 'research', { unread: true, unreadCount: 3 }),
        session('agent:research:notes', 'research', { unread: true, unreadCount: 2 }),
        session('agent:research:cron:daily', 'research', { briefing: true, unreadCount: 4 }),
        session('agent:research:maru-old', 'research', { unread: true, unreadCount: 7 }),
      ],
    }
    const counts = (state: AssistantState) =>
      Object.fromEntries(selectAgents(state).map((a) => [a.id, a.unread]))
    const state = reduce({ type: 'index', index: counted })
    expect(counts(state)).toMatchObject({ research: 9 })

    const opened = applyPush(state, { type: 'select-agent', agentId: 'research' })
    expect(counts(opened)).toMatchObject({ research: 2 })

    const notes = applyPush(state, { type: 'select-session', sessionKey: 'agent:research:notes' })
    expect(counts(notes)).toMatchObject({ research: 7 })
  })

  it('keeps one message to reveal until that message is shown', () => {
    const key = 'agent:research:notes'
    const revealing = applyPush(initialState, {
      type: 'reveal-message',
      sessionKey: key,
      messageId: 'm-9',
    })
    expect(revealing.reveal).toEqual({ sessionKey: key, messageId: 'm-9' })
    expect(applyPush(revealing, { type: 'reveal-done', sessionKey: key, messageId: 'other' })).toBe(
      revealing,
    )
    expect(
      applyPush(revealing, { type: 'reveal-done', sessionKey: key, messageId: 'm-9' }).reveal,
    ).toBeNull()
  })

  it('counts unread sessions per agent, routines included, ignoring the open session', () => {
    const counts = (state: AssistantState) =>
      Object.fromEntries(selectAgents(state).map((a) => [a.id, a.unread]))
    const state = reduce({ type: 'index', index })
    expect(counts(state)).toEqual({ chief: 1, research: 2, briefing: 1 })
    expect(selectAgents(state)[0]?.id).toBe('chief')

    const reading = applyPush(state, { type: 'select-session', sessionKey: 'agent:research:scan' })
    expect(counts(reading)).toEqual({ chief: 1, research: 1, briefing: 1 })
  })

  it('keeps sidebar order when a roster refresh reorders agents, and a main-chat message moves that bot to the top', () => {
    const roster = (
      order: readonly string[],
      updatedAt: Readonly<Record<string, number>> = {},
    ): AssistantIndex => ({
      ...index,
      agents: order.map((id) => agent(id)),
      sessions: order.map((id) =>
        session(`agent:${id}:main`, id, { updatedAt: updatedAt[id] ?? 1 }),
      ),
    })
    const ids = (state: AssistantState) => selectAgents(state).map((row) => row.id)
    const started = reduce({ type: 'index', index: roster(['alpha', 'beta', 'gamma']) })
    expect(ids(started)).toEqual(['alpha', 'beta', 'gamma'])

    const touched = applyPush(started, {
      type: 'index',
      index: roster(['alpha', 'beta', 'gamma'], { gamma: 50 }),
    })
    expect(ids(touched)).toEqual(['alpha', 'beta', 'gamma'])

    const refreshed = applyPush(touched, {
      type: 'index',
      index: roster(['gamma', 'alpha', 'beta'], { gamma: 90 }),
    })
    expect(ids(refreshed)).toEqual(['alpha', 'beta', 'gamma'])

    const chatted = applyPush(refreshed, {
      type: 'message',
      sessionKey: 'agent:gamma:main',
      message: message('m1', 'user', 'Ship the note', 90),
    })
    expect(ids(chatted)).toEqual(['gamma', 'alpha', 'beta'])

    const tool = applyPush(chatted, {
      type: 'message',
      sessionKey: 'agent:beta:main',
      message: message('t1', 'tool', 'ls', 92),
    })
    expect(ids(tool)).toEqual(['gamma', 'alpha', 'beta'])

    const replied = applyPush(tool, {
      type: 'message',
      sessionKey: 'agent:beta:main',
      message: message('m2', 'assistant', 'On it', 93),
    })
    expect(ids(replied)).toEqual(['beta', 'gamma', 'alpha'])
  })

  it('opens a routine session key as its bot main chat', () => {
    const state = reduce({ type: 'index', index })
    const fromCron = applyPush(state, {
      type: 'open-session',
      sessionKey: 'agent:briefing:cron:morning',
    })
    expect(fromCron.view).toMatchObject({
      kind: 'agent',
      agentId: 'briefing',
      session: { key: 'agent:briefing:main' },
    })
    expect(selectAgents(fromCron).find((a) => a.id === 'briefing')?.unread).toBe(0)
  })

  it('merges routine cards into the bot main chat by time and drops quiet runs', () => {
    const cron = (id: string, text: string, timestamp: number): Message => ({
      ...message(id, 'user', text, timestamp),
      provenance: { kind: 'internal_system', sourceTool: 'cron', jobId: 'brief-evening' },
      display: false,
    })
    const state = reduce(
      {
        type: 'index',
        index: {
          ...index,
          agents: [agent('jarvis', true)],
          sessions: [
            session('agent:jarvis:main', 'jarvis', { updatedAt: 10 }),
            session('agent:jarvis:cron:evening', 'jarvis', { briefing: true, updatedAt: 20 }),
          ],
        },
      },
      transcript('agent:jarvis:main', [
        message('m1', 'user', 'hello', 1000),
        message('m2', 'user', 'later', 5000),
      ]),
      transcript('agent:jarvis:cron:evening', [
        cron('c1', '[cron:brief-evening Evening brief] run', 2000),
        message('c2', 'assistant', 'Evening briefing: two mails', 2100),
        cron('c3', '[cron:brief-alerts Alerts] run', 3000),
        message('c4', 'assistant', 'NO_REPLY', 3100),
      ]),
    )
    expect(state.view).toMatchObject({ kind: 'agent', session: { key: 'agent:jarvis:main' } })
    const chat = selectTimeline(state, 6000).filter((item) => item.kind !== 'day-stamp')
    expect(chat.map((item) => item.key)).toEqual(['m1', 'card-c2', 'm2'])
    expect(JSON.stringify(chat)).not.toContain('NO_REPLY')
    expect(JSON.stringify(chat)).not.toContain('Alerts')
  })

  it('places the NEW divider above the replies that arrived since the user last spoke', () => {
    const key = 'agent:chief:old'
    const state = reduce(
      { type: 'index', index },
      { type: 'select-session', sessionKey: key },
      transcript(key, [
        message('u1', 'user', 'draft the memo', 100),
        message('a1', 'assistant', 'On it', 200),
        message('a2', 'assistant', 'Done', 300),
      ]),
    )
    expect(kinds(state)).toEqual(['day-stamp', 'bubble', 'new-divider', 'bubble', 'bubble'])

    const later = applyPush(state, {
      type: 'message',
      sessionKey: key,
      message: message('a3', 'assistant', 'One more thing', 400),
    })
    expect(kinds(later).filter((kind) => kind === 'new-divider')).toHaveLength(1)
  })

  it('clears the NEW divider when the open conversation is read', () => {
    const key = 'agent:chief:old'
    const marked: AssistantIndex = {
      ...index,
      sessions: index.sessions.map((row) =>
        row.key === key ? { ...row, unread: true, unreadCount: 1, readThrough: 250 } : row,
      ),
    }
    const state = reduce(
      { type: 'index', index: marked },
      { type: 'select-session', sessionKey: key },
      transcript(key, [
        message('u1', 'user', 'draft the memo', 100),
        message('a1', 'assistant', 'On it', 200),
        message('a2', 'assistant', 'Done', 300),
      ]),
    )
    expect(kinds(state)).toEqual(['day-stamp', 'bubble', 'bubble', 'new-divider', 'bubble'])

    const read: AssistantIndex = {
      ...marked,
      sessions: marked.sessions.map((row) =>
        row.key === key ? { ...row, unread: false, unreadCount: 0, readThrough: 300 } : row,
      ),
    }
    expect(kinds(applyPush(state, { type: 'index', index: read }))).not.toContain('new-divider')
  })

  it('opens a Classify Server chat from a notice at the reply after its read-through seq', () => {
    const key = 'agent:chief:main'
    const seqd = (row: Message, seq: number): Message => ({ ...row, seq })
    const server: AssistantIndex = {
      ...index,
      sessions: index.sessions.map((row) =>
        row.key === key
          ? { ...row, unread: true, unreadCount: 2, readThrough: null, readSeq: 2 }
          : row,
      ),
    }
    const state = reduce(
      { type: 'index', index: server },
      transcript(key, [
        seqd(message('u1', 'user', 'draft the memo', 100), 1),
        seqd(message('a1', 'assistant', 'On it', 200), 2),
        seqd(message('t1', 'tool', 'ls', 300), 3),
        seqd(message('a2', 'assistant', 'Done', 400), 4),
        seqd(message('a3', 'assistant', 'One more thing', 500), 5),
      ]),
    )
    const opened = applyPush(state, { type: 'open-session', sessionKey: key })
    expect(opened.view?.session).toMatchObject({ key, unread: { kind: 'at', messageId: 'a2' } })
    expect(kinds(opened)).toEqual([
      'day-stamp',
      'bubble',
      'bubble',
      'work',
      'new-divider',
      'bubble',
      'bubble',
    ])
    const read: AssistantIndex = {
      ...server,
      sessions: server.sessions.map((row) =>
        row.key === key ? { ...row, unread: false, unreadCount: 0, readSeq: 5 } : row,
      ),
    }
    expect(kinds(applyPush(opened, { type: 'index', index: read }))).not.toContain('new-divider')
  })

  it('keeps a new chat open when a queued message goes to another bot', () => {
    const opened: AssistantState = {
      ...initialState,
      view: { kind: 'agent', agentId: 'fresh', session: null },
    }

    const elsewhere = applyPush(opened, {
      type: 'outbox-add',
      sessionKey: 'agent:chief:main',
      message: message('local-1', 'user', 'queued', 100),
    })
    expect(elsewhere.view).toMatchObject({ agentId: 'fresh', session: null })

    const own = applyPush(opened, {
      type: 'outbox-add',
      sessionKey: 'agent:fresh:main',
      message: message('local-2', 'user', 'hello', 100),
    })
    expect(own.view?.session).toEqual({ kind: 'draft', key: 'agent:fresh:main' })
  })

  it('marks the store synced once the first snapshot lands', () => {
    expect(initialState.synced).toBe(false)
    expect(reduce({ type: 'snapshot', index, runs: [] }).synced).toBe(true)
  })

  it('shows a sent message immediately and once after the server echoes it', () => {
    const key = 'agent:chief:main'
    const pending = reduce({ type: 'index', index }, transcript(key, []), {
      type: 'outbox-add',
      sessionKey: key,
      message: message('local-1', 'user', 'hello', 100),
    })
    expect(selectTimeline(pending, 0).at(-1)).toMatchObject({
      kind: 'bubble',
      delivery: { state: 'sending' },
    })

    const echoed = applyPush(pending, {
      type: 'message',
      sessionKey: key,
      message: message('m-1', 'user', 'hello', 101),
    })
    const bubbles = selectTimeline(echoed, 0).filter((item) => item.kind === 'bubble')
    expect(bubbles).toHaveLength(1)
    expect(bubbles[0]).toMatchObject({ key: 'm-1', delivery: { state: 'delivered' } })
  })

  it('opens each bot on agent:<id>:main and hides historical Maru chats from the roster', () => {
    const state = reduce({ type: 'index', index }, { type: 'select-agent', agentId: 'research' })
    expect(state.view).toMatchObject({
      kind: 'agent',
      agentId: 'research',
      session: { key: 'agent:research:main' },
    })
    expect(state.index.sessions.some((row) => row.key === 'agent:research:scan')).toBe(true)
  })

  it('opens a group on agent:<coordinator>:group-<slug>', () => {
    const key = 'agent:chief:group-desk'
    const state = reduce(
      { type: 'index', index },
      {
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: key,
      },
    )
    expect(state.view).toMatchObject({
      kind: 'group',
      groupId: 'desk',
      coordinatorId: 'chief',
      session: { key },
    })
    expect(selectCurrentAgent(state)?.id).toBe('chief')
  })

  it('adds a classifying row for an active team routing status and clears it', () => {
    const key = 'agent:chief:group-desk'
    seedBotTeams([
      {
        id: 'desk',
        name: 'Desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
        sessionKey: key,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    const base = reduce(
      { type: 'index', index },
      transcript(key, [message('u1', 'user', 'hello', 500)]),
      { type: 'select-group', groupId: 'desk', coordinatorId: 'chief', sessionKey: key },
    )
    const routed = applyPush(base, {
      type: 'team-routing',
      routing: [{ sessionKey: key, post: 'p1', bot: 'chief' }],
    })
    expect(selectTimeline(routed, 0).filter((item) => item.kind === 'typing')).toEqual([
      { kind: 'typing', key: 'typing-chief', agentId: 'chief', classifying: true },
    ])
    const cleared = applyPush(routed, { type: 'team-routing', routing: [] })
    expect(selectTimeline(cleared, 0).filter((item) => item.kind === 'typing')).toEqual([])
    seedBotTeams([])
  })

  it('types the coordinator and a running member, and ignores members when the group list is missing', () => {
    const key = 'agent:chief:group-desk'
    const researchRun: Run = {
      ...run('running', '', null),
      runId: 'run-research',
      sessionKey: 'agent:research:main',
      agentId: 'research',
    }
    const coordinatorRun: Run = { ...run('running', '', 'Thinking…'), sessionKey: key }
    const open = (events: StoreEvent[]) =>
      reduce(
        { type: 'index', index },
        transcript(key, [message('u1', 'user', 'hello', 500)]),
        {
          type: 'select-group',
          groupId: 'desk',
          coordinatorId: 'chief',
          sessionKey: key,
        },
        { type: 'run', run: researchRun },
        { type: 'run', run: coordinatorRun },
        ...events,
      )
    seedBotTeams([])
    const missing = open([])
    expect(selectTimeline(missing, 0).filter((item) => item.kind === 'typing')).toEqual([
      {
        kind: 'typing',
        key: 'typing-chief',
        agentId: 'chief',
        progress: 'Thinking…',
        work: { state: 'running', startedAt: 1000, endedAt: null, steps: [], subagents: [] },
      },
    ])
    expect(kinds(missing)).not.toContain('streaming-run')
    expect(kinds(missing)).not.toContain('work')

    seedBotTeams([
      {
        id: 'desk',
        name: 'Desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
        sessionKey: key,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    const listed = open([])
    expect(selectTimeline(listed, 0).filter((item) => item.kind === 'typing-group')).toEqual([
      {
        kind: 'typing-group',
        key: 'typing-group',
        rows: [
          {
            kind: 'typing',
            key: 'typing-chief',
            agentId: 'chief',
            progress: 'Thinking…',
            work: { state: 'running', startedAt: 1000, endedAt: null, steps: [], subagents: [] },
          },
          {
            kind: 'typing',
            key: 'typing-research',
            agentId: 'research',
            work: { state: 'running', startedAt: 1000, endedAt: null, steps: [], subagents: [] },
          },
        ],
      },
    ])
    seedBotTeams([])
  })
})

describe('subagents in the rail', () => {
  const childKey = 'agent:chief:subagent:a'
  const withChild = (parentSessionKey = 'agent:chief:main'): StoreEvent => ({
    type: 'subagent',
    subagent: { ...child(childKey, 'running', 10), parentSessionKey },
  })

  it('opens a child in the rail under Activity and keeps the conversation it came from', () => {
    const state = reduce({ type: 'index', index }, withChild(), {
      type: 'select-subagent',
      sessionKey: childKey,
    })
    expect(state.rail).toEqual({ open: true, tab: 'workers', child: childKey })
    expect(state.view?.session?.key).toBe('agent:chief:main')
    expect(state.transcripts[childKey]).toEqual({ status: 'loading' })

    const back = applyPush(state, { type: 'select-subagent', sessionKey: null })
    expect(back.rail).toEqual({ open: true, tab: 'workers', child: null })
  })

  it('closes the child when another conversation opens', () => {
    const state = reduce(
      { type: 'index', index },
      withChild(),
      { type: 'select-subagent', sessionKey: childKey },
      { type: 'select-session', sessionKey: 'agent:research:scan' },
    )
    expect(state.rail.child).toBeNull()
  })

  it('opens the parent conversation of a child started elsewhere', () => {
    const state = reduce({ type: 'index', index }, withChild('agent:research:scan'), {
      type: 'select-subagent',
      sessionKey: childKey,
    })
    expect(state.view?.session?.key).toBe('agent:research:scan')
    expect(state.rail.child).toBe(childKey)
  })
})

describe('createAssistantStore', () => {
  const mainKey = 'agent:chief:main'
  const childKey = 'agent:chief:subagent:a'
  const task = message('task', 'user', 'Check the price', 10)

  function stubApi() {
    const api = {
      snapshot: vi.fn(async () => ({
        index,
        runs: [],
        subagents: [child(childKey, 'running', 10)],
      })),
      openSession: vi.fn(async (key: string | null) => (key === childKey ? [task] : [])),
      noteOpen: vi.fn(async () => undefined),
      readSession: vi.fn(async (key: string) => (key === childKey ? [task] : [])),
      send: vi.fn<AssistantApi['send']>(async () => ({ ok: true as const, runId: 'run-2' })),
      abort: vi.fn(async () => undefined),
      controls: vi.fn(() => new Promise<never>(() => undefined)),
      patchSession: vi.fn<AssistantApi['patchSession']>(async () => ({
        ok: false,
        error: 'unused',
      })),
      react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
      listReactions: vi.fn(async () => ({})),
      setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
      updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
      runRoutine: vi.fn(async () => ({ ok: true as const })),
      deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
      openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
      subscribe: vi.fn<AssistantApi['subscribe']>(() => () => undefined),
    } satisfies AssistantApi
    return api
  }

  async function started() {
    const api = stubApi()
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(mainKey))
    return { api, store }
  }

  it('puts one model change directly before the next message and keeps reasoning changes out', async () => {
    const { api, store } = await started()
    const sol = 'chatgpt/gpt-6.2-sol'
    const luna = 'chatgpt/gpt-6-luna'
    const astra = 'chatgpt/gpt-6.2-astra'
    const models = [
      { ref: sol, name: 'GPT-6.2 Sol · ChatGPT', short: 'GPT-6.2 Sol' },
      { ref: luna, name: 'GPT-6 Luna · ChatGPT', short: 'GPT-6 Luna' },
      { ref: astra, name: 'GPT-6.2 Astra · ChatGPT', short: 'GPT-6.2 Astra' },
    ].map((model) => ({
      ...model,
      provider: 'chatgpt',
      unavailable: null,
      thinkingLevels: [],
      thinkingDefault: null,
    }))
    const defaults = { ...NO_OVERRIDES, thinkingLevels: [] }
    api.patchSession.mockImplementation(async (_key, patch) => ({
      ok: true,
      view: {
        models,
        settings: { ...NO_OVERRIDES, ...patch },
        defaults,
      },
    }))

    const selected = (model: string) => ({
      models,
      settings: { ...NO_OVERRIDES, model },
      defaults,
    })
    const timeline = () => selectTimeline(store.getState(), Date.now())
    const modelNotices = () =>
      timeline().filter((item) => item.kind === 'system-line' && item.modelChange)

    await store.patchSession(mainKey, { model: sol }, selected(luna))
    await store.patchSession(mainKey, { model: luna }, selected(sol))
    await store.send('Keep the original model', [], mainKey)
    expect(modelNotices()).toEqual([])

    await store.patchSession(mainKey, { model: sol }, selected(luna))
    await store.patchSession(mainKey, { model: astra, thinkingLevel: 'max' }, selected(sol))
    await store.patchSession(mainKey, { thinkingLevel: null })
    await store.patchSession(mainKey, { permissionMode: 'guarded' })
    expect(modelNotices()).toEqual([])
    expect(timeline()).toContainEqual(
      expect.objectContaining({
        kind: 'system-event',
        event: {
          kind: 'settings',
          label: 'Settings changed · Permission set to Ask first',
          rawText: 'Permission set to Ask first',
        },
      }),
    )

    const nextText = 'Start with the new model'
    await store.send(nextText, [], mainKey)
    expect(modelNotices()).toMatchObject([
      {
        modelChange: {
          before: { name: 'GPT-6 Luna', provider: 'chatgpt' },
          after: { name: 'GPT-6.2 Astra', provider: 'chatgpt' },
        },
      },
    ])
    const clientKey = api.send.mock.lastCall?.[0].clientKey
    const push = api.subscribe.mock.lastCall?.[0]
    expect(clientKey).toBeTruthy()
    expect(push).toBeDefined()
    for (const acknowledged of [false, true]) {
      if (acknowledged && clientKey) {
        push?.({
          type: 'message',
          sessionKey: mainKey,
          message: message(clientKey, 'user', nextText, 1),
        })
      }
      const items = timeline()
      const at = items.findIndex((item) => item.kind === 'bubble' && item.message.text === nextText)
      expect(at).toBeGreaterThan(0)
      expect(items[at - 1]).toMatchObject({ kind: 'system-line', modelChange: expect.any(Object) })
      expect(modelNotices()).toHaveLength(1)
    }
    await store.send('Keep chatting', [], mainKey)
    expect(modelNotices()).toHaveLength(1)
  })

  it('reads a child’s history without moving the open conversation', async () => {
    const { api, store } = await started()
    store.dispatch({ type: 'select-subagent', sessionKey: childKey })

    await vi.waitFor(() =>
      expect(store.getState().transcripts[childKey]).toEqual({ status: 'ready', messages: [task] }),
    )
    expect(api.readSession.mock.calls.map(([key]) => key)).toEqual([childKey])
    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([mainKey])
    expect(store.getState().view?.session?.key).toBe(mainKey)
  })

  it('keeps the NEW divider when reading fails and clears it after a send in that chat', async () => {
    const key = 'agent:chief:old'
    const api = { ...stubApi(), reading: vi.fn().mockRejectedValue(new Error('offline')) }
    api.openSession.mockImplementation(async (sessionKey) =>
      sessionKey === key
        ? [
            message('prompt', 'user', 'Say hello', 100),
            message('unread', 'assistant', 'Hello', 200),
          ]
        : [],
    )
    const store = createAssistantStore(api)
    store.dispatch({ type: 'snapshot', index, runs: [] })
    store.dispatch({ type: 'select-session', sessionKey: key })
    await vi.waitFor(() => expect(kinds(store.getState())).toContain('new-divider'))

    store.reading(key, true)
    await Promise.resolve()
    expect(api.reading).toHaveBeenCalledWith(key, true)
    expect(kinds(store.getState())).toContain('new-divider')

    api.send.mockRejectedValueOnce(new Error('offline'))
    await store.send('Try sending', [])
    expect(kinds(store.getState())).toContain('new-divider')

    await store.send('Send elsewhere', [], mainKey)
    expect(kinds(store.getState())).toContain('new-divider')

    await store.send('Continue here', [])
    expect(kinds(store.getState())).not.toContain('new-divider')
  })

  it('sends to another session and keeps the open chat and its compose intent', async () => {
    const { api, store } = await started()
    store.dispatch({
      type: 'compose',
      intent: { kind: 'edit', sessionKey: mainKey, message: task },
    })

    await store.send('queued', [], 'agent:research:scan', { keepCompose: true })
    await store.send('also queued', [], mainKey, { keepCompose: true })

    expect(
      (api.send.mock.calls as unknown as [SendInput][]).map(([input]) => input.sessionKey),
    ).toEqual(['agent:research:scan', mainKey])
    expect(store.getState().view?.session?.key).toBe(mainKey)
    expect(store.getState().compose).toMatchObject({ kind: 'edit', sessionKey: mainKey })
  })

  describe('a send whose answer is lost', () => {
    async function lossy(results: SendResult[], initial = true) {
      let push: (event: AssistantPush) => void = () => undefined
      const send = vi.fn(
        async (_input: SendInput): Promise<SendResult> =>
          (results.length > 1 ? results.shift() : results[0]) ?? { ok: true, runId: 'run-2' },
      )
      const api = {
        ...stubApi(),
        send,
        subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
          push = listener
          return () => undefined
        }),
      } satisfies AssistantApi
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))
      if (initial) await store.send('hello', [], mainKey)
      const clientKey = send.mock.calls[0]?.[0].clientKey ?? ''
      const rows = () => store.getState().outbox[mainKey] ?? []
      const bubbles = () =>
        selectTimeline(store.getState(), 0).filter((item) => item.kind === 'bubble')
      return { store, send, push: (event: AssistantPush) => push(event), clientKey, rows, bubbles }
    }

    const lost: SendResult = { ok: false, error: 'the server stopped answering', unconfirmed: true }

    it('keeps one row and no Not sent when the server stored the message', async () => {
      const h = await lossy([lost])
      expect(h.clientKey).toMatch(/^[0-9a-f-]{36}$/)
      expect(h.rows()[0]?.delivery).toEqual({ state: 'unconfirmed', error: lost.error })

      h.push({ type: 'send-checked', sessionKey: mainKey, clientKey: h.clientKey, stored: true })
      expect(h.rows()[0]?.delivery).toEqual({ state: 'delivered' })

      h.store.dispatch({
        type: 'transcript',
        sessionKey: mainKey,
        transcript: { status: 'ready', messages: [message(h.clientKey, 'user', 'hello', 100)] },
      })
      expect(h.rows()).toEqual([])
      expect(h.bubbles()).toHaveLength(1)
      expect(h.bubbles()[0]).toMatchObject({ key: h.clientKey, delivery: { state: 'delivered' } })
    })

    it('shows Not sent with Retry when the server never got it, and retries with the same key', async () => {
      const h = await lossy([lost, { ok: true, runId: 'run-2' }])
      h.push({ type: 'send-checked', sessionKey: mainKey, clientKey: h.clientKey, stored: false })
      expect(h.rows()[0]?.delivery).toEqual({ state: 'failed', error: lost.error, retryable: true })

      const id = h.rows()[0]?.message.id ?? ''
      await h.store.resend(mainKey, id)
      await h.store.resend(mainKey, id)
      expect(h.send.mock.calls.map(([input]) => input.clientKey)).toEqual([
        h.clientKey,
        h.clientKey,
      ])
      expect(h.rows()[0]?.delivery).toEqual({ state: 'delivered' })
    })

    it('drops a failed row once the server’s copy with the same key loads', async () => {
      const h = await lossy([{ ok: false, error: 'refused' }])
      expect(h.rows()[0]?.delivery).toEqual({ state: 'failed', error: 'refused', retryable: true })
      h.store.dispatch({
        type: 'transcript',
        sessionKey: mainKey,
        transcript: {
          status: 'ready',
          messages: [message(h.clientKey, 'user', 'hello (edited by server)', 100)],
        },
      })
      expect(h.rows()).toEqual([])
    })

    it('discards only a failed local row and leaves other rows and server messages', async () => {
      const h = await lossy(
        [
          { ok: false, error: 'offline' },
          { ok: true, runId: 'run-2' },
        ],
        false,
      )
      await h.store.send('first', [], mainKey)
      await h.store.send('second', [], mainKey)
      const failedId = h.rows()[0]?.message.id ?? ''
      expect(h.rows()[0]?.delivery).toEqual({
        state: 'failed',
        error: 'offline',
        retryable: true,
      })
      h.store.dispatch({
        type: 'transcript',
        sessionKey: mainKey,
        transcript: {
          status: 'ready',
          messages: [message('server-1', 'user', 'recorded on server', 50)],
        },
      })
      h.store.discardFailed(mainKey, failedId)
      expect(h.rows().map((row) => row.message.text)).toEqual(['second'])
      const calls = h.send.mock.calls.length
      await h.store.resend(mainKey, failedId)
      expect(h.send).toHaveBeenCalledTimes(calls)
      expect(
        h
          .bubbles()
          .flatMap((item) => (item.kind === 'bubble' ? [item.message.text] : []))
          .sort(),
      ).toEqual(['recorded on server', 'second'])
    })

    it('refuses to discard unconfirmed or delivered rows', async () => {
      const unconfirmed = await lossy([{ ...lost }], false)
      await unconfirmed.store.send('maybe', [], mainKey)
      const unconfirmedId = unconfirmed.rows()[0]?.message.id ?? ''
      expect(unconfirmed.rows()[0]?.delivery.state).toBe('unconfirmed')
      unconfirmed.store.discardFailed(mainKey, unconfirmedId)
      expect(unconfirmed.rows()).toHaveLength(1)

      const delivered = await lossy([{ ok: true, runId: 'run-2' }], false)
      await delivered.store.send('sent', [], mainKey)
      const deliveredId = delivered.rows()[0]?.message.id ?? ''
      expect(delivered.rows()[0]?.delivery.state).toBe('delivered')
      delivered.store.discardFailed(mainKey, deliveredId)
      expect(delivered.rows()).toHaveLength(1)
    })

    it('marks a retry as sending and blocks another retry or discard while it runs', async () => {
      const h = await lossy([{ ok: false, error: 'offline' }], false)
      await h.store.send('hello', [], mainKey)
      const id = h.rows()[0]?.message.id ?? ''
      let finish: (result: SendResult) => void = () => undefined
      h.send.mockImplementationOnce(
        () =>
          new Promise<SendResult>((resolve) => {
            finish = resolve
          }),
      )
      const retrying = h.store.resend(mainKey, id)
      expect(h.rows()[0]?.delivery).toEqual({ state: 'sending', retrying: { error: 'offline' } })
      await h.store.resend(mainKey, id)
      expect(h.send).toHaveBeenCalledTimes(2)
      h.store.discardFailed(mainKey, id)
      expect(h.rows()).toHaveLength(1)
      finish({ ok: true, runId: 'run-2' })
      await retrying
      expect(h.rows()[0]?.delivery).toEqual({ state: 'delivered' })
    })
  })

  describe('sending uploaded files', () => {
    const chart = {
      media: 'a'.repeat(64),
      name: 'chart.png',
      type: 'image/png',
      size: 2048,
    }
    const clip = { media: 'b'.repeat(64), name: 'clip.mov', type: 'video/quicktime', size: 900 }
    const files = () => [
      { file: new File(['png'], 'chart.png', { type: 'image/png' }), attachment: chart },
      { file: new File(['mov'], 'clip.mov', { type: 'video/quicktime' }), attachment: clip },
    ]

    it('sends the stored attachments, not bytes, and previews images from the local file', async () => {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chart')
      const api = stubApi()
      const store = createAssistantStore(api)

      await store.send('look', files(), mainKey)

      const [input] = (api.send.mock.calls as unknown as [SendInput][])[0] ?? []
      expect(input).toMatchObject({ sessionKey: mainKey, text: 'look', attachments: [chart, clip] })
      expect(input).not.toHaveProperty('files')
      expect(store.getState().outbox[mainKey]?.[0]?.message.attachments).toEqual([
        { name: 'chart.png', mimeType: 'image/png', size: 2048, url: 'blob:chart' },
        { name: 'clip.mov', mimeType: 'video/quicktime', size: 900 },
      ])
    })

    it('retries an unsent message with the same attachments and key', async () => {
      const api = stubApi()
      api.send.mockResolvedValueOnce({ ok: false, error: 'offline' } as never)
      const store = createAssistantStore(api)
      await store.send('look', files(), mainKey)
      const id = store.getState().outbox[mainKey]?.[0]?.message.id ?? ''

      await store.resend(mainKey, id)

      const inputs = (api.send.mock.calls as unknown as [SendInput][]).map(([input]) => input)
      expect(inputs.map((input) => input.attachments)).toEqual([
        [chart, clip],
        [chart, clip],
      ])
      expect(inputs[1]?.clientKey).toBe(inputs[0]?.clientKey)
    })

    it('uploads through the bridge with progress, and says so without one', async () => {
      const without = createAssistantStore(stubApi())
      const request = {
        upload: '0b6f2c1e-8a4d-4f3b-9c2e-7d1a5e8b3f60',
        source: { kind: 'path' as const, path: '/srv/clip.mov', mimeType: 'video/quicktime' },
      }
      await expect(without.upload(request, () => undefined)).resolves.toEqual({
        ok: false,
        error: 'Uploads need the desktop app.',
      })

      const upload = vi.fn<NonNullable<AssistantApi['upload']>>(async (sent, onProgress) => {
        onProgress({ upload: sent.upload, sent: 450, total: 900 })
        return { ok: true, attachment: clip }
      })
      const cancelUpload = vi.fn(async () => undefined)
      const store = createAssistantStore({ ...stubApi(), upload, cancelUpload })
      const progress = vi.fn()
      await expect(store.upload(request, progress)).resolves.toEqual({
        ok: true,
        attachment: clip,
      })
      expect(progress).toHaveBeenCalledWith({ upload: request.upload, sent: 450, total: 900 })
      store.cancelUpload(request.upload)
      expect(cancelUpload).toHaveBeenCalledWith(request.upload)
    })
  })

  it('sends to a named session before any chat is open', async () => {
    const api = stubApi()
    const store = createAssistantStore(api)
    await store.send('queued', [], mainKey)
    expect(
      (api.send.mock.calls as unknown as [SendInput][]).map(([input]) => input.sessionKey),
    ).toEqual([mainKey])
  })

  it('shows a bot reply in the open chat while the Worker pane shows a Worker conversation', async () => {
    let push: (event: AssistantPush) => void = () => undefined
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    store.loadTranscript(childKey)
    await vi.waitFor(() => expect(store.getState().transcripts[childKey]?.status).toBe('ready'))
    push({
      type: 'message',
      sessionKey: mainKey,
      message: message('r1', 'assistant', 'Done while you watched the Worker.', 20),
    })

    const texts = selectTimeline(store.getState(), 30).flatMap((item) =>
      item.kind === 'bubble' ? [item.message.text] : [],
    )
    expect(texts).toContain('Done while you watched the Worker.')
    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([mainKey])
  })

  function withHeldHistory() {
    let push: (event: AssistantPush) => void = () => undefined
    const pending = new Map<string | null, Array<(messages: Message[]) => void>>()
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
      openSession: vi.fn(
        (key: string | null) =>
          new Promise<Message[]>((resolve) => {
            pending.set(key, [...(pending.get(key) ?? []), resolve])
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    return {
      store,
      texts: () => {
        const transcript = store.getState().transcripts[mainKey]
        return transcript?.status === 'ready' ? transcript.messages.map((row) => row.text) : []
      },
      liveReply: (id: string, text: string, at: number) =>
        push({ type: 'message', sessionKey: mainKey, message: message(id, 'assistant', text, at) }),
      inFlight: () => pending.get(mainKey)?.length ?? 0,
      answerHistory: async (messages: Message[]) => {
        pending.get(mainKey)?.shift()?.(messages)
        await new Promise((resolve) => setTimeout(resolve, 0))
      },
    }
  }

  it('keeps a live reply that lands while the first history read is in flight', async () => {
    const chat = withHeldHistory()
    chat.store.start()
    await vi.waitFor(() => expect(chat.inFlight()).toBe(1))

    chat.liveReply('live-final', 'Live reply during load.', 30)
    await chat.answerHistory([
      message('h1', 'user', 'Earlier question', 10),
      message('h2', 'assistant', 'Earlier answer', 20),
    ])

    expect(chat.texts()).toEqual(['Earlier question', 'Earlier answer', 'Live reply during load.'])
    const bubbles = selectTimeline(chat.store.getState(), 40).flatMap((item) =>
      item.kind === 'bubble' ? [item.message.text] : [],
    )
    expect(bubbles).toContain('Live reply during load.')
  })

  it('keeps a live copy of a row over a history read and drops rows history no longer has', async () => {
    const chat = withHeldHistory()
    chat.store.start()
    await vi.waitFor(() => expect(chat.inFlight()).toBe(1))
    await chat.answerHistory([message('old', 'user', 'Before the reset', 10)])

    chat.store.dispatch({ type: 'history-requested', sessionKey: mainKey })
    chat.liveReply('r1', 'Live copy', 30)
    chat.store.dispatch({
      type: 'history',
      sessionKey: mainKey,
      transcript: { status: 'ready', messages: [message('r1', 'assistant', 'Stale copy', 30)] },
      keepNewerLive: true,
    })

    expect(chat.texts()).toEqual(['Live copy'])
  })

  it('reuses a loaded transcript on switch and still marks the session open', async () => {
    const seqd = (row: Message, seq: number): Message => ({ ...row, seq })
    const api = {
      ...stubApi(),
      openSession: vi.fn(async (key: string | null) =>
        key === mainKey
          ? {
              messages: [
                seqd(message('m1', 'user', 'One', 10), 1),
                seqd(message('m2', 'assistant', 'Two', 20), 2),
              ],
              hasMore: true,
            }
          : { messages: [], hasMore: false },
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))
    const paging = store.getState().historyPaging[mainKey]

    store.dispatch({ type: 'select-session', sessionKey: 'agent:research:scan' })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready'),
    )
    store.dispatch({ type: 'select-session', sessionKey: mainKey })

    expect(store.getState().transcripts[mainKey]?.status).toBe('ready')
    expect(store.getState().historyPaging[mainKey]).toEqual(paging)
    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([mainKey, 'agent:research:scan'])
    expect(api.noteOpen).toHaveBeenLastCalledWith(mainKey, 2)
  })

  it('releases the open session without a read when no chat session is open', async () => {
    const api = stubApi()
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    store.dispatch({ type: 'snapshot', index: { ...index, agents: [], sessions: [] }, runs: [] })
    expect(api.noteOpen).toHaveBeenLastCalledWith(null)
  })

  it('shows a message that arrives while the chat is closed when reopening from cache', async () => {
    let push: (event: AssistantPush) => void = () => undefined
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))
    store.dispatch({ type: 'select-session', sessionKey: 'agent:research:scan' })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready'),
    )

    push({
      type: 'message',
      sessionKey: mainKey,
      message: { ...message('live-closed', 'assistant', 'While away', 500), seq: 7 },
    })
    store.dispatch({ type: 'select-session', sessionKey: mainKey })

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.text)).toEqual([
      'While away',
    ])
    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([mainKey, 'agent:research:scan'])
    expect(api.noteOpen).toHaveBeenLastCalledWith(mainKey, 7)
  })

  it('keeps older pages loaded before a switch when returning to the chat', async () => {
    const api = {
      ...stubApi(),
      openSession: vi.fn(async (key: string | null) =>
        key === mainKey
          ? {
              messages: [
                message('boundary', 'user', 'Boundary', 20),
                message('newest', 'assistant', 'Newest', 30),
              ],
              hasMore: true,
            }
          : [],
      ),
      loadOlder: vi.fn(async () => ({
        messages: [message('oldest', 'user', 'Oldest', 10)],
        hasMore: false,
      })),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))
    store.loadOlder(mainKey)
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('start'))

    store.dispatch({ type: 'select-session', sessionKey: 'agent:research:scan' })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready'),
    )
    store.dispatch({ type: 'select-session', sessionKey: mainKey })

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'oldest',
      'boundary',
      'newest',
    ])
    expect(store.getState().historyPaging[mainKey]?.older).toBe('start')
    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([mainKey, 'agent:research:scan'])
    expect(api.loadOlder).toHaveBeenCalledTimes(1)
  })

  it('merges a keepOlder backfill into cached rows and keeps the paging cursor', async () => {
    let push: (event: AssistantPush) => void = () => undefined
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
      openSession: vi.fn(async () => ({
        messages: [
          message('oldest', 'user', 'Oldest', 10),
          message('boundary', 'user', 'Boundary', 20),
          message('newest', 'assistant', 'Newest', 30),
        ],
        hasMore: true,
      })),
      loadOlder: vi.fn(async () => ({
        messages: [message('earlier', 'user', 'Earlier', 5)],
        hasMore: false,
      })),
    } satisfies AssistantApi
    let reactionCalls = 0
    api.listReactions.mockImplementation(async () => {
      reactionCalls += 1
      return reactionCalls === 1 ? {} : { boundary: [{ emoji: '👍', count: 1, mine: false }] }
    })
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))
    store.loadOlder(mainKey)
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('start'))

    push({
      type: 'backfill',
      sessionKey: mainKey,
      messages: [
        message('boundary', 'user', 'Boundary', 20),
        message('newest', 'assistant', 'Newest', 30),
        message('fresh', 'assistant', 'Fresh', 40),
      ],
      hasMore: true,
      keepOlder: true,
      reset: true,
    })

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'earlier',
      'oldest',
      'boundary',
      'newest',
      'fresh',
    ])
    expect(store.getState().historyPaging[mainKey]?.older).toBe('start')
    await vi.waitFor(() =>
      expect(store.getState().reactions[mainKey]?.boundary).toEqual([
        expect.objectContaining({ emoji: '👍', count: 1, mine: false }),
      ]),
    )
  })

  it('replaces cached rows and resets paging when a backfill reports a gap', async () => {
    let push: (event: AssistantPush) => void = () => undefined
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
      openSession: vi.fn(async () => ({
        messages: [
          message('oldest', 'user', 'Oldest', 10),
          message('newest', 'user', 'Newest', 20),
        ],
        hasMore: true,
      })),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    push({
      type: 'backfill',
      sessionKey: mainKey,
      messages: [message('fresh', 'user', 'Fresh', 40)],
      hasMore: true,
      replace: true,
    })

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'fresh',
    ])
    expect(store.getState().historyPaging[mainKey]?.older).toBe('more')
  })

  it('reloads a failed transcript the next time it opens', async () => {
    let mainOpens = 0
    const api = {
      ...stubApi(),
      openSession: vi.fn(async (key: string | null) => {
        if (key !== mainKey) return []
        mainOpens += 1
        if (mainOpens === 1) throw new Error('offline')
        return [message('recovered', 'assistant', 'Back', 20)]
      }),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('failed'))

    store.dispatch({ type: 'select-session', sessionKey: 'agent:research:scan' })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready'),
    )
    store.dispatch({ type: 'select-session', sessionKey: mainKey })
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'recovered',
    ])
    expect(api.openSession.mock.calls.filter(([key]) => key === mainKey)).toHaveLength(2)
  })

  it('loads the default transcript left loading when the saved chat opens another agent', async () => {
    const savedKey = 'agent:research:main'
    const restoredIndex: AssistantIndex = {
      ...index,
      sessions: [...index.sessions, session(savedKey, 'research')],
    }
    const api = {
      ...stubApi(),
      snapshot: vi.fn(async () => ({ index: restoredIndex, runs: [] })),
      openSession: vi.fn(async (key: string | null) => [
        message(`m-${key ?? 'none'}`, 'assistant', 'Loaded', 10),
      ]),
    } satisfies AssistantApi
    const lastChat: LastChatStore = {
      read: () => ({
        dataId: null,
        target: { kind: 'agent', agentId: 'research', sessionKey: savedKey },
      }),
      write: () => undefined,
    }
    const store = createAssistantStore(api, undefined, lastChat)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(savedKey))
    await vi.waitFor(() => expect(store.getState().transcripts[savedKey]?.status).toBe('ready'))
    expect(store.getState().transcripts[mainKey]).toEqual({ status: 'loading' })

    store.dispatch({ type: 'select-agent', agentId: 'chief' })
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([savedKey, mainKey])
  })

  it('does not request a transcript again while its history read is pending', async () => {
    const savedKey = 'agent:research:main'
    const restoredIndex: AssistantIndex = {
      ...index,
      sessions: [...index.sessions, session(savedKey, 'research')],
    }
    let resolveChief: (messages: Message[]) => void = () => undefined
    const api = {
      ...stubApi(),
      snapshot: vi.fn(async () => ({ index: restoredIndex, runs: [] })),
      openSession: vi.fn((key: string | null) => {
        if (key !== mainKey) return Promise.resolve([])
        return new Promise<Message[]>((resolve) => {
          resolveChief = resolve
        })
      }),
    } satisfies AssistantApi
    const lastChat: LastChatStore = {
      read: () => ({
        dataId: null,
        target: { kind: 'agent', agentId: 'research', sessionKey: savedKey },
      }),
      write: () => undefined,
    }
    const store = createAssistantStore(api, undefined, lastChat)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(savedKey))
    await vi.waitFor(() => expect(store.getState().transcripts[savedKey]?.status).toBe('ready'))

    store.dispatch({ type: 'select-agent', agentId: 'chief' })
    store.dispatch({ type: 'select-agent', agentId: 'chief' })
    store.dispatch({ type: 'select-agent', agentId: 'research' })
    store.dispatch({ type: 'select-agent', agentId: 'chief' })

    expect(store.getState().transcripts[mainKey]).toEqual({ status: 'loading' })
    expect(store.getState().historyReads[mainKey]?.pending).toBe(1)
    expect(api.openSession.mock.calls.filter(([key]) => key === mainKey)).toHaveLength(1)

    resolveChief([message('chief-1', 'assistant', 'Back', 10)])
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))
  })

  it('reads fresh and resets paging when a failed edit forces a reload', async () => {
    let resolveSecond: (messages: Message[]) => void = () => undefined
    let mainOpens = 0
    const api = {
      ...stubApi(),
      openSession: vi.fn((key: string | null) => {
        if (key !== mainKey) return Promise.resolve([])
        mainOpens += 1
        if (mainOpens === 1) {
          return Promise.resolve({
            messages: [message('m1', 'user', 'Hello', 10), message('m2', 'assistant', 'Hi', 20)],
            hasMore: true,
          })
        }
        return new Promise<Message[]>((resolve) => {
          resolveSecond = resolve
        })
      }),
      loadOlder: vi.fn(async () => ({
        messages: [message('old', 'user', 'Old', 5)],
        hasMore: false,
      })),
      send: vi.fn<AssistantApi['send']>(async () => ({ ok: false as const, error: 'offline' })),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))
    store.loadOlder(mainKey)
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('start'))

    await store.send('Edited', [], mainKey, { replaceId: 'm1' })

    expect(store.getState().transcripts[mainKey]).toBeUndefined()
    expect(store.getState().historyPaging[mainKey]).toBeUndefined()
    expect(api.openSession.mock.calls.filter(([key]) => key === mainKey)).toHaveLength(2)

    resolveSecond([message('fresh', 'user', 'Edited', 30)])
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))
    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'fresh',
    ])
    expect(store.getState().historyPaging[mainKey]).toBeUndefined()
  })

  it('clears cached transcripts when the server identity changes but keeps them while disconnected', async () => {
    let resolveSecond: (messages: Message[]) => void = () => undefined
    let mainOpens = 0
    const api = {
      ...stubApi(),
      openSession: vi.fn((key: string | null) => {
        if (key !== mainKey) return Promise.resolve([])
        mainOpens += 1
        if (mainOpens === 1) {
          return Promise.resolve({
            messages: [message('old-server', 'user', 'Old server', 10)],
            hasMore: true,
          })
        }
        return new Promise<Message[]>((resolve) => {
          resolveSecond = resolve
        })
      }),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.dispatch({
      type: 'snapshot',
      index: { ...index, serverDataId: 'server-a' },
      runs: [],
    })
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    store.dispatch({ type: 'snapshot', index: { ...index, serverDataId: undefined }, runs: [] })
    store.dispatch({ type: 'snapshot', index: { ...index, serverDataId: 'server-a' }, runs: [] })
    expect(store.getState().transcripts[mainKey]?.status).toBe('ready')
    expect(api.openSession.mock.calls.filter(([key]) => key === mainKey)).toHaveLength(1)

    store.dispatch({ type: 'snapshot', index: { ...index, serverDataId: 'server-b' }, runs: [] })
    expect(store.getState().transcripts[mainKey]).toBeUndefined()
    expect(store.getState().historyPaging[mainKey]).toBeUndefined()
    expect(api.openSession.mock.calls.filter(([key]) => key === mainKey)).toHaveLength(2)

    resolveSecond([message('new-server', 'user', 'New server', 20)])
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))
    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'new-server',
    ])
  })

  it('evicts the least recently used closed transcript and its paging', async () => {
    const bulk = Array.from(
      { length: MAX_CACHED_TRANSCRIPTS + 1 },
      (_, position) => `agent:chief:bulk-${String(position)}`,
    )
    const bulkIndex: AssistantIndex = {
      ...index,
      sessions: [
        ...index.sessions,
        ...bulk.map((key, position) => session(key, 'chief', { updatedAt: 100 + position })),
      ],
    }
    const api = {
      ...stubApi(),
      snapshot: vi.fn(async () => ({ index: bulkIndex, runs: [], subagents: [] })),
      openSession: vi.fn(async (key: string | null) =>
        key ? { messages: [message(`msg-${key}`, 'user', 'Hi', 10)], hasMore: true } : [],
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    for (const key of bulk) {
      store.dispatch({ type: 'select-session', sessionKey: key })
      await vi.waitFor(() => expect(store.getState().transcripts[key]?.status).toBe('ready'))
    }

    const readyKeys = Object.entries(store.getState().transcripts)
      .filter(([, transcript]) => transcript.status === 'ready')
      .map(([key]) => key)
    expect(readyKeys.length).toBeLessThanOrEqual(MAX_CACHED_TRANSCRIPTS)
    expect(store.getState().transcripts[mainKey]).toBeUndefined()
    expect(store.getState().historyPaging[mainKey]).toBeUndefined()
    expect(store.getState().transcripts[bulk.at(-1) ?? '']?.status).toBe('ready')

    const before = api.openSession.mock.calls.filter(([key]) => key === mainKey).length
    store.dispatch({ type: 'select-session', sessionKey: mainKey })
    await vi.waitFor(() =>
      expect(api.openSession.mock.calls.filter(([key]) => key === mainKey)).toHaveLength(
        before + 1,
      ),
    )
  })

  it('evicts closed transcripts when the cached messages exceed the cap and keeps the open one', async () => {
    const large = Array.from({ length: MAX_CACHED_MESSAGES }, (_, position) =>
      message(`big-${String(position)}`, 'user', 'x', position),
    )
    const api = {
      ...stubApi(),
      openSession: vi.fn(async (key: string | null) =>
        key === mainKey
          ? { messages: large, hasMore: false }
          : { messages: [message('small', 'user', 'y', 1)], hasMore: false },
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    store.dispatch({ type: 'select-session', sessionKey: 'agent:research:scan' })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready'),
    )

    expect(store.getState().transcripts[mainKey]).toBeUndefined()
    expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready')
  })

  it('never evicts the open transcript when it alone is over the message cap', async () => {
    const large = Array.from({ length: MAX_CACHED_MESSAGES + 1 }, (_, position) =>
      message(`big-${String(position)}`, 'user', 'x', position),
    )
    const api = {
      ...stubApi(),
      openSession: vi.fn(async () => ({ messages: large, hasMore: true })),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.length).toBe(
      MAX_CACHED_MESSAGES + 1,
    )
    expect(store.getState().historyPaging[mainKey]?.older).toBe('more')
  })

  it('leaves paging unknown when a read does not report an older page', async () => {
    const { store } = await started()
    await vi.waitFor(() => expect(store.getState().transcripts[mainKey]?.status).toBe('ready'))
    expect(store.getState().historyPaging[mainKey]).toBeUndefined()
  })

  it('prepends an older page once and keeps the boundary row already on screen', async () => {
    let resolveOlder: (page: SessionHistory) => void = () => undefined
    const api = {
      ...stubApi(),
      openSession: vi.fn(async () => ({
        messages: [
          message('boundary', 'user', 'Boundary', 20),
          message('newest', 'assistant', 'Newest', 30),
        ],
        hasMore: true,
      })),
      loadOlder: vi.fn(
        () =>
          new Promise<SessionHistory>((resolve) => {
            resolveOlder = resolve
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    store.loadOlder(mainKey)
    expect(store.getState().historyPaging[mainKey]?.older).toBe('loading')
    resolveOlder({
      messages: [
        message('oldest', 'user', 'Oldest', 10),
        message('boundary', 'user', 'Stale boundary', 20),
      ],
      hasMore: false,
    })
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('start'))

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.text)).toEqual([
      'Oldest',
      'Boundary',
      'Newest',
    ])
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'oldest',
      'boundary',
      'newest',
    ])
  })

  it("shows imported older chats in time order above today's messages with no divider", async () => {
    const day = 24 * 60 * 60 * 1000
    const today = new Date(2026, 10, 20, 9, 0).getTime()
    const api = {
      ...stubApi(),
      openSession: vi.fn(async () => ({
        messages: [
          message('today-q', 'user', 'Morning plan?', today),
          message('today-a', 'assistant', 'Here is the plan.', today + 60_000),
        ],
        hasMore: true,
      })),
      loadOlder: vi.fn(async () => ({
        messages: [
          message('old-chat-1-q', 'user', 'Older chat question', today - 3 * day),
          message('old-chat-1-a', 'assistant', 'Older chat answer', today - 3 * day + 60_000),
          message('old-chat-2-q', 'user', 'Second older chat', today - day),
          message('old-chat-2-a', 'assistant', 'Second older answer', today - day + 60_000),
        ],
        hasMore: false,
      })),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    store.loadOlder(mainKey)
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('start'))

    const items = selectTimeline(store.getState(), today + 2 * 60_000)
    expect(items.some((item) => item.kind === 'new-divider')).toBe(false)
    expect(items.flatMap((item) => (item.kind === 'bubble' ? [item.message.id] : []))).toEqual([
      'old-chat-1-q',
      'old-chat-1-a',
      'old-chat-2-q',
      'old-chat-2-a',
      'today-q',
      'today-a',
    ])
    const firstToday = items.findIndex(
      (item) => item.kind === 'bubble' && item.message.id === 'today-q',
    )
    expect(items[firstToday - 1]?.kind).toBe('day-stamp')
  })

  it('keeps an older page that finishes after switching away and back', async () => {
    let resolveOlder: (page: SessionHistory) => void = () => undefined
    const api = {
      ...stubApi(),
      openSession: vi.fn(async (key: string | null) =>
        key === mainKey
          ? { messages: [message('boundary', 'user', 'Boundary', 20)], hasMore: true }
          : [],
      ),
      loadOlder: vi.fn(
        () =>
          new Promise<SessionHistory>((resolve) => {
            resolveOlder = resolve
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    store.loadOlder(mainKey)
    store.dispatch({ type: 'select-session', sessionKey: 'agent:research:scan' })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:research:scan']?.status).toBe('ready'),
    )
    store.dispatch({ type: 'select-session', sessionKey: mainKey })
    resolveOlder({
      messages: [message('stale', 'user', 'Stale older', 5)],
      hasMore: true,
    })
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'stale',
      'boundary',
    ])
    expect(api.openSession.mock.calls.map(([key]) => key)).toEqual([mainKey, 'agent:research:scan'])
  })

  it('drops an older page that arrives after a complete fresh page', async () => {
    let push: (event: AssistantPush) => void = () => undefined
    let resolveOlder: (page: SessionHistory) => void = () => undefined
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
      openSession: vi.fn(async () => ({
        messages: [message('boundary', 'user', 'Boundary', 20)],
        hasMore: true,
      })),
      loadOlder: vi.fn(
        () =>
          new Promise<SessionHistory>((resolve) => {
            resolveOlder = resolve
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    store.loadOlder(mainKey)
    push({
      type: 'backfill',
      sessionKey: mainKey,
      messages: [message('fresh', 'user', 'Fresh tail', 40)],
      hasMore: false,
      replace: true,
    })
    resolveOlder({
      messages: [message('stale', 'user', 'Stale older', 5)],
      hasMore: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'fresh',
    ])
    expect(store.getState().historyPaging[mainKey]?.older).toBe('start')
  })

  it('lets a failed older page be requested again', async () => {
    let rejectOlder: (error: Error) => void = () => undefined
    const api = {
      ...stubApi(),
      openSession: vi.fn(async () => ({
        messages: [message('newest', 'assistant', 'Newest', 30)],
        hasMore: true,
      })),
      loadOlder: vi.fn(
        () =>
          new Promise<SessionHistory>((_resolve, reject) => {
            rejectOlder = reject
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    store.loadOlder(mainKey)
    rejectOlder(new Error('offline'))
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))
    expect(store.getState().historyPaging[mainKey]?.older).not.toBe('loading')
  })

  it('replaces the transcript when an older read reports windowReset', async () => {
    let resolveOlder: (page: SessionHistory) => void = () => undefined
    const api = {
      ...stubApi(),
      openSession: vi.fn(async () => ({
        messages: [message('old-tail', 'assistant', 'Old tail', 10)],
        hasMore: true,
      })),
      loadOlder: vi.fn(
        () =>
          new Promise<SessionHistory>((resolve) => {
            resolveOlder = resolve
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))

    store.loadOlder(mainKey)
    resolveOlder({
      messages: [message('reset', 'assistant', 'Reset tail', 50)],
      hasMore: false,
      replace: true,
    })
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('start'))
    const transcript = store.getState().transcripts[mainKey]
    expect(transcript?.status === 'ready' && transcript.messages.map((row) => row.id)).toEqual([
      'reset',
    ])
  })

  it('stops showing the older-page load when the read never answers', async () => {
    const api = {
      ...stubApi(),
      openSession: vi.fn(async () => ({
        messages: [message('old-tail', 'assistant', 'Old tail', 10)],
        hasMore: true,
      })),
      loadOlder: vi.fn(() => new Promise<SessionHistory>(() => undefined)),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().historyPaging[mainKey]?.older).toBe('more'))
    vi.useFakeTimers()
    try {
      store.loadOlder(mainKey)
      expect(store.getState().historyPaging[mainKey]?.older).toBe('loading')
      vi.advanceTimersByTime(20_000)
      expect(store.getState().historyPaging[mainKey]?.older).toBe('more')
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends a follow-up and stops a run in the child session it names', async () => {
    const { api, store } = await started()
    await store.send('Also check shipping', [], childKey)
    await store.abort(childKey)

    expect(api.send).toHaveBeenCalledWith({
      sessionKey: childKey,
      clientKey: expect.any(String),
      text: 'Also check shipping',
      attachments: [],
    })
    expect(api.abort).toHaveBeenCalledWith(childKey)
    expect(store.getState().view?.session?.key).toBe(mainKey)
  })

  it('removes a bot optimistically and keeps it gone across a stale index push', async () => {
    let resolveDelete: (value: { ok: true } | { ok: false; error: string }) => void = () =>
      undefined
    let push: (event: AssistantPush) => void = () => undefined
    const api = {
      ...stubApi(),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
      deleteAgent: vi.fn(
        () =>
          new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
            resolveDelete = resolve
          }),
      ),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(mainKey))
    store.dispatch({ type: 'select-agent', agentId: 'research' })

    const pending = store.deleteAgent('research')
    await vi.waitFor(() =>
      expect(selectAgents(store.getState()).map((row) => row.id)).not.toContain('research'),
    )
    expect(store.getState().view).toMatchObject({ kind: 'agent', agentId: 'chief' })

    push({ type: 'index', index })
    expect(selectAgents(store.getState()).map((row) => row.id)).not.toContain('research')

    resolveDelete({ ok: true })
    await expect(pending).resolves.toEqual({ ok: true })

    const withoutResearch: AssistantIndex = {
      ...index,
      agents: index.agents.filter((row) => row.id !== 'research'),
      sessions: index.sessions.filter((row) => row.agentId !== 'research'),
    }
    push({ type: 'index', index: withoutResearch })
    expect(store.getState().optimistic.removedAgentIds).not.toContain('research')
  })

  it('rolls a failed bot delete back onto the roster', async () => {
    const { resetToasts, listToasts } = await import('./toasts')
    resetToasts()
    const api = stubApi()
    api.deleteAgent = vi.fn(async () => ({ ok: false as const, error: 'agents.delete denied' }))
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(mainKey))

    await expect(store.deleteAgent('research')).resolves.toEqual({
      ok: false,
      error: 'agents.delete denied',
    })
    expect(selectAgents(store.getState()).map((row) => row.id)).toContain('research')
    expect(listToasts()[0]?.message).toContain('agents.delete denied')
  })
  describe('a bot on the Classify Server', () => {
    const serverIndex: AssistantIndex = { ...index, serverPaired: true }
    const serverBot = (id: string): Agent => ({ ...agent(id) })

    function serverStore(createAgent: AssistantApi['createAgent']) {
      let push: (event: AssistantPush) => void = () => undefined
      const api = {
        ...stubApi(),
        snapshot: vi.fn(async () => ({ index: serverIndex, runs: [], subagents: [] })),
        subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
          push = listener
          return () => undefined
        }),
        createAgent,
      } satisfies AssistantApi
      const store = createAssistantStore(api)
      store.start()
      return { api, store, push: (event: AssistantPush) => push(event) }
    }

    it('creates a bot under an id the app made and keeps its row until the roster lists it', async () => {
      let finish: (value: { ok: true; agentId: string }) => void = () => undefined
      const createAgent = vi.fn(
        (input: { id?: string; name: string }) =>
          new Promise<{ ok: true; agentId: string }>((resolve) => {
            finish = resolve
            void input
          }),
      )
      const h = serverStore(createAgent)
      await vi.waitFor(() => expect(h.store.getState().index.serverPaired).toBe(true))

      const created = h.store.createAgent({ name: 'Scout' })
      await vi.waitFor(() => expect(createAgent).toHaveBeenCalledOnce())
      const id = createAgent.mock.calls[0]?.[0].id ?? ''
      expect(id).toMatch(/^[0-9a-f-]{36}$/)
      expect(selectAgents(h.store.getState()).find((row) => row.id === id)?.name).toBe('Scout')
      expect(h.store.getState().optimistic.pendingKeys).toContain(`placeholder:${id}`)

      finish({ ok: true, agentId: id })
      await expect(created).resolves.toEqual({ ok: true, agentId: id })
      expect(selectAgents(h.store.getState()).map((row) => row.id)).toContain(id)

      h.push({
        type: 'index',
        index: { ...serverIndex, agents: [...serverIndex.agents, serverBot(id)] },
      })
      const state = h.store.getState()
      expect(state.optimistic.placeholders).toEqual([])
      expect(state.optimistic.pendingKeys).not.toContain(`placeholder:${id}`)
      expect(selectAgents(state).filter((row) => row.id === id)).toHaveLength(1)
    })

    it('rolls a failed create back off the roster with a toast', async () => {
      const { resetToasts, listToasts } = await import('./toasts')
      resetToasts()
      const h = serverStore(vi.fn(async () => ({ ok: false as const, error: 'bot.create failed' })))
      await vi.waitFor(() => expect(h.store.getState().index.serverPaired).toBe(true))
      const before = selectAgents(h.store.getState()).map((row) => row.id)

      await expect(h.store.createAgent({ name: 'Scout' })).resolves.toEqual({
        ok: false,
        error: 'bot.create failed',
      })
      expect(selectAgents(h.store.getState()).map((row) => row.id)).toEqual(before)
      expect(h.store.getState().optimistic.placeholders).toEqual([])
      expect(listToasts()[0]?.message).toContain('Scout')
    })

    it('keeps the unpaired create path when no server is paired', async () => {
      const createAgent = vi.fn(async () => ({ ok: true as const, agentId: 'scout' }))
      const api = { ...stubApi(), createAgent } satisfies AssistantApi
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(mainKey))
      await store.createAgent({ name: 'Scout' })
      expect(createAgent).toHaveBeenCalledWith({ name: 'Scout' })
    })

    it('sends a reply to a server bot as a link to its message', async () => {
      const h = serverStore(vi.fn(async () => ({ ok: true as const, agentId: 'unused' })))
      h.push({
        type: 'index',
        index: { ...serverIndex, agents: [...serverIndex.agents, serverBot('scout')] },
      })
      h.store.dispatch({ type: 'select-agent', agentId: 'scout' })
      const replyTo = {
        id: '6f1c2c3e-0000-4000-8000-000000000001',
        text: 'Ship it?',
        sender: 'Scout',
      }
      await h.store.send('Yes', [], undefined, { replyTo })
      const sent = (h.api.send.mock.calls as unknown as [SendInput][])[0]?.[0]
      expect(sent).toMatchObject({ text: 'Yes', replyToId: replyTo.id })
      const outbox = h.store.getState().outbox['agent:scout:main'] ?? []
      expect(outbox[0]?.message).toMatchObject({ text: 'Yes', replyTo })
    })

    it('keeps a pushed index when an older snapshot resolves afterwards', async () => {
      let push: (event: AssistantPush) => void = () => undefined
      let resolveSnapshot: (value: { index: AssistantIndex; runs: [] }) => void = () => undefined
      const api = {
        ...stubApi(),
        snapshot: vi.fn(
          () =>
            new Promise<{ index: AssistantIndex; runs: [] }>((resolve) => {
              resolveSnapshot = resolve
            }),
        ),
        subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
          push = listener
          return () => undefined
        }),
      } satisfies AssistantApi
      const store = createAssistantStore(api)
      store.start()
      push({
        type: 'index',
        index: { ...serverIndex, server: { kind: 'connected' } },
      })
      resolveSnapshot({
        index: { ...serverIndex, server: { kind: 'connecting' } },
        runs: [],
      })
      await vi.waitFor(() => expect(api.snapshot).toHaveBeenCalledOnce())
      expect(store.getState().index.server).toEqual({ kind: 'connected' })
    })
  })

  it('keeps a cached roster read-only and replaces it with live data', async () => {
    let push: (event: AssistantPush) => void = () => undefined
    const cachedOnly = agent('cached-only', true)
    const cachedIndex: AssistantIndex = {
      server: { kind: 'connecting' },
      serverPaired: true,
      rosterCached: true,
      agents: [cachedOnly],
      sessions: [session('agent:cached-only:main', 'cached-only')],
      routines: [],
    }
    const liveIndex: AssistantIndex = {
      server: { kind: 'connected' },
      serverPaired: true,
      agents: [agent('chief', true), agent('research')],
      sessions: [session('agent:chief:main', 'chief'), session('agent:research:main', 'research')],
      routines: [],
    }
    const api = {
      ...stubApi(),
      snapshot: vi.fn(async () => ({ index: cachedIndex, runs: [], subagents: [] })),
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
    } satisfies AssistantApi
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().index.rosterCached).toBe(true))
    expect(store.getState().view?.session?.key).toBe('agent:cached-only:main')
    expect(api.openSession).not.toHaveBeenCalled()
    expect(api.noteOpen).not.toHaveBeenCalled()

    push({ type: 'index', index: liveIndex })
    await vi.waitFor(() => expect(api.openSession).toHaveBeenCalledWith('agent:chief:main'))
    expect(store.getState().index.rosterCached).toBeUndefined()
    expect(selectAgents(store.getState()).map((row) => row.id)).toEqual(['chief', 'research'])
  })
})

describe('group thread merge and direct replies', () => {
  const groupKey = 'agent:chief:group-desk'
  const deskGroup = {
    id: 'desk',
    name: 'Desk',
    coordinatorId: 'chief',
    memberIds: ['chief', 'research', 'briefing'],
    sessionKey: groupKey,
    createdAt: 1,
    updatedAt: 1,
  }
  const members = [
    { id: 'chief', name: 'chief', displayName: 'Chief' },
    { id: 'research', name: 'research', displayName: 'Research' },
    { id: 'briefing', name: 'briefing', displayName: 'Briefing' },
  ]
  const direct = (postId: string, body: string) =>
    withDirectTeamPreamble(deskGroup, members, postId, body)

  function groupApi(
    histories: Record<string, Message[] | SessionHistory>,
    olderPages: Record<string, SessionHistory[]> = {},
  ) {
    let push: (event: AssistantPush) => void = () => undefined
    const api = {
      snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
      openSession: vi.fn(async (key: string | null) => (key ? (histories[key] ?? []) : [])),
      readSession: vi.fn(async (key: string) => histories[key] ?? []),
      loadOlder: vi.fn(async (key: string): Promise<SessionHistory> => {
        const next = olderPages[key]?.shift()
        return next ?? { messages: [], hasMore: false }
      }),
      send: vi.fn(async () => ({ ok: true as const, runId: 'run-send' })),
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
      subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      }),
    } satisfies AssistantApi
    return { api, push: (event: AssistantPush) => push(event) }
  }

  function bubblesOf(state: AssistantState) {
    return selectTimeline(state, 10_000).flatMap((item) =>
      item.kind === 'bubble'
        ? [[item.message.id, item.speakerAgentId ?? null, item.message.text] as const]
        : [],
    )
  }

  it('loads member main transcripts, shows direct replies under each bot in time order, and shows a multi-bot post once', async () => {
    seedBotTeams([deskGroup])
    try {
      const { api, push } = groupApi({
        [groupKey]: [
          message('g1', 'user', withTeamPreamble(deskGroup, index.agents, 'Plan the week.'), 100),
          message('g2', 'assistant', 'Coordinating now.', 200),
        ],
        'agent:research:main': [
          message('r0', 'user', 'Private 1:1 note', 50),
          message('r1', 'assistant', 'Private 1:1 answer', 60),
          message('r2', 'user', direct('p1', '@research @briefing check status'), 300),
          message('r3', 'assistant', 'Sources look solid.', 400),
        ],
        'agent:briefing:main': [
          message('b1', 'user', direct('p1', '@research @briefing check status'), 301),
          message('b2', 'assistant', 'Schedule is clear.', 350),
        ],
      })
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))

      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })

      await vi.waitFor(() =>
        expect(bubblesOf(store.getState())).toEqual([
          ['g1', null, 'Plan the week.'],
          ['g2', 'chief', 'Coordinating now.'],
          ['r2', null, '@research @briefing check status'],
          ['b2', 'briefing', 'Schedule is clear.'],
          ['r3', 'research', 'Sources look solid.'],
        ]),
      )

      push({
        type: 'message',
        sessionKey: 'agent:research:main',
        message: message('r4', 'assistant', 'One more citation found.', 500),
      })
      expect(bubblesOf(store.getState()).at(-1)).toEqual([
        'r4',
        'research',
        'One more citation found.',
      ])
    } finally {
      seedBotTeams([])
    }
  })

  it('reuses cached member transcripts when returning to a group and reads only missing members', async () => {
    seedBotTeams([deskGroup])
    try {
      const { api } = groupApi({
        [groupKey]: [message('g1', 'user', 'Plan the week.', 100)],
        'agent:chief:main': [message('c1', 'assistant', 'Chief ready.', 150)],
        'agent:research:main': [message('r1', 'assistant', 'Research ready.', 160)],
        'agent:briefing:main': [message('b1', 'assistant', 'Briefing ready.', 170)],
      })
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
      await vi.waitFor(() =>
        expect(store.getState().transcripts['agent:chief:main']?.status).toBe('ready'),
      )

      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })
      await vi.waitFor(() =>
        expect(store.getState().transcripts['agent:research:main']?.status).toBe('ready'),
      )
      await vi.waitFor(() =>
        expect(store.getState().transcripts['agent:briefing:main']?.status).toBe('ready'),
      )
      const memberReads = api.readSession.mock.calls.length

      store.dispatch({ type: 'select-agent', agentId: 'research' })
      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(api.readSession.mock.calls.length).toBe(memberReads)
      expect(api.openSession.mock.calls.filter(([key]) => key === groupKey)).toHaveLength(1)
      expect(store.getState().transcripts['agent:research:main']?.status).toBe('ready')
    } finally {
      seedBotTeams([])
    }
  })

  it('dedupes a preamble post and a direct post against their optimistic copies, leaving only user words', () => {
    seedBotTeams([deskGroup])
    try {
      const preamble = withTeamPreamble(deskGroup, index.agents, 'Please review the layout.')
      const withOutbox = reduce(
        { type: 'index', index },
        transcript(groupKey, []),
        transcript('agent:research:main', []),
        {
          type: 'select-group',
          groupId: 'desk',
          coordinatorId: 'chief',
          sessionKey: groupKey,
        },
        {
          type: 'outbox-add',
          sessionKey: groupKey,
          message: message('local-1', 'user', 'Please review the layout.', 100),
        },
      )
      const afterStored = applyPush(withOutbox, {
        type: 'message',
        sessionKey: groupKey,
        message: message('gw-1', 'user', preamble, 101),
      })
      expect(bubblesOf(afterStored)).toEqual([['gw-1', null, 'Please review the layout.']])
      expect(afterStored.outbox[groupKey]).toBeUndefined()

      const withDirectOutbox = applyPush(afterStored, {
        type: 'outbox-add',
        sessionKey: groupKey,
        message: message('local-2', 'user', '@research check contrast', 200),
      })
      const afterDirect = applyPush(withDirectOutbox, {
        type: 'message',
        sessionKey: 'agent:research:main',
        message: message('r-u1', 'user', direct('p2', '@research check contrast'), 201),
      })
      expect(bubblesOf(afterDirect)).toEqual([
        ['gw-1', null, 'Please review the layout.'],
        ['r-u1', null, '@research check contrast'],
      ])
      expect(afterDirect.outbox[groupKey]).toBeUndefined()
    } finally {
      seedBotTeams([])
    }
  })

  it('loads older member pages until the mid-turn group marker appears and stops once found', async () => {
    seedBotTeams([deskGroup])
    try {
      const { api } = groupApi(
        {
          [groupKey]: [],
          'agent:research:main': {
            messages: [message('r-reply', 'assistant', 'Found it after tool steps.', 400)],
            hasMore: true,
          },
        },
        {
          'agent:research:main': [
            { messages: [message('r-tool', 'tool', '', 300)], hasMore: true },
            {
              messages: [message('r-post', 'user', direct('p-old', '@research dig deeper'), 200)],
              hasMore: true,
            },
            { messages: [message('r-unused', 'user', 'should not load', 100)], hasMore: false },
          ],
        },
      )
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))

      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })

      await vi.waitFor(() =>
        expect(bubblesOf(store.getState())).toEqual([
          ['r-post', null, '@research dig deeper'],
          ['r-reply', 'research', 'Found it after tool steps.'],
        ]),
      )
      expect(api.loadOlder).toHaveBeenCalledTimes(2)
      expect(api.loadOlder).toHaveBeenCalledWith('agent:research:main')
    } finally {
      seedBotTeams([])
    }
  })

  it('caps older-page lookups at 3 pages and falls back to rendering orphan replies at their timestamps', async () => {
    seedBotTeams([deskGroup])
    try {
      const { api } = groupApi(
        {
          [groupKey]: [message('g1', 'user', 'Earlier group message', 100)],
          'agent:research:main': {
            messages: [message('r-orphan', 'assistant', 'Orphan reply never vanishes.', 250)],
            hasMore: true,
          },
        },
        {
          'agent:research:main': [
            { messages: [message('t3', 'tool', '', 240)], hasMore: true },
            { messages: [message('t2', 'tool', '', 230)], hasMore: true },
            { messages: [message('t1', 'tool', '', 220)], hasMore: true },
            { messages: [message('t0', 'tool', '', 210)], hasMore: true },
          ],
        },
      )
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))

      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })

      await vi.waitFor(() =>
        expect(bubblesOf(store.getState())).toEqual([
          ['g1', null, 'Earlier group message'],
          ['r-orphan', 'research', 'Orphan reply never vanishes.'],
        ]),
      )
      expect(api.loadOlder).toHaveBeenCalledTimes(3)
    } finally {
      seedBotTeams([])
    }
  })

  it('drops a mid-turn leading reply once older-page lookup finds a 1:1 user opener', async () => {
    seedBotTeams([deskGroup])
    try {
      const { api } = groupApi(
        {
          [groupKey]: [message('g1', 'user', 'Group hello', 100)],
          'agent:research:main': {
            messages: [message('r-private', 'assistant', 'Private 1:1 answer.', 250)],
            hasMore: true,
          },
        },
        {
          'agent:research:main': [
            { messages: [message('r-1on1', 'user', 'Private 1:1 question.', 200)], hasMore: false },
          ],
        },
      )
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))

      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })

      await vi.waitFor(() => expect(api.loadOlder).toHaveBeenCalledTimes(1))
      await vi.waitFor(() =>
        expect(store.getState().historyPaging['agent:research:main']?.older).toBe('start'),
      )
      expect(bubblesOf(store.getState())).toEqual([['g1', null, 'Group hello']])
    } finally {
      seedBotTeams([])
    }
  })

  it('shows a member typing row during an active direct run on agent:<id>:main and refreshes when it ends', async () => {
    seedBotTeams([deskGroup])
    try {
      let researchMessages: Message[] = []
      let push: (event: AssistantPush) => void = () => undefined
      const { api } = groupApi({ [groupKey]: [] })
      api.subscribe = vi.fn((listener: (event: AssistantPush) => void) => {
        push = listener
        return () => undefined
      })
      api.readSession = vi.fn(async (key: string) =>
        key === 'agent:research:main' ? researchMessages : [],
      )
      const store = createAssistantStore(api)
      store.start()
      await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))

      store.dispatch({
        type: 'select-group',
        groupId: 'desk',
        coordinatorId: 'chief',
        sessionKey: groupKey,
      })
      await vi.waitFor(() => expect(store.getState().transcripts[groupKey]?.status).toBe('ready'))

      push({
        type: 'run',
        run: {
          ...run('running', '', null),
          runId: 'run-research-cron',
          sessionKey: 'agent:research:cron:morning',
          agentId: 'research',
        },
      })
      expect(
        selectTimeline(store.getState(), 1000).filter((item) => item.kind === 'typing'),
      ).toEqual([])

      const directRun: Run = {
        ...run('running', '', 'Thinking…'),
        runId: 'run-direct-research',
        sessionKey: 'agent:research:main',
        agentId: 'research',
      }
      push({ type: 'run', run: directRun })
      expect(
        selectTimeline(store.getState(), 1000).filter((item) => item.kind === 'typing'),
      ).toEqual([
        {
          kind: 'typing',
          key: 'typing-research',
          agentId: 'research',
          progress: 'Thinking…',
          work: { state: 'running', startedAt: 1000, endedAt: null, steps: [], subagents: [] },
        },
      ])

      researchMessages = [
        message('r-u1', 'user', direct('p-live', '@research quick check'), 900),
        message('r-a1', 'assistant', 'Direct answer from main.', 950),
      ]
      push({ type: 'run', run: { ...directRun, state: 'done', endedAt: 950 } })

      await vi.waitFor(() =>
        expect(bubblesOf(store.getState())).toEqual([
          ['r-u1', null, '@research quick check'],
          ['r-a1', 'research', 'Direct answer from main.'],
        ]),
      )
      expect(
        selectTimeline(store.getState(), 1000).filter((item) => item.kind === 'typing'),
      ).toEqual([])
    } finally {
      seedBotTeams([])
    }
  })
})
