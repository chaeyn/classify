import { useEffect, useState } from 'react'
import {
  MAC_SERVER_UNSUPPORTED,
  type MacServerApi,
  type MacServerView,
} from '../../shared/mac-server'
import { isFake } from './demoMode'
import { fakeMacServerFor } from './fakeMacServer'

let fake: MacServerApi | null = null

export function macServerApi(): MacServerApi | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (isFake(query.get('fake'))) return (fake ??= fakeMacServerFor(query))
  return window.classify?.macServer ?? null
}

export function useMacServer(api: MacServerApi | null = macServerApi()): MacServerView {
  const [view, setView] = useState<MacServerView>(MAC_SERVER_UNSUPPORTED)
  useEffect(() => {
    if (!api) return
    let live = true
    const off = api.onChange((next) => live && setView(next))
    void api.view().then((next) => live && setView(next))
    return () => {
      live = false
      off()
    }
  }, [api])
  return view
}
