import {
  ANOTHER_BOT,
  botDisplayName,
  isHumanSlug,
  readableBotName,
} from '../../shared/botDisplayName'
import {
  parseTeamMentions,
  teamMentionSpellings,
  type TeamMemberName,
} from '../../shared/teamRouting'

const NAME_CHAR = /[\p{L}\p{N}_-]/u

export type MentionTrigger = {
  start: number
  end: number
  query: string
  marker: '@' | '#'
  target: MentionTargetKind
}

export function mentionOptionId(listboxId: string, agentId: string): string {
  return `${listboxId}-option-${agentId}`
}

export type MentionTargetKind = 'agent' | 'team'

export type MentionSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'mention'
      text: string
      agentId: string
      displayName: string
      target: MentionTargetKind
    }

function endsAt(text: string, end: number): boolean {
  const next = text[end]
  return next === undefined || !NAME_CHAR.test(next)
}

export function findMentionTrigger(
  text: string,
  selectionStart: number,
  selectionEnd: number = selectionStart,
): MentionTrigger | null {
  if (selectionStart !== selectionEnd) return null
  if (selectionStart <= 0 || selectionStart > text.length) return null

  const lineStart = text.lastIndexOf('\n', selectionStart - 1) + 1
  if (text[lineStart] === '>') return null

  for (let at = selectionStart - 1; at >= lineStart; at -= 1) {
    const marker = text[at]
    if (marker !== '@' && marker !== '#') continue
    const before = at > 0 ? text[at - 1] : undefined
    if (before !== undefined && NAME_CHAR.test(before)) return null
    const query = text.slice(at + 1, selectionStart)
    if (/^\s/.test(query) || query.includes('\t')) return null
    return {
      start: at,
      end: selectionStart,
      query,
      marker,
      target: marker === '#' ? 'team' : 'agent',
    }
  }
  return null
}

function matchRank(member: TeamMemberName, needle: string): number {
  const display = member.displayName.trim().toLocaleLowerCase()
  const name = member.name.trim().toLocaleLowerCase()
  const id = member.id.toLocaleLowerCase()
  if (display.startsWith(needle)) return 0
  if (name.startsWith(needle) || id.startsWith(needle)) return 1
  if (display.includes(needle)) return 2
  if (name.includes(needle) || id.includes(needle)) return 3
  return -1
}

export function filterMentionMembers(
  members: readonly TeamMemberName[],
  query: string,
): TeamMemberName[] {
  if (query === '') return [...members]
  const needle = query.toLocaleLowerCase()
  const ranked: { member: TeamMemberName; rank: number }[] = []
  for (const member of members) {
    const rank = matchRank(member, needle)
    if (rank >= 0) ranked.push({ member, rank })
  }
  ranked.sort((a, b) => a.rank - b.rank)
  return ranked.map((entry) => entry.member)
}

export function formatMentionToken(
  member: TeamMemberName,
  members: readonly TeamMemberName[],
): string {
  const display = readableBotName(member.displayName) ?? readableBotName(member.name) ?? ''
  const usable = display.length > 0 && !/[\r\n]/.test(display)
  if (usable) {
    const lower = display.toLocaleLowerCase()
    const collides = members.some(
      (other) =>
        other.id !== member.id &&
        (other.id.toLocaleLowerCase() === lower ||
          other.name.trim().toLocaleLowerCase() === lower ||
          other.displayName.trim().toLocaleLowerCase() === lower),
    )
    if (!collides) {
      const parsed = parseTeamMentions(`@${display} `, members)
      if (parsed.length === 1 && parsed[0]?.agentId === member.id) return `@${display}`
    }
  }
  if (isHumanSlug(member.id)) return `@${member.id}`
  if (usable) return `@${display}`
  return `@${ANOTHER_BOT}`
}

export function formatTeamMentionToken(
  team: TeamMemberName,
  teams: readonly TeamMemberName[],
): string {
  const display = readableBotName(team.displayName) ?? readableBotName(team.name) ?? ''
  const usable = display.length > 0 && !/[\r\n]/.test(display)
  if (usable) {
    const lower = display.toLocaleLowerCase()
    const collides = teams.some(
      (other) =>
        other.id !== team.id &&
        (other.id.toLocaleLowerCase() === lower ||
          other.name.trim().toLocaleLowerCase() === lower ||
          other.displayName.trim().toLocaleLowerCase() === lower),
    )
    if (!collides) {
      const token = `#${display}`
      const parsed = tokenizeTeamMentions(token, [], teams)
      if (
        parsed.length === 1 &&
        parsed[0]?.kind === 'mention' &&
        parsed[0].agentId === team.id &&
        parsed[0].text === token
      ) {
        return token
      }
    }
  }
  if (isHumanSlug(team.id)) return `#${team.id}`
  if (usable) return `#${display}`
  return `#${team.id}`
}

type SpellingRow = {
  agentId: string
  target: MentionTargetKind
  displayName: string
  spelling: string
  lower: string
  marker: '@' | '#'
}

function buildSpellings(
  members: readonly TeamMemberName[],
  teams: readonly TeamMemberName[],
): SpellingRow[] {
  const rows: SpellingRow[] = []
  for (const member of members) {
    const displayName = botDisplayName(member.displayName, member.name)
    rows.push({
      agentId: member.id,
      target: 'agent',
      displayName,
      spelling: member.id,
      lower: member.id.toLocaleLowerCase(),
      marker: '@',
    })
    for (const value of [member.displayName, member.name]) {
      const spelling = value.trim()
      if (spelling) {
        rows.push({
          agentId: member.id,
          target: 'agent',
          displayName,
          spelling,
          lower: spelling.toLocaleLowerCase(),
          marker: '@',
        })
      }
    }
  }
  for (const row of teamMentionSpellings(teams)) {
    for (const marker of ['@', '#'] as const) {
      rows.push({
        agentId: row.team.id,
        target: 'team',
        displayName: row.displayName,
        spelling: row.spelling,
        lower: row.lower,
        marker,
      })
    }
  }
  return rows.sort((a, b) => b.spelling.length - a.spelling.length)
}

function matchSpellingAt(
  text: string,
  marker: '@' | '#',
  at: number,
  rows: readonly SpellingRow[],
): SpellingRow | null {
  for (const row of rows) {
    if (row.marker !== marker) continue
    const end = at + row.spelling.length
    if (end > text.length) continue
    if (text.slice(at, end).toLocaleLowerCase() !== row.lower) continue
    return endsAt(text, end) ? row : null
  }
  return null
}

function nextMentionMarker(text: string, pos: number, lineEnd: number): number {
  let next = -1
  for (const marker of ['@', '#']) {
    const at = text.indexOf(marker, pos)
    if (at < 0 || at >= lineEnd) continue
    if (next < 0 || at < next) next = at
  }
  return next
}

export function tokenizeTeamMentions(
  text: string,
  members: readonly TeamMemberName[],
  teams: readonly TeamMemberName[] = [],
): MentionSegment[] {
  if (!text) return []
  if (members.length === 0 && teams.length === 0) return [{ kind: 'text', text }]

  const rows = buildSpellings(members, teams)
  const segments: MentionSegment[] = []
  const pushText = (chunk: string) => {
    if (!chunk) return
    const last = segments.at(-1)
    if (last?.kind === 'text') last.text += chunk
    else segments.push({ kind: 'text', text: chunk })
  }

  let cursor = 0
  while (cursor < text.length) {
    const newline = text.indexOf('\n', cursor)
    const lineEnd = newline < 0 ? text.length : newline + 1
    if (text[cursor] === '>') {
      pushText(text.slice(cursor, lineEnd))
      cursor = lineEnd
      continue
    }

    let pos = cursor
    while (pos < lineEnd) {
      const at = nextMentionMarker(text, pos, lineEnd)
      if (at < 0) {
        pushText(text.slice(pos, lineEnd))
        break
      }
      const before = at > cursor ? text[at - 1] : undefined
      if (before !== undefined && NAME_CHAR.test(before)) {
        pushText(text.slice(pos, at + 1))
        pos = at + 1
        continue
      }
      const marker = text[at] as '@' | '#'
      const row = matchSpellingAt(text, marker, at + 1, rows)
      if (!row || at + 1 + row.spelling.length > lineEnd) {
        pushText(text.slice(pos, at + 1))
        pos = at + 1
        continue
      }
      if (at > pos) pushText(text.slice(pos, at))
      const end = at + 1 + row.spelling.length
      segments.push({
        kind: 'mention',
        text: text.slice(at, end),
        agentId: row.agentId,
        displayName: row.displayName,
        target: row.target,
      })
      pos = end
    }
    cursor = lineEnd
  }

  return segments
}

type MentionRange = { start: number; end: number }

type MentionEdit = { start: number; end: number; text: '' }

export function mentionRanges(segments: readonly MentionSegment[]): MentionRange[] {
  const ranges: MentionRange[] = []
  let at = 0
  for (const segment of segments) {
    if (segment.kind === 'mention') ranges.push({ start: at, end: at + segment.text.length })
    at += segment.text.length
  }
  return ranges
}

function withTrailingSpace(text: string, range: MentionRange): MentionEdit {
  const end = text[range.end] === ' ' ? range.end + 1 : range.end
  return { start: range.start, end, text: '' }
}

export function mentionDeletion(
  text: string,
  ranges: readonly MentionRange[],
  key: 'Backspace' | 'Delete',
  selectionStart: number,
  selectionEnd: number = selectionStart,
): MentionEdit | null {
  if (selectionStart === selectionEnd) {
    const caret = selectionStart
    const hit =
      key === 'Backspace'
        ? ranges.find(
            (range) =>
              (range.start < caret && caret <= range.end) ||
              (caret === range.end + 1 && text[range.end] === ' '),
          )
        : ranges.find((range) => range.start <= caret && caret < range.end)
    return hit ? withTrailingSpace(text, hit) : null
  }
  const from = Math.min(selectionStart, selectionEnd)
  const to = Math.max(selectionStart, selectionEnd)
  let start = from
  let end = to
  for (const range of ranges) {
    if (range.start < to && range.end > from) {
      start = Math.min(start, range.start)
      end = Math.max(end, range.end)
    }
  }
  return start === from && end === to ? null : { start, end, text: '' }
}

export function mentionCaretStep(
  ranges: readonly MentionRange[],
  key: 'ArrowLeft' | 'ArrowRight',
  caret: number,
): number | null {
  const hit =
    key === 'ArrowLeft'
      ? ranges.find((range) => range.start < caret && caret <= range.end)
      : ranges.find((range) => range.start <= caret && caret < range.end)
  if (!hit) return null
  return key === 'ArrowLeft' ? hit.start : hit.end
}

export function snapCaretOutOfMention(ranges: readonly MentionRange[], caret: number): number {
  const hit = ranges.find((range) => range.start < caret && caret < range.end)
  if (!hit) return caret
  return caret - hit.start < hit.end - caret ? hit.start : hit.end
}

type WordDirection = 'backward' | 'forward'

function mentionAtWord(
  text: string,
  ranges: readonly MentionRange[],
  direction: WordDirection,
  caret: number,
): MentionRange | undefined {
  let at = caret
  if (direction === 'backward') {
    while (at > 0 && !NAME_CHAR.test(text[at - 1] ?? '')) at -= 1
    return ranges.find((range) => range.start < at && at <= range.end)
  }
  while (at < text.length && !NAME_CHAR.test(text[at] ?? '')) at += 1
  return ranges.find((range) => range.start <= at && at < range.end)
}

export function mentionWordStep(
  text: string,
  ranges: readonly MentionRange[],
  direction: WordDirection,
  caret: number,
): number | null {
  const hit = mentionAtWord(text, ranges, direction, caret)
  if (!hit) return null
  return direction === 'backward' ? hit.start : hit.end
}

export function mentionWordDeletion(
  text: string,
  ranges: readonly MentionRange[],
  direction: WordDirection,
  caret: number,
): MentionEdit | null {
  const hit = mentionAtWord(text, ranges, direction, caret)
  if (!hit) return null
  const whole = withTrailingSpace(text, hit)
  if (direction === 'forward') {
    return { start: caret, end: caret === hit.start ? whole.end : hit.end, text: '' }
  }
  return { start: hit.start, end: caret === hit.end ? whole.end : caret, text: '' }
}
