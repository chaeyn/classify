import type { DocumentRecord } from '@chaeyn/classify-protocol'
import * as Y from 'yjs'
import {
  backlinksIn,
  type CachedDocument,
  type DocumentBacklink,
  type DocumentBacklinkAnswer,
} from '../../shared/document-links'

export function cachedDocument(record: DocumentRecord, bytes: Uint8Array | null): CachedDocument {
  return {
    id: record.id,
    title: record.title,
    body: bodyText(bytes),
    parent: record.parent,
    updated: record.updated,
    trashed: record.trashedAt !== null,
    props: record.props,
  }
}

export function backlinksFrom(
  id: string,
  documents: readonly CachedDocument[],
  serverLinks: readonly DocumentBacklink[] | null,
): DocumentBacklinkAnswer {
  const local = backlinksIn(id, documents)
  if (serverLinks === null) return local
  return { links: serverLinks, mentions: local.mentions }
}

export async function loadCachedDocuments(cache: {
  documents(): readonly DocumentRecord[]
  encoded(id: string): Promise<Uint8Array | null>
}): Promise<CachedDocument[]> {
  const rows: CachedDocument[] = []
  for (const document of cache.documents()) {
    rows.push(cachedDocument(document, await cache.encoded(document.id)))
  }
  return rows
}

function bodyText(bytes: Uint8Array | null): string {
  if (bytes === null || bytes.byteLength === 0) return ''
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, bytes)
    return doc.getText('body').toString()
  } catch {
    return ''
  } finally {
    doc.destroy()
  }
}
