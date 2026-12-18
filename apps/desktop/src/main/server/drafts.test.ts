import { describe, expect, it } from 'vitest'
import { toDraftCard, type DraftApproval } from './drafts'

function draft(summary: string, preview: DraftApproval['preview']): DraftApproval {
  return {
    kind: 'draft',
    id: 'd-1',
    bot: 'scout',
    conversation: 'scout-main',
    tool: 'connector_call',
    summary,
    detail: '{}',
    createdAt: '2026-01-02T02:54:05.000Z',
    expiresAt: '2026-01-02T03:04:05.000Z',
    state: 'pending',
    decidedBy: null,
    decidedAt: null,
    preview,
  }
}

const TABLE = {
  form: 'table' as const,
  address: 'chat/work',
  rows: [{ name: 'text', value: 'hi' }],
}

describe('toDraftCard', () => {
  it('splits the review reason and the tool off the summary', () => {
    expect(toDraftCard(draft('Asked for it. chat/work post_reply', TABLE))).toMatchObject({
      approval: 'd-1',
      address: 'chat/work',
      tool: 'post_reply',
      review: 'Asked for it.',
      expiresAt: Date.parse('2026-01-02T03:04:05.000Z'),
      preview: { form: 'table', rows: [{ name: 'text', value: 'hi' }] },
    })
  })

  it('has no review when the summary is only the address and tool', () => {
    expect(toDraftCard(draft('chat/work post_reply', TABLE))).toMatchObject({
      tool: 'post_reply',
      review: null,
    })
  })

  it('keeps a summary without the address as the review', () => {
    expect(toDraftCard(draft('Something else', TABLE))).toMatchObject({
      tool: null,
      review: 'Something else',
    })
  })

  it('keeps the observed recipient name on a table preview', () => {
    const value = draft('chat/work post_reply', {
      ...TABLE,
      observed: 'Release team',
    })
    expect(toDraftCard(value).preview).toEqual({
      form: 'table',
      rows: [{ name: 'text', value: 'hi' }],
      observed: 'Release team',
    })
  })

  it('marks a card whose call only previewed', () => {
    const value = draft('chat/work post_reply', TABLE)
    expect(toDraftCard({ ...value, previewOnly: true }).previewOnly).toBe(true)
    expect(toDraftCard(value).previewOnly).toBeUndefined()
  })

  it('reads arguments from a JSON object detail and omits invalid details', () => {
    const value = {
      ...draft('chat/work post_reply', TABLE),
      detail: JSON.stringify({ text: 'hi', channel: 'release' }),
    }
    expect(toDraftCard(value).arguments).toEqual({ text: 'hi', channel: 'release' })
    for (const detail of ['', 'not json', '[]', '"hi"', 'null', '1']) {
      expect(toDraftCard({ ...value, detail }).arguments).toBeUndefined()
    }
  })

  it('marks an edited card and reads the top-level observed value', () => {
    const value = draft('chat/work post_reply', TABLE)
    expect(toDraftCard({ ...value, edited: true }).edited).toBe(true)
    expect(toDraftCard(value).edited).toBeUndefined()
    expect(toDraftCard({ ...value, observed: { recipient: 'Test Person' } }).preview).toEqual({
      form: 'table',
      rows: [{ name: 'text', value: 'hi' }],
      observed: 'Test Person',
    })
    expect(
      toDraftCard({
        ...value,
        preview: { ...TABLE, observed: 'Release team' },
        observed: { recipient: 'Test Person' },
      }).preview,
    ).toEqual({
      form: 'table',
      rows: [{ name: 'text', value: 'hi' }],
      observed: 'Release team',
    })
  })
})
