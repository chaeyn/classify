import { createContext } from 'react'
import type { Message, RunFailure, VoiceCallRecapTeam } from '../../shared/assistant'
import type { TeamMemberName } from '../../shared/teamRouting'
import type { ReadAloud } from '../voice/readAloud'
import type { ArtifactVersions } from './artifactVersions'
import type { MessageTargets } from './messages'
import type { SessionReactions } from './reactions'
import { formatDateTime } from '../i18n'

export const EMPTY_MENTION_MEMBERS: readonly TeamMemberName[] = []

export type MentionTarget = { kind: 'agent' | 'team'; id: string }

export const EMPTY_ARTIFACT_VERSIONS: ArtifactVersions = new Map()

export type MessageActions = {
  senderName(message: Message): string
  speakerAgentId?(message: Message): string | null
  reply(message: Message, sender?: string): void
  edit(message: Message): void
  regenerate(message: Message): void
  resend?(message: Message): void
  discardFailed?(message: Message): void
  retryFailed?(failure: RunFailure): void
  react(message: Message, emoji: string): void
  targets: MessageTargets
  reactions: SessionReactions
}

export type JumpHighlight = { quote: string; occurrence: number }

export type ThreadServices = {
  actions: MessageActions | null
  compactDirectActions?: boolean
  teamThread?: boolean
  recapTeam?: VoiceCallRecapTeam
  mentionMembers: readonly TeamMemberName[]
  mentionTeams: readonly TeamMemberName[]
  openMention?(target: MentionTarget): void
  artifactVersions: ArtifactVersions
  visible?: boolean
  readAloud?: ReadAloud | null
  jumpTo(messageId: string, highlight?: JumpHighlight, behavior?: ScrollBehavior): void
  sourceSender?(messageId: string): string | null
  announce(text: string): void
  openMessageMenu?(messageId: string): void
  closeMessageMenu?(messageId: string): void
}

export const ThreadContext = createContext<ThreadServices>({
  actions: null,
  compactDirectActions: false,
  teamThread: false,
  mentionMembers: EMPTY_MENTION_MEMBERS,
  mentionTeams: EMPTY_MENTION_MEMBERS,
  artifactVersions: EMPTY_ARTIFACT_VERSIONS,
  jumpTo: () => undefined,
  announce: () => undefined,
})

export const LoadedContext = createContext<(messageId: string) => boolean>(() => false)

export const MESSAGE_SHORTCUTS = 'R C Shift+C E G J +'

export function formatFullDate(timestamp: number): string {
  return formatDateTime(timestamp, { dateStyle: 'full', timeStyle: 'short' }).replace(
    /[\u202f\u00a0]/g,
    ' ',
  )
}
