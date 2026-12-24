import { isSilentAssistantText, mainSessionKey, type Message } from './assistant'
import { readableBotName } from './botDisplayName'
import type { BotTeam } from './teamModel'

export type TeamMemberName = {
  id: string
  name: string
  displayName: string
}

export function hidesTeamRoutingRow(event: Message['teamRouting']): boolean {
  return event?.op === 'learn'
}

type TeamMention = {
  agentId: string
  index: number
  via: 'id' | 'name' | 'leading-name'
}

type TeamRoute =
  | { kind: 'coordinator'; sessionKey: string }
  | { kind: 'direct'; targets: { agentId: string; sessionKey: string }[] }

const NAME_CHAR = /[\p{L}\p{N}_-]/u

function endsAt(text: string, end: number): boolean {
  const next = text[end]
  return next === undefined || !NAME_CHAR.test(next)
}

function spellings(members: readonly TeamMemberName[]) {
  const rows: { agentId: string; spelling: string; via: 'id' | 'name' }[] = []
  for (const member of members) {
    rows.push({ agentId: member.id, spelling: member.id, via: 'id' })
    for (const value of [member.displayName, member.name]) {
      const spelling = value.trim()
      if (spelling) rows.push({ agentId: member.id, spelling, via: 'name' })
    }
  }
  return rows.sort((a, b) => b.spelling.length - a.spelling.length)
}

function matchAt(text: string, at: number, rows: ReturnType<typeof spellings>) {
  for (const row of rows) {
    const end = at + row.spelling.length
    const slice = text.slice(at, end)
    if (slice.toLocaleLowerCase() === row.spelling.toLocaleLowerCase() && endsAt(text, end)) {
      return row
    }
  }
  return null
}

export function parseTeamMentions(text: string, members: readonly TeamMemberName[]): TeamMention[] {
  const rows = spellings(members)
  const found: TeamMention[] = []
  const seen = new Set<string>()
  const add = (mention: TeamMention) => {
    if (seen.has(mention.agentId)) return
    seen.add(mention.agentId)
    found.push(mention)
  }
  const start = text.length - text.trimStart().length
  if (text[start] !== '@') {
    const leading = matchAt(text, start, rows)
    if (leading) add({ agentId: leading.agentId, index: start, via: 'leading-name' })
  }
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    const before = at > 0 ? text[at - 1] : undefined
    if (before !== undefined && NAME_CHAR.test(before)) continue
    const row = matchAt(text, at + 1, rows)
    if (row) add({ agentId: row.agentId, index: at, via: row.via })
  }
  return found.sort((a, b) => a.index - b.index)
}

type TeamMentionSpelling<T extends TeamMemberName = TeamMemberName> = {
  team: T
  displayName: string
  spelling: string
  lower: string
}

function teamDisplayName(team: TeamMemberName): string {
  return readableBotName(team.displayName) ?? readableBotName(team.name) ?? team.id.trim()
}

export function teamMentionSpellings<T extends TeamMemberName>(
  teams: readonly T[],
): TeamMentionSpelling<T>[] {
  const rows: TeamMentionSpelling<T>[] = []
  for (const team of teams) {
    const displayName = teamDisplayName(team)
    for (const value of [team.id, team.displayName, team.name]) {
      const spelling = value.trim()
      if (!spelling) continue
      rows.push({
        team,
        displayName,
        spelling,
        lower: spelling.toLocaleLowerCase(),
      })
    }
  }
  return rows.sort((a, b) => b.spelling.length - a.spelling.length)
}

function matchTeamMentionAt<T extends TeamMemberName>(
  text: string,
  start: number,
  lineEnd: number,
  rows: readonly TeamMentionSpelling<T>[],
): TeamMentionSpelling<T> | null {
  for (const row of rows) {
    const end = start + row.spelling.length
    if (end > lineEnd) continue
    if (text.slice(start, end).toLocaleLowerCase() !== row.lower) continue
    return endsAt(text, end) ? row : null
  }
  return null
}

export function findTeamMention<T extends TeamMemberName>(
  text: string,
  teams: readonly T[],
): T | null {
  if (teams.length === 0 || !text.includes('#')) return null
  const rows = teamMentionSpellings(teams)
  if (rows.length === 0) return null
  let cursor = 0
  while (cursor < text.length) {
    const newline = text.indexOf('\n', cursor)
    const lineEnd = newline < 0 ? text.length : newline + 1
    if (text[cursor] === '>') {
      cursor = lineEnd
      continue
    }
    let pos = cursor
    while (pos < lineEnd) {
      const at = text.indexOf('#', pos)
      if (at < 0 || at >= lineEnd) break
      const before = at > cursor ? text[at - 1] : undefined
      if (before !== undefined && NAME_CHAR.test(before)) {
        pos = at + 1
        continue
      }
      const matched = matchTeamMentionAt(text, at + 1, lineEnd, rows)
      if (matched) return matched.team
      pos = at + 1
    }
    cursor = lineEnd
  }
  return null
}

export function routeTeamPost(
  group: Pick<BotTeam, 'sessionKey' | 'memberIds'>,
  members: readonly TeamMemberName[],
  text: string,
): TeamRoute {
  const inGroup = members.filter((member) => group.memberIds.includes(member.id))
  const unquoted = text.replace(/^>.*$/gm, (line) => ' '.repeat(line.length))
  const mentions = parseTeamMentions(unquoted, inGroup)
  if (mentions.length === 0) return { kind: 'coordinator', sessionKey: group.sessionKey }
  return {
    kind: 'direct',
    targets: mentions.map(({ agentId }) => ({ agentId, sessionKey: mainSessionKey(agentId) })),
  }
}

const GROUP_PREAMBLE_RE = /^\[(?:Classify|Maru) group:\s*.+\]$/
const DIRECT_MARKER_RE = /^\[(?:Classify|Maru) group direct: group-(\S+) post=(\S+)\]$/
const DIRECT_GROUP_NAME_RE = /^The user addressed you by name in the group chat "([^"]+)"\./
const USER_MESSAGE_LINE = 'User message:'

function normalizeNewlines(text: string): string {
  return text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text
}

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return (newline < 0 ? text : text.slice(0, newline)).trim()
}

function textAfterUserMessageLine(text: string): string {
  const lines = text.split('\n')
  const body = lines.indexOf(USER_MESSAGE_LINE)
  return body < 0 ? '' : lines.slice(body + 1).join('\n')
}

export function withDirectTeamPreamble(
  group: Pick<BotTeam, 'id' | 'name'>,
  members: readonly TeamMemberName[],
  postId: string,
  userText: string,
): string {
  const roster = members.map((member) => `- ${member.id} (${member.displayName})`)
  return [
    `[Classify group direct: group-${group.id} post=${postId}]`,
    `The user addressed you by name in the group chat "${group.name}". Answer in your own words; Classify posts your reply in the group thread as your message. Do not relay it with sessions_send.`,
    'Members:',
    ...roster,
    USER_MESSAGE_LINE,
    userText,
  ].join('\n')
}

export function readDirectTeamMarker(
  text: string,
): { slug: string; postId: string; userText: string } | null {
  const normalized = normalizeNewlines(text)
  const match = DIRECT_MARKER_RE.exec(firstLine(normalized))
  if (!match?.[1] || !match[2]) return null
  return { slug: match[1], postId: match[2], userText: textAfterUserMessageLine(normalized) }
}

export function stripTeamPostPreamble(text: string): string {
  const normalized = normalizeNewlines(text)
  const direct = readDirectTeamMarker(normalized)
  if (direct) return direct.userText
  if (!GROUP_PREAMBLE_RE.test(firstLine(normalized))) return text
  return textAfterUserMessageLine(normalized)
}

export function readDirectTeamName(text: string): string | null {
  const normalized = normalizeNewlines(text)
  const lines = normalized.split('\n')
  if (!DIRECT_MARKER_RE.test(lines[0]?.trim() ?? '')) return null
  const match = DIRECT_GROUP_NAME_RE.exec(lines[1]?.trim() ?? '')
  return match?.[1]?.trim() || null
}

export function stripTeamPreamble(text: string): string {
  const normalized = normalizeNewlines(text)
  const newline = normalized.indexOf('\n')
  if (newline < 0) return text
  const first = normalized.slice(0, newline).trim()
  const direct = readDirectTeamMarker(normalized)
  if (direct) {
    const lines = normalized.split('\n')
    return lines.includes(USER_MESSAGE_LINE) ? direct.userText : lines.slice(1).join('\n')
  }
  if (!GROUP_PREAMBLE_RE.test(first)) return text
  const lines = normalized.split('\n')
  const body = lines.indexOf(USER_MESSAGE_LINE)
  return body >= 0 ? lines.slice(body + 1).join('\n') : lines.slice(1).join('\n')
}

function isVisibleDirectReply(message: Message): boolean {
  if (message.role !== 'assistant') return false
  if (message.failure) return true
  return !isSilentAssistantText(message.text) || message.attachments.length > 0
}

export function hasLeadingMidTurnReplies(messages: readonly Message[]): boolean {
  for (const message of messages) {
    if (message.role === 'user') return false
    if (isVisibleDirectReply(message)) return true
  }
  return false
}

export type TeamThreadEntry = {
  message: Message
  speakerAgentId: string | null
  source: 'group' | 'direct'
  sessionKey: string
  postId?: string
}

type Collected = TeamThreadEntry & { rank: 0 | 1 | 2; seq: number }

export function mergeLocalTeamThread(input: {
  group: Pick<BotTeam, 'id' | 'sessionKey' | 'coordinatorId' | 'memberIds'>
  groupMessages: readonly Message[]
  memberMessages: Readonly<Record<string, readonly Message[]>>
  includeOrphanReplies?: boolean | ReadonlySet<string>
}): TeamThreadEntry[] {
  const { group } = input
  const rows: Collected[] = []
  let seq = 0
  const directReplies = new Set<string>()
  const posts = new Map<string, Collected>()

  const allowsOrphans = (agentId: string): boolean => {
    const setting = input.includeOrphanReplies
    if (setting === undefined) return true
    return typeof setting === 'boolean' ? setting : setting.has(agentId)
  }

  for (const agentId of group.memberIds) {
    const messages = input.memberMessages[agentId] ?? []
    const sessionKey = mainSessionKey(agentId)
    let sawUser = false
    let postId: string | null = null
    const orphanFallback = allowsOrphans(agentId)
    for (const message of messages) {
      if (message.role === 'user') {
        sawUser = true
        const marker = readDirectTeamMarker(message.text)
        postId = marker?.slug === group.id ? marker.postId : null
        if (!marker || !postId) continue
        const earlier = posts.get(postId)
        if (earlier && earlier.message.timestamp <= message.timestamp) continue
        posts.set(postId, {
          message: { ...message, text: marker.userText },
          speakerAgentId: null,
          source: 'direct',
          sessionKey,
          postId,
          rank: 1,
          seq: seq++,
        })
        continue
      }
      if (!isVisibleDirectReply(message)) continue
      if (postId) {
        if (message.text.trim()) directReplies.add(`${agentId}\n${message.text.trim()}`)
        rows.push({
          message,
          speakerAgentId: agentId,
          source: 'direct',
          sessionKey,
          postId,
          rank: 2,
          seq: seq++,
        })
      } else if (!sawUser && orphanFallback) {
        if (message.text.trim()) directReplies.add(`${agentId}\n${message.text.trim()}`)
        rows.push({
          message,
          speakerAgentId: agentId,
          source: 'direct',
          sessionKey,
          rank: 2,
          seq: seq++,
        })
      }
    }
  }

  const groupRows: Collected[] = []
  for (const message of input.groupMessages) {
    const relayed = relayedFrom(message)
    if (relayed && directReplies.has(`${relayed.agentId}\n${relayed.body}`)) continue
    groupRows.push({
      message,
      speakerAgentId:
        message.role === 'assistant' ? group.coordinatorId : (relayed?.agentId ?? null),
      source: 'group',
      sessionKey: group.sessionKey,
      rank: 0,
      seq: groupRows.length,
    })
  }

  return [...groupRows, ...posts.values(), ...rows]
    .sort((a, b) => a.message.timestamp - b.message.timestamp || a.rank - b.rank || a.seq - b.seq)
    .map(({ rank: _rank, seq: _seq, ...entry }) => entry)
}

function relayedFrom(message: Message): { agentId: string; body: string } | null {
  if (message.role !== 'user') return null
  const source = message.provenance?.sourceSessionKey ?? headerSource(message.text)
  const agentId = source ? /^agent:([^:]+):/.exec(source)?.[1] : undefined
  if (!agentId) return null
  return { agentId, body: stripInterSessionHeader(message.text) }
}

function headerSource(text: string): string | undefined {
  if (!text.trimStart().startsWith('[Inter-session message]')) return undefined
  return /\bsourceSession=([^\s\]]+)/.exec(text)?.[1]
}

export function stripInterSessionHeader(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith('[Inter-session message]')) return trimmed
  return trimmed.split('\n').slice(1).join('\n').trim() || trimmed
}
