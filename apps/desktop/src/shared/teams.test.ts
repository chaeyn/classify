import { describe, expect, it } from 'vitest'
import type { Message } from './assistant'
import {
  mergeTeamThread,
  namedMembers,
  teamChatKeys,
  teamMemberKeys,
  teamMemberModelKey,
  type ServerTeam,
  parseSaveTeamInput,
  teamSessionKey,
  teamTurnIds,
  withoutTeamTurns,
} from './teams'

const ROSTER = [
  { id: 'lead', name: 'Lead' },
  { id: 'scout', name: 'Scout' },
  { id: 'data', name: 'Data' },
  { id: 'data-bot', name: 'Data Bot' },
]

function row(id: string, role: Message['role'], text: string, at: number): Message {
  return { id, role, text, timestamp: at, attachments: [], error: false, tool: null }
}

describe('namedMembers', () => {
  it('reads @id and @name outside a word, in order', () => {
    expect(namedMembers('@scout and @Lead, look', ROSTER)).toEqual(['scout', 'lead'])
  })

  it('takes the longest name', () => {
    expect(namedMembers('@data bot please', ROSTER)).toEqual(['data-bot'])
  })

  it('reads a leading name only before a comma or colon', () => {
    expect(namedMembers('Scout, check this', ROSTER)).toEqual(['scout'])
    expect(namedMembers('Scout: check this', ROSTER)).toEqual(['scout'])
    expect(namedMembers('Scout checks this', ROSTER)).toEqual([])
  })

  it('names nobody from an email, a quoted line, or an unknown name', () => {
    expect(namedMembers('mail me@scout.example', ROSTER)).toEqual([])
    expect(namedMembers('> @scout said\nthanks', ROSTER)).toEqual([])
    expect(namedMembers('@nobody hi', ROSTER)).toEqual([])
  })
})

describe('mergeTeamThread', () => {
  const team = {
    id: 'desk',
    sessionKey: teamSessionKey('lead', 'desk'),
    coordinatorId: 'lead',
    memberIds: ['lead', 'scout', 'data'],
  }

  it('shows the leader answer and a named member answer from its own main', () => {
    const thread = mergeTeamThread({
      team,
      members: ROSTER,
      teamMessages: [row('t1', 'user', 'Status?', 1000), row('t2', 'assistant', 'All good.', 2000)],
      memberMessages: {
        scout: [
          row('s0', 'user', 'a private question', 500),
          row('s1', 'assistant', 'private answer', 600),
          row('s2', 'user', '@scout find the logs', 3000),
          row('s3', 'assistant', 'Found them.', 4000),
        ],
      },
    })
    expect(
      thread.map((entry) => [entry.message.id, entry.speakerAgentId, entry.sessionKey]),
    ).toEqual([
      ['t1', null, team.sessionKey],
      ['t2', 'lead', team.sessionKey],
      ['s2', null, 'agent:scout:main'],
      ['s3', 'scout', 'agent:scout:main'],
    ])
  })

  it('shows a post that names two members once, with both answers', () => {
    const thread = mergeTeamThread({
      team,
      members: ROSTER,
      teamMessages: [],
      memberMessages: {
        scout: [
          row('s1', 'user', '@scout @data go', 1000),
          row('s2', 'assistant', 'Scout on it.', 2000),
        ],
        data: [
          row('d1', 'user', '@scout @data go', 1001),
          row('d2', 'assistant', 'Data on it.', 3000),
        ],
      },
    })
    expect(thread.map((entry) => [entry.message.id, entry.speakerAgentId, entry.postId])).toEqual([
      ['s1', null, 's1'],
      ['s2', 'scout', 's1'],
      ['d2', 'data', 's1'],
    ])
  })

  it('keeps a plan step reply out of the team thread', () => {
    const tag = { conversation: 'desk', post: 'p1', turn: 'turn-1' }
    const thread = mergeTeamThread({
      team,
      members: ROSTER,
      teamMessages: [row('p1', 'user', 'build it', 1000), row('r1', 'assistant', 'Report', 5000)],
      memberMessages: {
        scout: [
          { ...row('s1', 'user', 'build it', 1001), team: tag },
          { ...row('s2', 'assistant', 'worker result', 2000), team: tag, planStep: 's0' },
          { ...row('s3', 'assistant', 'answer', 3000), team: { ...tag, turn: 'turn-2' } },
        ],
      },
    })
    expect(thread.map((entry) => entry.message.id)).toEqual(['p1', 's3', 'r1'])
  })

  it('hides work and read seat posts so only the answerer speaks in the team', () => {
    const tag = { conversation: 'desk', post: 'p1', turn: 'turn-1' }
    const thread = mergeTeamThread({
      team,
      members: ROSTER,
      teamMessages: [row('p1', 'user', 'build it', 1000)],
      memberMessages: {
        scout: [
          { ...row('s1', 'user', 'build it', 1001), team: tag },
          {
            ...row('s2', 'assistant', 'worker question', 2000),
            team: { ...tag, role: 'work' as const },
          },
          {
            ...row('s3', 'assistant', '[blocker] blocked', 2500),
            team: { ...tag, role: 'read' as const },
          },
        ],
        data: [{ ...row('d1', 'assistant', 'answer from Data', 3000), team: tag }],
      },
    })
    expect(thread.map((entry) => entry.message.id)).toEqual(['p1', 'd1'])
  })

  it('reads tagged member rows by team and keeps old untagged rows by name', () => {
    const tag = (post: string, turn: string, conversation = 'desk') => ({
      conversation,
      post,
      turn,
    })
    const thread = mergeTeamThread({
      team,
      members: ROSTER,
      teamMessages: [row('p1', 'user', 'what now?', 5000)],
      memberMessages: {
        scout: [
          row('s1', 'user', '@scout old question', 1000),
          row('s2', 'assistant', 'Old answer.', 2000),
          { ...row('s3', 'user', 'what now?', 5001), team: tag('p1', 'turn-1') },
          { ...row('s4', 'assistant', 'Next is the review.', 6000), team: tag('p1', 'turn-1') },
          { ...row('s5', 'assistant', 'Another team.', 6500), team: tag('p9', 'turn-9', 'other') },
          row('s6', 'assistant', 'A private follow-up.', 7000),
        ],
      },
    })
    expect(thread.map((entry) => [entry.message.id, entry.speakerAgentId, entry.postId])).toEqual([
      ['s1', null, 's1'],
      ['s2', 'scout', 's1'],
      ['p1', null, undefined],
      ['s4', 'scout', 'p1'],
    ])
  })

  it('shows an outside bot answer relayed into a seat once, attributed to that bot and the post', () => {
    const tag = { conversation: 'desk', post: 'p1', turn: 'turn-bot' }
    const thread = mergeTeamThread({
      team,
      members: ROSTER,
      teamMessages: [row('p1', 'user', 'ask Portfolio', 1000)],
      memberMessages: {
        scout: [
          {
            ...row('b1', 'user', 'Portfolio found the chart.', 2000),
            team: tag,
            senderName: 'Portfolio',
            senderId: 'portfolio',
            provenance: {
              kind: 'inter_session',
              sourceTool: 'bot.message',
              sourceSessionKey: 'agent:portfolio:main',
            },
          },
          { ...row('s2', 'assistant', 'Portfolio found the chart.', 3000), team: tag },
        ],
      },
      memberKeys: { scout: 'agent:scout:seat-desk' },
    })
    expect(
      thread.map((entry) => [
        entry.message.id,
        entry.speakerAgentId,
        entry.postId,
        entry.message.role,
      ]),
    ).toEqual([
      ['p1', null, undefined, 'user'],
      ['b1', 'portfolio', 'p1', 'assistant'],
      ['s2', 'scout', 'p1', 'assistant'],
    ])
  })
})

describe('withoutTeamTurns', () => {
  it('folds each team turn in a main chat into one line and keeps the rest', () => {
    const tag = { conversation: 'desk', post: 'p1', turn: 'turn-1' }
    const messages: Message[] = [
      row('m1', 'user', 'hi', 1000),
      { ...row('m2', 'user', 'what now?', 2000), team: tag },
      { ...row('m3', 'assistant', 'Next is the review.', 3000), team: tag },
      row('m4', 'assistant', 'hello', 4000),
    ]
    expect(withoutTeamTurns(messages)).toEqual([
      messages[0],
      { ...row('team-answer:p1', 'system', '', 2000), teamAnswer: tag },
      messages[3],
    ])
    expect([...teamTurnIds(messages)]).toEqual(['turn-1'])
  })

  it('marks a team answer line that came from a bot message as answered for the team', () => {
    const tag = { conversation: 'desk', post: 'p1', turn: 'turn-bot' }
    const messages: Message[] = [
      row('m1', 'assistant', 'hello', 1000),
      {
        ...row('in', 'user', 'Portfolio found the chart.', 2000),
        team: tag,
        senderName: 'Portfolio',
        senderId: 'portfolio',
        provenance: {
          kind: 'inter_session',
          sourceTool: 'bot.message',
          sourceSessionKey: 'agent:portfolio:main',
        },
      },
      { ...row('ans', 'assistant', 'Portfolio found the chart.', 3000), team: tag },
    ]
    expect(withoutTeamTurns(messages)).toEqual([
      messages[0],
      {
        ...row('team-answer:p1', 'system', '', 2000),
        teamAnswer: { conversation: 'desk', post: 'p1', turn: 'turn-bot' },
        teamAnswerFor: true,
      },
    ])
  })

  it('leaves rows from an older server alone', () => {
    const messages = [row('m1', 'user', '@scout hi', 1000), row('m2', 'assistant', 'hi', 2000)]
    expect(withoutTeamTurns(messages)).toEqual(messages)
    expect(teamTurnIds(messages).size).toBe(0)
  })
})

describe('parseSaveTeamInput', () => {
  it('accepts a team and refuses a bad one', () => {
    const input = {
      id: 'desk',
      name: ' Desk ',
      coordinatorId: 'lead',
      memberIds: ['lead', 'scout'],
    }
    expect(parseSaveTeamInput(input)).toEqual({ ...input, name: 'Desk' })
    expect(parseSaveTeamInput({ ...input, memberIds: [1] })).toBeNull()
    expect(parseSaveTeamInput({ ...input, name: '' })).toBeNull()
  })
})

describe('teamSessionKey', () => {
  it('nests a plain conversation id under the leader', () => {
    expect(teamSessionKey('lead', 'desk')).toBe('agent:lead:group-desk')
  })

  it('keeps an imported team key as the session key', () => {
    expect(teamSessionKey('lead', 'agent:lead:group-desk')).toBe('agent:lead:group-desk')
    expect(teamSessionKey('scout', 'agent:lead:group-desk')).toBe(
      'agent:scout:group-agent:lead:group-desk',
    )
  })
})

function draftRow(id: string, at: number): Message {
  return {
    ...row(id, 'system', '', at),
    draft: {
      approval: id.replace(/^draft:/, ''),
      state: 'pending',
      address: 'mail/work',
      tool: 'send_message',
      review: null,
      expiresAt: at + 600_000,
      preview: {
        form: 'mapped',
        to: 'staff@example.com',
        subject: 'Release status',
        body: 'The launch page builds.',
        attachments: [],
      },
    },
  }
}

describe('team seats', () => {
  const seatTeam: ServerTeam = {
    id: 'desk',
    name: 'Desk',
    sessionKey: teamSessionKey('lead', 'desk'),
    coordinatorId: 'lead',
    memberIds: ['lead', 'scout'],
    createdAt: 0,
    updatedAt: 0,
    backend: 'classify-server',
    seatKeys: { scout: 'agent:scout:seat-desk' },
  }

  it('draws a member answer from its seat and leaves the seat copy of the post out', () => {
    const tag = { conversation: 'desk', post: 't1', turn: 'turn-1' }
    const passive = { conversation: 'desk', post: 't2', turn: null }
    const thread = mergeTeamThread({
      team: seatTeam,
      members: ROSTER,
      teamMessages: [
        row('t1', 'user', '@scout status?', 1000),
        row('t2', 'user', 'deadline moved to Monday', 2500),
      ],
      memberMessages: {
        scout: [
          { ...row('s1', 'user', '@scout status?', 1001), team: tag },
          { ...row('s2', 'assistant', 'On track.', 2000), team: tag },
          { ...row('s-read', 'user', 'deadline moved to Monday', 2501), team: passive },
          row('s3', 'assistant', 'Which file?', 3000),
        ],
      },
      memberKeys: seatTeam.seatKeys,
    })
    expect(
      thread.map((entry) => [entry.message.id, entry.speakerAgentId, entry.sessionKey]),
    ).toEqual([
      ['t1', null, seatTeam.sessionKey],
      ['s2', 'scout', 'agent:scout:seat-desk'],
      ['t2', null, seatTeam.sessionKey],
      ['s3', 'scout', 'agent:scout:seat-desk'],
    ])
    expect([
      ...teamTurnIds([
        { ...row('s-read', 'user', 'deadline moved to Monday', 2501), team: passive },
      ]),
    ]).toEqual([])
  })

  it('shows a seat draft card under its member linked to the post, keeping other filters', () => {
    const tag = { conversation: 'desk', post: 't1', turn: 'turn-1' }
    const thread = mergeTeamThread({
      team: seatTeam,
      members: ROSTER,
      teamMessages: [row('t1', 'user', '@scout send it', 1000)],
      memberMessages: {
        scout: [
          { ...row('s1', 'user', '@scout send it', 1001), team: tag },
          { ...row('s-silent', 'assistant', 'NO_REPLY', 1500), team: tag },
          {
            ...row('s-work', 'assistant', 'worker note', 1600),
            team: { ...tag, role: 'work' as const },
          },
          draftRow('draft:seat-1', 2100),
          { ...row('s2', 'assistant', 'Done.', 3000), team: tag },
          row('s3', 'assistant', 'Which file?', 3100),
        ],
      },
      memberKeys: seatTeam.seatKeys,
    })
    expect(
      thread.map((entry) => [
        entry.message.id,
        entry.speakerAgentId,
        entry.sessionKey,
        entry.postId,
      ]),
    ).toEqual([
      ['t1', null, seatTeam.sessionKey, undefined],
      ['draft:seat-1', 'scout', 'agent:scout:seat-desk', 't1'],
      ['s2', 'scout', 'agent:scout:seat-desk', 't1'],
      ['s3', 'scout', 'agent:scout:seat-desk', undefined],
    ])
  })

  it('shows the coordinator draft from the team conversation under the coordinator', () => {
    const thread = mergeTeamThread({
      team: seatTeam,
      members: ROSTER,
      teamMessages: [row('t1', 'user', 'send the report', 1000), draftRow('draft:team-1', 1500)],
      memberMessages: {},
      memberKeys: seatTeam.seatKeys,
    })
    expect(thread.map((entry) => [entry.message.id, entry.speakerAgentId, entry.source])).toEqual([
      ['t1', null, 'group'],
      ['draft:team-1', 'lead', 'group'],
    ])
  })

  it('lists the team and its seats as the chat keys, and never a member main', () => {
    expect(teamChatKeys(seatTeam)).toEqual([seatTeam.sessionKey, 'agent:scout:seat-desk'])
    expect(teamMemberKeys(seatTeam)).toEqual(['agent:scout:seat-desk'])
    const { seatKeys: _seatKeys, ...older } = seatTeam
    expect(teamChatKeys(older)).toEqual([seatTeam.sessionKey])
    expect(teamMemberKeys(older)).toEqual(['agent:lead:main', 'agent:scout:main'])
  })

  it('resolves the model target for the leader to the team chat and for members to their seats', () => {
    expect(teamMemberModelKey(seatTeam, 'lead')).toBe(seatTeam.sessionKey)
    expect(teamMemberModelKey(seatTeam, 'scout')).toBe('agent:scout:seat-desk')
    expect(teamMemberModelKey(seatTeam, 'writer')).toBeNull()
    const { seatKeys: _seatKeys, ...older } = seatTeam
    expect(teamMemberModelKey(older, 'lead')).toBe(seatTeam.sessionKey)
    expect(teamMemberModelKey(older, 'scout')).toBeNull()
    const { backend: _backend, ...local } = seatTeam
    expect(teamMemberModelKey(local, 'lead')).toBeNull()
    expect(teamMemberModelKey(local, 'scout')).toBeNull()
  })
})

describe('team seat mirror rows', () => {
  const seatTeam: ServerTeam = {
    id: 'desk',
    name: 'Desk',
    sessionKey: teamSessionKey('lead', 'desk'),
    coordinatorId: 'lead',
    memberIds: ['lead', 'scout'],
    createdAt: 0,
    updatedAt: 0,
    backend: 'classify-server',
    seatKeys: { scout: 'agent:scout:seat-desk' },
  }
  const stamp = '2026-12-01T10:00:00.000Z'
  const at = Date.parse(stamp)
  const botMessage = (id: string, text: string, extra: Partial<Message> = {}): Message => ({
    ...row(id, 'user', text, at),
    senderName: 'Scout',
    from: 'scout',
    to: 'lead',
    createdAt: stamp,
    provenance: {
      kind: 'inter_session',
      sourceTool: 'bot.message',
      sourceSessionKey: 'agent:scout:main',
    },
    ...extra,
  })
  const seatDuplicate = (id: string, text: string, extra: Partial<Message> = {}): Message => ({
    ...row(id, 'assistant', text, at),
    from: 'scout',
    to: 'lead',
    createdAt: stamp,
    ...extra,
  })

  it('keeps the seat row without the feature and renders only the mirror by exchange id with it', () => {
    const exchange = { id: 'ex-1', bots: ['scout', 'lead'] as const }
    const input = {
      team: seatTeam,
      members: ROSTER,
      teamMessages: [botMessage('mirror-1', 'Check the deploy.', { exchange })],
      memberMessages: {
        scout: [seatDuplicate('seat-1', 'Check the deploy.', { exchange })],
      },
      memberKeys: seatTeam.seatKeys,
    }
    expect(mergeTeamThread(input).map((entry) => entry.message.id)).toEqual(['seat-1'])
    expect(
      mergeTeamThread({ ...input, teamBotRecord: true }).map((entry) => entry.message.id),
    ).toEqual(['mirror-1'])
  })

  it('matches a seat duplicate without an exchange id by from, to, text, and createdAt', () => {
    const input = {
      team: seatTeam,
      members: ROSTER,
      teamMessages: [botMessage('mirror-2', 'Ping the lead.')],
      memberMessages: {
        scout: [
          seatDuplicate('seat-2', 'Ping the lead.'),
          { ...seatDuplicate('seat-3', 'Ping the lead.'), createdAt: '2026-12-01T10:00:05.000Z' },
        ],
      },
      memberKeys: seatTeam.seatKeys,
    }
    expect(mergeTeamThread(input).map((entry) => entry.message.id)).toEqual(['seat-2', 'seat-3'])
    expect(
      mergeTeamThread({ ...input, teamBotRecord: true }).map((entry) => entry.message.id),
    ).toEqual(['mirror-2', 'seat-3'])
  })

  it('keeps forUser handoffs and person-facing messages with the feature on', () => {
    const handoff: Message = {
      ...row('handoff-seat', 'user', 'For the user\nCheck the dock.', at),
      senderName: 'Lead and you',
      forUser: true,
      handoffInbound: true,
      from: 'lead',
      to: 'scout',
      createdAt: stamp,
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:lead:main',
      },
      team: { conversation: 'desk', post: 'p1', turn: null },
    }
    const answer: Message = {
      ...row('answer-seat', 'assistant', 'Deploy is green.', at + 1_000),
      team: { conversation: 'desk', post: 'p1', turn: 'turn-1' },
    }
    const thread = mergeTeamThread({
      team: seatTeam,
      members: ROSTER,
      teamMessages: [],
      memberMessages: { scout: [handoff, answer] },
      memberKeys: seatTeam.seatKeys,
      teamBotRecord: true,
    })
    expect(thread.map((entry) => entry.message.id)).toEqual(['handoff-seat', 'answer-seat'])
  })
})
