import { FeatureMissingError, type Params, type Result } from '@chaeyn/classify-protocol'
import { nfc } from '../shared/nfc'
import { ClassifyServerCallError } from './server/client'
import { conversationSessionKey } from './server/roster'
import type {
  ArtifactListPage,
  ArtifactListQuery,
  ArtifactListResult,
  ArtifactListSupport,
  ListedArtifact,
} from '../shared/artifactList'

export type ArtifactListRoster = {
  bots: readonly { id: string; name: string }[]
  conversations: readonly { id: string; bot: string; kind: string; title: string | null }[]
}

export type ArtifactListDeps = {
  call(params: Params<'artifact.list'>): Promise<Result<'artifact.list'>>
  roster(): ArtifactListRoster
}

type Support = 'yes' | 'no'

export function createArtifactList(deps: ArtifactListDeps): {
  support(): Promise<ArtifactListSupport>
  list(query: ArtifactListQuery): Promise<ArtifactListResult>
} {
  let support: Support | null = null
  let probing: Promise<ArtifactListSupport> | null = null

  const probe = (): Promise<ArtifactListSupport> => {
    if (support !== null) return Promise.resolve(support)
    if (probing) return probing
    probing = deps
      .call({ limit: 1 })
      .then(() => {
        support = 'yes'
        return 'yes' as const
      })
      .catch((error: unknown) => {
        if (isMissingMethod(error)) {
          support = 'no'
          return 'no' as const
        }
        return 'unknown' as const
      })
      .finally(() => {
        probing = null
      })
    return probing
  }

  return {
    support: probe,
    async list(query) {
      const known = await probe()
      if (known === 'no') return { ok: false, missing: true }
      if (known !== 'yes') return { ok: false, missing: false }
      const conversationId = conversationFor(deps.roster(), query)
      if (query.sessionKey && conversationId === null) {
        return { ok: true, page: { artifacts: [], more: false } }
      }
      try {
        const result = await deps.call(paramsOf(query, conversationId))
        const page = pageOf(result, deps.roster())
        if (query.sessionKey && conversationId)
          return { ok: true, page: { ...page, conversationId } }
        return { ok: true, page }
      } catch (error) {
        if (isMissingMethod(error)) {
          support = 'no'
          return { ok: false, missing: true }
        }
        return { ok: false, missing: false }
      }
    },
  }
}

function conversationFor(roster: ArtifactListRoster, query: ArtifactListQuery): string | null {
  if (!query.sessionKey) return query.conversationId ?? null
  const conversation = roster.conversations.find(
    (candidate) => conversationSessionKey(candidate) === query.sessionKey,
  )
  return conversation?.id ?? null
}

function paramsOf(
  query: ArtifactListQuery,
  conversationId: string | null,
): Params<'artifact.list'> {
  return {
    ...(conversationId ? { conversationId } : {}),
    ...(query.botId ? { botId: query.botId } : {}),
    ...(query.limit ? { limit: query.limit } : {}),
    ...(query.before ? { before: query.before } : {}),
  }
}

function pageOf(result: Result<'artifact.list'>, roster: ArtifactListRoster): ArtifactListPage {
  const artifacts = result.artifacts.map((entry) => decorate(entry, roster))
  return result.next === undefined
    ? { artifacts, more: result.more }
    : { artifacts, more: result.more, next: result.next }
}

function decorate(
  entry: Result<'artifact.list'>['artifacts'][number],
  roster: ArtifactListRoster,
): ListedArtifact {
  const conversation = roster.conversations.find((candidate) => candidate.id === entry.conversation)
  return {
    ...entry,
    name: nfc(entry.name),
    conversationTitle: conversation ? titleOf(conversation, roster.bots) : entry.conversation,
    sessionKey: conversation ? conversationSessionKey(conversation) : null,
  }
}

function titleOf(
  conversation: ArtifactListRoster['conversations'][number],
  bots: ArtifactListRoster['bots'],
): string {
  if (conversation.kind === 'main') {
    return bots.find((bot) => bot.id === conversation.bot)?.name ?? conversation.bot
  }
  if (conversation.kind === 'team') return conversation.title ?? 'Team'
  return conversation.title ?? 'Conversation'
}

function isMissingMethod(error: unknown): boolean {
  if (error instanceof FeatureMissingError) return true
  if (!(error instanceof ClassifyServerCallError)) return false
  if (error.code === 'unavailable' && error.message.endsWith('is not available yet')) return true
  return error.code === 'not_found' && error.message.includes('is not in the fake')
}
