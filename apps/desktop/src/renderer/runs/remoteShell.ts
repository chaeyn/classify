import { useEffect, useState } from 'react'
import { parseOsc7, remoteShell, type Osc7, type RemoteShell } from '../../shared/remote-shell'
import type { SessionKey } from '../../shared/runs'

const OSC_MAX_CHARS = 4096
export const HINT_GRACE_MS = 5000

interface OscEvent {
  readonly code: string
  readonly payload: string
}

interface Hint<T> {
  readonly value: T
  readonly at: number
}

interface RemoteHints {
  readonly osc7: Hint<Osc7> | null
  readonly title: Hint<string> | null
}

interface RemoteState {
  readonly shell: RemoteShell
  readonly since: number
}

export const NO_HINTS: RemoteHints = { osc7: null, title: null }

export function createOscScanner(): (data: string) => OscEvent[] {
  let pending = ''
  return (data) => {
    const text = pending + data
    pending = ''
    const events: OscEvent[] = []
    let at = 0
    for (;;) {
      const start = text.indexOf('\x1b]', at)
      if (start === -1) {
        if (text.endsWith('\x1b')) pending = '\x1b'
        break
      }
      const bel = text.indexOf('\x07', start + 2)
      const st = text.indexOf('\x1b\\', start + 2)
      const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st)
      if (end === -1) {
        if (text.length - start <= OSC_MAX_CHARS) pending = text.slice(start)
        break
      }
      const body = text.slice(start + 2, end)
      const semi = body.indexOf(';')
      if (semi > 0) events.push({ code: body.slice(0, semi), payload: body.slice(semi + 1) })
      at = end + 1
    }
    return events
  }
}

export function applyOsc(hints: RemoteHints, events: readonly OscEvent[], at: number): RemoteHints {
  let next = hints
  for (const { code, payload } of events) {
    if (code === '7') {
      const value = parseOsc7(payload)
      if (value) next = { ...next, osc7: { value, at } }
    } else if (code === '0' || code === '2') {
      next = { ...next, title: { value: payload, at } }
    }
  }
  return next
}

export function nextRemoteState(
  previous: RemoteState | null,
  shell: RemoteShell | null,
  at: number,
): RemoteState | null {
  if (!shell) return null
  return { shell, since: previous ? previous.since : at }
}

export function remoteView(state: RemoteState | null, hints: RemoteHints): RemoteShell | null {
  if (!state) return null
  const { shell, since } = state
  const after = shell.shellHost === null ? since : since - HINT_GRACE_MS
  const fresh = <T>(hint: Hint<T> | null) => (hint && hint.at >= after ? hint.value : null)
  const own = remoteShell(shell.host, shell.shellHost, fresh(hints.osc7), fresh(hints.title))
  if (own.cwd !== null) return own
  return own.host === shell.host ? shell : { ...shell, host: own.host }
}

export function remoteLabel(local: string, remote: RemoteShell | null): string {
  return remote ? `${local} → ${remote.host}` : local
}

export function remoteCwd(
  local: string | null | undefined,
  remote: RemoteShell | null,
): string | null {
  return remote ? remote.cwd : (local ?? null)
}

export function useRemoteShell(key: SessionKey, enabled: boolean): RemoteShell | null {
  const [state, setState] = useState<RemoteState | null>(null)
  const [hints, setHints] = useState<RemoteHints>(NO_HINTS)

  useEffect(() => {
    if (!enabled) return
    const { runs } = window.classify
    const scan = createOscScanner()
    const offData = runs.onData(key, (data) => {
      const events = scan(data)
      if (events.length > 0) setHints((current) => applyOsc(current, events, Date.now()))
    })
    const offRemote = runs.onRemote(key, (shell) => {
      setState((previous) => nextRemoteState(previous, shell, Date.now()))
      if (!shell) setHints(NO_HINTS)
    })
    return () => {
      offData()
      offRemote()
      setState(null)
      setHints(NO_HINTS)
    }
  }, [key, enabled])

  return remoteView(state, hints)
}
