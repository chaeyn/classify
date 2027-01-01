import {
  mainSessionKey,
  type Agent,
  type AssistantIndex,
  type Routine,
  type Session,
} from '../../shared/assistant'
import type { ClassifyServerStatus } from '../../shared/connection'
import type { Conversation } from '@chaeyn/classify-protocol'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'
import type { ServerRoster } from './client'
import type { CachedRoster } from './roster-cache'

export function withSeatConversations(conversations: readonly Conversation[]): Conversation[] {
  const seats: Conversation[] = []
  for (const team of conversations) {
    if (team.kind !== 'team') continue
    for (const seat of team.seats ?? []) {
      seats.push({
        id: seat.conversation,
        bot: seat.bot,
        kind: 'seat',
        team: team.id,
        title: null,
        model: seat.model ?? null,
        effort: seat.effort ?? null,
        permission: null,
        lastSeq: 0,
        readSeq: 0,
        unread: 0,
      })
    }
  }
  return seats.length === 0 ? [...conversations] : [...conversations, ...seats]
}

export function serverAgents({ bots, conversations }: ServerRoster): Agent[] {
  const unread = new Map<string, number>()
  for (const conversation of conversations) {
    if (conversation.kind !== 'main') continue
    unread.set(conversation.bot, (unread.get(conversation.bot) ?? 0) + conversation.unread)
  }
  return bots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    emoji: bot.appearance.emoji ?? null,
    title: bot.appearance.role ?? null,
    isDefault: false,
    status: 'idle',
    unread: unread.get(bot.id) ?? 0,
    activity: null,
    ...(bot.handoff ? { handoff: bot.handoff } : {}),
    ...(bot.handoffCountdown === false ? { handoffCountdown: false as const } : {}),
    ...(bot.builtIn ? { builtIn: bot.builtIn } : {}),
  }))
}

export function conversationSessionKey(conversation: {
  id: string
  bot: string
  kind: string
  team?: string
}): string | null {
  if (conversation.kind === 'main') return mainSessionKey(conversation.bot)
  if (conversation.kind === 'team') return teamSessionKey(conversation.bot, conversation.id)
  if (conversation.kind === 'seat' && conversation.team) {
    return seatSessionKey(conversation.bot, conversation.team)
  }
  return null
}

export function serverSessions({ bots, conversations }: ServerRoster): Session[] {
  return conversations.flatMap((conversation) => {
    const bot = bots.find((candidate) => candidate.id === conversation.bot)
    const key = conversation.kind === 'seat' ? null : conversationSessionKey(conversation)
    if (!bot || !key) return []
    return [
      {
        key,
        agentId: bot.id,
        title: conversation.kind === 'main' ? bot.name : (conversation.title ?? 'Team'),
        preview: conversation.preview ?? '',
        updatedAt: Date.parse(conversation.lastAt ?? bot.createdAt),
        unread: conversation.unread > 0,
        unreadCount: conversation.unread,
        readThrough: null,
        readSeq: conversation.readSeq,
        ...(conversation.replySuggest === false ? { replySuggest: false as const } : {}),
        running: false,
        briefing: false,
      },
    ]
  })
}

export function serverTeams({ bots, conversations }: ServerRoster): ServerTeam[] {
  const known = new Set(bots.map((bot) => bot.id))
  return conversations.flatMap((conversation) => {
    const members = conversation.members
    if (conversation.kind !== 'team' || !members || !known.has(conversation.bot)) return []
    const memberIds = [
      conversation.bot,
      ...members.map((member) => member.bot).filter((id) => id !== conversation.bot),
    ].filter((id) => known.has(id))
    const at = Date.parse(conversation.lastAt ?? '') || 0
    const seatKeys = conversation.seats
      ? Object.fromEntries(
          conversation.seats
            .filter((seat) => known.has(seat.bot))
            .map((seat) => [seat.bot, seatSessionKey(seat.bot, conversation.id)]),
        )
      : undefined
    return [
      {
        id: conversation.id,
        name: conversation.title ?? 'Team',
        coordinatorId: conversation.bot,
        memberIds,
        sessionKey: teamSessionKey(conversation.bot, conversation.id),
        createdAt: at,
        updatedAt: at,
        backend: SERVER_TEAM,
        ...(seatKeys ? { seatKeys } : {}),
      },
    ]
  })
}

export function serverUnreadTotal(
  roster: ServerRoster,
  hidden: ReadonlySet<string> = new Set(),
): number {
  return serverSessions(roster).reduce((sum, session) => {
    if (session.unreadCount === 0) return sum
    if (hidden.has(session.agentId) && session.key === mainSessionKey(session.agentId)) return sum
    return sum + session.unreadCount
  }, 0)
}

type ServerIndex = {
  index: AssistantIndex
  unread: number
}

export function serverIndex(
  roster: ServerRoster,
  server: ClassifyServerStatus = { kind: 'off' },
  routines: readonly Routine[] = [],
  dataId?: string,
  hidden: ReadonlySet<string> = new Set(),
  cached = false,
): ServerIndex {
  const known = new Set(roster.bots.map((bot) => bot.id))
  const teams = serverTeams(roster)
  return {
    index: {
      agents: serverAgents(roster),
      sessions: serverSessions(roster),
      routines: routines.filter(
        (routine) => routine.agentId !== null && known.has(routine.agentId),
      ),
      ...(server.kind === 'off' ? {} : { serverPaired: true, server }),
      ...(server.kind !== 'off' && dataId ? { serverDataId: dataId } : {}),
      ...(teams.length > 0 ? { serverTeams: teams } : {}),
      ...(cached ? { rosterCached: true } : {}),
    },
    unread: serverUnreadTotal(roster, hidden),
  }
}

export function cachedServerIndex(
  cached: CachedRoster,
  server: ClassifyServerStatus = { kind: 'off' },
  dataId?: string,
): ServerIndex {
  const status: ClassifyServerStatus = server.kind === 'connected' ? { kind: 'connecting' } : server
  const agents = cached.bots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    emoji: null,
    title: null,
    isDefault: false,
    status: 'idle' as const,
    unread: 0,
    activity: null,
  }))
  const sessions = cached.bots.flatMap((bot) => {
    const key = mainSessionKey(bot.id)
    return [
      {
        key,
        agentId: bot.id,
        title: bot.name,
        preview: '',
        updatedAt: 0,
        unread: false,
        unreadCount: 0,
        readThrough: null,
        readSeq: 0,
        running: false,
        briefing: false,
      },
    ]
  })
  const teams: ServerTeam[] = cached.teams.map((team) => {
    const sessionKey = teamSessionKey(team.coordinatorId, team.id)
    sessions.push({
      key: sessionKey,
      agentId: team.coordinatorId,
      title: team.name,
      preview: '',
      updatedAt: 0,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      readSeq: 0,
      running: false,
      briefing: false,
    })
    return {
      id: team.id,
      name: team.name,
      coordinatorId: team.coordinatorId,
      memberIds: [...team.memberIds],
      sessionKey,
      createdAt: 0,
      updatedAt: 0,
      backend: SERVER_TEAM,
    }
  })
  return {
    index: {
      agents,
      sessions,
      routines: [],
      ...(status.kind === 'off' ? {} : { serverPaired: true, server: status }),
      ...(status.kind !== 'off' && dataId ? { serverDataId: dataId } : {}),
      ...(teams.length > 0 ? { serverTeams: teams } : {}),
      rosterCached: true,
    },
    unread: 0,
  }
}
