import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { WebSearchApi, WebSearchResult } from '../../shared/websearch'
import type { ServerSettingsSource } from './settings'

type WebSearchSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): WebSearchResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  return { ok: false, code: code === 'invalid_params' ? 'refused' : 'failed', error: message }
}

export function createWebSearchService(source: WebSearchSource): WebSearchApi {
  const run = async <T>(work: () => Promise<T>): Promise<WebSearchResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }
  return {
    get: () => run(() => source.call('websearch.get', {})),
    googleAccounts: () =>
      run(async () =>
        (await source.call('account.list', {})).accounts.flatMap((account) =>
          account.kind === 'api-key' && account.provider === 'google'
            ? [{ id: account.id, label: account.label }]
            : [],
        ),
      ),
    set: (input) => run(() => source.call('websearch.set', input)),
    remove: (provider) => run(() => source.call('websearch.remove', { provider })),
    order: (providers) => run(() => source.call('websearch.order', { providers })),
  }
}
