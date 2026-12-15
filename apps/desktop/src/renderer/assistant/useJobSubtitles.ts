import { useEffect, useMemo, useState } from 'react'
import { rosterJobSubtitle } from './jobRoster'
import { useT } from '../i18n'
import { useAssistant } from './context'
import { usePageVisible } from './pageVisible'

export function useJobSubtitles(agentIds: readonly string[]): ReadonlyMap<string, string> {
  const t = useT()
  const { workers } = useAssistant()
  const [map, setMap] = useState<ReadonlyMap<string, string>>(() => new Map())
  const key = useMemo(() => agentIds.join('\0'), [agentIds])
  const enabled = Boolean(workers && agentIds.length > 0)

  const visible = usePageVisible()

  useEffect(() => {
    if (!workers || agentIds.length === 0 || !visible) return
    let cancelled = false
    const stops = agentIds.map((agentId) =>
      workers.watch({ agentId }, (snapshot) => {
        if (cancelled) return
        const line = rosterJobSubtitle(snapshot.workers)
        setMap((current) => {
          const previous = current.get(agentId)
          if (line === null ? previous === undefined : previous === line) return current
          const next = new Map(current)
          if (line === null) next.delete(agentId)
          else next.set(agentId, line)
          return next
        })
      }),
    )
    return () => {
      cancelled = true
      for (const stop of stops) stop()
    }
  }, [workers, key, agentIds, visible, t])

  return enabled ? map : EMPTY_MAP
}

const EMPTY_MAP: ReadonlyMap<string, string> = new Map()
