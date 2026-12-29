import { FeatureMissingError, type MemoryRetireReason } from '@chaeyn/classify-protocol'
import type {
  MemoryCorrectInput,
  MemoryListQuery,
  MemoryRecordsApi,
  MemoryRecordsResult,
  MemorySaveInput,
} from '../../shared/memoryRecords'
import type { ServerSettingsSource } from './settings'

export type MemoryRecordsSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

export const MEMORY_RECORDS_OFFLINE = {
  ok: false,
  code: 'offline',
  error: 'Classify Server is not connected.',
} as const

export function memoryRecordsFailure(error: unknown): MemoryRecordsResult<never> {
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
  const run = async <T>(work: () => Promise<T>): Promise<MemoryRecordsResult<T>> => {
    if (!source.isConnected()) return MEMORY_RECORDS_OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return memoryRecordsFailure(error)
    }
  }

  return {
    list: (query: MemoryListQuery) => run(() => source.call('memory.list', query)),
    status: () => run(() => source.call('memory.status', {})),
    read: (id: string) => run(() => source.call('memory.read', { id })),
    save: (input: MemorySaveInput) => run(() => source.call('memory.save', input)),
    correct: (input: MemoryCorrectInput) => run(() => source.call('memory.correct', input)),
    approve: (id: string) => run(() => source.call('memory.approve', { id })),
    reject: (id: string) => run(() => source.call('memory.reject', { id })),
    retire: (id: string, reason: MemoryRetireReason) =>
      run(() => source.call('memory.retire', { id, reason })),
    restore: (id: string) => run(() => source.call('memory.restore', { id })),
  }
}
