import { randomUUID } from 'node:crypto'
import { FeatureMissingError, type VaultTool } from '@chaeyn/classify-protocol'
import {
  parseVaultEntries,
  parseVaultHits,
  parseVaultNote,
  type VaultApi,
  type VaultFailureCode,
  type VaultResult,
} from '../../shared/vault'
import type { ServerSettingsSource } from './settings'

export type VaultSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): VaultResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  const known: VaultFailureCode = code === 'conflict' || code === 'not_found' ? code : 'failed'
  return { ok: false, code: known, error: message }
}

export function createVaultService(
  source: VaultSource,
  newKey: () => string = randomUUID,
): VaultApi {
  const run = async <T>(work: () => Promise<T | null>): Promise<VaultResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      const value = await work()
      return value === null
        ? { ok: false, code: 'failed', error: 'Classify Server sent an unexpected answer.' }
        : { ok: true, value }
    } catch (error) {
      return failure(error)
    }
  }
  const tool = async (name: VaultTool, args: Record<string, string>) =>
    (await source.call('vault.call', { tool: name, arguments: args })).result

  return {
    status: () => run(() => source.call('vault.status', {})),
    use: ({ path, initGit }) =>
      run(() => source.call('vault.use', { path, key: newKey(), ...(initGit ? { initGit } : {}) })),
    list: (folder) =>
      run(async () => parseVaultEntries(await tool('list_documents', { path: folder }))),
    read: (path) => run(async () => parseVaultNote(await tool('read_document', { path }))),
    write: ({ path, body, version }) =>
      run(async () => parseVaultNote(await tool('write_document', { path, body, version }))),
    search: (query) => run(async () => parseVaultHits(await tool('search_documents', { query }))),
  }
}
