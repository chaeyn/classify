import type { DocumentRecord } from '@chaeyn/classify-protocol'
import { nfc } from './nfc'

const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const WIKI = /(!?)\[\[([^[\]\n]+)\]\]/g
const DOCUMENT_LINK =
  /(!?)\[([^\]]*)\]\(maru:\/\/document\/([A-Za-z0-9][A-Za-z0-9._:-]*)(#[^)\s]*)?\)/g

export type LinkTarget = {
  readonly id: string
  readonly title: string
  readonly aliases: readonly string[]
}

export type CachedDocument = {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly parent: string | null
  readonly updated: string
  readonly trashed: boolean
  readonly props: unknown
}

export type DocumentSearchHit = {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly snippet: string
  readonly updated: string
}

export type DocumentBacklink = {
  readonly id: string
  readonly title: string
  readonly kind: 'link' | 'embed' | 'relation' | 'mention'
  readonly snippet: string
}

export type DocumentBacklinkAnswer = {
  readonly links: readonly DocumentBacklink[]
  readonly mentions: readonly DocumentBacklink[]
}

type TitleMatch =
  | { readonly status: 'one'; readonly id: string }
  | { readonly status: 'many'; readonly ids: readonly string[] }
  | { readonly status: 'none' }

function aliasesOf(props: unknown): readonly string[] {
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return []
  const value = (props as { aliases?: unknown }).aliases
  if (typeof value === 'string') return value.length > 0 ? [nfc(value)] : []
  if (!Array.isArray(value)) return []
  const aliases: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) aliases.push(nfc(item))
  }
  return aliases
}

export function linkTargetsFrom(
  documents: readonly DocumentRecord[],
  titleOf: (id: string) => string,
): LinkTarget[] {
  const targets: LinkTarget[] = []
  for (const document of documents) {
    if (document.trashedAt !== null) continue
    targets.push({
      id: document.id,
      title: nfc(titleOf(document.id)),
      aliases: aliasesOf(document.props),
    })
  }
  return targets
}

export function matchTitle(title: string, documents: readonly LinkTarget[]): TitleMatch {
  const wanted = nfc(title).trim()
  if (wanted.length === 0) return { status: 'none' }
  const folded = wanted.toLowerCase()
  const steps = [
    documents.filter((document) => nfc(document.title) === wanted),
    documents.filter((document) => nfc(document.title).toLowerCase() === folded),
    documents.filter((document) => document.aliases.some((alias) => nfc(alias) === wanted)),
    documents.filter((document) =>
      document.aliases.some((alias) => nfc(alias).toLowerCase() === folded),
    ),
  ]
  for (const step of steps) {
    const ids = uniqueIds(step)
    if (ids.length > 1) return { status: 'many', ids }
    if (ids.length === 1) {
      const id = ids[0]
      if (id) return { status: 'one', id }
    }
  }
  return { status: 'none' }
}

export function resolveTitle(title: string, documents: readonly LinkTarget[]): string | null {
  const match = matchTitle(title, documents)
  return match.status === 'one' ? match.id : null
}

export function documentLink(label: string, id: string, heading?: string | null): string {
  const safe = label.replace(/[[\]\r\n]/g, '').trim()
  const text = safe.length > 0 ? safe : 'Untitled'
  const fragment = heading ? `#${encodeURIComponent(heading)}` : ''
  return `[${text}](maru://document/${id}${fragment})`
}

export type DrawnLink = {
  readonly from: number
  readonly to: number
  readonly label: string
  readonly id: string | null
  readonly wiki: string | null
}

export function findDocumentLinks(body: string): DrawnLink[] {
  const found: DrawnLink[] = []
  for (const match of body.matchAll(DOCUMENT_LINK)) {
    const raw = match[0]
    const index = match.index
    if (index === undefined) continue
    found.push({
      from: index,
      to: index + raw.length,
      label: match[2] ?? '',
      id: match[3] ?? null,
      wiki: null,
    })
  }
  for (const match of body.matchAll(WIKI)) {
    const raw = match[0]
    const index = match.index
    if (index === undefined) continue
    const title = wikiTitle(match[2] ?? '')
    found.push({
      from: index,
      to: index + raw.length,
      label: title,
      id: null,
      wiki: title,
    })
  }
  found.sort((left, right) => left.from - right.from || left.to - right.to)
  const links: DrawnLink[] = []
  let end = -1
  for (const link of found) {
    if (link.from < end) continue
    links.push(link)
    end = link.to
  }
  return links
}

function documentPath(
  documents: readonly {
    readonly id: string
    readonly title: string
    readonly parent: string | null
  }[],
  id: string,
): string {
  const byId = new Map(documents.map((document) => [document.id, document]))
  const titles: string[] = []
  const seen = new Set<string>([id])
  let parent = byId.get(id)?.parent ?? null
  while (parent !== null && !seen.has(parent)) {
    seen.add(parent)
    const document = byId.get(parent)
    if (!document) break
    titles.push(document.title)
    parent = document.parent
  }
  titles.reverse()
  return titles.join('/')
}

export function titleHits(
  documents: readonly DocumentRecord[],
  query: string,
): DocumentSearchHit[] {
  const needle = nfc(query.trim()).toLowerCase()
  if (needle.length === 0) return []
  const rows = documents.filter(
    (document) => document.trashedAt === null && nfc(document.title).toLowerCase().includes(needle),
  )
  rows.sort((left, right) => {
    const leftPrefix = nfc(left.title).toLowerCase().startsWith(needle) ? 0 : 1
    const rightPrefix = nfc(right.title).toLowerCase().startsWith(needle) ? 0 : 1
    if (leftPrefix !== rightPrefix) return leftPrefix - rightPrefix
    if (left.updated !== right.updated) return left.updated < right.updated ? 1 : -1
    return left.id < right.id ? -1 : 1
  })
  return rows.map((document) => ({
    id: document.id,
    title: document.title,
    path: documentPath(documents, document.id),
    snippet: document.title,
    updated: document.updated,
  }))
}

export function searchCached(
  documents: readonly CachedDocument[],
  query: string,
  limit = 20,
): DocumentSearchHit[] {
  const words = query
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .map((word) => nfc(word))
  if (words.length === 0) return []
  const pool = documents.filter(
    (document) => !document.trashed && words.every((word) => contains(document, word)),
  )
  const ranked = pool.map((document) => ({
    document,
    titleRank: words.every((word) => titleHas(document.title, word)) ? 0 : 1,
  }))
  ranked.sort((left, right) => {
    if (left.titleRank !== right.titleRank) return left.titleRank - right.titleRank
    if (left.document.updated !== right.document.updated) {
      return left.document.updated < right.document.updated ? 1 : -1
    }
    return left.document.id < right.document.id ? -1 : 1
  })
  return ranked.slice(0, limit).map((entry) => ({
    id: entry.document.id,
    title: entry.document.title,
    path: documentPath(documents, entry.document.id),
    snippet: snippetOf(entry.document, words),
    updated: entry.document.updated,
  }))
}

export function backlinksIn(
  id: string,
  documents: readonly CachedDocument[],
): DocumentBacklinkAnswer {
  const targets = documents
    .filter((document) => !document.trashed)
    .map((document) => ({
      id: document.id,
      title: nfc(document.title),
      aliases: aliasesOf(document.props),
    }))
  const self = targets.find((document) => document.id === id) ?? null
  const links: DocumentBacklink[] = []
  const mentions: DocumentBacklink[] = []
  for (const document of documents) {
    if (document.id === id || document.trashed) continue
    collectDocumentLink(document, id, links)
    collectWiki(document, id, self, targets, links, mentions)
  }
  return { links, mentions }
}

function snippetAround(body: string, needle: string): string {
  const at = body.indexOf(needle)
  if (at < 0) return ''
  const start = body.lastIndexOf('\n', at) + 1
  const end = body.indexOf('\n', at)
  const line = body.slice(start, end === -1 ? body.length : end).trim()
  return line.length > 240 ? `${line.slice(0, 239)}…` : line
}

function uniqueIds(documents: readonly LinkTarget[]): string[] {
  const ids: string[] = []
  for (const document of documents) {
    if (!ids.includes(document.id)) ids.push(document.id)
  }
  return ids
}

function characters(word: string): number {
  return [...word].length
}

function contains(document: CachedDocument, word: string): boolean {
  if (characters(word) >= 3) {
    const needle = word.toLowerCase()
    return (
      nfc(document.title).toLowerCase().includes(needle) ||
      nfc(document.body).toLowerCase().includes(needle) ||
      JSON.stringify(document.props ?? {})
        .toLowerCase()
        .includes(needle)
    )
  }
  return nfc(document.title).includes(word) || nfc(document.body).includes(word)
}

function titleHas(title: string, word: string): boolean {
  const folded = nfc(title)
  return characters(word) >= 3
    ? folded.toLowerCase().includes(word.toLowerCase())
    : folded.includes(word)
}

function snippetOf(document: CachedDocument, words: readonly string[]): string {
  for (const word of words) {
    const direct = snippetAround(document.body, word)
    if (direct.length > 0) return direct
    if (characters(word) >= 3) {
      const at = nfc(document.body).toLowerCase().indexOf(word.toLowerCase())
      if (at >= 0)
        return snippetAround(nfc(document.body), nfc(document.body).slice(at, at + word.length))
    }
  }
  return document.title
}

function collectDocumentLink(
  document: CachedDocument,
  id: string,
  links: DocumentBacklink[],
): void {
  for (const match of document.body.matchAll(DOCUMENT_LINK)) {
    if (match[3] !== id || !DOCUMENT_ID.test(id)) continue
    const embed = match[1] === '!'
    links.push({
      id: document.id,
      title: document.title,
      kind: embed ? 'embed' : 'link',
      snippet: snippetAround(document.body, match[0]),
    })
  }
}

function collectWiki(
  document: CachedDocument,
  id: string,
  self: LinkTarget | null,
  targets: readonly LinkTarget[],
  links: DocumentBacklink[],
  mentions: DocumentBacklink[],
): void {
  for (const match of document.body.matchAll(WIKI)) {
    const inner = match[2] ?? ''
    const parts = wikiTitle(inner)
    if (parts.length === 0) continue
    const resolved = resolveTitle(parts, targets)
    if (resolved === id) {
      links.push({
        id: document.id,
        title: document.title,
        kind: match[1] === '!' ? 'embed' : 'link',
        snippet: snippetAround(document.body, match[0]),
      })
      continue
    }
    if (resolved !== null || self === null) continue
    if (!namesTarget(parts, self)) continue
    mentions.push({
      id: document.id,
      title: document.title,
      kind: 'mention',
      snippet: snippetAround(document.body, match[0]),
    })
  }
}

function wikiTitle(inner: string): string {
  const pipe = inner.indexOf('|')
  const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim()
  const hash = target.indexOf('#')
  return nfc((hash === -1 ? target : target.slice(0, hash)).trim())
}

function namesTarget(title: string, target: LinkTarget): boolean {
  const folded = nfc(title).toLowerCase()
  if (nfc(target.title).toLowerCase() === folded) return true
  return target.aliases.some((alias) => nfc(alias).toLowerCase() === folded)
}
