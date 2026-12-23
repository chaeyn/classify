import { useEffect, useState } from 'react'
import { useT, type T } from '../i18n'

let cachedBrowserName: string | null = null
let inflight: Promise<string> | null = null

export function asideLabelFor(t: T, browserName: string | null): string {
  return browserName ? t('browser.openIn', { name: browserName }) : t('browser.openInBrowser')
}

function loadBrowserName(): Promise<string> {
  if (cachedBrowserName !== null) return Promise.resolve(cachedBrowserName)
  if (inflight) return inflight
  const api = typeof window !== 'undefined' ? window.classify?.browser : undefined
  if (!api?.defaultBrowserName) {
    cachedBrowserName = ''
    return Promise.resolve(cachedBrowserName)
  }
  inflight = api
    .defaultBrowserName()
    .then((name) => {
      cachedBrowserName = name || ''
      return cachedBrowserName
    })
    .catch(() => {
      cachedBrowserName = ''
      return cachedBrowserName
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function useAsideLabel(): string {
  const t = useT()
  const [name, setName] = useState<string | null>(() => cachedBrowserName)
  useEffect(() => {
    let live = true
    void loadBrowserName().then((next) => {
      if (live) setName(next)
    })
    return () => {
      live = false
    }
  }, [])
  return asideLabelFor(t, name)
}

export function resetAsideLabelCache(): void {
  cachedBrowserName = null
  inflight = null
}
