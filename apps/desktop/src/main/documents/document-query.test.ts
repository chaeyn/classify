import type { DocumentRecord } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { backlinksFrom, cachedDocument } from './document-query'

function record(id: string, title: string): DocumentRecord {
  return {
    id,
    kind: 'page',
    parent: null,
    position: 'a0',
    title,
    props: null,
    schema: null,
    views: null,
    updateSeq: 0,
    updated: '2026-01-02T00:00:00.000Z',
    trashedAt: null,
  }
}

describe('document query', () => {
  it('reads a cached body and keeps server links beside local mentions', () => {
    const doc = new Y.Doc()
    doc.getText('body').insert(0, 'see [[Twin]]')
    const bytes = Y.encodeStateAsUpdate(doc)
    doc.destroy()
    const cached = cachedDocument(record('document-draft', 'Draft'), bytes)
    expect(cached.body).toBe('see [[Twin]]')
    const answer = backlinksFrom(
      'document-plan',
      [
        cached,
        cachedDocument(record('document-plan', 'Twin'), null),
        cachedDocument(record('document-copy', 'Twin'), null),
      ],
      [{ id: 'document-source', title: 'Source', kind: 'link', snippet: 'from the server' }],
    )
    expect(answer.links).toEqual([
      { id: 'document-source', title: 'Source', kind: 'link', snippet: 'from the server' },
    ])
    expect(answer.mentions.map((link) => link.id)).toEqual(['document-draft'])
  })
})
