import { describe, expect, it } from 'vitest'
import type { Message, Run, RunStep, Subagent } from '../../shared/assistant'
import { withDirectTeamPreamble } from '../../shared/teamRouting'
import {
  buildTimeline,
  firstUnreadId,
  type TimelineEntry,
  type TimelineItem,
  type Work,
} from './timeline'
import { workLabel } from './work'

const at = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 10, day, hour, minute, second).getTime()

const now = at(15, 18, 0)

const message = (id: string, role: Message['role'], timestamp: number): Message => ({
  id,
  role,
  text: id,
  timestamp,
  attachments: [],
  error: false,
  tool: null,
})

const toolMessage = (id: string, timestamp: number, title = `Exec ${id}`): Message => ({
  ...message(id, 'tool', timestamp),
  tool: { tool: 'exec', title, input: `echo ${id}`, output: id },
})

const step = (id: string, title = `Exec ${id}`): RunStep => ({
  id,
  tool: 'exec',
  title,
  status: 'running',
  startedAt: 0,
  endedAt: null,
  input: null,
  output: null,
})

const run = (runId: string, startedAt: number, extra: Partial<Run> = {}): Run => ({
  runId,
  sessionKey: 'agent:chief:main',
  agentId: 'chief',
  state: 'running',
  startedAt,
  endedAt: null,
  progress: null,
  draft: '',
  error: null,
  steps: [],
  ...extra,
})

const subagent = (key: string, startedAt: number): Subagent => ({
  sessionKey: key,
  parentSessionKey: 'agent:chief:main',
  label: key,
  model: null,
  activity: null,
  state: 'running',
  startedAt,
  endedAt: null,
})

const build = (
  messages: Message[],
  unread: string | null = null,
  extra: {
    runs?: Run[]
    draft?: Run | null
    subagents?: Subagent[]
    group?: { coordinatorId: string; coordinatorSessionKey?: string } | null
    direct?: boolean
  } = {},
) =>
  buildTimeline({
    entries: messages.map((m) => ({ message: m, delivery: { state: 'delivered' } })),
    firstUnreadId: unread,
    runs: extra.runs ?? [],
    draft: extra.draft ?? null,
    subagents: extra.subagents ?? [],
    now,
    group: extra.group ?? null,
    direct: extra.direct,
  })

const describeItem = (item: TimelineItem) =>
  item.kind === 'typing'
    ? `typing ${item.agentId}`
    : item.kind === 'typing-group'
      ? `typing-group ${item.rows.map((row) => row.agentId).join(',')}`
      : item.kind === 'day-stamp'
        ? `stamp ${item.label}`
        : item.kind === 'bubble'
          ? item.speakerAgentId
            ? `bubble ${item.message.id} speaker:${item.speakerAgentId}`
            : `bubble ${item.message.id}`
          : item.kind === 'system-line'
            ? `${item.kind} ${item.message.id}`
            : item.kind === 'system-event'
              ? `system-event ${item.event.label}`
              : item.kind === 'no-reply'
                ? 'no-reply'
                : item.kind

const works = (items: TimelineItem[]): Work[] =>
  items.flatMap((item) => (item.kind === 'work' ? [item.work] : []))

const stepIds = (work: Work | undefined) => work?.steps.map((s) => s.id)

describe('buildTimeline', () => {
  it('never puts the new divider on a routine quiet line', () => {
    const quiet: Message = {
      ...message('q', 'system', at(15, 10, 0)),
      routineQuiet: { routine: 'brief', name: 'Morning brief' },
    }
    const messages = [
      message('u', 'user', at(15, 9, 0)),
      quiet,
      message('a', 'assistant', at(15, 11, 0)),
    ]
    expect(firstUnreadId(messages, at(15, 9, 30))).toBe('a')
    expect(firstUnreadId(messages, null)).toBe('a')
    expect(firstUnreadId(messages.slice(0, 2), at(15, 9, 30))).toBeNull()
  })

  it('folds consecutive quiet runs of one routine into one line at the latest time', () => {
    const quiet = (id: string, routine: string, timestamp: number): Message => ({
      ...message(id, 'system', timestamp),
      text: 'Routine: nothing new',
      routineQuiet: { routine, name: routine === 'brief' ? 'Morning brief' : 'Inbox' },
    })
    const items = build([
      quiet('q1', 'brief', at(15, 9, 0)),
      quiet('q2', 'brief', at(15, 10, 0)),
      quiet('q3', 'brief', at(15, 11, 0)),
      quiet('q4', 'inbox', at(15, 11, 30)),
      message('a', 'assistant', at(15, 12, 0)),
      quiet('q5', 'brief', at(15, 13, 0)),
    ])
    expect(
      items.flatMap((item) =>
        item.kind === 'routine-quiet' ? [[item.key, item.name, item.stamp, item.runs]] : [],
      ),
    ).toEqual([
      ['q1', 'Morning brief', 'Today 11:00 AM', 3],
      ['q4', 'Inbox', 'Today 11:30 AM', 1],
      ['q5', 'Morning brief', 'Today 1:00 PM', 1],
    ])
    expect(items.filter((item) => item.kind === 'system-line')).toEqual([])
  })

  it.each(['direct', 'team'])(
    'stamps the first message and gaps over an hour in %s chats',
    (kind) => {
      const messages = [
        message('a', 'user', at(14, 23, 20)),
        message('b', 'assistant', at(15, 0, 0)),
        message('c', 'user', at(15, 1, 0)),
        message('d', 'assistant', at(15, 2, 0) + 1),
      ]
      const group = kind === 'team' ? { coordinatorId: 'chief' } : null
      const items = build(messages, null, { group })
      expect(
        items.flatMap((item) => (item.kind === 'day-stamp' ? [[item.key, item.label]] : [])),
      ).toEqual([
        ['stamp-a', 'Yesterday 11:20 PM'],
        ['stamp-d', 'Today 2:00 AM'],
      ])
    },
  )

  it('labels older days by weekday and then by date', () => {
    const items = build([message('a', 'user', at(1, 8, 0)), message('b', 'user', at(12, 8, 0))])
    expect(items.map(describeItem)).toEqual([
      'stamp Nov 1, 8:00 AM',
      'bubble a',
      'stamp Thursday 8:00 AM',
      'bubble b',
    ])
  })

  it('renders system messages as centered lines and the NEW divider above the first unread', () => {
    const items = build(
      [
        message('a', 'user', at(15, 10, 0)),
        message('handoff', 'system', at(15, 10, 1)),
        message('b', 'assistant', at(15, 10, 2)),
      ],
      'b',
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble a',
      'system-line handoff',
      'new-divider',
      'bubble b',
    ])
  })

  it('hides silent assistant acks and shows host display:false rows as system events', () => {
    const silent: Message = {
      ...message('silent', 'assistant', at(15, 10, 1)),
      text: 'NO_REPLY',
    }
    const cronWake: Message = {
      ...message('cron-u', 'user', at(15, 10, 0)),
      text: '[cron:job-1] wake',
      display: false,
      provenance: { kind: 'internal_system', sourceTool: 'cron', jobId: 'job-1' },
    }
    const visible: Message = message('a1', 'assistant', at(15, 10, 2))
    const items = build([cronWake, silent, visible])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'system-event Routine ran',
      'bubble a1',
    ])
  })

  it('keeps real user messages as bubbles next to system events', () => {
    const human: Message = {
      ...message('u1', 'user', at(15, 10, 0)),
      text: 'please check the queue',
    }
    const exec: Message = {
      ...message('exec-u', 'user', at(15, 10, 1)),
      text: 'An async command you ran earlier has completed. The result is shown above.',
      provenance: { kind: 'internal_system', sourceTool: 'exec' },
    }
    const items = build([human, exec])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'system-event Background task finished',
    ])
  })

  it('attributes group inter-session replies to the sending bot', () => {
    const human: Message = {
      ...message('u1', 'user', at(15, 10, 0)),
      text: 'Split the brief.',
    }
    const member: Message = {
      ...message('from-research', 'user', at(15, 10, 1)),
      text: [
        '[Inter-session message] sourceSession=agent:research:main sourceTool=sessions_send',
        'Draft ready.',
      ].join('\n'),
      provenance: {
        kind: 'inter_session',
        sourceSessionKey: 'agent:research:main',
        sourceTool: 'sessions_send',
      },
    }
    const coordinator: Message = message('chief-reply', 'assistant', at(15, 10, 2))
    const items = build([human, member, coordinator], null, {
      group: { coordinatorId: 'chief' },
    })
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'bubble from-research speaker:research',
      'bubble chief-reply speaker:chief',
    ])
    const attributed = items.find((item) => item.kind === 'bubble' && item.key === 'from-research')
    expect(attributed?.kind === 'bubble' && attributed.message.text).toBe('Draft ready.')
  })
})

describe('group timeline', () => {
  const send: Message = {
    ...message('send-1', 'tool', at(15, 10, 4)),
    tool: {
      tool: 'sessions_send',
      title: 'Session Send',
      input: '{"agentId":"research","message":"Check."}',
      output: 'done',
    },
  }
  const research: Message = {
    ...message('from-research', 'user', at(15, 10, 4)),
    text: [
      '[Inter-session message] sourceSession=agent:research:main sourceTool=sessions_send',
      'Copy looks consistent.',
    ].join('\n'),
    provenance: {
      kind: 'inter_session',
      sourceSessionKey: 'agent:research:main',
      sourceTool: 'sessions_send',
    },
  }
  const messages = [
    message('u1', 'user', at(15, 10, 0)),
    message('chief-reply', 'assistant', at(15, 10, 5)),
    send,
    research,
    message('u2', 'user', at(15, 10, 2)),
  ]
  const draft = run('live', at(15, 10, 6), {
    progress: 'Thinking…',
    draft: '',
    steps: [
      {
        id: 'sent',
        tool: 'sessions_send',
        title: 'Session Send',
        status: 'done',
        startedAt: at(15, 10, 4),
        endedAt: at(15, 10, 4),
        input: '{"agentId":"research"}',
        output: 'done',
      },
    ],
  })

  it('sorts a turn-grouped transcript by time and drops the work trace', () => {
    const items = build(messages, null, { group: { coordinatorId: 'chief' } })
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'bubble u2',
      'bubble from-research speaker:research',
      'bubble chief-reply speaker:chief',
    ])
    const attributed = items.find((item) => item.kind === 'bubble' && item.key === 'from-research')
    expect(attributed?.kind === 'bubble' && attributed.message.text).toBe('Copy looks consistent.')
    expect(items.some((item) => item.kind === 'work')).toBe(false)
    expect(items.some((item) => item.kind === 'system-event')).toBe(false)
    expect(items.some((item) => item.kind === 'streaming-run')).toBe(false)
  })

  it('keeps the 1:1 work trace and turns a running draft into typing in a group', () => {
    const oneToOne = build(messages, null, { draft })
    expect(oneToOne.some((item) => item.kind === 'work')).toBe(true)
    expect(oneToOne.some((item) => item.kind === 'streaming-run')).toBe(false)
    expect(oneToOne.some((item) => item.kind === 'typing')).toBe(false)
    const withText = build(messages, null, { draft: { ...draft, draft: 'Still checking.' } })
    expect(withText.some((item) => item.kind === 'streaming-run')).toBe(true)

    const grouped = build(messages, null, { draft, group: { coordinatorId: 'chief' } })
    expect(grouped.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'bubble u2',
      'bubble from-research speaker:research',
      'bubble chief-reply speaker:chief',
      'typing chief',
    ])
    expect(grouped.some((item) => item.kind === 'streaming-run')).toBe(false)
    expect(grouped.some((item) => item.kind === 'work')).toBe(false)
  })

  it('shows the coordinator typing row with its work steps', () => {
    const live = run('live', at(15, 10, 6), {
      steps: [
        {
          id: 's1',
          tool: 'sessions_send',
          title: 'Session Send',
          status: 'running',
          startedAt: at(15, 10, 4),
          endedAt: null,
          input: '{"agentId":"research","message":"Check."}',
          output: null,
        },
        {
          id: 's2',
          tool: 'SESSIONS_SEND',
          title: 'Session Send again',
          status: 'running',
          startedAt: at(15, 10, 4),
          endedAt: null,
          input: '{"agentId":"research","message":"Again."}',
          output: null,
        },
      ],
    })
    const items = build([message('u1', 'user', at(15, 10, 0))], null, {
      runs: [live],
      group: { coordinatorId: 'chief' },
    })
    expect(
      items.map(describeItem).filter((line) => line === 'bubble u1' || line.startsWith('typing')),
    ).toEqual(['bubble u1', 'typing chief'])
    const chiefRow = items.find((item) => item.kind === 'typing' && item.agentId === 'chief')
    expect(chiefRow?.kind === 'typing' && chiefRow.work?.steps.map((s) => s.id)).toEqual([
      's1',
      's2',
    ])
  })

  it('carries each working bot work steps and subagents onto its activity row', () => {
    const searchStep = step('search-1', 'Search notes')
    const child = subagent('agent:chief:subagent:1', at(15, 10, 6))
    const live = run('live', at(15, 10, 6), {
      sessionKey: 'agent:chief:group-desk',
      steps: [searchStep],
      progress: 'Search notes',
    })
    const items = build([message('u1', 'user', at(15, 10, 0))], null, {
      runs: [live],
      subagents: [{ ...child, parentSessionKey: 'agent:chief:group-desk' }],
      group: { coordinatorId: 'chief', coordinatorSessionKey: 'agent:chief:group-desk' },
    })
    const row = items.find((item) => item.kind === 'typing')
    expect(row).toMatchObject({
      kind: 'typing',
      key: 'typing-chief',
      agentId: 'chief',
      progress: 'Search notes',
      work: {
        state: 'running',
        steps: [searchStep],
        subagents: [{ sessionKey: 'agent:chief:subagent:1' }],
      },
    })
  })

  it('keeps the typing row and its steps while a bot streams text or waits between calls', () => {
    const group = { coordinatorId: 'chief', coordinatorSessionKey: 'agent:chief:group-desk' }
    const userMsg = message('u1', 'user', at(15, 10, 0))
    const typingRow = (liveRun: Run) => {
      const items = build([userMsg], null, { runs: [liveRun], group })
      return items.find((item) => item.kind === 'typing')
    }
    const streaming = run('r-stream', at(15, 10, 1), {
      sessionKey: 'agent:chief:group-desk',
      draft: 'Here is the summary.',
      progress: null,
      steps: [],
    })
    expect(typingRow(streaming)).toMatchObject({
      kind: 'typing',
      key: 'typing-chief',
      agentId: 'chief',
    })
    const afterTool = run('r-tool', at(15, 10, 1), {
      sessionKey: 'agent:chief:group-desk',
      draft: '',
      progress: null,
      steps: [
        {
          id: 'hist-1',
          tool: 'sessions_history',
          title: 'Session History session agent:research:main, limit 15',
          status: 'done',
          startedAt: at(15, 10, 1),
          endedAt: at(15, 10, 2),
          input: '{"sessionKey":"agent:research:main","limit":15}',
          output: '[]',
        },
      ],
    })
    const row = typingRow(afterTool)
    expect(row?.kind === 'typing' && row.work?.steps).toHaveLength(1)
    expect(typingRow({ ...afterTool, draft: 'I reviewed the last 15 messages.' })).toMatchObject({
      kind: 'typing',
      agentId: 'chief',
    })
  })

  it('drops typing when the run and the send are finished', () => {
    const done = run('done-run', at(15, 10, 1), {
      state: 'done',
      endedAt: at(15, 10, 5),
      steps: [
        {
          id: 's1',
          tool: 'sessions_send',
          title: 'Session Send',
          status: 'done',
          startedAt: at(15, 10, 4),
          endedAt: at(15, 10, 4),
          input: '{"agentId":"research"}',
          output: 'done',
        },
      ],
    })
    const items = build(
      [message('u1', 'user', at(15, 10, 0)), message('a1', 'assistant', at(15, 10, 5))],
      null,
      { runs: [done], group: { coordinatorId: 'chief' } },
    )
    expect(items.some((item) => item.kind === 'typing')).toBe(false)
    expect(items.map(describeItem)).toContain('bubble a1 speaker:chief')
  })

  describe('team classifying status', () => {
    const group = { coordinatorId: 'chief', coordinatorSessionKey: 'agent:chief:group-desk' }
    const timeline = (routing: { post: string; bot: string }[], runs: Run[] = []) =>
      buildTimeline({
        entries: [
          { message: message('u1', 'user', at(15, 10, 0)), delivery: { state: 'delivered' } },
        ],
        firstUnreadId: null,
        runs,
        draft: null,
        subagents: [],
        now,
        group,
        routing,
      } as Parameters<typeof buildTimeline>[0])
    const typing = (items: TimelineItem[]) =>
      items
        .flatMap(
          (item) =>
            (item.kind === 'typing'
              ? [item]
              : item.kind === 'typing-group'
                ? [...item.rows]
                : []) as (typeof item & { classifying?: true; agentId?: string })[],
        )
        .filter((row): row is typeof row & { agentId: string } => row.agentId !== undefined)

    it('shows the leader as classifying while routing decides', () => {
      const rows = typing(timeline([{ post: 'p1', bot: 'lead' }]))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        kind: 'typing',
        key: 'typing-lead',
        agentId: 'lead',
        classifying: true,
      })
    })

    it('moves the classifying row to the chosen member', () => {
      const rows = typing(timeline([{ post: 'p1', bot: 'ada' }]))
      expect(rows.map((row) => [row.agentId, row.classifying])).toEqual([['ada', true]])
    })

    it('replaces the classifying row when the member has a running row', () => {
      const live = run('r-ada', at(15, 10, 1), {
        agentId: 'ada',
        sessionKey: 'agent:ada:seat-desk',
      })
      const rows = typing(timeline([{ post: 'p1', bot: 'ada' }], [live]))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ kind: 'typing', key: 'typing-ada', agentId: 'ada' })
      expect(rows[0]?.classifying).toBeUndefined()
    })
  })

  describe('team activity with several working bots', () => {
    const group = { coordinatorId: 'chief', coordinatorSessionKey: 'agent:chief:group-desk' }
    const chief = run('r-chief', at(15, 10, 1), {
      sessionKey: 'agent:chief:group-desk',
      progress: 'Search notes',
      steps: [step('search-1', 'Search notes')],
    })
    const member = (agentId: string, extra: Partial<Run> = {}) =>
      run(`r-${agentId}`, at(15, 10, 2), { agentId, sessionKey: `agent:${agentId}:main`, ...extra })
    const activity = (runs: Run[]) =>
      build([message('u1', 'user', at(15, 10, 0))], null, { runs, group }).filter(
        (item) => item.kind === 'typing' || item.kind === 'typing-group',
      )

    it('keeps a single working bot on its own row', () => {
      expect(activity([member('research')]).map(describeItem)).toEqual(['typing research'])
    })

    it('wraps two working bots in one group, coordinator first, keeping each bot row', () => {
      const items = activity([member('research', { draft: 'Here is what I found.' }), chief])
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({
        kind: 'typing-group',
        key: 'typing-group',
        rows: [
          {
            kind: 'typing',
            key: 'typing-chief',
            agentId: 'chief',
            progress: 'Search notes',
            work: { steps: [{ id: 'search-1' }] },
          },
          { kind: 'typing', key: 'typing-research', agentId: 'research' },
        ],
      })
    })

    it('keeps the same group while bots finish and falls back to one row for the last bot', () => {
      const research = member('research')
      const writing = member('writing')
      const finished = (live: Run): Run => ({ ...live, state: 'done', endedAt: at(15, 10, 5) })
      const keys = (items: TimelineItem[]) => items.map((item) => item.key)

      const three = activity([writing, research, chief])
      expect(three.map(describeItem)).toEqual(['typing-group chief,research,writing'])

      const two = activity([writing, finished(research), chief])
      expect(two.map(describeItem)).toEqual(['typing-group chief,writing'])
      expect(keys(two)).toEqual(keys(three))

      const one = activity([finished(writing), finished(research), chief])
      expect(one.map(describeItem)).toEqual(['typing chief'])

      expect(activity([finished(writing), finished(research), finished(chief)])).toEqual([])
    })
  })

  it('keeps a routine notice, a system line, and a saved empty failure in time order', () => {
    const routine: Message = {
      ...message('cron-u', 'user', at(15, 10, 1)),
      text: '[cron:job-1] wake',
      display: false,
      provenance: { kind: 'internal_system', sourceTool: 'cron', jobId: 'job-1' },
    }
    const failed: Message = {
      ...message('err', 'assistant', at(15, 10, 4)),
      text: '',
      error: true,
      failure: { error: 'Overloaded', model: null },
    }
    const items = build(
      [
        message('u1', 'user', at(15, 10, 0)),
        message('a1', 'assistant', at(15, 10, 5)),
        toolMessage('t1', at(15, 10, 2)),
        routine,
        { ...message('stop', 'system', at(15, 10, 3)), text: 'Stopped' },
        failed,
      ],
      null,
      { group: { coordinatorId: 'chief' } },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'system-event Routine ran',
      'system-line stop',
      'run-error',
      'bubble a1 speaker:chief',
    ])
    expect(items.find((item) => item.kind === 'run-error')).toMatchObject({
      at: at(15, 10, 4),
      retry: true,
      failure: { error: 'Overloaded', model: null },
    })
  })

  it('strips [Classify group: …] preambles on owner bubbles and keeps already-clean text unchanged', () => {
    const withPreamble: Message = {
      ...message('u-pre', 'user', at(15, 10, 0)),
      text: [
        '[Classify group: Design review]',
        'You are the coordinator for this group chat.',
        'Members (coordinator first):',
        '- chief (Chief of Staff) [coordinator]',
        'User message:',
        'Please review the layout.',
      ].join('\n'),
    }
    const clean: Message = {
      ...message('u-clean', 'user', at(15, 10, 1)),
      text: 'Already clean text.',
    }
    const items = build([withPreamble, clean], null, { group: { coordinatorId: 'chief' } })
    const bubbles = items.filter((item) => item.kind === 'bubble')
    expect(
      bubbles.map((item) => [item.key, item.message.text, item.speakerAgentId ?? null]),
    ).toEqual([
      ['u-pre', 'Please review the layout.', null],
      ['u-clean', 'Already clean text.', null],
    ])
  })

  it('shows a bot-authored user turn under that bot, not as the owner', () => {
    const bot: Message = {
      ...message('pm', 'user', at(15, 10, 0)),
      text: 'Ship the notes.',
      senderIsOwner: false,
      senderId: 'maru-pm',
      senderName: 'Classify PM',
      senderKind: 'bot',
    }
    const items = build([bot], null, { group: { coordinatorId: 'chief' } })
    const bubble = items.find((item) => item.kind === 'bubble')
    expect(bubble?.kind).toBe('bubble')
    if (bubble?.kind !== 'bubble') return
    expect(bubble.speakerAgentId == null && bubble.message.role === 'user').toBe(false)
    expect(bubble.speakerAgentId).toBe('maru-pm')
    expect(bubble.message.senderName).toBe('Classify PM')
    expect(bubble.message.text).toBe('Ship the notes.')
  })

  it('shows the same bot-authored user turn as that bot in a 1:1 chat', () => {
    const bot: Message = {
      ...message('pm', 'user', at(15, 10, 0)),
      text: 'Ship the notes.',
      senderIsOwner: false,
      senderId: 'maru-pm',
      senderName: 'Classify PM',
      senderKind: 'bot',
    }
    const items = build([bot])
    const bubble = items.find((item) => item.kind === 'bubble')
    expect(bubble?.kind).toBe('bubble')
    if (bubble?.kind !== 'bubble') return
    expect(bubble.speakerAgentId == null && bubble.message.role === 'user').toBe(false)
    expect(bubble.speakerAgentId).toBe('maru-pm')
    expect(bubble.message.senderName).toBe('Classify PM')
  })

  it('keeps senderIsOwner user text as an owner bubble and still strips the group preamble', () => {
    const owned: Message = {
      ...message('u-own', 'user', at(15, 10, 0)),
      senderIsOwner: true,
      senderId: 'owner',
      senderName: 'Ada',
      senderKind: 'human',
      text: [
        '[Classify group: Design review]',
        'You are the coordinator for this group chat.',
        'Members (coordinator first):',
        '- chief (Chief of Staff) [coordinator]',
        'User message:',
        'Please review the layout.',
      ].join('\n'),
    }
    const items = build([owned], null, { group: { coordinatorId: 'chief' } })
    const bubbles = items.filter((item) => item.kind === 'bubble')
    expect(
      bubbles.map((item) => [
        item.key,
        item.message.text,
        item.message.role,
        item.speakerAgentId ?? null,
      ]),
    ).toEqual([['u-own', 'Please review the layout.', 'user', null]])
  })

  it('renders [Classify group direct: …] openers as from team <name> system events in 1:1 chats', () => {
    const opener: Message = {
      ...message('direct-u1', 'user', at(15, 10, 0)),
      text: withDirectTeamPreamble(
        { id: 'design-review', name: 'Design review' },
        [
          { id: 'chief', name: 'Chief', displayName: 'Chief' },
          { id: 'research', name: 'Research', displayName: 'Research' },
        ],
        'p1',
        '@Research check contrast.',
      ),
    }
    const reply: Message = {
      ...message('direct-a1', 'assistant', at(15, 10, 1)),
      text: 'Contrast passes.',
    }
    const items = build([opener, reply])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'system-event from team Design review',
      'bubble direct-a1',
    ])
  })
})

describe('buildTimeline work items', () => {
  it('marks a reply once text streams or the final message replaces the draft', () => {
    const startedAt = at(15, 10, 1)
    const active = run('active', startedAt, { draft: '  ' })
    const prior = message('prior', 'assistant', at(15, 10, 0))
    const prompt = message('prompt', 'user', startedAt)
    const report = {
      ...message('report', 'assistant', startedAt + 1_000),
      progressNote: true as const,
      serverTurnId: active.runId,
    }
    const messages = [prior, prompt, report]
    expect(works(build(messages, null, { runs: [active] }))[0]?.replyStarted).toBeUndefined()

    const partial = { ...active, draft: 'First words' }
    const streaming = build(messages, null, { runs: [partial], draft: partial })
    expect(works(streaming)[0]?.replyStarted).toBe(true)
    expect(streaming.at(-1)?.kind).toBe('streaming-run')

    const reply = message('reply', 'assistant', startedAt + 2_000)
    const delivered = build([...messages, reply], null, { runs: [active] })
    expect(works(delivered)[0]?.replyStarted).toBe(true)
  })

  it('carries the progress of a running routine or server chat run as its work status, and not of a local run', () => {
    const user = message('u1', 'user', at(15, 9, 0))
    const workOf = (extra: Partial<Run>) =>
      build([user], null, { runs: [run('r1', at(15, 9, 1), extra)] }).find(
        (item): item is Extract<TimelineItem, { kind: 'work' }> => item.kind === 'work',
      )?.work
    expect(workOf({ routine: true, progress: 'Writing the briefing' })?.status).toBe(
      'Writing the briefing',
    )
    expect(workOf({ progress: 'Writing the briefing' })?.status).toBeUndefined()
    expect(workOf({ statusLine: true, progress: 'Checking the inbox' })?.status).toBe(
      'Checking the inbox',
    )
    expect(
      workOf({
        routine: true,
        progress: 'Writing the briefing',
        state: 'done',
        endedAt: at(15, 9, 2),
      })?.status,
    ).toBeUndefined()
  })

  it('folds saved tool messages into one finished work item between question and reply', () => {
    const items = build([
      message('u1', 'user', at(15, 10, 0, 0)),
      toolMessage('t1', at(15, 10, 0, 5)),
      toolMessage('t2', at(15, 10, 0, 12)),
      message('a1', 'assistant', at(15, 10, 0, 21)),
    ])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'work',
      'bubble a1',
    ])
    expect(works(items)[0]).toMatchObject({
      state: 'done',
      startedAt: at(15, 10, 0, 5),
      endedAt: at(15, 10, 0, 21),
    })
    expect(works(items)[0]?.steps).toMatchObject([
      { id: 't1', tool: 'exec', title: 'Exec t1', input: 'echo t1', output: 't1', status: 'done' },
      { id: 't2' },
    ])
  })

  it('marks finished work as unanswered only when its turn has no reply', () => {
    const asked = [message('u1', 'user', at(15, 10, 0, 0)), toolMessage('t1', at(15, 10, 0, 5))]
    expect(works(build(asked))[0]?.unanswered).toBe(true)
    const answered = [...asked, message('a1', 'assistant', at(15, 10, 0, 21))]
    expect(works(build(answered))[0]?.unanswered).toBeUndefined()
    const reported = [
      ...asked,
      { ...message('r1', 'assistant', at(15, 10, 0, 9)), progressNote: true as const },
    ]
    expect(works(build(reported))[0]?.unanswered).toBe(true)
  })

  it('lets a run claim its saved tool messages by id so each step shows once', () => {
    const items = build(
      [
        message('u1', 'user', at(15, 9, 0)),
        toolMessage('old', at(15, 9, 1)),
        message('a1', 'assistant', at(15, 9, 2)),
        message('u2', 'user', at(15, 10, 0)),
        message('a2', 'assistant', at(15, 10, 0, 4)),
        toolMessage('live-1', at(15, 10, 0, 4)),
      ],
      null,
      { runs: [run('run-2', at(15, 10, 0, 1), { steps: [step('live-1'), step('live-2')] })] },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'work',
      'bubble a1',
      'bubble u2',
      'bubble a2',
      'work',
    ])
    const [history, live] = works(items)
    expect(stepIds(history)).toEqual(['old'])
    expect(live).toMatchObject({ state: 'running', endedAt: null })
    expect(stepIds(live)).toEqual(['live-1', 'live-2'])
  })

  it('uses one saved trace across progress notes and gives a retry its own trace', () => {
    const workTurn = {
      id: 'original',
      state: 'done',
      startedAt: at(15, 10, 0, 1),
      endedAt: at(15, 10, 0, 24),
    } satisfies Message['workTurn']
    const retry = {
      ...workTurn,
      id: 'retry',
      startedAt: at(15, 10, 0, 28),
      endedAt: at(15, 10, 0, 31),
    }
    const items = build([
      message('question', 'user', at(15, 10, 0, 0)),
      { ...toolMessage('first', at(15, 10, 0, 5)), workTurn },
      message('progress', 'assistant', at(15, 10, 0, 7)),
      { ...toolMessage('second', at(15, 10, 0, 12)), workTurn },
      message('reply', 'assistant', at(15, 10, 0, 23)),
      { ...toolMessage('third', at(15, 10, 0, 29)), workTurn: retry },
      message('retry-reply', 'assistant', at(15, 10, 0, 30)),
    ])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble question',
      'work',
      'bubble progress',
      'bubble reply',
      'work',
      'bubble retry-reply',
    ])
    const [original, retried] = works(items)
    expect(original).toMatchObject({ startedAt: workTurn.startedAt, endedAt: workTurn.endedAt })
    expect(stepIds(original)).toEqual(['first', 'second'])
    expect(stepIds(retried)).toEqual(['third'])
  })

  it('includes steps loaded from older history in the same trace as a live run', () => {
    const startedAt = at(15, 10, 0, 1)
    const workTurn = { id: 'live', state: 'running', startedAt, endedAt: null } as const
    const items = build(
      [
        message('question', 'user', at(15, 10, 0)),
        { ...toolMessage('earlier', at(15, 10, 0, 5)), workTurn },
        message('progress', 'assistant', at(15, 10, 0, 10)),
        { ...toolMessage('latest', at(15, 10, 0, 12)), workTurn },
      ],
      null,
      {
        runs: [
          run('live', startedAt, { steps: [{ ...step('latest'), startedAt: at(15, 10, 0, 12) }] }),
        ],
      },
    )
    expect(works(items)).toHaveLength(1)
    expect(stepIds(works(items)[0])).toEqual(['earlier', 'latest'])
    expect(works(items)[0]?.steps[1]?.status).toBe('running')
  })

  it('puts stored progress inside its own trace without hiding normal sends or unpaired notes', () => {
    const startedAt = at(15, 10, 0)
    const timestamp = startedAt + 1000
    const workTurn = { id: 'turn', state: 'done', startedAt, endedAt: timestamp + 1000 } as const
    const command = (id: string, seq: number, command: string): Message => ({
      ...toolMessage(id, timestamp),
      workTurn,
      seq,
      tool: { tool: 'shell', title: command, input: JSON.stringify({ command }), output: null },
    })
    const post = (id: string, seq: number, serverTurnId: string = workTurn.id): Message => ({
      ...message(id, 'assistant', timestamp),
      progressNote: true,
      serverTurnId,
      seq,
    })
    const items = build([
      message('question', 'user', startedAt),
      command('inspect', 2, 'ls'),
      command('progress-command', 3, '"$HOME/.local/bin/maru" send --progress \'진행 중이에요\''),
      post('진행 중이에요', 4),
      command('continue', 5, 'pwd'),
      command('send-command', 6, 'maru send "normal send"'),
      post('normal send', 7),
      command('unpaired-command', 8, 'maru send --progress "unpaired"'),
      post('unpaired', 9, 'other-turn'),
      command('chained-command', 10, 'maru send --progress "compound" && ls'),
      post('compound', 11),
      post('legacy without command', 12),
      message('answer', 'assistant', timestamp + 1000),
    ])

    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble question',
      'work',
      'bubble normal send',
      'bubble unpaired',
      'bubble compound',
      'bubble legacy without command',
      'bubble answer',
    ])
    const [trace] = works(items)
    expect(stepIds(trace)).toEqual([
      'inspect',
      'continue',
      'send-command',
      'unpaired-command',
      'chained-command',
    ])
    expect(trace?.steps.map((step) => step.seq)).toEqual([2, 5, 6, 8, 10])
    expect(trace?.progressNotes).toEqual([
      { id: '진행 중이에요', text: '진행 중이에요', at: timestamp, seq: 4 },
    ])
  })

  it('recognizes classify progress sends from every CLI form and legacy maru', () => {
    const startedAt = at(15, 10, 0)
    const timestamp = startedAt + 1000
    const workTurn = { id: 'turn', state: 'done', startedAt, endedAt: timestamp + 1000 } as const
    const forms = [
      `classify send --progress 'bare'`,
      `"$HOME/.local/bin/classify" send --progress 'quoted'`,
      `$HOME/.local/bin/classify send --progress 'home'`,
      `~/.local/bin/classify send --progress 'tilde'`,
      `/Users/test/.local/bin/classify send --progress 'abs'`,
      `maru send --progress 'legacy'`,
    ]
    const texts = ['bare', 'quoted', 'home', 'tilde', 'abs', 'legacy']
    const commands: Message[] = forms.map((command, index) => ({
      ...toolMessage(`c${index}`, timestamp),
      workTurn,
      seq: index + 1,
      tool: { tool: 'shell', title: command, input: JSON.stringify({ command }), output: null },
    }))
    const posts: Message[] = texts.map((text, index) => ({
      ...message(text, 'assistant', timestamp),
      progressNote: true,
      serverTurnId: workTurn.id,
      seq: index + 2,
    }))
    const items = build([message('q', 'user', startedAt), ...commands, ...posts])
    expect(works(items)[0]?.progressNotes?.map((note) => note.text)).toEqual(texts)
  })

  it('keeps a live note visible until the matching step arrives', () => {
    const startedAt = at(15, 10, 0)
    const timestamp = startedAt + 1000
    const note: Message = {
      ...message('live progress', 'assistant', timestamp),
      progressNote: true,
      serverTurnId: 'live',
      seq: 3,
    }
    const entries = [message('question', 'user', startedAt), note]
    const live = run('live', startedAt)
    const waiting = build(entries, null, { runs: [live] })
    expect(waiting.map(describeItem)).toContain('bubble live progress')

    const progressStep: RunStep = {
      ...step('progress-command'),
      tool: 'shell',
      input: JSON.stringify({ command: 'maru send --progress "live progress"' }),
      startedAt: timestamp,
      seq: 2,
    }
    const complete = build(entries, null, { runs: [{ ...live, steps: [progressStep] }] })
    expect(complete.map(describeItem)).toEqual(['stamp Today 10:00 AM', 'bubble question', 'work'])
    expect(works(complete)[0]).toMatchObject({
      state: 'running',
      steps: [],
      progressNotes: [{ id: note.id, text: note.text, at: timestamp, seq: 3 }],
    })
  })

  it('inserts no synthetic opening note before the first tool step', () => {
    const startedAt = at(15, 10, 0)
    const question = message('question', 'user', startedAt)
    const shell = { ...step('command'), tool: 'shell', seq: 3, startedAt: startedAt + 2000 }
    const active = run('active-turn', startedAt, { statusLine: true, steps: [shell] })
    const withoutReport = build([question], null, { runs: [active] })
    expect(works(withoutReport)[0]?.progressNotes).toBeUndefined()
    expect(works(withoutReport)[0]?.steps.map((step) => step.tool)).toEqual(['shell'])

    const report = {
      ...message('I will check the file.', 'assistant', startedAt + 1000),
      seq: 2,
      progressNote: true as const,
      serverTurnId: active.runId,
    }
    const withReport = build([question, report], null, { runs: [active] })
    expect(works(withReport)[0]?.progressNotes).toBeUndefined()
    expect(withReport.map(describeItem)).toContain('bubble I will check the file.')

    const plain = build([question], null, { runs: [{ ...active, steps: [] }] })
    expect(works(plain)[0]?.progressNotes).toBeUndefined()
  })

  it('keeps tool narration in one trace during the reply and when history is reloaded', () => {
    const startedAt = at(15, 10, 0)
    const first = message('question', 'user', startedAt)
    const narration = {
      id: 'narration-tool-1',
      text: 'I will look up the answer.',
      at: startedAt + 1000,
      seq: 2,
    }
    const tool = {
      ...step('tool-1'),
      seq: narration.seq,
      startedAt: narration.at,
      narration: narration.text,
    }
    const live = run('live', startedAt, { steps: [tool] })
    const draft = { ...live, draft: 'Here is the answer.' }

    expect(works(build([first], null, { runs: [live] }))[0]?.progressNotes).toEqual([narration])
    const streaming = build([first], null, { runs: [draft], draft })
    expect(works(streaming)[0]).toMatchObject({ replyStarted: true, progressNotes: [narration] })
    expect(streaming.at(-1)?.kind).toBe('streaming-run')

    const endedAt = startedAt + 5000
    const workTurn = { id: live.runId, state: 'done' as const, startedAt, endedAt }
    const row = toolMessage(tool.id, tool.startedAt)
    if (!row.tool) throw new Error('missing tool fixture')
    const saved = build([
      first,
      { ...row, workTurn, seq: tool.seq, tool: { ...row.tool, narration: tool.narration } },
      { ...message('answer', 'assistant', endedAt), workTurn, serverTurnId: live.runId },
    ])
    expect(works(saved)[0]).toMatchObject({ state: 'done', progressNotes: [narration] })
    expect(saved.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble question',
      'work',
      'bubble answer',
    ])
  })

  it('keeps a running turn below messages sent while it runs', () => {
    const items = build(
      [
        message('u1', 'user', at(15, 9, 0)),
        message('u2', 'user', at(15, 9, 1)),
        message('u3', 'user', at(15, 9, 2)),
      ],
      null,
      { runs: [run('run-1', at(15, 9, 0, 1), { steps: [step('s1')] })] },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'bubble u2',
      'bubble u3',
      'work',
    ])
  })

  it('finishes work segments that a later segment followed', () => {
    const runs = [
      run('turn-1', at(15, 10, 0, 1), { steps: [{ ...step('s1'), status: 'done' }] }),
      run('turn-2', at(15, 10, 0, 3), { steps: [{ ...step('s2'), status: 'done' }] }),
      run('turn-3', at(15, 10, 0, 7), { steps: [{ ...step('s3'), status: 'done' }] }),
    ]
    const entries = [
      message('u1', 'user', at(15, 10, 0, 0)),
      message('a1', 'assistant', at(15, 10, 0, 2)),
      message('a2', 'assistant', at(15, 10, 0, 4)),
      message('a3', 'assistant', at(15, 10, 0, 6)),
    ]
    const segments = works(build(entries, null, { runs }))
    expect(segments.map((work) => work.state)).toEqual(['done', 'done', 'running'])
    expect(segments.map((work) => workLabel(work, at(15, 10, 0, 10)))).toEqual([
      'Worked for 2s',
      'Worked for 4s',
      'Working for 3s',
    ])
  })

  it('finishes a running work segment that a later user row followed', () => {
    const workTurn = {
      id: 'old',
      state: 'running',
      startedAt: at(15, 10, 0, 1),
      endedAt: null,
    } as const
    const items = build([
      message('u1', 'user', at(15, 10, 0, 0)),
      { ...toolMessage('t1', at(15, 10, 0, 2)), workTurn },
      message('u2', 'user', at(15, 10, 0, 3)),
    ])
    expect(works(items).map((work) => work.state)).toEqual(['done'])
  })

  it('finishes a running work segment that a later assistant answer followed', () => {
    const workTurn = {
      id: 'old',
      state: 'running',
      startedAt: at(15, 10, 0, 1),
      endedAt: null,
    } as const
    const items = build([
      message('u1', 'user', at(15, 10, 0, 0)),
      { ...toolMessage('t1', at(15, 10, 0, 2)), workTurn },
      message('a1', 'assistant', at(15, 10, 0, 3)),
    ])
    expect(works(items).map((work) => work.state)).toEqual(['done'])
  })

  it('keeps a running work segment that only a progress note follows', () => {
    const workTurn = {
      id: 'live',
      state: 'running',
      startedAt: at(15, 10, 0, 1),
      endedAt: null,
    } as const
    const items = build([
      message('u1', 'user', at(15, 10, 0, 0)),
      { ...toolMessage('t1', at(15, 10, 0, 2)), workTurn },
      {
        ...message('p1', 'assistant', at(15, 10, 0, 3)),
        progressNote: true as const,
        serverTurnId: 'live',
      },
    ])
    expect(works(items).map((work) => work.state)).toEqual(['running'])
  })

  it('places a finished run in front of the reply it ended with', () => {
    const items = build(
      [message('u1', 'user', at(15, 9, 0)), message('a1', 'assistant', at(15, 9, 0, 30))],
      null,
      {
        runs: [
          run('run-1', at(15, 9, 0, 1), {
            state: 'done',
            endedAt: at(15, 9, 0, 29),
            steps: [step('s1')],
          }),
        ],
      },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'work',
      'bubble a1',
    ])
  })

  it('drops a finished run that has no reply or work details', () => {
    const items = build([message('u1', 'user', at(15, 9, 0))], null, {
      runs: [run('run-1', at(15, 9, 0, 1), { state: 'done', endedAt: at(15, 9, 0, 30) })],
    })
    expect(items.map(describeItem)).toEqual(['stamp Today 9:00 AM', 'bubble u1'])
  })

  it('retains the time for a text-only reply, including after reloading the history', () => {
    const startedAt = at(15, 9, 0, 1)
    const endedAt = at(15, 9, 0, 30)
    const turn = run('run-1', startedAt, { state: 'done', endedAt })
    const prompts = [
      message('u1', 'user', at(15, 9, 0)),
      message('queued', 'user', at(15, 9, 0, 15)),
    ]
    const reply = { ...message('a1', 'assistant', endedAt), serverTurnId: turn.runId }
    const saved = [
      ...prompts,
      {
        ...reply,
        workTurn: { id: turn.runId, state: 'done' as const, startedAt, endedAt },
      },
    ]
    const work = { state: 'done', startedAt, endedAt, steps: [], subagents: [] }
    for (const items of [
      build([...prompts, reply], null, { runs: [turn] }),
      build(saved),
      build(saved, null, { runs: [turn] }),
    ]) {
      expect(items.map(describeItem)).toEqual([
        'stamp Today 9:00 AM',
        'bubble u1',
        'bubble queued',
        'work',
        'bubble a1',
      ])
      expect(works(items)).toEqual([work])
    }
  })

  it('gives the wake-up run after a subagent finishes its own work item', () => {
    const spawn = 'Sub-agent Price check A'
    const items = build(
      [
        message('u1', 'user', at(15, 9, 0)),
        message('a1', 'assistant', at(15, 9, 0, 3)),
        toolMessage('spawn-1', at(15, 9, 0, 3), spawn),
        message('a2', 'assistant', at(15, 9, 0, 5)),
      ],
      null,
      {
        runs: [
          run('run-1', at(15, 9, 0, 1), {
            state: 'done',
            endedAt: at(15, 9, 0, 5),
            steps: [{ ...step('spawn-1', spawn), tool: 'sessions_spawn', status: 'done' }],
          }),
          run('wake', at(15, 9, 2), { steps: [step('read-1')] }),
        ],
        subagents: [
          { ...subagent('agent:chief:subagent:a', at(15, 9, 0, 4)), label: 'Price check A' },
        ],
      },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'bubble a1',
      'work',
      'bubble a2',
      'work',
    ])
    const [spawned, wake] = works(items)
    expect(spawned?.subagents.map((s) => s.label)).toEqual(['Price check A'])
    expect(wake).toMatchObject({ state: 'running', subagents: [] })
    expect(stepIds(wake)).toEqual(['read-1'])
  })

  it('files subagents that share a label under the turn that spawned each of them', () => {
    const spawn = 'Sub-agent pong-check'
    const turn = (n: number, hour: number) => [
      message(`u${n}`, 'user', at(15, hour, 0)),
      toolMessage(`spawn-${n}`, at(15, hour, 0, 2), spawn),
      message(`a${n}`, 'assistant', at(15, hour, 0, 9)),
    ]
    const linked = (key: string, startedAt: number) => ({
      ...subagent(key, startedAt),
      label: 'pong-check',
      state: 'done' as const,
      endedAt: startedAt + 3000,
    })
    const items = build([...turn(1, 9), ...turn(2, 10), ...turn(3, 11)], null, {
      subagents: [
        linked('agent:chief:subagent:1', at(15, 9, 0, 3)),
        linked('agent:chief:subagent:2', at(15, 10, 0, 3)),
        linked('agent:chief:subagent:3', at(15, 11, 0, 3)),
      ],
    })
    expect(works(items).map((work) => work.subagents.map((s) => s.sessionKey))).toEqual([
      ['agent:chief:subagent:1'],
      ['agent:chief:subagent:2'],
      ['agent:chief:subagent:3'],
    ])
  })

  it('files a subagent under the spawn step whose result names its session', () => {
    const spawned = (id: string, key: string): Message => ({
      ...toolMessage(id, at(15, 9, 0, 2), 'Sub-agent pong-check'),
      tool: {
        tool: 'sessions_spawn',
        title: 'Sub-agent pong-check',
        input: null,
        output: `{"childSessionKey":"${key}"}`,
      },
    })
    const items = build(
      [
        message('u1', 'user', at(15, 9, 0)),
        spawned('spawn-1', 'agent:chief:subagent:1'),
        message('a1', 'assistant', at(15, 9, 0, 4)),
        spawned('spawn-2', 'agent:chief:subagent:2'),
        message('a2', 'assistant', at(15, 9, 0, 9)),
      ],
      null,
      {
        subagents: [
          { ...subagent('agent:chief:subagent:2', at(15, 9, 0, 3)), label: 'pong-check' },
          { ...subagent('agent:chief:subagent:1', at(15, 9, 0, 3)), label: 'pong-check' },
        ],
      },
    )
    expect(works(items).map((work) => work.subagents.map((s) => s.sessionKey))).toEqual([
      ['agent:chief:subagent:1'],
      ['agent:chief:subagent:2'],
    ])
  })

  it('files a subagent without a spawn step under earlier work in its turn, else at the turn end', () => {
    const items = build(
      [
        message('u1', 'user', at(15, 9, 0)),
        toolMessage('t1', at(15, 9, 0, 2)),
        message('a1', 'assistant', at(15, 9, 5)),
        message('u2', 'user', at(15, 10, 0)),
      ],
      null,
      {
        subagents: [
          subagent('later', at(15, 10, 0, 3)),
          { ...subagent('first', at(15, 9, 0, 3)), state: 'done', endedAt: at(15, 9, 3) },
        ],
      },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'work',
      'bubble a1',
      'bubble u2',
      'work',
    ])
    expect(works(items).map((work) => work.subagents.map((s) => s.sessionKey))).toEqual([
      ['first'],
      ['later'],
    ])
    expect(works(items).map((work) => work.state)).toEqual(['done', 'running'])
  })

  it('puts the NEW divider above the work item when a tool message is the first unread', () => {
    const items = build(
      [
        message('u1', 'user', at(15, 10, 0)),
        toolMessage('t1', at(15, 10, 1)),
        message('a1', 'assistant', at(15, 10, 2)),
      ],
      't1',
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'new-divider',
      'work',
      'bubble a1',
    ])
  })
})

describe('silent internal and user turns', () => {
  it('folds empty Worked for into the system event when an internal wake ends silently', () => {
    const wake: Message = {
      ...message('exec-u', 'user', at(15, 10, 0)),
      text: 'An async command you ran earlier has completed. The result is shown above.',
      provenance: { kind: 'internal_system', sourceTool: 'exec' },
    }
    const silent: Message = {
      ...message('a-silent', 'assistant', at(15, 10, 0, 19)),
      text: 'NO_REPLY',
    }
    const items = build([wake, toolMessage('t1', at(15, 10, 0, 5)), silent])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'system-event Background task finished · handled silently',
    ])
    expect(items.some((item) => item.kind === 'work')).toBe(false)
    const event = items.find((item) => item.kind === 'system-event')
    expect(event?.kind === 'system-event' && event.handledSilently).toBe(true)
    expect(event?.kind === 'system-event' && event.work?.steps.map((s) => s.id)).toEqual(['t1'])
  })

  it('keeps Worked for under a message-tool style visible reply after an internal wake', () => {
    const wake: Message = {
      ...message('exec-u', 'user', at(15, 10, 0)),
      text: 'Done.',
      provenance: { kind: 'internal_system', sourceTool: 'exec' },
      display: false,
    }
    const reply = message('a1', 'assistant', at(15, 10, 0, 12))
    const items = build([wake, toolMessage('t1', at(15, 10, 0, 4)), reply])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'system-event Background task finished',
      'work',
      'bubble a1',
    ])
  })

  it.each(['NO_REPLY', ''])('shows No reply when a user-started turn ends only with %j', (body) => {
    const silent: Message = {
      ...message('a-silent', 'assistant', at(15, 10, 0, 8)),
      text: body,
    }
    const items = build([
      message('u1', 'user', at(15, 10, 0)),
      toolMessage('t1', at(15, 10, 0, 3)),
      silent,
    ])
    expect(items.map(describeItem)).toEqual([
      'stamp Today 10:00 AM',
      'bubble u1',
      'work',
      'no-reply',
    ])
  })
})

describe('firstUnreadId', () => {
  const messages = [
    message('u1', 'user', 100),
    message('a1', 'assistant', 200),
    message('u2', 'user', 300),
    message('a2', 'assistant', 400),
    message('a3', 'assistant', 500),
  ]

  it('marks the first reply newer than the last read time', () => {
    expect(firstUnreadId(messages, 250)).toBe('a2')
    expect(firstUnreadId(messages, 150)).toBe('a1')
  })

  it('falls back to the reply block after the last user message', () => {
    expect(firstUnreadId(messages, null)).toBe('a2')
    expect(firstUnreadId(messages.slice(0, 3), null)).toBeNull()
  })

  it('shows no divider when everything is new', () => {
    expect(firstUnreadId(messages.slice(1, 2), null)).toBeNull()
  })
})

describe('imported older chats', () => {
  it('lays out older imported rows in time order above today with only day stamps between them', () => {
    const items = build([
      message('old-q', 'user', at(12, 9, 0)),
      message('old-a', 'assistant', at(12, 9, 1)),
      message('yesterday-q', 'user', at(14, 18, 0)),
      message('today-q', 'user', at(15, 10, 0)),
      message('today-a', 'assistant', at(15, 10, 1)),
    ])
    expect(items.map((item) => item.kind)).toEqual([
      'day-stamp',
      'bubble',
      'bubble',
      'day-stamp',
      'bubble',
      'day-stamp',
      'bubble',
      'bubble',
    ])
    expect(items.flatMap((item) => (item.kind === 'bubble' ? [item.message.id] : []))).toEqual([
      'old-q',
      'old-a',
      'yesterday-q',
      'today-q',
      'today-a',
    ])
  })
})

describe('failed turns', () => {
  const kinds = (items: TimelineItem[]) =>
    items.filter((item) => item.kind !== 'day-stamp').map((item) => item.kind)

  it('shows a failed run with no steps as an error row with Retry instead of silence', () => {
    const items = build([message('q', 'user', at(15, 9, 0))], null, {
      runs: [
        run('r1', at(15, 9, 0, 1), {
          state: 'error',
          endedAt: at(15, 9, 0, 9),
          error: 'connection reset by peer',
          failedModel: 'anthropic/claude-test',
        }),
      ],
    })
    expect(kinds(items)).toEqual(['bubble', 'run-error'])
    expect(items.at(-1)).toEqual({
      kind: 'run-error',
      key: 'run-error-r1',
      at: at(15, 9, 0, 9),
      failure: { error: 'connection reset by peer', model: 'anthropic/claude-test' },
      retry: true,
    })
  })

  it('shows a saved failed entry once, even when the live run also failed', () => {
    const failed: Message = {
      ...message('a', 'assistant', at(15, 9, 0, 9)),
      text: '',
      error: true,
      failure: { error: 'Overloaded', model: 'anthropic/claude-test' },
    }
    const items = build([message('q', 'user', at(15, 9, 0)), failed], null, {
      runs: [
        run('r1', at(15, 9, 0, 1), {
          state: 'error',
          endedAt: at(15, 9, 0, 9),
          error: 'Overloaded',
        }),
      ],
    })
    expect(kinds(items)).toEqual(['bubble', 'run-error'])
    expect(items.at(-1)).toMatchObject({ key: 'run-error-a', retry: true })
  })

  it('offers Retry only on the newest turn', () => {
    const failed: Message = {
      ...message('a', 'assistant', at(15, 9, 0, 9)),
      text: '',
      error: true,
      failure: { error: 'Overloaded', model: null },
    }
    const items = build([
      message('q1', 'user', at(15, 9, 0)),
      failed,
      message('q2', 'user', at(15, 9, 5)),
      { ...message('reply', 'assistant', at(15, 9, 5, 5)), text: 'Done' },
    ])
    expect(kinds(items)).toEqual(['bubble', 'run-error', 'bubble', 'bubble'])
    expect(items.find((item) => item.kind === 'run-error')).toMatchObject({ retry: false })
  })
})

describe('Classify Server routine cards in the timeline', () => {
  it('turns a card row into a routine card with its steps after the NEW divider', () => {
    const card: Message = {
      ...message('card-1', 'assistant', at(15, 8, 16)),
      text: 'Two meetings today.',
      card: { routine: 'brief', name: 'Morning brief', error: false, steps: [step('s1')] },
    }
    const items = buildTimeline({
      entries: [
        message('u1', 'user', at(15, 8, 0)),
        message('a1', 'assistant', at(15, 8, 1)),
        card,
      ].map((entry) => ({ message: entry, delivery: { state: 'delivered' as const } })),
      firstUnreadId: 'card-1',
      runs: [],
      draft: null,
      subagents: [],
      now,
    })
    const kinds = items.filter((item) => item.kind !== 'day-stamp').map((item) => item.kind)
    expect(kinds).toEqual(['bubble', 'bubble', 'new-divider', 'briefing-card'])
    const shown = items.find((item) => item.kind === 'briefing-card')
    expect(shown).toMatchObject({
      key: 'card-1',
      run: { id: 'card-1', routineName: 'Morning brief', error: false, steps: [step('s1')] },
    })
  })
})

describe('stopped work timing in the timeline', () => {
  it('keeps successive stops under their own prompts even within clock skew', () => {
    const start = at(15, 9, 0)
    const prompts = ['one', 'two'].map((serverTurnId, index) => ({
      ...message(serverTurnId, 'user', start + index * 500),
      serverTurnId,
    }))
    const runs = prompts.map(({ timestamp, serverTurnId }) =>
      run(serverTurnId, timestamp, {
        state: 'aborted',
        endedAt: timestamp + 250,
        stoppedWhileRunning: true,
      }),
    )
    expect(build(prompts, null, { runs }).map((item) => item.kind)).toEqual([
      'day-stamp',
      'bubble',
      'work',
      'bubble',
      'work',
    ])
  })

  it('keeps one elapsed line above a stopped partial reply in live and loaded history', () => {
    const startedAt = at(15, 9, 0, 1)
    const endedAt = at(15, 9, 0, 30)
    const turn = run('run-1', startedAt, { state: 'aborted', endedAt })
    const opener = message('u1', 'user', at(15, 9, 0))
    const next = message('u2', 'user', at(15, 9, 0, 31))
    const stopped = {
      ...message('stop', 'system', endedAt),
      text: 'Stopped.',
      display: false,
      serverTurnId: turn.runId,
    }
    const reply = { ...message('a1', 'assistant', endedAt), serverTurnId: turn.runId }
    const saved = {
      ...reply,
      workTurn: { id: turn.runId, state: 'aborted' as const, startedAt, endedAt },
    }
    const work = { state: 'aborted', startedAt, endedAt, steps: [], subagents: [] }
    for (const items of [
      build([opener, reply, stopped, next], null, { runs: [turn] }),
      build([opener, saved, stopped, next]),
      build([opener, saved, stopped, next], null, { runs: [turn] }),
    ]) {
      expect(items.map(describeItem)).toEqual([
        'stamp Today 9:00 AM',
        'bubble u1',
        'work',
        'bubble a1',
        'bubble u2',
      ])
      expect(works(items)).toEqual([work])
    }
  })

  it('times a running stop and omits a cancelled queued turn with no work', () => {
    const startedAt = at(15, 9, 0, 1)
    const endedAt = at(15, 9, 0, 30)
    const active = run('active', startedAt, {
      state: 'aborted',
      endedAt,
      stoppedWhileRunning: true,
    })
    const queued = run('queued', at(15, 9, 0, 5), { state: 'aborted', endedAt })
    const stopped = (serverTurnId: string): Message => ({
      ...message(`stop-${serverTurnId}`, 'system', endedAt),
      text: 'Stopped.',
      display: false,
      serverTurnId,
    })
    const items = build(
      [
        { ...message('u1', 'user', at(15, 9, 0)), text: 'Stopped.' },
        message('u2', 'user', at(15, 9, 0, 5)),
        stopped(queued.runId),
        stopped(active.runId),
        message('u3', 'user', at(15, 9, 0, 31)),
      ],
      null,
      { runs: [active, queued] },
    )
    expect(items.map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'bubble u2',
      'work',
      'bubble u3',
    ])
    expect(works(items)).toEqual([
      { state: 'aborted', startedAt, endedAt, steps: [], subagents: [] },
    ])
  })
})

describe('team seat cards', () => {
  it('draws a member ask card and key card from its seat as cards, not bubbles', () => {
    const post = message('post', 'user', at(15, 9, 0))
    const ask: Message = {
      ...message('ask', 'assistant', at(15, 9, 1)),
      text: 'Which PR first?',
      choice: {
        question: 'Which PR first?',
        options: [
          { key: 'A', label: '#412' },
          { key: 'B', label: '#415' },
        ],
        answer: null,
      },
    }
    const key: Message = {
      ...message('key', 'assistant', at(15, 9, 2)),
      text: 'Paste the key',
      secret: {
        label: 'Key',
        reason: 'Paste the key',
        target: 'env:KEY',
        expiresAt: at(15, 10, 0),
        outcome: null,
      },
    }
    const items = buildTimeline({
      entries: [
        { message: post, delivery: { state: 'delivered' }, source: 'group', speakerAgentId: null },
        {
          message: ask,
          delivery: { state: 'delivered' },
          source: 'direct',
          speakerAgentId: 'ada',
          sessionKey: 'agent:ada:seat-desk',
        },
        {
          message: key,
          delivery: { state: 'delivered' },
          source: 'direct',
          speakerAgentId: 'ada',
          sessionKey: 'agent:ada:seat-desk',
        },
      ],
      firstUnreadId: null,
      runs: [],
      draft: null,
      subagents: [],
      now,
      group: { coordinatorId: 'chief' },
    })
    expect(items.map((item) => item.kind)).toEqual([
      'day-stamp',
      'bubble',
      'choice-card',
      'secret-card',
    ])
    expect(items.some((item) => item.kind === 'choice-card')).toBe(true)
  })

  it('draws a member seat draft and the coordinator team draft as draft cards', () => {
    const draft: NonNullable<Message['draft']> = {
      approval: 'seat-draft',
      state: 'pending',
      address: 'mail/work',
      tool: 'send_message',
      review: null,
      expiresAt: at(15, 10, 0),
      preview: {
        form: 'mapped',
        to: 'staff@example.com',
        subject: 'Release status',
        body: 'The launch page builds.',
        attachments: [],
      },
    }
    const post = message('post', 'user', at(15, 9, 0))
    const seatDraft: Message = {
      ...message('draft:seat', 'system', at(15, 9, 1)),
      text: '',
      draft,
    }
    const coordinatorDraft: Message = {
      ...message('draft:team', 'system', at(15, 9, 2)),
      text: '',
      draft: { ...draft, approval: 'team-draft' },
    }
    const items = buildTimeline({
      entries: [
        { message: post, delivery: { state: 'delivered' }, source: 'group', speakerAgentId: null },
        {
          message: seatDraft,
          delivery: { state: 'delivered' },
          source: 'direct',
          speakerAgentId: 'ada',
          sessionKey: 'agent:ada:seat-desk',
        },
        {
          message: coordinatorDraft,
          delivery: { state: 'delivered' },
          source: 'group',
          speakerAgentId: 'chief',
        },
      ],
      firstUnreadId: null,
      runs: [],
      draft: null,
      subagents: [],
      now,
      group: { coordinatorId: 'chief' },
    })
    expect(items.map((item) => item.kind)).toEqual([
      'day-stamp',
      'bubble',
      'draft-card',
      'draft-card',
    ])
    expect(items.flatMap((item) => (item.kind === 'draft-card' ? [item.message.id] : []))).toEqual([
      'draft:seat',
      'draft:team',
    ])
  })

  describe('speaker runs in a team chat', () => {
    const post = (id: string, speaker: string | null, timestamp: number, senderName?: string) => ({
      message: {
        ...message(id, speaker ? 'assistant' : 'user', timestamp),
        ...(senderName ? { senderName } : {}),
      },
      delivery: { state: 'delivered' } as const,
      source: 'direct' as const,
      speakerAgentId: speaker,
      sessionKey: `agent:${speaker ?? 'owner'}:seat-desk`,
    })
    const continuedIds = (entries: TimelineEntry[]) =>
      buildTimeline({
        entries,
        firstUnreadId: null,
        runs: [],
        draft: null,
        subagents: [],
        now,
        group: { coordinatorId: 'chief' },
      }).flatMap((item) => (item.kind === 'bubble' && item.continued ? [item.message.id] : []))

    it('continues a run of messages from one speaker', () => {
      expect(
        continuedIds([
          post('a1', 'ada', at(15, 9, 0)),
          post('a2', 'ada', at(15, 9, 1)),
          post('a3', 'ada', at(15, 9, 2)),
        ]),
      ).toEqual(['a2', 'a3'])
    })

    it('breaks the run when the speaker changes', () => {
      expect(
        continuedIds([
          post('a1', 'ada', at(15, 9, 0)),
          post('b1', 'bo', at(15, 9, 1)),
          post('a2', 'ada', at(15, 9, 2)),
          post('a3', 'ada', at(15, 9, 3)),
        ]),
      ).toEqual(['a3'])
    })

    it('breaks the run when the sender name changes', () => {
      expect(
        continuedIds([
          post('a1', 'ada', at(15, 9, 0), 'Ada'),
          post('a2', 'ada', at(15, 9, 1), 'Ada Two'),
        ]),
      ).toEqual([])
    })

    it('breaks the run on a user message or system row in between', () => {
      const system = {
        message: message('sys', 'system', at(15, 9, 1)),
        delivery: { state: 'delivered' } as const,
      }
      expect(
        continuedIds([
          post('a1', 'ada', at(15, 9, 0)),
          post('u1', null, at(15, 9, 1)),
          post('a2', 'ada', at(15, 9, 2)),
        ]),
      ).toEqual([])
      expect(
        continuedIds([post('a1', 'ada', at(15, 9, 0)), system, post('a2', 'ada', at(15, 9, 2))]),
      ).toEqual([])
    })

    it('breaks the run after a gap of more than five minutes', () => {
      expect(
        continuedIds([
          post('a1', 'ada', at(15, 9, 0)),
          post('a2', 'ada', at(15, 9, 5)),
          post('a3', 'ada', at(15, 9, 11)),
        ]),
      ).toEqual(['a2'])
    })

    it('leaves earlier bubbles unchanged when a message joins the run', () => {
      const first = [post('a1', 'ada', at(15, 9, 0)), post('a2', 'ada', at(15, 9, 1))]
      expect(continuedIds(first)).toEqual(['a2'])
      expect(continuedIds([...first, post('a3', 'ada', at(15, 9, 2))])).toEqual(['a2', 'a3'])
    })
  })
})

describe('file posts and quiet bot turns', () => {
  const file = (id: string, timestamp: number, name = `${id}.pdf`): Message => ({
    ...message(id, 'assistant', timestamp),
    text: '',
    attachments: [{ name, mimeType: 'application/pdf', size: 1_024 }],
    serverTurnId: 'run-1',
  })

  const quietStep = (id: string, turn: string, startedAt: number, endedAt: number): Message => ({
    ...toolMessage(id, startedAt),
    workTurn: { id: turn, state: 'done', startedAt, endedAt, background: true },
  })

  const continued = (items: TimelineItem[]) =>
    items.flatMap((item) =>
      item.kind === 'bubble' ? [[item.message.id, item.continued === true]] : [],
    )

  it('sits consecutive file-only messages from one bot close together', () => {
    const items = build([
      message('u1', 'user', at(15, 9, 0)),
      file('f1', at(15, 9, 1)),
      file('f2', at(15, 9, 1, 2)),
      file('f3', at(15, 9, 1, 4)),
      message('a1', 'assistant', at(15, 9, 1, 6)),
      file('f4', at(15, 9, 1, 8)),
      file('f5', at(15, 9, 20)),
    ])
    expect(continued(items)).toEqual([
      ['u1', false],
      ['f1', false],
      ['f2', true],
      ['f3', true],
      ['a1', false],
      ['f4', false],
      ['f5', false],
    ])
  })

  it('leaves no trace row for a bot-started turn that ended with no reply or progress note', () => {
    const quiet = [
      quietStep('q1', 'bg-1', at(15, 9, 2), at(15, 9, 2, 8)),
      quietStep('q2', 'bg-2', at(15, 9, 3), at(15, 9, 3, 24)),
      quietStep('q3', 'bg-3', at(15, 9, 4), at(15, 9, 4, 5)),
    ]
    const entries = [message('u1', 'user', at(15, 9, 0)), file('f1', at(15, 9, 1)), ...quiet]
    const runs = quiet.map((row) =>
      run(row.workTurn?.id ?? '', row.timestamp, {
        state: 'done',
        endedAt: row.workTurn?.endedAt ?? null,
        background: true,
        steps: [{ ...step(row.id), status: 'done' }],
      }),
    )
    for (const items of [build(entries), build(entries, null, { runs })]) {
      expect(items.map(describeItem)).toEqual(['stamp Today 9:00 AM', 'bubble u1', 'bubble f1'])
    }
  })

  it('keeps the trace of a bot-started turn that left a reply or a progress note', () => {
    const answered = [
      message('u1', 'user', at(15, 9, 0)),
      quietStep('q1', 'bg-1', at(15, 9, 2), at(15, 9, 2, 8)),
      { ...message('a1', 'assistant', at(15, 9, 2, 8)), serverTurnId: 'bg-1' },
    ]
    expect(build(answered).map(describeItem)).toEqual([
      'stamp Today 9:00 AM',
      'bubble u1',
      'work',
      'bubble a1',
    ])
    const reported = [
      message('u1', 'user', at(15, 9, 0)),
      quietStep('q1', 'bg-1', at(15, 9, 2), at(15, 9, 2, 8)),
      {
        ...message('p1', 'assistant', at(15, 9, 2, 8)),
        progressNote: true as const,
        serverTurnId: 'bg-1',
      },
    ]
    expect(build(reported).map(describeItem)).toContain('work')
  })

  it('keeps a private check-in out of the timeline live and after reload', () => {
    const start = at(15, 9, 7)
    const check = run('check', start, { state: 'done', endedAt: start + 3000, background: true })
    const previous = [message('u', 'user', start - 5000), message('a', 'assistant', start - 4000)]
    expect(build(previous, null, { runs: [check] }).map(describeItem)).toEqual(
      build(previous).map(describeItem),
    )
  })

  it('leaves no row for Worker-end turns whose only step is the stopped quiet send call', () => {
    const quietSend = (id: string, turn: string, startedAt: number, endedAt: number): Message => ({
      ...message(id, 'tool', endedAt - 150),
      text: 'Stopped.',
      error: true,
      tool: {
        tool: 'shell',
        title: 'Stopped.',
        input: '{"command":"maru send --quiet"}',
        output: 'Stopped.',
        status: 'error',
      },
      workTurn: { id: turn, state: 'done', startedAt, endedAt, background: true },
    })
    const quiet = [0, 1, 2, 3, 4].map((n) =>
      quietSend(`q${n}`, `worker-${n}`, at(15, 9, 7, 46 + n * 4), at(15, 9, 7, 49 + n * 4)),
    )
    const entries = [
      message('u1', 'user', at(15, 9, 3)),
      { ...message('a1', 'assistant', at(15, 9, 7, 45)), serverTurnId: 'turn-u1' },
      ...quiet,
      message('u2', 'user', at(15, 9, 8, 7)),
    ]
    const runs = quiet.map((row) => {
      const turn = row.workTurn
      return run(turn?.id ?? '', turn?.startedAt ?? 0, {
        state: 'done',
        endedAt: turn?.endedAt ?? null,
        background: true,
        statusLine: true,
        steps: [
          {
            id: row.id,
            seq: 772,
            tool: 'shell',
            title: 'Stopped.',
            status: 'error',
            startedAt: row.timestamp,
            endedAt: row.timestamp,
            input: '{"command":"maru send --quiet"}',
            output: 'Stopped.',
          },
        ],
      })
    })
    for (const items of [build(entries, null, { runs }), build(entries)]) {
      expect(items.map(describeItem)).toEqual([
        'stamp Today 9:03 AM',
        'bubble u1',
        'bubble a1',
        'bubble u2',
      ])
    }
  })

  it('shows the final reply of a person-started turn after a progress note and a file post', () => {
    const replyText = 'Made the worksheet.\nIt has 12 questions on 3 pages.'
    const asked = message('u1', 'user', at(15, 9, 0))
    const note = {
      ...message('p1', 'assistant', at(15, 9, 0, 10)),
      progressNote: true as const,
      serverTurnId: 'run-1',
    }
    const posted = file('f1', at(15, 9, 0, 20))
    const reply = {
      ...message('a1', 'assistant', at(15, 9, 0, 30)),
      text: replyText,
      serverTurnId: 'run-1',
    }
    const writing = run('run-1', at(15, 9, 0), { draft: replyText })
    const ended = { ...writing, state: 'done' as const, endedAt: at(15, 9, 0, 31) }
    const replyItems = (items: TimelineItem[]) =>
      items.filter(
        (item) =>
          (item.kind === 'bubble' && item.message.text === replyText) ||
          (item.kind === 'streaming-run' && item.run.draft === replyText),
      )

    const streaming = build([asked, note, posted], null, { runs: [writing], draft: writing })
    expect(streaming.at(-1)?.kind).toBe('streaming-run')
    expect(replyItems(streaming)).toHaveLength(1)
    expect(streaming.map(describeItem)).not.toContain('no-reply')

    for (const items of [
      build([asked, note, posted, reply], null, { runs: [ended] }),
      build([asked, note, posted, reply]),
    ]) {
      const shown = items.map(describeItem)
      expect(shown.filter((item) => item.startsWith('bubble'))).toEqual([
        'bubble u1',
        'bubble p1',
        'bubble f1',
        'bubble a1',
      ])
      expect(shown).not.toContain('no-reply')
      expect(shown.at(-1)).toBe('bubble a1')
      expect(replyItems(items)).toEqual([expect.objectContaining({ kind: 'bubble', key: 'a1' })])
    }
  })
})

describe('automatic routing rule rows', () => {
  const routingRow = (id: string, op: 'learn' | 'add', timestamp: number): Message => ({
    ...message(id, 'system', timestamp),
    text: `${id} row`,
    teamRouting: {
      team: 'team-1',
      op,
      before: [],
      after: [],
      undone: false,
    },
  })

  it('hides a learned row in direct and team threads while keeping a manual row', () => {
    const messages = [
      message('u1', 'user', at(15, 10, 0)),
      routingRow('learned', 'learn', at(15, 10, 1)),
      routingRow('added', 'add', at(15, 10, 2)),
      message('a1', 'assistant', at(15, 10, 3)),
    ]
    for (const items of [
      build(messages),
      build(messages, null, { group: { coordinatorId: 'chief' } }),
    ]) {
      const shown = items.map(describeItem)
      expect(shown).toContain('system-line added')
      expect(shown).not.toContain('system-line learned')
    }
  })
})

describe('1:1 chat visibility', () => {
  const provenance = {
    kind: 'inter_session',
    sourceTool: 'bot.message',
    sourceSessionKey: 'agent:research:main',
  }

  it('keeps person turns and cards while hiding background bot-to-bot turns and bot messages', () => {
    const bgAt = at(15, 9, 1)
    const bgEnd = at(15, 9, 3)
    const personAt = at(15, 9, 0)
    const backgroundRun = run('bg', bgAt, {
      state: 'running',
      background: true,
      draft: 'hidden draft',
      progress: 'hidden progress',
    })
    const background = {
      ...run('bg', bgAt, {
        state: 'done',
        endedAt: bgEnd,
        background: true,
        steps: [step('bg-tool')],
      }),
    }
    const messages: Message[] = [
      message('u1', 'user', personAt),
      toolMessage('t1', at(15, 9, 0, 30)),
      message('a1', 'assistant', at(15, 9, 0, 45)),
      {
        ...toolMessage('bg-tool', bgAt),
        workTurn: { id: 'bg', state: 'done', startedAt: bgAt, endedAt: bgEnd, background: true },
      },
      {
        ...message('bg-note', 'assistant', at(15, 9, 2)),
        progressNote: true,
        serverTurnId: 'bg',
      },
      { ...message('bg-answer', 'assistant', bgEnd), serverTurnId: 'bg' },
      {
        ...message('bg-choice', 'assistant', at(15, 9, 3, 10)),
        serverTurnId: 'bg',
        choice: {
          question: 'Which?',
          options: [
            { key: 'A', label: 'One' },
            { key: 'B', label: 'Two' },
          ],
          answer: null,
        },
      },
      { ...message('bot-msg', 'user', at(15, 9, 4)), text: 'Can you check?', provenance },
      { ...message('group-msg', 'user', at(15, 9, 5)), text: 'Team said hi', fromGroup: 'desk' },
      {
        ...message('routine', 'system', at(15, 9, 6)),
        routineQuiet: { routine: 'brief', name: 'Morning' },
      },
      {
        ...message('fail', 'assistant', at(15, 9, 7)),
        text: '',
        failure: { error: 'Boom', model: null },
      },
    ]
    const items = build(messages, null, {
      direct: true,
      runs: [background],
      draft: backgroundRun,
    })
    expect(items.some((item) => item.kind === 'bubble' && item.message.id === 'u1')).toBe(true)
    expect(items.some((item) => item.kind === 'bubble' && item.message.id === 'a1')).toBe(true)
    expect(
      items.some(
        (item) =>
          item.kind === 'bubble' &&
          ['bg-note', 'bg-answer', 'bot-msg', 'group-msg'].includes(item.message.id),
      ),
    ).toBe(false)
    expect(
      items.some((item) => item.kind === 'system-event' && item.message.id === 'bot-msg'),
    ).toBe(false)
    expect(
      items.some((item) => item.kind === 'system-event' && item.message.id === 'group-msg'),
    ).toBe(false)
    expect(
      items.some((item) => item.kind === 'choice-card' && item.message.id === 'bg-choice'),
    ).toBe(true)
    expect(items.some((item) => item.kind === 'routine-quiet' && item.key === 'routine')).toBe(true)
    expect(items.some((item) => item.kind === 'run-error')).toBe(true)
    expect(items.some((item) => item.kind === 'streaming-run')).toBe(false)
    const steps = works(items).flatMap((work) => work.steps.map((candidate) => candidate.id))
    expect(steps).toContain('t1')
    expect(steps).not.toContain('bg-tool')
  })

  it('keeps a forUser handoff carrying from and to while hiding bot-to-bot from and to rows', () => {
    const handoff: Message = {
      ...message('for-user', 'user', at(15, 9, 10)),
      text: 'For the user\nCheck the dock.',
      forUser: true,
      handoffInbound: true,
      from: 'lead',
      to: 'writing',
      createdAt: '2026-11-15T09:10:00.000Z',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:lead:main',
      },
    }
    const botToBot: Message = {
      ...message('bot-to-bot', 'user', at(15, 9, 11)),
      text: 'Check the dock.',
      from: 'lead',
      to: 'writing',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:lead:main',
      },
    }
    const items = build([handoff, botToBot], null, { direct: true })
    expect(
      items.some((item) => item.kind === 'system-event' && item.message.id === 'for-user'),
    ).toBe(true)
    expect(
      items.some((item) => item.kind === 'system-event' && item.message.id === 'bot-to-bot'),
    ).toBe(false)
  })

  it('leaves team bot messages visible', () => {
    const withSource: Message = {
      ...message('team-bot', 'user', at(15, 9, 20)),
      text: 'Check the deploy.',
      senderName: 'Research',
      provenance,
    }
    const withoutSource: Message = {
      ...message('team-bot-2', 'user', at(15, 9, 21)),
      text: 'Deploy is green.',
      senderName: 'Scout',
      provenance: { kind: 'inter_session', sourceTool: 'bot.message' },
    }
    const items = buildTimeline({
      entries: [withSource, withoutSource].map((entry) => ({
        message: entry,
        delivery: { state: 'delivered' as const },
        source: 'group' as const,
        speakerAgentId: null,
        sessionKey: 'agent:chief:group-desk',
      })),
      firstUnreadId: null,
      runs: [],
      draft: null,
      subagents: [],
      now,
      group: { coordinatorId: 'chief' },
    })
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: 'bubble',
        message: expect.objectContaining({ id: 'team-bot', text: 'Check the deploy.' }),
        speakerAgentId: 'research',
      }),
    )
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: 'system-event',
        message: expect.objectContaining({ id: 'team-bot-2' }),
        event: expect.objectContaining({
          label: 'Message from Scout',
          rawText: 'Deploy is green.',
        }),
        teamBotMessage: true,
      }),
    )
  })
})

describe('voice call recap messages', () => {
  it('keeps a recap message in direct chat and renders it as a recap card', () => {
    const recap: Message = {
      ...message('recap', 'assistant', at(15, 17, 58)),
      text: '',
      voiceCall: {
        callId: 'call-1',
        durationMs: 18_000,
        transcript: [{ role: 'user', text: 'What is on my calendar today?' }],
      },
    }
    const items = build([message('u1', 'user', at(15, 17, 40)), recap], null, { direct: true })
    expect(items).toContainEqual(
      expect.objectContaining({ kind: 'voice-call-recap', message: recap }),
    )
  })

  it('keeps a recap message in a team thread and renders it as a recap card', () => {
    const recap: Message = {
      ...message('team-recap', 'assistant', at(15, 17, 58)),
      text: '',
      voiceCall: {
        callId: 'call-team-1',
        startedAt: Date.parse('2027-01-02T09:00:00.000Z'),
        endedAt: Date.parse('2027-01-02T09:00:18.000Z'),
        durationSeconds: 18,
        durationMs: 18_000,
        transcript: [{ role: 'user', text: 'What is on the launch checklist?' }],
      },
    }
    const items = build([message('u1', 'user', at(15, 17, 40)), recap], null, {
      group: { coordinatorId: 'chief', coordinatorSessionKey: 'agent:chief:group-desk' },
    })
    expect(items).toContainEqual(
      expect.objectContaining({ kind: 'voice-call-recap', message: recap }),
    )
  })
})
