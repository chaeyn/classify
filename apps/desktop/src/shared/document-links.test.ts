import { describe, expect, it } from 'vitest'
import {
  backlinksIn,
  documentLink,
  matchTitle,
  resolveTitle,
  searchCached,
  titleHits,
  type CachedDocument,
  type LinkTarget,
} from './document-links'
import type { DocumentRecord } from '@chaeyn/classify-protocol'

const plan: LinkTarget = { id: 'document-plan', title: 'Project plan', aliases: ['roadmap'] }
const other: LinkTarget = { id: 'document-other', title: 'Other', aliases: [] }

function record(
  partial: Partial<DocumentRecord> & Pick<DocumentRecord, 'id' | 'title'>,
): DocumentRecord {
  return {
    kind: 'page',
    parent: null,
    position: 'a0',
    props: {},
    schema: null,
    views: null,
    updateSeq: 0,
    updated: '2026-01-02T00:00:00.000Z',
    trashedAt: null,
    ...partial,
  }
}

function cached(
  partial: Partial<CachedDocument> & Pick<CachedDocument, 'id' | 'title' | 'body'>,
): CachedDocument {
  return {
    parent: null,
    updated: '2026-01-02T00:00:00.000Z',
    trashed: false,
    props: {},
    ...partial,
  }
}

describe('document links', () => {
  it('resolves an NFC title, then an alias, and leaves two titles unresolved', () => {
    const composed = '계획'.normalize('NFD')
    const documents: LinkTarget[] = [{ id: 'document-ko', title: '계획', aliases: [] }, plan, other]
    expect(resolveTitle(composed, documents)).toBe('document-ko')
    expect(resolveTitle('Roadmap', documents)).toBe('document-plan')
    expect(resolveTitle('Missing', documents)).toBeNull()
    const twins: LinkTarget[] = [
      { id: 'a', title: 'Twin', aliases: [] },
      { id: 'b', title: 'Twin', aliases: [] },
    ]
    expect(matchTitle('Twin', twins)).toEqual({ status: 'many', ids: ['a', 'b'] })
  })

  it('inserts an id link and keeps a rename out of the address', () => {
    expect(documentLink('Project plan', 'document-plan')).toBe(
      '[Project plan](maru://document/document-plan)',
    )
    expect(documentLink('a]b', 'document-plan')).toBe('[ab](maru://document/document-plan)')
  })

  it('lists id links and unresolved mentions of the title', () => {
    const found = backlinksIn('document-plan', [
      cached({ id: 'document-plan', title: 'Project plan', body: 'Here.' }),
      cached({
        id: 'document-source',
        title: 'Source',
        body: 'see [Project plan](maru://document/document-plan) today',
      }),
      cached({
        id: 'document-draft',
        title: 'Draft',
        body: 'also [[Project plan]] later',
        props: {},
      }),
    ])
    expect(found.links.map((link) => link.snippet)).toEqual([
      'see [Project plan](maru://document/document-plan) today',
      'also [[Project plan]] later',
    ])
    const ambiguous = backlinksIn('document-plan', [
      cached({ id: 'document-plan', title: 'Twin', body: '' }),
      cached({ id: 'document-copy', title: 'Twin', body: '' }),
      cached({ id: 'document-draft', title: 'Draft', body: 'see [[Twin]]' }),
    ])
    expect(ambiguous.links).toEqual([])
    expect(ambiguous.mentions).toEqual([
      { id: 'document-draft', title: 'Draft', kind: 'mention', snippet: 'see [[Twin]]' },
    ])
  })

  it('matches offline titles as NFC and ranks a title hit first', () => {
    const documents = [
      record({ id: 'document-ko', title: '계획', updated: '2026-01-01T00:00:00.000Z' }),
      record({ id: 'document-other', title: 'Other', updated: '2026-01-03T00:00:00.000Z' }),
    ]
    expect(titleHits(documents, '계획'.normalize('NFD')).map((hit) => hit.id)).toEqual([
      'document-ko',
    ])
    const hits = searchCached(
      [
        cached({
          id: 'document-other',
          title: 'Other',
          body: 'padding',
          updated: '2026-01-03T00:00:00.000Z',
        }),
        cached({ id: 'document-gauge', title: 'Gauge', body: 'The 하천 reading is high.' }),
        cached({
          id: 'document-title',
          title: '하천 log',
          body: 'empty',
          updated: '2026-01-04T00:00:00.000Z',
        }),
      ],
      '하천',
    )
    expect(hits[0]?.id).toBe('document-title')
    expect(hits[1]?.snippet).toContain('하천')
  })
})
