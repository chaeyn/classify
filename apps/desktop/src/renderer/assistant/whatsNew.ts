import { useEffect, useState } from 'react'

type ReleaseNotes = { readonly version: string; readonly text: string }

export function useReleaseNotes(): ReleaseNotes | null {
  const [notes, setNotes] = useState<ReleaseNotes | null>(null)
  useEffect(() => {
    const api = window.classify?.updater
    if (!api) return
    let live = true
    const apply = (snapshot: { currentVersion: string; releaseNotes: string }) => {
      if (live) setNotes({ version: snapshot.currentVersion, text: snapshot.releaseNotes })
    }
    void api.get().then(apply, () => undefined)
    const stop = api.onChange(apply)
    return () => {
      live = false
      stop()
    }
  }, [])
  return notes
}
