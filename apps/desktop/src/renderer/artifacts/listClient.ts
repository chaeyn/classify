import type {
  ArtifactListApi,
  ArtifactListQuery,
  ArtifactListResult,
  ArtifactListSupport,
  ListedArtifact,
} from '../../shared/artifactList'
import { isFake } from '../assistant/demoMode'

const MEDIA_REPORT = 'a'.repeat(64)
const MEDIA_DIAGRAM = 'b'.repeat(64)
const MEDIA_NOTES = 'c'.repeat(64)
const MEDIA_KOREAN = 'd'.repeat(64)

export const PREVIEW_ARTIFACTS: readonly ListedArtifact[] = [
  {
    media: MEDIA_REPORT,
    name: 'weekly-report.html',
    type: 'text/html',
    size: 2400,
    conversation: 'conv-weekly',
    message: 'msg-report',
    sender: { kind: 'bot', id: 'chief' },
    time: '2026-11-20T15:04:05.000Z',
    conversationTitle: 'Weekly plan',
    sessionKey: 'agent:chief:main',
  },
  {
    media: MEDIA_DIAGRAM,
    name: 'diagram.svg',
    type: 'image/svg+xml',
    size: 860,
    conversation: 'conv-weekly',
    message: 'msg-diagram',
    sender: { kind: 'bot', id: 'chief' },
    time: '2026-11-18T15:04:05.000Z',
    conversationTitle: 'Weekly plan',
    sessionKey: 'agent:chief:main',
  },
  {
    media: MEDIA_NOTES,
    name: 'notes.md',
    type: 'text/markdown',
    size: 1280,
    conversation: 'conv-battery',
    message: 'msg-notes',
    sender: { kind: 'user' },
    time: '2026-11-12T15:04:05.000Z',
    conversationTitle: 'Battery recycling',
    sessionKey: 'agent:research:main',
  },
  {
    media: MEDIA_KOREAN,
    name: '노트-검색어-각도.md',
    type: 'text/markdown',
    size: 640,
    conversation: 'conv-notes',
    message: 'msg-korean',
    sender: { kind: 'bot', id: 'chief' },
    time: '2026-11-21T15:04:05.000Z',
    conversationTitle: 'Search notes',
    sessionKey: 'agent:notes:main',
  },
]

export type ArtifactListSource = {
  support(): Promise<ArtifactListSupport>
  list(query: ArtifactListQuery): Promise<ArtifactListResult>
}

export function filterListedArtifacts(
  rows: readonly ListedArtifact[],
  query: ArtifactListQuery,
): ListedArtifact[] {
  return rows.filter((entry) => {
    if (query.sessionKey && entry.sessionKey !== query.sessionKey) return false
    if (query.conversationId && entry.conversation !== query.conversationId) return false
    if (query.botId && entry.sender.kind === 'bot' && entry.sender.id !== query.botId) return false
    if (query.botId && entry.sender.kind !== 'bot') return false
    return true
  })
}

let support: ArtifactListSupport = 'unknown'
let inflight: Promise<void> | null = null
let override: ArtifactListSource | null = null
let watched = false
let connectedProbe = false
const listeners = new Set<() => void>()

function publish(next: ArtifactListSupport): void {
  if (next === support) return
  support = next
  for (const listener of listeners) listener()
}

export function artifactListSupport(): ArtifactListSupport {
  return support
}

export function subscribeArtifactList(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function resetArtifactListClient(): void {
  support = 'unknown'
  inflight = null
  override = null
  watched = false
  connectedProbe = false
  for (const listener of listeners) listener()
}

export function installArtifactListSource(source: ArtifactListSource | null): void {
  override = source
  support = 'unknown'
  inflight = null
}

function isPreview(): boolean {
  return (
    typeof window !== 'undefined' && isFake(new URLSearchParams(window.location.search).get('fake'))
  )
}

function previewSource(): ArtifactListSource {
  return {
    support: () => Promise.resolve('yes'),
    list: (query) => {
      const conversationId = query.sessionKey
        ? PREVIEW_ARTIFACTS.find((entry) => entry.sessionKey === query.sessionKey)?.conversation
        : undefined
      return Promise.resolve({
        ok: true,
        page: {
          artifacts: filterListedArtifacts(PREVIEW_ARTIFACTS, query),
          more: false,
          ...(conversationId ? { conversationId } : {}),
        },
      })
    },
  }
}

function bridgeSource(api: ArtifactListApi): ArtifactListSource {
  return {
    support: async () => (await api.support()).support,
    list: (query) => api.list(query),
  }
}

function currentSource(): ArtifactListSource | null {
  if (override) return override
  if (isPreview()) return previewSource()
  const api = window.classify?.artifactList
  return api ? bridgeSource(api) : null
}

function watchConnection(): void {
  if (watched || typeof window === 'undefined') return
  const server = window.classify?.connection?.classifyServer
  if (!server?.onChange) return
  watched = true
  server.onChange((view) => {
    if (view.status.kind !== 'connected') {
      connectedProbe = false
      return
    }
    if (support !== 'unknown' || connectedProbe) return
    connectedProbe = true
    ensureArtifactListSupport()
  })
}

export function ensureArtifactListSupport(): void {
  watchConnection()
  if (isPreview() && override === null) {
    publish('yes')
    return
  }
  if (support !== 'unknown' || inflight) return
  const source = currentSource()
  if (!source) {
    publish('no')
    return
  }
  inflight = source
    .support()
    .then((next) => {
      if (next === 'yes' || next === 'no') publish(next)
    })
    .catch(() => undefined)
    .finally(() => {
      inflight = null
    })
}

type LoadedArtifactPage = {
  artifacts: ListedArtifact[]
  conversationId?: string
}

export async function loadArtifactPage(query: ArtifactListQuery): Promise<LoadedArtifactPage> {
  ensureArtifactListSupport()
  const source = currentSource()
  if (!source || artifactListSupport() === 'no') return { artifacts: [] }
  try {
    const result = await source.list(query)
    if (!result.ok) {
      if (result.missing) publish('no')
      return { artifacts: [] }
    }
    publish('yes')
    const conversationId = result.page.conversationId
    return {
      artifacts: result.page.artifacts,
      ...(typeof conversationId === 'string' ? { conversationId } : {}),
    }
  } catch {
    return { artifacts: [] }
  }
}

export async function loadArtifactList(query: ArtifactListQuery): Promise<ListedArtifact[]> {
  return (await loadArtifactPage(query)).artifacts
}
