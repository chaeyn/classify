import { useEffect, useState } from 'react'
import type { ServerConnectorsApi, ServerConnectorsSnapshot } from '../../shared/server-connectors'
import { useAssistant } from './context'

export function useServerConnectorsApi(): ServerConnectorsApi | null {
  const { serverConnectors } = useAssistant()
  if (serverConnectors !== undefined) return serverConnectors
  return (typeof window === 'undefined' ? undefined : window.classify?.serverConnectors) ?? null
}

export function useServerConnectors(api: ServerConnectorsApi | null): ServerConnectorsSnapshot {
  const [snapshot, setSnapshot] = useState<ServerConnectorsSnapshot>({ state: 'off' })
  useEffect(() => {
    if (!api) return
    let live = true
    const off = api.onChange((next) => live && setSnapshot(next))
    void api.snapshot().then((next) => live && setSnapshot(next))
    return () => {
      live = false
      off()
    }
  }, [api])
  return snapshot
}
