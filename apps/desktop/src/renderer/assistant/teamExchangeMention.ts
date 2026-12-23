import { isOwnerUserTurn, type Message } from '../../shared/assistant'
import type { TeamMemberName } from '../../shared/teamRouting'
import { formatMentionToken, tokenizeTeamMentions } from './teamMentions'

export type ExchangeMention = {
  recipient: TeamMemberName
  token: string
}

type ExchangeMessage = Pick<
  Message,
  | 'role'
  | 'text'
  | 'exchange'
  | 'senderId'
  | 'provenance'
  | 'senderKind'
  | 'senderIsOwner'
  | 'handoffInbound'
>

function senderAgentId(
  message: Pick<ExchangeMessage, 'senderId' | 'provenance'>,
  speakerAgentId: string | null | undefined,
): string | null {
  const fromSpeaker = speakerAgentId?.trim()
  if (fromSpeaker) return fromSpeaker
  const fromSenderId = message.senderId?.trim()
  if (fromSenderId) return fromSenderId
  const key = message.provenance?.sourceSessionKey
  const fromKey = key ? /^agent:([^:]+):/.exec(key)?.[1]?.trim() : undefined
  return fromKey || null
}

function mentionsAgent(
  text: string,
  recipientId: string,
  members: readonly TeamMemberName[],
  teams: readonly TeamMemberName[],
): boolean {
  return tokenizeTeamMentions(text, members, teams).some(
    (segment) =>
      segment.kind === 'mention' && segment.target === 'agent' && segment.agentId === recipientId,
  )
}

function leadsWithName(text: string, recipient: TeamMemberName): boolean {
  const start = text.trimStart().toLocaleLowerCase()
  for (const value of [recipient.displayName, recipient.name, recipient.id]) {
    const spelling = value.trim().toLocaleLowerCase()
    if (!spelling || !start.startsWith(spelling)) continue
    const rest = start.slice(spelling.length)
    if (rest === '' || rest.startsWith('님') || /^[\s,:]/.test(rest)) return true
  }
  return false
}

function recipientToken(
  recipient: TeamMemberName,
  members: readonly TeamMemberName[],
  teams: readonly TeamMemberName[],
): string | null {
  for (const token of [formatMentionToken(recipient, members), `@${recipient.id}`]) {
    const segments = tokenizeTeamMentions(token, members, teams)
    if (
      segments.length === 1 &&
      segments[0]?.kind === 'mention' &&
      segments[0].target === 'agent' &&
      segments[0].agentId === recipient.id &&
      segments[0].text === token
    ) {
      return token
    }
  }
  return null
}

export function exchangeRecipientMention(input: {
  teamThread: boolean | undefined
  message: ExchangeMessage
  speakerAgentId?: string | null
  members: readonly TeamMemberName[]
  teams?: readonly TeamMemberName[]
}): ExchangeMention | null {
  if (input.teamThread !== true) return null
  const { message, members } = input
  if (message.handoffInbound === true) return null
  if (isOwnerUserTurn(message)) return null
  if (message.role === 'user' && message.senderKind === 'human') return null
  const bots = message.exchange?.bots
  if (!bots || bots.length !== 2) return null
  const [first, second] = bots.map((id) => id.trim())
  if (!first || !second || first === second) return null
  const sender = senderAgentId(message, input.speakerAgentId)
  if (!sender) return null
  const recipientId = sender === first ? second : sender === second ? first : null
  if (!recipientId) return null
  const recipient = members.find((member) => member.id === recipientId)
  if (!recipient) return null
  const teams = input.teams ?? []
  if (mentionsAgent(message.text, recipient.id, members, teams)) return null
  if (leadsWithName(message.text, recipient)) return null
  const token = recipientToken(recipient, members, teams)
  if (!token) return null
  return { recipient, token }
}
