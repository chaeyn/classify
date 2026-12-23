import type { DocumentRecord } from '@chaeyn/classify-protocol'

export type DocumentTreeNode = {
  readonly document: DocumentRecord
  readonly children: readonly DocumentTreeNode[]
}

export function positionAfter(position: string | null): string {
  if (position === null || position.length === 0) return 'a0'
  return `${position}0`
}

export function nextPosition(
  documents: readonly { readonly parent: string | null; readonly position: string }[],
  parent: string | null,
): string {
  let last: string | null = null
  for (const document of documents) {
    if (document.parent !== parent) continue
    if (last === null || document.position > last) last = document.position
  }
  return positionAfter(last)
}

export function makesCycle(
  documents: readonly DocumentRecord[],
  id: string,
  parent: string | null,
): boolean {
  const byId = new Map(documents.map((document) => [document.id, document]))
  let cursor = parent
  const seen = new Set<string>()
  while (cursor !== null) {
    if (cursor === id) return true
    if (seen.has(cursor)) return false
    seen.add(cursor)
    cursor = byId.get(cursor)?.parent ?? null
  }
  return false
}

export function leavesCollection(
  documents: readonly DocumentRecord[],
  id: string,
  parent: string | null,
): boolean {
  const document = documents.find((row) => row.id === id)
  if (!document || document.parent === null || document.parent === parent) return false
  const current = documents.find((row) => row.id === document.parent)
  return current?.kind === 'collection'
}

export function firstLine(value: string): string {
  const split = /[\r\n]/.exec(value)
  return split === null ? value : value.slice(0, split.index)
}

function isTrashed(document: DocumentRecord): boolean {
  return document.trashedAt !== null
}

function byPosition(a: DocumentRecord, b: DocumentRecord): number {
  if (a.position < b.position) return -1
  if (a.position > b.position) return 1
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  return 0
}

export function documentTree(documents: readonly DocumentRecord[]): DocumentTreeNode[] {
  const live = documents.filter((document) => !isTrashed(document))
  const liveIds = new Set(live.map((document) => document.id))
  const children = new Map<string | null, DocumentRecord[]>()
  for (const document of live) {
    const parent = document.parent !== null && liveIds.has(document.parent) ? document.parent : null
    const list = children.get(parent) ?? []
    list.push(document)
    children.set(parent, list)
  }
  const build = (parent: string | null): DocumentTreeNode[] =>
    (children.get(parent) ?? []).sort(byPosition).map((document) => ({
      document,
      children: build(document.id),
    }))
  return build(null)
}

export function recentDocuments(documents: readonly DocumentRecord[], limit = 8): DocumentRecord[] {
  return documents
    .filter((document) => !isTrashed(document))
    .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
    .slice(0, limit)
}

export function inboxDocument(documents: readonly DocumentRecord[]): DocumentRecord | null {
  return (
    documents.find(
      (document) => !isTrashed(document) && document.parent === null && document.title === 'Inbox',
    ) ?? null
  )
}

export function trashedDocuments(documents: readonly DocumentRecord[]): DocumentRecord[] {
  return documents.filter(isTrashed).sort(byPosition)
}
