import {
  METHODS,
  parse,
  WEB_SEARCH_PROVIDERS,
  type FeatureMissing,
  type Params,
  type WebSearchProvider,
  type WebSearchProviderName,
  type WebSearchState,
} from '@chaeyn/classify-protocol'

export const WEBSEARCH_CHANNELS = {
  get: 'websearch:get',
  googleAccounts: 'websearch:google-accounts',
  set: 'websearch:set',
  remove: 'websearch:remove',
  order: 'websearch:order',
} as const

export const WEB_SEARCH_WARN_AT = 0.8

export const WEB_SEARCH_NAMES: Readonly<Record<WebSearchProviderName, string>> = {
  exa: 'Exa',
  brave: 'Brave Search',
  tavily: 'Tavily',
  google: 'Google',
  searxng: 'SearXNG',
}

export type WebSearchSetInput = Params<'websearch.set'>

export type GoogleKeyAccount = { readonly id: string; readonly label: string }

export type WebSearchResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'refused' | 'offline' | 'failed'; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type WebSearchApi = {
  get(): Promise<WebSearchResult<WebSearchState>>
  googleAccounts(): Promise<WebSearchResult<GoogleKeyAccount[]>>
  set(input: WebSearchSetInput): Promise<WebSearchResult<WebSearchState>>
  remove(provider: WebSearchProviderName): Promise<WebSearchResult<WebSearchState>>
  order(providers: readonly WebSearchProviderName[]): Promise<WebSearchResult<WebSearchState>>
}

export function parseWebSearchSet(raw: unknown): WebSearchSetInput | null {
  const parsed = parse(METHODS['websearch.set'].params, raw)
  return parsed.ok ? parsed.value : null
}

export function isWebSearchProvider(value: unknown): value is WebSearchProviderName {
  return (WEB_SEARCH_PROVIDERS as readonly unknown[]).includes(value)
}

export function parseWebSearchOrder(raw: unknown): readonly WebSearchProviderName[] | null {
  const parsed = parse(METHODS['websearch.order'].params, { providers: raw })
  return parsed.ok ? parsed.value.providers : null
}

type WebSearchWarning = { readonly limit: 'today' | 'month'; readonly percent: number }

function share(used: number, limit: number | null): number {
  return limit === null || limit <= 0 ? 0 : used / limit
}

export function nearLimit(provider: WebSearchProvider): WebSearchWarning | null {
  const today = share(provider.today, provider.dailyCap)
  if (today >= WEB_SEARCH_WARN_AT) return { limit: 'today', percent: Math.floor(today * 100) }
  const month = share(provider.month, provider.free)
  if (month >= WEB_SEARCH_WARN_AT) return { limit: 'month', percent: Math.floor(month * 100) }
  return null
}
