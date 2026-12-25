import { FeatureMissingError } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  MEMORY_RECORDS_CHANNELS,
  type MemoryRecord,
  type MemoryRecordsApi,
  type MemoryStatusResult,
} from '../../shared/memoryRecords'
import { createMemoryRecordsService, type MemoryRecordsSource } from './memoryRecords'
import { registerMemoryRecordsIpc } from './memory-records-ipc'

const RECORD: MemoryRecord = {
  id: 'mem_0123456789abcdef',
  scopeKind: 'bot',
  scopeRef: 'chief',
  botId: 'chief',
  kind: 'fact',
  subject: null,
  summary: 'Staging server hostname is test-box.',
  tags: [],
  status: 'active',
  retention: 'durable',
  admission: 'auto_safe',
  supersededBy: null,
  retireReason: null,
  pinned: false,
  recallCount: 0,
  lastRecalledAt: null,
  expiresAt: null,
  reviewDueAt: null,
  hasDetail: false,
  createdAt: '2030-01-02T09:00:00.000Z',
  updatedAt: '2030-01-02T09:00:00.000Z',
  detail: null,
  sourceConversationId: null,
  sourceTurnId: null,
}

const LIST = { records: [], nextCursor: 'next-1', hasMore: true }

const STATUS: MemoryStatusResult = {
  pendingReview: 1,
  total: 2,
  byStatus: { active: 1, pending_review: 1, superseded: 0, retired: 0, expired: 0 },
  byScope: [{ scopeKind: 'bot', scopeRef: 'chief', active: 1, pendingReview: 1, total: 2 }],
  expiringSoon: 0,
  stale: 0,
  lastReceipt: null,
}

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as MemoryRecordsSource }
}

describe('memory records service', () => {
  it('lists and reads through the memory.* methods', async () => {
    const { call, source: server } = source((method) => {
      if (method === 'memory.list') return LIST
      if (method === 'memory.status') return STATUS
      return { record: RECORD }
    })
    const service = createMemoryRecordsService(server)

    expect(await service.list({ scopeKind: 'bot', scopeRef: 'chief', status: 'active' })).toEqual({
      ok: true,
      value: LIST,
    })
    expect(call).toHaveBeenLastCalledWith('memory.list', {
      scopeKind: 'bot',
      scopeRef: 'chief',
      status: 'active',
    })
    expect(await service.status()).toEqual({ ok: true, value: STATUS })
    expect(call).toHaveBeenLastCalledWith('memory.status', {})
    expect(await service.read(RECORD.id)).toEqual({ ok: true, value: { record: RECORD } })
    expect(call).toHaveBeenLastCalledWith('memory.read', { id: RECORD.id })
  })

  it('saves, corrects, approves, rejects, retires, and restores', async () => {
    const { call, source: server } = source((method) => {
      if (method === 'memory.save') return { record: RECORD, status: 'saved' as const }
      if (method === 'memory.correct') return { record: RECORD, previous: RECORD }
      return { record: RECORD }
    })
    const service = createMemoryRecordsService(server)
    const save = {
      summary: 'Staging host is test-box.',
      scopeKind: 'bot' as const,
      scopeRef: 'chief',
      expiresDays: 3,
    }

    await service.save(save)
    expect(call).toHaveBeenLastCalledWith('memory.save', save)

    await service.correct({ id: RECORD.id, summary: 'New summary.' })
    expect(call).toHaveBeenLastCalledWith('memory.correct', {
      id: RECORD.id,
      summary: 'New summary.',
    })

    await service.approve(RECORD.id)
    expect(call).toHaveBeenLastCalledWith('memory.approve', { id: RECORD.id })
    await service.reject(RECORD.id)
    expect(call).toHaveBeenLastCalledWith('memory.reject', { id: RECORD.id })
    await service.retire(RECORD.id, 'no_longer_true')
    expect(call).toHaveBeenLastCalledWith('memory.retire', {
      id: RECORD.id,
      reason: 'no_longer_true',
    })
    await service.restore(RECORD.id)
    expect(call).toHaveBeenLastCalledWith('memory.restore', { id: RECORD.id })
  })

  it('maps an old server to outdated and keeps the missing feature', async () => {
    const missing = { side: 'server' as const, feature: 'memory.list' }
    const { source: server } = source(() => {
      throw new FeatureMissingError(missing)
    })
    const service = createMemoryRecordsService(server)
    expect(await service.list({})).toMatchObject({ ok: false, code: 'outdated', missing })
    expect(await service.status()).toMatchObject({ ok: false, code: 'outdated', missing })
  })

  it('reports offline and maps server errors', async () => {
    const offline = createMemoryRecordsService(source(() => LIST, false).source)
    expect(await offline.list({})).toEqual({
      ok: false,
      code: 'offline',
      error: 'Classify Server is not connected.',
    })

    const conflict = createMemoryRecordsService(
      source(() => {
        throw Object.assign(new Error('This record changed.'), { code: 'conflict' })
      }).source,
    )
    expect(await conflict.approve(RECORD.id)).toEqual({
      ok: false,
      code: 'conflict',
      error: 'This record changed.',
    })

    const unavailable = createMemoryRecordsService(
      source(() => {
        throw Object.assign(new Error('gone'), { code: 'unavailable' })
      }).source,
    )
    expect(await unavailable.read(RECORD.id)).toEqual({
      ok: false,
      code: 'offline',
      error: 'gone',
    })

    const failed = createMemoryRecordsService(
      source(() => {
        throw new Error('boom')
      }).source,
    )
    expect(await failed.restore(RECORD.id)).toEqual({ ok: false, code: 'failed', error: 'boom' })
  })
})

describe('memory records IPC', () => {
  function register() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service = {
      list: vi.fn(async () => ({ ok: true as const, value: LIST })),
      status: vi.fn(async () => ({ ok: true as const, value: STATUS })),
      read: vi.fn(async () => ({ ok: true as const, value: { record: RECORD } })),
      save: vi.fn(async () => ({
        ok: true as const,
        value: { record: RECORD, status: 'saved' as const },
      })),
      correct: vi.fn(async () => ({
        ok: true as const,
        value: { record: RECORD, previous: RECORD },
      })),
      approve: vi.fn(async () => ({ ok: true as const, value: { record: RECORD } })),
      reject: vi.fn(async () => ({ ok: true as const, value: { record: RECORD } })),
      retire: vi.fn(async () => ({ ok: true as const, value: { record: RECORD } })),
      restore: vi.fn(async () => ({ ok: true as const, value: { record: RECORD } })),
    } satisfies MemoryRecordsApi
    const stop = registerMemoryRecordsIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(window, ...args)
    return { handlers, service, stop, invoke }
  }

  it('passes checked arguments to the service', async () => {
    const { service, invoke } = register()
    await invoke(MEMORY_RECORDS_CHANNELS.list, { scopeKind: 'bot', scopeRef: 'chief' })
    await invoke(MEMORY_RECORDS_CHANNELS.status)
    await invoke(MEMORY_RECORDS_CHANNELS.read, RECORD.id)
    await invoke(MEMORY_RECORDS_CHANNELS.save, { summary: 'Staging host is test-box.' })
    await invoke(MEMORY_RECORDS_CHANNELS.correct, { id: RECORD.id, summary: 'Updated.' })
    await invoke(MEMORY_RECORDS_CHANNELS.approve, RECORD.id)
    await invoke(MEMORY_RECORDS_CHANNELS.reject, RECORD.id)
    await invoke(MEMORY_RECORDS_CHANNELS.retire, RECORD.id, 'user_asked')
    await invoke(MEMORY_RECORDS_CHANNELS.restore, RECORD.id)

    expect(service.list).toHaveBeenCalledWith({ scopeKind: 'bot', scopeRef: 'chief' })
    expect(service.status).toHaveBeenCalledWith()
    expect(service.read).toHaveBeenCalledWith(RECORD.id)
    expect(service.save).toHaveBeenCalledWith({ summary: 'Staging host is test-box.' })
    expect(service.correct).toHaveBeenCalledWith({ id: RECORD.id, summary: 'Updated.' })
    expect(service.approve).toHaveBeenCalledWith(RECORD.id)
    expect(service.reject).toHaveBeenCalledWith(RECORD.id)
    expect(service.retire).toHaveBeenCalledWith(RECORD.id, 'user_asked')
    expect(service.restore).toHaveBeenCalledWith(RECORD.id)
  })

  it('refuses bad arguments and callers that are not a window', async () => {
    const { handlers, service, stop, invoke } = register()
    expect(await invoke(MEMORY_RECORDS_CHANNELS.list, { scopeKind: 'user' })).toMatchObject({
      ok: false,
    })
    expect(await invoke(MEMORY_RECORDS_CHANNELS.read, 'bad id')).toMatchObject({ ok: false })
    expect(await invoke(MEMORY_RECORDS_CHANNELS.save, {})).toMatchObject({ ok: false })
    expect(
      await invoke(MEMORY_RECORDS_CHANNELS.correct, { id: 'mem_1', summary: '' }),
    ).toMatchObject({ ok: false })
    expect(await invoke(MEMORY_RECORDS_CHANNELS.retire, RECORD.id, 'other')).toMatchObject({
      ok: false,
    })
    const fromView = handlers.get(MEMORY_RECORDS_CHANNELS.status)?.({
      sender: { getType: () => 'view' },
    })
    expect(fromView).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(service.list).not.toHaveBeenCalled()
    stop()
    expect(handlers.size).toBe(0)
  })
})
