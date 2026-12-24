import { describe, expect, it } from 'vitest'
import type { Message } from './assistant'
import {
  hasLeadingMidTurnReplies,
  mergeLocalTeamThread,
  parseTeamMentions,
  readDirectTeamMarker,
  readDirectTeamName,
  findTeamMention,
  routeTeamPost,
  stripTeamPreamble,
  withDirectTeamPreamble,
  type TeamMemberName,
} from './teamRouting'

const members: TeamMemberName[] = [
  { id: 'chief', name: 'Chief', displayName: 'Chief' },
  { id: 'research', name: 'Research', displayName: 'Scout' },
  { id: 'writer', name: 'Writer', displayName: 'Copy Desk' },
]

const group = {
  id: 'launch',
  name: 'Launch',
  coordinatorId: 'chief',
  memberIds: ['chief', 'research', 'writer'],
  sessionKey: 'agent:chief:group-launch',
}

function msg(
  id: string,
  role: Message['role'],
  text: string,
  timestamp: number,
  extra: Partial<Message> = {},
): Message {
  return { id, role, text, timestamp, attachments: [], error: false, tool: null, ...extra }
}

const ids = (text: string) => parseTeamMentions(text, members).map((m) => m.agentId)

describe('parseTeamMentions', () => {
  it('reads @id, @display name, and @name, case-insensitively', () => {
    expect(ids('@research look')).toEqual(['research'])
    expect(ids('hey @scout, look')).toEqual(['research'])
    expect(ids('ping @copy desk now')).toEqual(['writer'])
    expect(ids('ping @Writer now')).toEqual(['writer'])
  })

  it('reads a member name at the start of the post', () => {
    expect(parseTeamMentions('Scout, find sources', members)).toEqual([
      { agentId: 'research', index: 0, via: 'leading-name' },
    ])
    expect(ids('  copy desk: tighten this')).toEqual(['writer'])
  })

  it('keeps mention order and drops repeats', () => {
    expect(ids('@writer then @scout then @writer again')).toEqual(['writer', 'research'])
    expect(ids('Scout and @writer')).toEqual(['research', 'writer'])
  })

  it('ignores unknown names, emails, partial words, and names later in the text', () => {
    expect(ids('@nobody help')).toEqual([])
    expect(ids('mail me at ops@writer.example.com')).toEqual([])
    expect(ids('@writers unite')).toEqual([])
    expect(ids('Scouting report please')).toEqual([])
    expect(ids('ask Scout about it')).toEqual([])
  })
})

describe('routeTeamPost', () => {
  it('routes named members to their main chats', () => {
    expect(routeTeamPost(group, members, '@writer and @scout')).toEqual({
      kind: 'direct',
      targets: [
        { agentId: 'writer', sessionKey: 'agent:writer:main' },
        { agentId: 'research', sessionKey: 'agent:research:main' },
      ],
    })
  })

  it('falls back to the coordinator for no or unknown names', () => {
    const coordinator = { kind: 'coordinator', sessionKey: group.sessionKey }
    expect(routeTeamPost(group, members, 'plan the week')).toEqual(coordinator)
    expect(routeTeamPost(group, members, '@nobody plan the week')).toEqual(coordinator)
  })

  it('ignores bots that are not members and names inside a quoted reply', () => {
    const small = { ...group, memberIds: ['chief', 'research'] }
    expect(routeTeamPost(small, members, '@writer hi').kind).toBe('coordinator')
    expect(routeTeamPost(group, members, '> @writer said so\nthoughts?').kind).toBe('coordinator')
  })

  it('routes the coordinator itself to its main chat when named', () => {
    expect(routeTeamPost(group, members, '@chief your view?')).toEqual({
      kind: 'direct',
      targets: [{ agentId: 'chief', sessionKey: 'agent:chief:main' }],
    })
  })
})

describe('findTeamMention', () => {
  const teams: TeamMemberName[] = [
    { id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew' },
    { id: 'desk', name: 'Research desk', displayName: 'Research desk' },
    { id: 'f4b979ba-4c21-4b6e-8a10-111111111111', name: 'Field Notes', displayName: 'Field Notes' },
  ]

  it('finds a team named with # by display name or name, in any case', () => {
    expect(findTeamMention('#Launch Crew 회의', teams)?.id).toBe('launch')
    expect(findTeamMention('ask #research DESK now', teams)?.id).toBe('desk')
    expect(findTeamMention('#Field Notes please', teams)?.id).toBe(
      'f4b979ba-4c21-4b6e-8a10-111111111111',
    )
  })

  it('returns the first # team mention and ignores other spellings', () => {
    expect(findTeamMention('#Research desk then #Launch Crew', teams)?.id).toBe('desk')
    expect(findTeamMention('@Launch Crew only', teams)).toBeNull()
  })

  it('ignores unknown names, issue numbers, headings, quotes, and partial words', () => {
    expect(findTeamMention('#nobody help', teams)).toBeNull()
    expect(findTeamMention('fixed in #2207', teams)).toBeNull()
    expect(findTeamMention('# Heading', teams)).toBeNull()
    expect(findTeamMention('> #Launch Crew said so', teams)).toBeNull()
    expect(findTeamMention('foo#Launch Crew', teams)).toBeNull()
    expect(findTeamMention('#Launch Crews', teams)).toBeNull()
    expect(findTeamMention('#Launch Crew가 봐줘', teams)).toBeNull()
  })

  it('reads a mention on a later line after a quoted line', () => {
    expect(findTeamMention('> #Launch Crew said so\n#Research desk go', teams)?.id).toBe('desk')
  })
})

describe('direct preamble marker', () => {
  it('round-trips slug, post id, and the user text verbatim', () => {
    const text = withDirectTeamPreamble(group, members, 'p1', '@writer line one\nUser message:\nx')
    expect(readDirectTeamMarker(text)).toEqual({
      slug: 'launch',
      postId: 'p1',
      userText: '@writer line one\nUser message:\nx',
    })
    expect(text).toContain('Copy Desk')
  })

  it('reads nothing from other text', () => {
    expect(readDirectTeamMarker('[Classify group: Launch]\nhello')).toBeNull()
    expect(readDirectTeamMarker('hello')).toBeNull()
  })
})

describe('mergeLocalTeamThread', () => {
  const direct = (postId: string, body: string, slug = 'launch') =>
    withDirectTeamPreamble({ id: slug, name: slug }, members, postId, body)

  it('attributes each direct reply to its author and orders everything by time', () => {
    const thread = mergeLocalTeamThread({
      group,
      groupMessages: [
        msg('g1', 'user', '[Classify group: Launch]\nplan it', 100),
        msg('g2', 'assistant', 'Plan ready.', 200),
      ],
      memberMessages: {
        writer: [
          msg('w0', 'user', 'a private 1:1 question', 50),
          msg('w1', 'assistant', 'private answer', 60),
          msg('w2', 'user', direct('p1', '@writer @scout draft'), 300),
          msg('w3', 'assistant', 'Draft attached.', 500),
        ],
        research: [
          msg('r1', 'user', direct('p1', '@writer @scout draft'), 301),
          msg('r2', 'assistant', 'Sources: three.', 400),
        ],
      },
    })
    expect(thread.map((e) => [e.message.id, e.speakerAgentId, e.source, e.message.text])).toEqual([
      ['g1', null, 'group', '[Classify group: Launch]\nplan it'],
      ['g2', 'chief', 'group', 'Plan ready.'],
      ['w2', null, 'direct', '@writer @scout draft'],
      ['r2', 'research', 'direct', 'Sources: three.'],
      ['w3', 'writer', 'direct', 'Draft attached.'],
    ])
    expect(thread.find((e) => e.message.id === 'r2')).toMatchObject({
      sessionKey: 'agent:research:main',
      postId: 'p1',
    })
  })

  it('shows a post sent to several bots once and skips other groups', () => {
    const thread = mergeLocalTeamThread({
      group,
      groupMessages: [],
      memberMessages: {
        writer: [
          msg('w1', 'user', direct('p1', 'hi both'), 10),
          msg('w2', 'user', direct('p9', 'other group', 'ops'), 20),
          msg('w3', 'assistant', 'not for this group', 30),
        ],
        research: [msg('r1', 'user', direct('p1', 'hi both'), 11)],
      },
    })
    expect(thread.map((e) => e.message.id)).toEqual(['w1'])
  })

  it('drops a relayed copy of a direct reply so it never shows twice', () => {
    const relay = msg(
      'g5',
      'user',
      '[Inter-session message] sourceSession=agent:writer:main\nDraft attached.',
      600,
    )
    const thread = mergeLocalTeamThread({
      group,
      groupMessages: [
        relay,
        msg('g6', 'user', 'a different relayed body', 700, {
          provenance: { kind: 'inter_session', sourceSessionKey: 'agent:writer:main' },
        }),
      ],
      memberMessages: {
        writer: [
          msg('w2', 'user', direct('p1', '@writer draft'), 300),
          msg('w3', 'assistant', 'Draft attached.', 500),
        ],
      },
    })
    expect(thread.map((e) => [e.message.id, e.speakerAgentId])).toEqual([
      ['w2', null],
      ['w3', 'writer'],
      ['g6', 'writer'],
    ])
  })

  it('puts the group session first on equal timestamps', () => {
    const thread = mergeLocalTeamThread({
      group,
      groupMessages: [msg('g1', 'assistant', 'same time', 100)],
      memberMessages: { writer: [msg('w1', 'user', direct('p1', 'x'), 100)] },
    })
    expect(thread.map((e) => e.message.id)).toEqual(['g1', 'w1'])
  })

  it('renders leading mid-turn orphan replies at their own timestamps with no postId', () => {
    const thread = mergeLocalTeamThread({
      group,
      groupMessages: [msg('g1', 'user', 'earlier post', 50)],
      memberMessages: {
        writer: [
          msg('w-orphan', 'assistant', 'Answer after many tool calls.', 150),
          msg('w-u2', 'user', direct('p2', '@writer follow-up'), 200),
          msg('w-a2', 'assistant', 'Follow-up answer.', 250),
        ],
      },
    })
    expect(thread.map((e) => [e.message.id, e.speakerAgentId, e.source, e.postId ?? null])).toEqual(
      [
        ['g1', null, 'group', null],
        ['w-orphan', 'writer', 'direct', null],
        ['w-u2', null, 'direct', 'p2'],
        ['w-a2', 'writer', 'direct', 'p2'],
      ],
    )

    const searching = mergeLocalTeamThread({
      group,
      groupMessages: [msg('g1', 'user', 'earlier post', 50)],
      memberMessages: {
        writer: [
          msg('w-orphan', 'assistant', 'Answer after many tool calls.', 150),
          msg('w-u2', 'user', direct('p2', '@writer follow-up'), 200),
          msg('w-a2', 'assistant', 'Follow-up answer.', 250),
        ],
      },
      includeOrphanReplies: new Set<string>(),
    })
    expect(searching.map((e) => e.message.id)).toEqual(['g1', 'w-u2', 'w-a2'])
  })
})

describe('stripTeamPreamble and mid-turn detection', () => {
  it('strips coordinator and direct preambles and leaves already-clean text unchanged', () => {
    const coordinator = [
      '[Classify group: Launch]',
      'You are the coordinator for this group chat.',
      'Members (coordinator first):',
      '- chief (Chief) [coordinator]',
      'User message:',
      'First line\nUser message:\nSecond line',
    ].join('\n')
    expect(stripTeamPreamble(coordinator)).toBe('First line\nUser message:\nSecond line')
    expect(stripTeamPreamble('[Classify group: Launch]\nplan it')).toBe('plan it')

    const directText = withDirectTeamPreamble(group, members, 'p1', '@writer check this')
    expect(stripTeamPreamble(directText)).toBe('@writer check this')
    expect(readDirectTeamName(directText)).toBe('Launch')

    expect(stripTeamPreamble('Already clean text')).toBe('Already clean text')
    expect(stripTeamPreamble('  keep spacing  ')).toBe('  keep spacing  ')
    expect(stripTeamPreamble('Line 1\nUser message:\nLine 2')).toBe('Line 1\nUser message:\nLine 2')
    expect(stripTeamPreamble('[Classify group: Launch]')).toBe('[Classify group: Launch]')
  })

  it('detects leading mid-turn assistant replies before the first user message', () => {
    expect(hasLeadingMidTurnReplies([])).toBe(false)
    expect(
      hasLeadingMidTurnReplies([msg('u1', 'user', 'hi', 1), msg('a1', 'assistant', 'yo', 2)]),
    ).toBe(false)
    expect(
      hasLeadingMidTurnReplies([
        msg('t1', 'tool', '', 1),
        msg('a1', 'assistant', 'NO_REPLY', 2),
        msg('u1', 'user', 'hi', 3),
      ]),
    ).toBe(false)
    expect(
      hasLeadingMidTurnReplies([msg('t1', 'tool', '', 1), msg('a1', 'assistant', 'hi', 2)]),
    ).toBe(true)
  })
})
