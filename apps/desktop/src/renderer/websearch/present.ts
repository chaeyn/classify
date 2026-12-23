import type { WebSearchProvider } from '@chaeyn/classify-protocol'
import { nearLimit, type GoogleKeyAccount } from '../../shared/websearch'
import { formatNumber, type T } from '../i18n'

export function monthLine(provider: WebSearchProvider, t: T): string {
  return provider.free === null
    ? t('websearch.month', { count: formatNumber(provider.month) })
    : t('websearch.monthOfFree', {
        used: formatNumber(provider.month),
        free: formatNumber(provider.free),
      })
}

export function todayLine(provider: WebSearchProvider, t: T): string | null {
  return provider.dailyCap === null
    ? null
    : t('websearch.today', {
        used: formatNumber(provider.today),
        cap: formatNumber(provider.dailyCap),
      })
}

export function warningLine(provider: WebSearchProvider, t: T): string | null {
  const warning = nearLimit(provider)
  if (!warning) return null
  return t(warning.limit === 'today' ? 'websearch.warnToday' : 'websearch.warnMonth', {
    percent: formatNumber(warning.percent),
  })
}

export function credentialLine(
  provider: WebSearchProvider,
  accounts: readonly GoogleKeyAccount[],
  t: T,
): string | null {
  if (provider.baseUrl) return provider.baseUrl
  if (provider.account) {
    const account = accounts.find((item) => item.id === provider.account)
    return t('websearch.account', { account: account?.label ?? provider.account })
  }
  if (provider.provider === 'google') return null
  return provider.last4 ? t('websearch.key', { last4: provider.last4 }) : t('websearch.keySaved')
}
