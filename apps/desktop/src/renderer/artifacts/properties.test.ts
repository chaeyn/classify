import { describe, expect, it } from 'vitest'
import type { DocumentRecord } from '@chaeyn/classify-protocol'
import { propertyKey, schemaFields } from './properties'

describe('document properties', () => {
  it('slugs a property name and reads a collection schema label', () => {
    expect(propertyKey('Place Name')).toBe('place-name')
    const parent = {
      id: 'collection-1',
      kind: 'collection',
      parent: null,
      position: 'a0',
      title: 'Tasks',
      props: null,
      schema: { status: { type: 'select', name: 'Status' } },
      views: null,
      updateSeq: 0,
      updated: '2026-01-01T00:00:00.000Z',
      trashedAt: null,
    } satisfies DocumentRecord
    expect(schemaFields(parent)).toEqual([{ key: 'status', label: 'Status' }])
    expect(schemaFields({ ...parent, kind: 'page', schema: null })).toBeNull()
  })
})
