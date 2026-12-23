import type { IpcMain } from 'electron'
import { FeatureMissingError, type TypesafeState } from '@chaeyn/classify-protocol'
import {
  parseTypesafeKey,
  TYPESAFE_CHANNELS,
  type TypesafeApi,
  type TypesafeResult,
} from '../../shared/typesafe'
import type { ServerSettingsSource } from './settings'

export type TypesafeSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): TypesafeResult {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  return { ok: false, code: code === 'invalid_params' ? 'refused' : 'failed', error: message }
}

export function createTypesafeService(source: TypesafeSource): TypesafeApi {
  const run = async (work: () => Promise<TypesafeState>): Promise<TypesafeResult> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }
  return {
    get: () => run(() => source.call('typesafe.get', {})),
    set: (apiKey) => run(() => source.call('typesafe.set', { apiKey })),
    test: () => run(() => source.call('typesafe.test', {})),
    remove: () => run(() => source.call('typesafe.remove', {})),
  }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

const INVALID_SENDER: TypesafeResult = { ok: false, code: 'failed', error: 'Invalid sender.' }

export function registerTypesafeIpc({
  ipc,
  service,
}: {
  ipc: IpcMainLike
  service: TypesafeApi
}): () => void {
  ipc.handle(TYPESAFE_CHANNELS.get, () => service.get())
  ipc.handle(TYPESAFE_CHANNELS.set, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return INVALID_SENDER
    const apiKey = parseTypesafeKey(raw)
    return apiKey ? service.set(apiKey) : { ok: false, code: 'failed', error: 'Invalid key.' }
  })
  ipc.handle(TYPESAFE_CHANNELS.test, (event) =>
    fromWindow(event.sender) ? service.test() : INVALID_SENDER,
  )
  ipc.handle(TYPESAFE_CHANNELS.remove, (event) =>
    fromWindow(event.sender) ? service.remove() : INVALID_SENDER,
  )
  return () => {
    for (const channel of Object.values(TYPESAFE_CHANNELS)) ipc.removeHandler(channel)
  }
}
