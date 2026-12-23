import { useEffect, useState } from 'react'
import { useAssistant } from './context'
import { showToast } from './toasts'
import { useServerSettings } from './useServerSettings'

export type PersonName =
  | { kind: 'off' }
  | { kind: 'unsupported' }
  | { kind: 'ready'; name: string | null; save(name: string | null): Promise<boolean> }

export function usePersonName(): PersonName {
  const { serverSettings = null } = useAssistant()
  const snapshot = useServerSettings(serverSettings)
  if (!serverSettings) return { kind: 'off' }
  if (snapshot.state !== 'ready') return { kind: 'off' }
  const { personName } = snapshot.defaults
  if (personName === undefined) return { kind: 'unsupported' }
  return {
    kind: 'ready',
    name: personName,
    async save(name) {
      const result = await serverSettings.update({ personName: name })
      if (!result.ok) showToast(result.error)
      return result.ok
    },
  }
}

export function useLocalAccountName(): string | null {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    const lookup = window.classify?.localAccountName
    if (!lookup) return
    let active = true
    void lookup()
      .catch(() => null)
      .then((next) => {
        if (active) setName(next)
      })
    return () => {
      active = false
    }
  }, [])
  return name
}
