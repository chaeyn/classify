import { useEffect, useState } from 'react'
import type { ElicitationsSnapshot } from '../../shared/elicitations'
import { elicitationsSource } from './elicitationsSource'

export function useElicitations(): ElicitationsSnapshot | null {
  const [snapshot, setSnapshot] = useState<ElicitationsSnapshot | null>(null)

  useEffect(() => {
    const api = elicitationsSource()
    if (!api) return
    let mounted = true
    const off = api.onChange(setSnapshot)
    void api.snapshot().then((initial) => {
      if (mounted) setSnapshot((current) => current ?? initial)
    })
    return () => {
      mounted = false
      off()
    }
  }, [])

  return snapshot
}
