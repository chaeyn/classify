import {
  featureMissingText,
  type WebSearchProvider,
  type WebSearchProviderName,
} from '@chaeyn/classify-protocol'
import type { GoogleKeyAccount, WebSearchApi, WebSearchResult } from '../../shared/websearch'
import { isFake } from '../assistant/demoMode'

type FakeVariant = 'ready' | 'empty' | 'outdated'

const FREE: Record<WebSearchProviderName, Pick<WebSearchProvider, 'free' | 'dailyCap'>> = {
  exa: { free: 2_500, dailyCap: null },
  brave: { free: 1_000, dailyCap: null },
  tavily: { free: 1_000, dailyCap: null },
  google: { free: 5_000, dailyCap: 1_500 },
  searxng: { free: null, dailyCap: null },
}

const READY: WebSearchProvider[] = [
  { provider: 'exa', ready: true, month: 2_140, today: 31, ...FREE.exa, last4: '7f3a' },
  {
    provider: 'google',
    ready: true,
    month: 412,
    today: 38,
    ...FREE.google,
    account: 'acct-google-key',
  },
  {
    provider: 'searxng',
    ready: true,
    month: 57,
    today: 4,
    ...FREE.searxng,
    baseUrl: 'https://search.example.com',
  },
]

const GOOGLE_ACCOUNTS: GoogleKeyAccount[] = [{ id: 'acct-google-key', label: 'Work' }]

function variantOf(value: string | null): FakeVariant {
  return value === 'empty' || value === 'outdated' ? value : 'ready'
}

function createFakeWebSearch(variant: FakeVariant): WebSearchApi {
  if (variant === 'outdated') {
    const missing = { side: 'server', feature: 'websearch.get' } as const
    const outdated = async (): Promise<WebSearchResult<never>> => ({
      ok: false,
      code: 'outdated',
      error: featureMissingText(missing),
      missing,
    })
    return {
      get: outdated,
      googleAccounts: outdated,
      set: outdated,
      remove: outdated,
      order: outdated,
    }
  }
  let providers = variant === 'empty' ? [] : READY.map((item) => ({ ...item }))
  const accounts = variant === 'empty' ? [] : GOOGLE_ACCOUNTS
  const state = () => ({ ok: true as const, value: { providers } })
  return {
    get: async () => state(),
    googleAccounts: async () => ({ ok: true, value: accounts }),
    set: async (input) => {
      const secret = 'apiKey' in input ? input.apiKey : 'token' in input ? input.token : undefined
      if (secret?.includes('wrong')) {
        return {
          ok: false,
          code: 'refused',
          error: `${input.provider} check failed: 401 Unauthorized. Nothing was saved.`,
        }
      }
      const saved: WebSearchProvider = {
        provider: input.provider,
        ready: true,
        month: 0,
        today: 0,
        ...FREE[input.provider],
        ...('apiKey' in input ? { last4: input.apiKey.slice(-4) } : {}),
        ...('baseUrl' in input ? { baseUrl: input.baseUrl } : {}),
        ...('account' in input ? { account: input.account } : {}),
      }
      providers = [...providers.filter((item) => item.provider !== input.provider), saved]
      return state()
    },
    remove: async (provider) => {
      providers = providers.filter((item) => item.provider !== provider)
      return state()
    },
    order: async (names) => {
      providers = [
        ...names.flatMap((name) => providers.filter((item) => item.provider === name)),
        ...providers.filter((item) => !names.includes(item.provider)),
      ]
      return state()
    },
  }
}

let fake: WebSearchApi | null = null

export function webSearchApi(): WebSearchApi | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (isFake(query.get('fake'))) {
    return (fake ??= createFakeWebSearch(variantOf(query.get('fakeWebSearch'))))
  }
  return window.classify?.websearch ?? null
}
