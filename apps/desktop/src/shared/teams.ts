import {
  isBotMessageEvent,
  isPersonFacingMessage,
  isSilentAssistantText,
  mainSessionKey,
  type Message,
} from './assistant'
import { stripInterSessionHeader, type TeamThreadEntry } from './teamRouting'
import { buildTeamSessionKey, parseTeamSessionKey, type BotTeam } from './teamModel'

export const SERVER_TEAM = 'classify-server'

export type ServerTeam = BotTeam & {
  backend: typeof SERVER_TEAM
  seatKeys?: Record<string, string>
}

type TeamRosterMember = { id: string; name: string }

export type SaveTeamInput = {
  id: string
  name: string
  coordinatorId: string
  memberIds: string[]
}

export type TeamResult = { ok: true } | { ok: false; error: string }

export function isServerTeam(group: BotTeam | null | undefined): group is ServerTeam {
  return group?.backend === SERVER_TEAM
}

export function seatSessionKey(agentId: string, team: string): string {
  return `agent:${agentId}:seat-${team}`
}

export function hasSeats(
  team: BotTeam | null | undefined,
): team is ServerTeam & { seatKeys: Record<string, string> } {
  return isServerTeam(team) && team.seatKeys !== undefined
}

export function teamMemberKey(team: BotTeam | null | undefined, agentId: string): string | null {
  if (hasSeats(team)) return team.seatKeys[agentId] ?? null
  return mainSessionKey(agentId)
}

export function teamMemberKeys(team: BotTeam | null | undefined): string[] {
  if (!team) return []
  return team.memberIds.flatMap((agentId) => {
    const key = teamMemberKey(team, agentId)
    return key ? [key] : []
  })
}

export function teamMemberModelKey(
  team: BotTeam | null | undefined,
  agentId: string,
): string | null {
  if (!isServerTeam(team)) return null
  if (agentId === team.coordinatorId) return team.sessionKey
  if (!hasSeats(team)) return null
  return team.seatKeys[agentId] ?? null
}

export function teamChatKeys(team: BotTeam | null | undefined): string[] {
  if (!team) return []
  if (!hasSeats(team)) return [team.sessionKey]
  return [team.sessionKey, ...Object.values(team.seatKeys)]
}

export function teamSessionKey(leader: string, conversation: string): string {
  if (parseTeamSessionKey(conversation)?.coordinatorId === leader) return conversation
  return buildTeamSessionKey(leader, conversation)
}

type Candidate = { botId: string; label: string; order: number }

function wordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char)
}

function quotedLine(line: string): boolean {
  return line.trimStart().startsWith('>')
}

function candidatesOf(members: readonly TeamRosterMember[]): Candidate[] {
  const candidates: Candidate[] = []
  members.forEach((member, order) => {
    ;[member.id, member.name].forEach((label, place) => {
      if (label.length === 0) return
      candidates.push({ botId: member.id, label: label.toLowerCase(), order: order * 2 + place })
    })
  })
  return candidates.sort((a, b) => b.label.length - a.label.length || a.order - b.order)
}

function matchAt(source: string, index: number, candidates: readonly Candidate[]) {
  const rest = source.slice(index).toLowerCase()
  for (const candidate of candidates) {
    if (!rest.startsWith(candidate.label)) continue
    const after = rest[candidate.label.length]
    if (after !== undefined && wordChar(after)) continue
    return { botId: candidate.botId, end: index + candidate.label.length }
  }
  return null
}

export function namedMembers(text: string, members: readonly TeamRosterMember[]): string[] {
  const candidates = candidatesOf(members)
  const found: string[] = []
  const add = (id: string) => {
    if (!found.includes(id)) found.push(id)
  }
  const lines = text.split('\n')
  if (!quotedLine(lines[0] ?? '')) {
    const started = matchAt(text, 0, candidates)
    const next = started === null ? undefined : text[started.end]
    if (started !== null && (next === ',' || next === ':')) add(started.botId)
  }
  for (const line of lines) {
    if (quotedLine(line)) continue
    let index = 0
    while (index < line.length) {
      const previous = index === 0 ? undefined : line[index - 1]
      if (line[index] !== '@' || (previous !== undefined && wordChar(previous))) {
        index += 1
        continue
      }
      const matched = matchAt(line, index + 1, candidates)
      if (matched === null) {
        index += 1
        continue
      }
      add(matched.botId)
      index = matched.end
    }
  }
  return found
}

const SAME_POST_MS = 5000

function visibleReply(message: Message): boolean {
  if (message.role !== 'assistant') return false
  if (message.failure) return true
  return !isSilentAssistantText(message.text) || message.attachments.length > 0
}

function botMessageParty(value: string | undefined): string | null {
  return value?.trim() || null
}

function botMessageSender(message: Message): string | null {
  return (
    botMessageParty(message.from) ??
    botMessageParty(message.senderId) ??
    botIdFromSessionKey(message.provenance?.sourceSessionKey) ??
    botMessageParty(message.senderName)
  )
}

function botMessageStamp(message: Message): number | string {
  return message.createdAt ?? message.timestamp
}

function sameBotMessage(teamRow: Message, seatRow: Message): boolean {
  const teamExchange = teamRow.exchange?.id
  const seatExchange = seatRow.exchange?.id
  if (teamExchange !== undefined && seatExchange !== undefined) {
    return teamExchange === seatExchange
  }
  return (
    botMessageSender(teamRow) === botMessageSender(seatRow) &&
    botMessageParty(teamRow.to) === botMessageParty(seatRow.to) &&
    stripInterSessionHeader(teamRow.text).trim() === stripInterSessionHeader(seatRow.text).trim() &&
    botMessageStamp(teamRow) === botMessageStamp(seatRow)
  )
}

export function mergeTeamThread(input: {
  team: Pick<BotTeam, 'id' | 'sessionKey' | 'coordinatorId' | 'memberIds'>
  members: readonly TeamRosterMember[]
  teamMessages: readonly Message[]
  memberMessages: Readonly<Record<string, readonly Message[]>>
  memberKeys?: Readonly<Record<string, string>>
  teamBotRecord?: boolean
}): TeamThreadEntry[] {
  const { team } = input
  const roster = input.members.filter((member) => team.memberIds.includes(member.id))
  const rows: (TeamThreadEntry & { rank: number; seq: number })[] = []
  let seq = 0
  for (const message of input.teamMessages) {
    if (input.teamBotRecord !== true && isBotMessageEvent(message)) continue
    if (message.planInput) continue
    const botReply =
      message.team?.conversation === team.id && message.provenance?.sourceTool === 'bot.message'
    rows.push({
      message,
      speakerAgentId: message.role === 'assistant' || message.draft ? team.coordinatorId : null,
      source: 'group',
      sessionKey: team.sessionKey,
      ...(botReply && message.team ? { postId: message.team.post } : {}),
      rank: 0,
      seq: seq++,
    })
  }
  const posts: { text: string; timestamp: number; postId: string }[] = []
  for (const agentId of team.memberIds) {
    const seat = input.memberKeys?.[agentId]
    const sessionKey = seat ?? mainSessionKey(agentId)
    let postId: string | null = null
    let seatPostId: string | null = null
    for (const message of input.memberMessages[agentId] ?? []) {
      if (message.planStep || message.planInput) continue
      const teamPost = message.team?.conversation === team.id ? message.team.post : null
      if (seat && teamPost) seatPostId = teamPost
      if (seat && message.draft) {
        const linkedPost = teamPost ?? seatPostId
        rows.push({
          message,
          speakerAgentId: agentId,
          source: 'direct',
          sessionKey,
          ...(linkedPost ? { postId: linkedPost } : {}),
          rank: 2,
          seq: seq++,
        })
        continue
      }
      if (message.team?.role === 'work' || message.team?.role === 'read') continue
      if (
        message.team &&
        message.team.conversation === team.id &&
        message.role === 'user' &&
        message.provenance?.sourceTool === 'bot.message'
      ) {
        rows.push({
          message: { ...message, role: 'assistant', provenance: undefined },
          speakerAgentId:
            message.senderId ??
            botIdFromSessionKey(message.provenance?.sourceSessionKey) ??
            agentId,
          source: 'direct',
          sessionKey,
          postId: message.team.post,
          rank: 2,
          seq: seq++,
        })
        continue
      }
      if (message.team) {
        if (message.role === 'user') postId = null
        if (message.planStep) continue
        if (message.team.conversation !== team.id || !visibleReply(message)) continue
        rows.push({
          message,
          speakerAgentId: agentId,
          source: 'direct',
          sessionKey,
          postId: message.team.post,
          rank: 2,
          seq: seq++,
        })
        continue
      }
      if (seat) {
        if (message.role === 'user' || !visibleReply(message)) continue
        rows.push({
          message,
          speakerAgentId: agentId,
          source: 'direct',
          sessionKey,
          rank: 2,
          seq: seq++,
        })
        continue
      }
      if (message.role === 'user') {
        postId = namedMembers(message.text, roster).includes(agentId) ? message.id : null
        if (!postId) continue
        const text = message.text
        const same = posts.find(
          (post) =>
            post.text === text && Math.abs(post.timestamp - message.timestamp) <= SAME_POST_MS,
        )
        if (same) {
          postId = same.postId
          continue
        }
        posts.push({ text, timestamp: message.timestamp, postId })
        rows.push({
          message,
          speakerAgentId: null,
          source: 'direct',
          sessionKey,
          postId,
          rank: 1,
          seq: seq++,
        })
        continue
      }
      if (!postId || !visibleReply(message)) continue
      rows.push({
        message,
        speakerAgentId: agentId,
        source: 'direct',
        sessionKey,
        postId,
        rank: 2,
        seq: seq++,
      })
    }
  }
  if (input.teamBotRecord === true) {
    const seatKeys = new Set(Object.values(input.memberKeys ?? {}))
    const teamBotRows = rows.filter(
      (row) =>
        row.source === 'group' &&
        isBotMessageEvent(row.message) &&
        !isPersonFacingMessage(row.message),
    )
    if (teamBotRows.length > 0 && seatKeys.size > 0) {
      const kept = rows.filter((row) => {
        if (row.source !== 'direct' || !seatKeys.has(row.sessionKey)) return true
        if (!isBotMessageEvent(row.message) || isPersonFacingMessage(row.message)) return true
        return !teamBotRows.some((teamRow) => sameBotMessage(teamRow.message, row.message))
      })
      rows.length = 0
      rows.push(...kept)
    }
  }
  return rows
    .sort((a, b) => a.message.timestamp - b.message.timestamp || a.rank - b.rank || a.seq - b.seq)
    .map(({ rank: _rank, seq: _seq, ...entry }) => entry)
}

function botIdFromSessionKey(key: string | undefined): string | null {
  return key === undefined ? null : (/^agent:([^:]+):/.exec(key)?.[1] ?? null)
}

export function withoutTeamTurns(messages: readonly Message[]): Message[] {
  const shown = new Set<string>()
  const fromBot = new Set<string>()
  for (const message of messages) {
    if (message.team && message.provenance?.sourceTool === 'bot.message')
      fromBot.add(message.team.post)
  }
  const result: Message[] = []
  for (const message of messages) {
    const team = message.team
    if (!team) {
      result.push(message)
      continue
    }
    if (shown.has(team.post)) continue
    shown.add(team.post)
    result.push({
      id: `team-answer:${team.post}`,
      role: 'system',
      text: '',
      timestamp: message.timestamp,
      attachments: [],
      error: false,
      tool: null,
      teamAnswer: team,
      ...(fromBot.has(team.post) ? { teamAnswerFor: true } : {}),
    })
  }
  return result
}

export function teamTurnIds(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) if (message.team?.turn) ids.add(message.team.turn)
  return ids
}

export function parseSaveTeamInput(raw: unknown): SaveTeamInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  const { id, name, coordinatorId, memberIds } = value
  if (typeof id !== 'string' || id === '') return null
  if (typeof name !== 'string' || name.trim() === '') return null
  if (typeof coordinatorId !== 'string' || coordinatorId === '') return null
  if (!Array.isArray(memberIds) || !memberIds.every((member) => typeof member === 'string')) {
    return null
  }
  return { id, name: name.trim(), coordinatorId, memberIds }
}
