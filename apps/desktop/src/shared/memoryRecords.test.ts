import { describe, expect, it } from 'vitest'
import {
  isMemoryRetireReason,
  parseMemoryCorrectInput,
  parseMemoryListQuery,
  parseMemoryRecordId,
  parseMemorySaveInput,
} from './memoryRecords'

describe('memory records boundary', () => {
  it('checks record ids and retire reasons', () => {
    expect(parseMemoryRecordId('mem_0123456789abcdef')).toBe('mem_0123456789abcdef')
    expect(parseMemoryRecordId('')).toBeNull()
    expect(parseMemoryRecordId('bad id')).toBeNull()
    expect(parseMemoryRecordId(7)).toBeNull()
    expect(isMemoryRetireReason('no_longer_true')).toBe(true)
    expect(isMemoryRetireReason('superseded')).toBe(true)
    expect(isMemoryRetireReason('user_asked')).toBe(true)
    expect(isMemoryRetireReason('other')).toBe(false)
  })

  it('parses a list query and rejects bad bounds', () => {
    expect(
      parseMemoryListQuery({
        scopeKind: 'project',
        scopeRef: 'repo:0123456789abcdef0123456789abcdef',
        status: 'pending_review',
        kind: 'decision',
        botId: 'chief',
        limit: 20,
        cursor: 'next-1',
      }),
    ).toEqual({
      scopeKind: 'project',
      scopeRef: 'repo:0123456789abcdef0123456789abcdef',
      status: 'pending_review',
      kind: 'decision',
      botId: 'chief',
      limit: 20,
      cursor: 'next-1',
    })
    expect(parseMemoryListQuery({})).toEqual({})
    expect(parseMemoryListQuery({ scopeKind: 'user' })).toBeNull()
    expect(parseMemoryListQuery({ status: 'gone' })).toBeNull()
    expect(parseMemoryListQuery({ kind: 'note' })).toBeNull()
    expect(parseMemoryListQuery({ limit: 0 })).toBeNull()
    expect(parseMemoryListQuery({ limit: 201 })).toBeNull()
    expect(parseMemoryListQuery({ limit: 1.5 })).toBeNull()
    expect(parseMemoryListQuery({ cursor: '' })).toBeNull()
    expect(parseMemoryListQuery({ scopeRef: 'bad ref' })).toBeNull()
    expect(parseMemoryListQuery(null)).toBeNull()
  })

  it('parses save input with optional fields and deduplicated tags', () => {
    expect(
      parseMemorySaveInput({
        summary: 'Staging host is test-box.',
        kind: 'fact',
        scopeKind: 'bot',
        scopeRef: 'chief',
        subject: 'staging-host',
        tags: ['staging', ' deploy ', 'staging'],
        retention: 'durable',
        detail: 'Use test-box only.',
        expiresDays: 7,
        pinned: true,
      }),
    ).toEqual({
      summary: 'Staging host is test-box.',
      kind: 'fact',
      scopeKind: 'bot',
      scopeRef: 'chief',
      subject: 'staging-host',
      tags: ['staging', 'deploy'],
      retention: 'durable',
      detail: 'Use test-box only.',
      expiresDays: 7,
      pinned: true,
    })
    expect(parseMemorySaveInput({ summary: '   ' })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'x'.repeat(301) })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', kind: 'note' })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', retention: 'forever' })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', scopeKind: 'user' })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', pinned: 'yes' })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', detail: 'x'.repeat(4001) })).toBeNull()
    expect(
      parseMemorySaveInput({ summary: 'ok', tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }),
    ).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', tags: [''] })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', tags: ['x'.repeat(33)] })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', subject: 'x'.repeat(49) })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', expiresDays: 0 })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', expiresDays: 8 })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', expiresDays: 2.5 })).toBeNull()
    expect(parseMemorySaveInput({ summary: 'ok', expiresDays: '3' })).toBeNull()
  })

  it('parses correct input and allows clearing subject and detail', () => {
    expect(
      parseMemoryCorrectInput({
        id: 'mem_0123456789abcdef',
        summary: 'Updated summary.',
        subject: '',
        tags: ['deploy'],
        detail: '',
        kind: 'procedure',
        retention: 'standard',
        scopeKind: 'team',
        scopeRef: 'design-review',
        pinned: false,
      }),
    ).toEqual({
      id: 'mem_0123456789abcdef',
      summary: 'Updated summary.',
      subject: '',
      tags: ['deploy'],
      detail: '',
      kind: 'procedure',
      retention: 'standard',
      scopeKind: 'team',
      scopeRef: 'design-review',
      pinned: false,
    })
    expect(parseMemoryCorrectInput({ id: 'bad id' })).toBeNull()
    expect(parseMemoryCorrectInput({ id: 'mem_1', summary: '' })).toBeNull()
    expect(parseMemoryCorrectInput({ id: 'mem_1', scopeKind: 'user' })).toBeNull()
    expect(parseMemoryCorrectInput({ id: 'mem_1', kind: 'note' })).toBeNull()
  })
})
