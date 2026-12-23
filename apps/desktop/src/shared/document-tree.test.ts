import { describe, expect, it } from 'vitest'
import type { DocumentRecord } from '@chaeyn/classify-protocol'
import {
  inboxDocument,
  leavesCollection,
  makesCycle,
  nextPosition,
  documentTree,
  positionAfter,
  recentDocuments,
  trashedDocuments,
} from './document-tree'

function document(
  patch: Partial<DocumentRecord> & Pick<DocumentRecord, 'id' | 'title'>,
): DocumentRecord {
  return {
    kind: 'page',
    parent: null,
    position: 'a0',
    props: null,
    schema: null,
    views: null,
    updateSeq: 0,
    updated: '2026-01-01T00:00:00.000Z',
    trashedAt: null,
    ...patch,
  }
}

describe('positionAfter', () => {
  it('starts at a0 and appends a zero', () => {
    expect(positionAfter(null)).toBe('a0')
    expect(positionAfter('a0')).toBe('a00')
    expect(nextPosition([], null)).toBe('a0')
    expect(
      nextPosition(
        [
          { parent: null, position: 'a0' },
          { parent: 'document-a', position: 'a000' },
        ],
        null,
      ),
    ).toBe('a00')
  })
})

describe('document tree', () => {
  const documents = [
    document({
      id: 'document-a',
      title: 'Parent',
      position: 'a0',
      updated: '2026-01-02T00:00:00.000Z',
    }),
    document({ id: 'document-b', title: 'Child', parent: 'document-a', position: 'a0' }),
    document({
      id: 'document-old',
      title: 'Old',
      position: 'a00',
      trashedAt: '2026-01-03T00:00:00.000Z',
    }),
    document({ id: 'document-kept', title: 'Kept', parent: 'document-old', position: 'a0' }),
    document({ id: 'document-inbox', title: 'Inbox', position: 'a000' }),
  ]

  it('nests children and lifts a live child of a trashed parent', () => {
    const tree = documentTree(documents)
    expect(tree.map((node) => node.document.id)).toEqual([
      'document-a',
      'document-kept',
      'document-inbox',
    ])
    expect(tree[0]?.children.map((node) => node.document.id)).toEqual(['document-b'])
  })

  it('lists recent live documents and the inbox and the trash', () => {
    expect(recentDocuments(documents, 2).map((row) => row.id)).toEqual(['document-a', 'document-b'])
    expect(inboxDocument(documents)?.id).toBe('document-inbox')
    expect(trashedDocuments(documents).map((row) => row.id)).toEqual(['document-old'])
  })

  it('matches the server refusal rules', () => {
    expect(makesCycle(documents, 'document-a', 'document-b')).toBe(true)
    expect(makesCycle(documents, 'document-a', null)).toBe(false)
    const rows = [
      document({ id: 'collection-1', title: 'Tasks', kind: 'collection' }),
      document({ id: 'document-row', title: 'Row', parent: 'collection-1' }),
    ]
    expect(leavesCollection(rows, 'document-row', null)).toBe(true)
    expect(leavesCollection(rows, 'document-row', 'collection-1')).toBe(false)
  })
})
