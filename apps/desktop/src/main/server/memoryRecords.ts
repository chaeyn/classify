import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type {
  MemoryCorrectInput,
  MemoryCorrectResult,
  MemoryListQuery,
  MemoryListResult,
  MemoryReadResult,
  MemoryRecordResult,
  MemoryRecordsApi,
  MemoryRecordsResult,
  MemoryRetireReason,
  MemorySaveInput,
  MemorySaveResult,
  MemoryStatusResult,
} from '../../shared/memoryRecords'
import type { ServerSettingsSource } from './settings'

export type MemoryRecordsSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

type LooseCall = (method: string, params: unknown) => Promise<unknown>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): MemoryRecordsResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'unavailable') return { ok: false, code: 'offline', error: message }
  if (
    code === 'conflict' ||
    code === 'forbidden' ||
    code === 'not_found' ||
    code === 'invalid_params'
  ) {
    return { ok: false, code, error: message }
  }
  return { ok: false, code: 'failed', error: message }
}

export function createMemoryRecordsService(source: MemoryRecordsSource): MemoryRecordsApi {
  // packages/protocol has no memory.* methods yet (Core Phase 2); keep the cast here until it does.
  const invoke = <T>(method: string, params: unknown): Promise<T> =>
    (source.call as unknown as LooseCall)(method, params) as Promise<T>

  const run = async <T>(work: () => Promise<T>): Promise<MemoryRecordsResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }

  return {
    list: (query: MemoryListQuery) => run(() => invoke<MemoryListResult>('memory.list', query)),
    status: () => run(() => invoke<MemoryStatusResult>('memory.status', {})),
    read: (id: string) => run(() => invoke<MemoryReadResult>('memory.read', { id })),
    save: (input: MemorySaveInput) => run(() => invoke<MemorySaveResult>('memory.save', input)),
    correct: (input: MemoryCorrectInput) =>
      run(() => invoke<MemoryCorrectResult>('memory.correct', input)),
    approve: (id: string) => run(() => invoke<MemoryRecordResult>('memory.approve', { id })),
    reject: (id: string) => run(() => invoke<MemoryRecordResult>('memory.reject', { id })),
    retire: (id: string, reason: MemoryRetireReason) =>
      run(() => invoke<MemoryRecordResult>('memory.retire', { id, reason })),
    restore: (id: string) => run(() => invoke<MemoryRecordResult>('memory.restore', { id })),
  }
}
