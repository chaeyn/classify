import { useEffect, useState } from 'react'
import type { TaskModelsApi, TaskModelsSnapshot } from '../../shared/task-models'

export function useTaskModels(api: TaskModelsApi | null | undefined): TaskModelsSnapshot {
  const [snapshot, setSnapshot] = useState<TaskModelsSnapshot>({ state: 'off' })
  useEffect(() => {
    if (!api) return
    let live = true
    const off = api.onChange((next) => {
      if (live) setSnapshot(next)
    })
    void api.snapshot().then(
      (next) => {
        if (live) setSnapshot(next)
      },
      (failure: unknown) => {
        if (live) {
          setSnapshot({
            state: 'failed',
            error: failure instanceof Error ? failure.message : String(failure),
          })
        }
      },
    )
    return () => {
      live = false
      off()
    }
  }, [api])
  return snapshot
}
