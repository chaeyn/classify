import { useEffect, useState } from 'react'

export function useNativeFullscreen(): boolean {
  const [fullscreen, setFullscreen] = useState(false)

  useEffect(() => {
    if (window.classify?.platform !== 'darwin') return
    const source = window.classify.windowFullscreen
    if (!source) return

    let waitingForInitial = true
    const unsubscribe = source.onChange((next) => {
      waitingForInitial = false
      setFullscreen(next)
    })
    void source.get().then(
      (initial) => {
        if (waitingForInitial) setFullscreen(initial)
      },
      () => undefined,
    )

    return () => {
      waitingForInitial = false
      unsubscribe()
    }
  }, [])

  return fullscreen
}
