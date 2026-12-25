import type { IpcMain } from 'electron'
import {
  isMemoryRetireReason,
  MEMORY_RECORDS_CHANNELS,
  parseMemoryCorrectInput,
  parseMemoryListQuery,
  parseMemoryRecordId,
  parseMemorySaveInput,
  type MemoryRecordsApi,
  type MemoryRecordsResult,
} from '../../shared/memoryRecords'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

function invalid(what: string): MemoryRecordsResult<never> {
  return { ok: false, code: 'invalid_params', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerMemoryRecordsIpc({
  ipc,
  service,
}: {
  ipc: IpcMainLike
  service: MemoryRecordsApi
}): () => void {
  ipc.handle(MEMORY_RECORDS_CHANNELS.list, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const query = parseMemoryListQuery(raw)
    return query === null ? invalid('memory list query') : service.list(query)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.status, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.status()
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.read, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const recordId = parseMemoryRecordId(id)
    return recordId === null ? invalid('memory record id') : service.read(recordId)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.save, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySaveInput(raw)
    return input === null ? invalid('memory save request') : service.save(input)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.correct, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryCorrectInput(raw)
    return input === null ? invalid('memory correct request') : service.correct(input)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.approve, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const recordId = parseMemoryRecordId(id)
    return recordId === null ? invalid('memory record id') : service.approve(recordId)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.reject, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const recordId = parseMemoryRecordId(id)
    return recordId === null ? invalid('memory record id') : service.reject(recordId)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.retire, (event, id: unknown, reason: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const recordId = parseMemoryRecordId(id)
    if (recordId === null) return invalid('memory record id')
    if (!isMemoryRetireReason(reason)) return invalid('memory retire reason')
    return service.retire(recordId, reason)
  })
  ipc.handle(MEMORY_RECORDS_CHANNELS.restore, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const recordId = parseMemoryRecordId(id)
    return recordId === null ? invalid('memory record id') : service.restore(recordId)
  })
  return () => {
    for (const channel of Object.values(MEMORY_RECORDS_CHANNELS)) ipc.removeHandler(channel)
  }
}
