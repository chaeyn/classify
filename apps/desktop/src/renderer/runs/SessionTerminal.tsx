import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { PaneActivity } from '../../shared/pane-activity'
import type { RunControl, SessionKey, SessionKind } from '../../shared/runs'
import { WatchingPill } from '../workspace/WatchingPill'
import { onRunControlRequest, takePendingRunControl } from './controlRequests'
import { sessionTransport } from './runTransport'
import { FindBar } from './terminal/FindBar'
import { BACK_TAB } from './terminal/keys'
import { TerminalScreen } from './terminal/TerminalScreen'
import type { TerminalSession } from './terminal/transport'
import { terminalOpenFor } from './terminal/terminalOpenTiming'
import { useGhosttyTerminal } from './terminal/useGhosttyTerminal'
import { t, useT, type MessageKey } from '../i18n'

const QUICK_KEYS: ReadonlyArray<{
  readonly label: string
  readonly name: string
  readonly nameKey?: MessageKey
  readonly data: string
}> = [
  { label: 'Enter', name: 'Enter', data: '\r' },
  { label: 'Esc', name: 'Escape', data: '\x1b' },
  { label: '↑', name: 'Up arrow', nameKey: 'runs.key.up', data: '\x1b[A' },
  { label: '↓', name: 'Down arrow', nameKey: 'runs.key.down', data: '\x1b[B' },
  { label: 'Tab', name: 'Tab', data: '\t' },
  { label: '⇧Tab', name: 'Shift+Tab', data: BACK_TAB },
  { label: 'Ctrl-C', name: 'Ctrl+C', data: '\x03' },
]

const LIVE_LABEL: Record<SessionKind, Record<RunControl, MessageKey>> = {
  run: { watching: 'runs.session.runWatching', control: 'runs.session.runControl' },
  term: { watching: 'runs.session.termWatching', control: 'runs.session.termControl' },
}

function sessionLabel(session: TerminalSession, kind: SessionKind, control: RunControl): string {
  switch (session.kind) {
    case 'connecting':
      return t('runs.session.connecting')
    case 'live':
      if (session.status === 'connected') return t(LIVE_LABEL[kind][control])
      return session.status === 'reconnecting'
        ? t('runs.session.reconnecting')
        : t('runs.session.disconnected')
    case 'log':
      return t('runs.session.log')
    case 'error':
      return session.reason
  }
}

const COARSE_POINTER = '(pointer: coarse)'

function subscribeCoarsePointer(onChange: () => void): () => void {
  const query = window.matchMedia?.(COARSE_POINTER)
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeCoarsePointer,
    () => window.matchMedia?.(COARSE_POINTER).matches ?? false,
    () => false,
  )
}

function QuickKeys({ onKey }: { onKey: (data: string) => void }) {
  const t = useT()
  return (
    <div className="runs-quick-keys" role="group" aria-label={t('runs.quickKeys')}>
      {QUICK_KEYS.map((key) => (
        <button
          key={key.name}
          type="button"
          className="runs-button runs-key"
          aria-label={t('runs.sendKey', { key: key.nameKey ? t(key.nameKey) : key.name })}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onKey(key.data)}
        >
          {key.label}
        </button>
      ))}
    </div>
  )
}

export type SessionPaneApi = {
  readonly findOpen: boolean
  openFind(): void
  closeFind(): void
  readonly screenReader: boolean
  setScreenReader(on: boolean): void
  readonly status: string
  readonly canReconnect: boolean
  reconnect(): void
  readonly interactive: boolean
}

export function SessionTerminal({
  sessionKey,
  kind,
  label,
  screenLabel,
  activity = 'foreground',
  onPaneApi,
}: {
  sessionKey: SessionKey
  kind: SessionKind
  label: string
  screenLabel: string
  activity?: PaneActivity
  onPaneApi?: (api: SessionPaneApi | null) => void
}) {
  useT()
  const [control, setControl] = useState<RunControl>('watching')
  const transport = useMemo(() => {
    const bridge = sessionTransport(sessionKey)
    return {
      ...bridge,
      attach: async (cols: number, rows: number) => {
        const result = await bridge.attach(cols, rows)
        setControl(result.kind === 'live' ? result.control : 'watching')
        const wanted = takePendingRunControl(sessionKey)
        if (result.kind === 'live' && wanted && wanted !== result.control) {
          void window.classify.runs
            .setControl(sessionKey, wanted)
            .then(setControl)
            .catch(() => undefined)
        }
        return result
      },
    }
  }, [sessionKey])

  useEffect(
    () =>
      onRunControlRequest(sessionKey, (next) => {
        void window.classify.runs
          .setControl(sessionKey, next)
          .then(setControl)
          .catch(() => undefined)
      }),
    [sessionKey],
  )
  const [screenReader, setScreenReader] = useState(false)
  const terminal = useGhosttyTerminal(transport, {
    screenReader,
    activity,
    trace: terminalOpenFor(sessionKey),
  })
  const { session } = terminal
  const interactive = session.kind === 'live' && session.status !== 'disconnected'
  const inControl = interactive && control === 'control'
  const canReconnect =
    session.kind === 'error' || (session.kind === 'live' && session.status === 'disconnected')
  const touch = useCoarsePointer()
  const status = sessionLabel(session, kind, control)

  useEffect(() => {
    if (!onPaneApi) return
    onPaneApi({
      findOpen: terminal.find.open,
      openFind: terminal.find.openFind,
      closeFind: terminal.find.closeFind,
      screenReader,
      setScreenReader,
      status,
      canReconnect,
      reconnect: terminal.reconnect,
      interactive,
    })
  }, [
    onPaneApi,
    terminal.find.open,
    terminal.find.openFind,
    terminal.find.closeFind,
    screenReader,
    status,
    canReconnect,
    terminal.reconnect,
    interactive,
  ])

  useEffect(() => {
    if (!onPaneApi) return
    return () => onPaneApi(null)
  }, [onPaneApi])

  return (
    <section className="runs-terminal" data-variant="pane" aria-label={label}>
      {terminal.find.open && (
        <FindBar
          query={terminal.find.query}
          status={terminal.find.status}
          onQueryChange={terminal.find.setQuery}
          onNext={terminal.find.findNext}
          onPrevious={terminal.find.findPrevious}
          onClose={terminal.find.closeFind}
        />
      )}
      <TerminalScreen
        mount={terminal.mount}
        screenReader={terminal.screenReader}
        announcement={terminal.announcement}
        background={terminal.background}
        linkMenu={terminal.linkMenu}
        dropStatus={terminal.dropStatus}
        label={screenLabel}
        error={session.kind === 'error' ? session.reason : null}
      />
      {inControl && touch && <QuickKeys onKey={terminal.send} />}
      {kind === 'run' && interactive && (
        <WatchingPill
          control={control}
          request={(next) => window.classify.runs.setControl(sessionKey, next)}
          onChange={setControl}
        />
      )}
    </section>
  )
}
