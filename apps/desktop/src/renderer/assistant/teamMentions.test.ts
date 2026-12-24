import { describe, expect, it } from 'vitest'
import { parseTeamMentions, routeTeamPost, type TeamMemberName } from '../../shared/teamRouting'
import {
  filterMentionMembers,
  findMentionTrigger,
  formatMentionToken,
  formatTeamMentionToken,
  mentionCaretStep,
  mentionDeletion,
  mentionRanges,
  mentionWordDeletion,
  mentionWordStep,
  snapCaretOutOfMention,
  tokenizeTeamMentions,
} from './teamMentions'

const members: TeamMemberName[] = [
  { id: 'chief', name: 'Chief of Staff', displayName: 'Chief of Staff' },
  { id: 'research', name: 'Research', displayName: 'Scout' },
  { id: 'writer', name: 'Writer', displayName: 'Copy Desk' },
  { id: 'ops', name: 'Operations', displayName: 'Ops' },
]

const group = {
  id: 'launch',
  sessionKey: 'agent:chief:group-launch',
  memberIds: members.map((member) => member.id),
}

describe('findMentionTrigger', () => {
  const agent = (start: number, end: number, query: string) => ({
    start,
    end,
    query,
    marker: '@',
    target: 'agent',
  })
  const team = (start: number, end: number, query: string) => ({
    start,
    end,
    query,
    marker: '#',
    target: 'team',
  })

  it('opens at the start of input, after whitespace, and after punctuation', () => {
    expect(findMentionTrigger('@', 1)).toEqual(agent(0, 1, ''))
    expect(findMentionTrigger('hey @sc', 7)).toEqual(agent(4, 7, 'sc'))
    expect(findMentionTrigger('(@wr', 4)).toEqual(agent(1, 4, 'wr'))
    expect(findMentionTrigger('line 1\n@ch', 10)).toEqual(agent(7, 10, 'ch'))
  })

  it('supports multi-word display name queries and multiple mentions on one line', () => {
    expect(findMentionTrigger('@Copy D', 7)).toEqual(agent(0, 7, 'Copy D'))
    expect(findMentionTrigger('@Scout and @wr', 14)).toEqual(agent(11, 14, 'wr'))
  })

  it('ignores email addresses, mid-word @, leading space after @, active ranges, and quoted lines', () => {
    expect(findMentionTrigger('ops@writer', 10)).toBeNull()
    expect(findMentionTrigger('foo@bar', 7)).toBeNull()
    expect(findMentionTrigger('@ 3pm', 5)).toBeNull()
    expect(findMentionTrigger('> @sc', 5)).toBeNull()
    expect(findMentionTrigger('@sc', 1, 3)).toBeNull()
  })

  it('opens a team trigger at # at a word boundary and after punctuation', () => {
    expect(findMentionTrigger('#', 1)).toEqual(team(0, 1, ''))
    expect(findMentionTrigger('hey #la', 7)).toEqual(team(4, 7, 'la'))
    expect(findMentionTrigger('(#Launch', 8)).toEqual(team(1, 8, 'Launch'))
    expect(findMentionTrigger('line 1\n#team', 12)).toEqual(team(7, 12, 'team'))
    expect(findMentionTrigger('#Research d', 11)).toEqual(team(0, 11, 'Research d'))
  })

  it('uses whichever marker is nearest to the caret', () => {
    expect(findMentionTrigger('#Launch @sc', 11)).toEqual(agent(8, 11, 'sc'))
    expect(findMentionTrigger('@Scout #la', 10)).toEqual(team(7, 10, 'la'))
  })

  it('ignores mid-word #, a heading space, quotes, and active ranges for #', () => {
    expect(findMentionTrigger('C#', 2)).toBeNull()
    expect(findMentionTrigger('foo#bar', 7)).toBeNull()
    expect(findMentionTrigger('# heading', 9)).toBeNull()
    expect(findMentionTrigger('> #team', 7)).toBeNull()
    expect(findMentionTrigger('#team', 1, 3)).toBeNull()
  })
})

describe('filterMentionMembers', () => {
  it('returns all members in order for an empty query', () => {
    expect(filterMentionMembers(members, '').map((member) => member.id)).toEqual([
      'chief',
      'research',
      'writer',
      'ops',
    ])
  })

  it('filters case-insensitively by displayName, name, and id with prefix before substring', () => {
    const byS = filterMentionMembers(members, 's').map((member) => member.id)
    expect(byS[0]).toBe('research')
    expect(byS).toContain('chief')
    expect(byS).toContain('ops')

    expect(filterMentionMembers(members, 'COPY').map((member) => member.id)).toEqual(['writer'])

    expect(filterMentionMembers(members, 'res').map((member) => member.id)).toEqual(['research'])

    expect(filterMentionMembers(members, 'op').map((member) => member.id)).toEqual([
      'ops',
      'writer',
    ])

    expect(filterMentionMembers(members, 'desk').map((member) => member.id)).toEqual(['writer'])

    expect(filterMentionMembers(members, 'zzz')).toEqual([])
  })
})

describe('formatMentionToken', () => {
  it('produces tokens that parseTeamMentions and routeTeamPost route to the exact member', () => {
    for (const member of members) {
      const token = formatMentionToken(member, members)
      expect(token.startsWith('@')).toBe(true)
      const text = `${token} please check this`
      expect(parseTeamMentions(text, members).map((mention) => mention.agentId)).toEqual([
        member.id,
      ])
      expect(routeTeamPost(group, members, text)).toEqual({
        kind: 'direct',
        targets: [{ agentId: member.id, sessionKey: `agent:${member.id}:main` }],
      })
    }
  })

  it('falls back to @id when two members share a display name so routing stays exact', () => {
    const colliding: TeamMemberName[] = [
      { id: 'helper-a', name: 'Helper', displayName: 'Helper' },
      { id: 'helper-b', name: 'Helper', displayName: 'Helper' },
    ]
    for (const member of colliding) {
      const token = formatMentionToken(member, colliding)
      expect(token).toBe(`@${member.id}`)
      expect(parseTeamMentions(`${token} hi`, colliding).map((m) => m.agentId)).toEqual([member.id])
    }
  })

  it('inserts the display name for a UUID id and never the id', () => {
    const uuid = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const notes: TeamMemberName = { id: uuid, name: 'Field Notes', displayName: 'Field Notes' }
    const roster = [...members, notes]
    const token = formatMentionToken(notes, roster)
    expect(token).toBe('@Field Notes')
    expect(token).not.toContain(uuid)
    expect(parseTeamMentions(`${token} please`, roster).map((mention) => mention.agentId)).toEqual([
      uuid,
    ])
  })

  it('keeps the display name when two UUID ids share it', () => {
    const first = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const second = 'a1b2c3d4-4c21-4b6e-8a10-222222222222'
    const colliding: TeamMemberName[] = [
      { id: first, name: 'Helper', displayName: 'Helper' },
      { id: second, name: 'Helper', displayName: 'Helper' },
    ]
    const left = colliding[0]
    const right = colliding[1]
    if (!left || !right) throw new Error('missing colliding members')
    expect(formatMentionToken(left, colliding)).toBe('@Helper')
    expect(formatMentionToken(right, colliding)).toBe('@Helper')
    expect(formatMentionToken(left, colliding)).not.toContain(first)
  })
})

describe('formatTeamMentionToken', () => {
  const teams: TeamMemberName[] = [
    { id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew' },
    { id: 'f4b979ba-4c21-4b6e-8a10-111111111111', name: 'Field Notes', displayName: 'Field Notes' },
  ]

  it('inserts a #token that tokenizes back to the exact team', () => {
    for (const team of teams) {
      const token = formatTeamMentionToken(team, teams)
      expect(token.startsWith('#')).toBe(true)
      expect(tokenizeTeamMentions(`${token} please`, [], teams)).toEqual([
        {
          kind: 'mention',
          text: token,
          agentId: team.id,
          displayName: team.displayName,
          target: 'team',
        },
        { kind: 'text', text: ' please' },
      ])
    }
    const launch = teams.find((team) => team.id === 'launch')
    const notes = teams.find((team) => team.id.startsWith('f4b979ba'))
    if (!launch || !notes) throw new Error('missing teams')
    expect(formatTeamMentionToken(launch, teams)).toBe('#Launch Crew')
    expect(formatTeamMentionToken(notes, teams)).toBe('#Field Notes')
  })

  it('falls back to #id when two slug teams share a display name', () => {
    const colliding: TeamMemberName[] = [
      { id: 'helper-a', name: 'Helper', displayName: 'Helper' },
      { id: 'helper-b', name: 'Helper', displayName: 'Helper' },
    ]
    for (const team of colliding) {
      const token = formatTeamMentionToken(team, colliding)
      expect(token).toBe(`#${team.id}`)
      expect(
        tokenizeTeamMentions(`${token} hi`, [], colliding).flatMap((segment) =>
          segment.kind === 'mention' ? [segment.agentId] : [],
        ),
      ).toEqual([team.id])
    }
  })

  it('keeps the display name when two UUID teams share it and never inserts a UUID', () => {
    const first = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const second = 'a1b2c3d4-4c21-4b6e-8a10-222222222222'
    const colliding: TeamMemberName[] = [
      { id: first, name: 'Helper', displayName: 'Helper' },
      { id: second, name: 'Helper', displayName: 'Helper' },
    ]
    const left = colliding.find((team) => team.id === first)
    if (!left) throw new Error('missing team')
    expect(formatTeamMentionToken(left, colliding)).toBe('#Helper')
    expect(formatTeamMentionToken(left, colliding)).not.toContain(first)
  })
})

describe('tokenizeTeamMentions', () => {
  it('labels a UUID bot by its name', () => {
    const uuid = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const roster: TeamMemberName[] = [
      ...members,
      { id: uuid, name: 'Field Notes', displayName: uuid },
    ]
    expect(tokenizeTeamMentions('See @Field Notes today', roster)).toEqual([
      { kind: 'text', text: 'See ' },
      {
        kind: 'mention',
        text: '@Field Notes',
        agentId: uuid,
        displayName: 'Field Notes',
        target: 'agent',
      },
      { kind: 'text', text: ' today' },
    ])
  })

  it('highlights known group member mentions by displayName, name, or id', () => {
    expect(tokenizeTeamMentions('Ask @Scout, @Copy Desk, and @chief about it', members)).toEqual([
      { kind: 'text', text: 'Ask ' },
      {
        kind: 'mention',
        text: '@Scout',
        agentId: 'research',
        displayName: 'Scout',
        target: 'agent',
      },
      { kind: 'text', text: ', ' },
      {
        kind: 'mention',
        text: '@Copy Desk',
        agentId: 'writer',
        displayName: 'Copy Desk',
        target: 'agent',
      },
      { kind: 'text', text: ', and ' },
      {
        kind: 'mention',
        text: '@chief',
        agentId: 'chief',
        displayName: 'Chief of Staff',
        target: 'agent',
      },
      { kind: 'text', text: ' about it' },
    ])
  })

  it('highlights repeated mentions of the same member and keeps unknown @words plain', () => {
    expect(tokenizeTeamMentions('@Scout and @unknown then @research again', members)).toEqual([
      {
        kind: 'mention',
        text: '@Scout',
        agentId: 'research',
        displayName: 'Scout',
        target: 'agent',
      },
      { kind: 'text', text: ' and @unknown then ' },
      {
        kind: 'mention',
        text: '@research',
        agentId: 'research',
        displayName: 'Scout',
        target: 'agent',
      },
      { kind: 'text', text: ' again' },
    ])
  })

  it('keeps emails, partial words, and quoted > lines as plain text', () => {
    expect(
      tokenizeTeamMentions(
        '> @Scout said hi\nmail ops@writer.example.com and @writers and @Scout',
        members,
      ),
    ).toEqual([
      {
        kind: 'text',
        text: '> @Scout said hi\nmail ops@writer.example.com and @writers and ',
      },
      {
        kind: 'mention',
        text: '@Scout',
        agentId: 'research',
        displayName: 'Scout',
        target: 'agent',
      },
    ])
  })

  it('keeps Korean text after a mention, including after a name with a space', () => {
    expect(tokenizeTeamMentions('@Scout 얘 잘 작동하고 있는지 봐줘', members)).toEqual([
      {
        kind: 'mention',
        text: '@Scout',
        agentId: 'research',
        displayName: 'Scout',
        target: 'agent',
      },
      { kind: 'text', text: ' 얘 잘 작동하고 있는지 봐줘' },
    ])
    expect(tokenizeTeamMentions('@Copy Desk 확인해줘, @Copy Desk.', members)).toEqual([
      {
        kind: 'mention',
        text: '@Copy Desk',
        agentId: 'writer',
        displayName: 'Copy Desk',
        target: 'agent',
      },
      { kind: 'text', text: ' 확인해줘, ' },
      {
        kind: 'mention',
        text: '@Copy Desk',
        agentId: 'writer',
        displayName: 'Copy Desk',
        target: 'agent',
      },
      { kind: 'text', text: '.' },
    ])
    expect(tokenizeTeamMentions('@Scout가 봐줘', members)).toEqual([
      { kind: 'text', text: '@Scout가 봐줘' },
    ])
  })

  it('marks team names as team mentions, and a bot wins a tie with a team', () => {
    const teams: TeamMemberName[] = [
      { id: 'team-1', name: 'Launch Crew', displayName: 'Launch Crew' },
      { id: 'team-2', name: 'Scout', displayName: 'Scout' },
    ]
    expect(tokenizeTeamMentions('@Launch Crew 회의, @Scout', members, teams)).toEqual([
      {
        kind: 'mention',
        text: '@Launch Crew',
        agentId: 'team-1',
        displayName: 'Launch Crew',
        target: 'team',
      },
      { kind: 'text', text: ' 회의, ' },
      {
        kind: 'mention',
        text: '@Scout',
        agentId: 'research',
        displayName: 'Scout',
        target: 'agent',
      },
    ])
    expect(tokenizeTeamMentions('@Launch Crew', [], teams)).toHaveLength(1)
  })

  it('marks #Team as a team mention even when a bot shares the name', () => {
    const teams: TeamMemberName[] = [
      { id: 'team-1', name: 'Launch Crew', displayName: 'Launch Crew' },
      { id: 'team-2', name: 'Scout', displayName: 'Scout' },
    ]
    expect(tokenizeTeamMentions('#Launch Crew 회의, #Scout', members, teams)).toEqual([
      {
        kind: 'mention',
        text: '#Launch Crew',
        agentId: 'team-1',
        displayName: 'Launch Crew',
        target: 'team',
      },
      { kind: 'text', text: ' 회의, ' },
      {
        kind: 'mention',
        text: '#Scout',
        agentId: 'team-2',
        displayName: 'Scout',
        target: 'team',
      },
    ])
  })

  it('keeps unknown #words, issue numbers, headings, quotes, and partial words plain', () => {
    const teams: TeamMemberName[] = [
      { id: 'team-1', name: 'Launch Crew', displayName: 'Launch Crew' },
    ]
    expect(
      tokenizeTeamMentions(
        '#nobody fixed #2207\n# Heading\n> #Launch Crew\nfoo#Launch Crew #Launch Crews',
        [],
        teams,
      ),
    ).toEqual([
      {
        kind: 'text',
        text: '#nobody fixed #2207\n# Heading\n> #Launch Crew\nfoo#Launch Crew #Launch Crews',
      },
    ])
    expect(tokenizeTeamMentions('#Launch Crew가 봐줘', [], teams)).toEqual([
      { kind: 'text', text: '#Launch Crew가 봐줘' },
    ])
  })
})

describe('mention deletion and caret', () => {
  const roster: TeamMemberName[] = [
    ...members,
    { id: 'pm', name: 'Classify PM', displayName: 'Classify PM' },
    { id: 'planner', name: '기획자', displayName: '기획 담당' },
  ]
  const rangesOf = (text: string) => mentionRanges(tokenizeTeamMentions(text, roster))
  const remove = (
    text: string,
    key: 'Backspace' | 'Delete',
    start: number,
    end: number = start,
  ): string | null => {
    const edit = mentionDeletion(text, rangesOf(text), key, start, end)
    return edit ? text.slice(0, edit.start) + text.slice(edit.end) : null
  }

  it('treats #team tokens as one editing unit', () => {
    const teams: TeamMemberName[] = [
      { id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew' },
    ]
    const text = 'ask #Launch Crew 회의'
    const ranges = mentionRanges(tokenizeTeamMentions(text, [], teams))
    expect(ranges).toEqual([{ start: 4, end: 16 }])
    expect(mentionDeletion(text, ranges, 'Backspace', 17)).toEqual({ start: 4, end: 17, text: '' })
    expect(mentionCaretStep(ranges, 'ArrowLeft', 16)).toBe(4)
    expect(mentionCaretStep(ranges, 'ArrowRight', 4)).toBe(16)
    expect(snapCaretOutOfMention(ranges, 5)).toBe(4)
  })

  it('finds the offsets of each mention', () => {
    expect(rangesOf('hi @Classify PM and @Scout')).toEqual([
      { start: 3, end: 15 },
      { start: 20, end: 26 },
    ])
  })

  it('removes the whole mention and its trailing space on Backspace after or inside it', () => {
    expect(remove('@Classify PM ', 'Backspace', 13)).toBe('')
    expect(remove('@Classify PM', 'Backspace', 12)).toBe('')
    expect(remove('hi @Classify PM there', 'Backspace', 15)).toBe('hi there')
    expect(remove('hi @Classify PM there', 'Backspace', 6)).toBe('hi there')
  })

  it('leaves Backspace before a mention or after other text to the browser', () => {
    expect(remove('hi @Classify PM', 'Backspace', 3)).toBeNull()
    expect(remove('@Classify PM there', 'Backspace', 18)).toBeNull()
    expect(remove('@Classify PM  x', 'Backspace', 14)).toBeNull()
    expect(remove('@nobody ', 'Backspace', 8)).toBeNull()
  })

  it('removes the whole mention on Delete before or inside it', () => {
    expect(remove('@Classify PM ', 'Delete', 0)).toBe('')
    expect(remove('hi @Classify PM there', 'Delete', 3)).toBe('hi there')
    expect(remove('hi @Classify PM there', 'Delete', 7)).toBe('hi there')
  })

  it('leaves Delete after a mention to the browser', () => {
    expect(remove('@Classify PM there', 'Delete', 12)).toBeNull()
    expect(remove('hi @Classify PM', 'Delete', 1)).toBeNull()
  })

  it('widens a selection that covers part of a mention to the whole mention', () => {
    expect(remove('hi @Classify PM there', 'Backspace', 1, 6)).toBe('h there')
    expect(remove('hi @Classify PM there', 'Delete', 9, 18)).toBe('hi ere')
    expect(remove('hi @Classify PM there', 'Backspace', 0, 21)).toBeNull()
    expect(remove('hi @Classify PM there', 'Backspace', 16, 19)).toBeNull()
  })

  it('treats a Hangul name as one unit', () => {
    expect(remove('@기획 담당 ', 'Backspace', 7)).toBe('')
    expect(remove('안녕 @기획자 반가워', 'Backspace', 5)).toBe('안녕 반가워')
    expect(remove('안녕 @기획자 반가워', 'Delete', 3)).toBe('안녕 반가워')
  })

  it('steps the caret over a mention and snaps a caret out of one', () => {
    const ranges = rangesOf('hi @Classify PM there')
    expect(mentionCaretStep(ranges, 'ArrowLeft', 15)).toBe(3)
    expect(mentionCaretStep(ranges, 'ArrowLeft', 6)).toBe(3)
    expect(mentionCaretStep(ranges, 'ArrowLeft', 3)).toBeNull()
    expect(mentionCaretStep(ranges, 'ArrowRight', 3)).toBe(15)
    expect(mentionCaretStep(ranges, 'ArrowRight', 9)).toBe(15)
    expect(mentionCaretStep(ranges, 'ArrowRight', 15)).toBeNull()
    expect(snapCaretOutOfMention(ranges, 5)).toBe(3)
    expect(snapCaretOutOfMention(ranges, 9)).toBe(15)
    expect(snapCaretOutOfMention(ranges, 3)).toBe(3)
    expect(snapCaretOutOfMention(ranges, 15)).toBe(15)
  })

  it('steps a word move over a whole mention and leaves other words to the browser', () => {
    const text = 'hi @Classify PM, there'
    const ranges = rangesOf(text)
    expect(mentionWordStep(text, ranges, 'backward', 15)).toBe(3)
    expect(mentionWordStep(text, ranges, 'backward', 17)).toBe(3)
    expect(mentionWordStep(text, ranges, 'backward', 3)).toBeNull()
    expect(mentionWordStep(text, ranges, 'backward', 22)).toBeNull()
    expect(mentionWordStep(text, ranges, 'forward', 3)).toBe(15)
    expect(mentionWordStep(text, ranges, 'forward', 2)).toBe(15)
    expect(mentionWordStep(text, ranges, 'forward', 15)).toBeNull()
    expect(mentionWordStep(text, ranges, 'forward', 0)).toBeNull()
  })

  it('deletes a whole mention by word and never leaves part of one', () => {
    const wordRemove = (text: string, direction: 'backward' | 'forward', caret: number) => {
      const edit = mentionWordDeletion(text, rangesOf(text), direction, caret)
      return edit ? text.slice(0, edit.start) + text.slice(edit.end) : null
    }
    expect(wordRemove('hi @Classify PM there', 'backward', 15)).toBe('hi there')
    expect(wordRemove('hi @Classify PM there', 'backward', 16)).toBe('hi there')
    expect(wordRemove('hi @Classify PM', 'backward', 15)).toBe('hi ')
    expect(wordRemove('hi @Classify PM there', 'backward', 21)).toBeNull()
    expect(wordRemove('hi @Classify PM there', 'forward', 3)).toBe('hi there')
    expect(wordRemove('hi @Classify PM there', 'forward', 2)).toBe('hi there')
    expect(wordRemove('hi @Classify PM there', 'forward', 15)).toBeNull()
    expect(wordRemove('안녕 @기획 담당 반가워', 'backward', 9)).toBe('안녕 반가워')
  })
})
