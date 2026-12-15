import { useEffect, useState } from 'react'
import type { ApprovalsSnapshot } from '../../shared/approvals'
import { approvalsSource } from './approvalsSource'

export function useApprovals(): ApprovalsSnapshot | null {
  const [snapshot, setSnapshot] = useState<ApprovalsSnapshot | null>(null)

  useEffect(() => {
    const api = approvalsSource()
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

export function useNow(live: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [live, intervalMs])

  return now
}
