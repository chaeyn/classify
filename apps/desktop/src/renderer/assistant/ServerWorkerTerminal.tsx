import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RunControl } from '../../shared/runs'
import type { WorkerTerminalMode } from '../../shared/jobs'
import { FindBar } from '../runs/terminal/FindBar'
import { placeServerTerminalDrop } from '../runs/terminal/serverDrop'
import { TerminalScreen } from '../runs/terminal/TerminalScreen'
import type { TerminalTransport } from '../runs/terminal/transport'
import { useGhosttyTerminal } from '../runs/terminal/useGhosttyTerminal'
import { WatchingPill } from '../workspace/WatchingPill'
import { t } from '../i18n'
import { useAssistant } from './context'

function toMode(control: RunControl): WorkerTerminalMode {
  return control === 'control' ? 'control' : 'watch'
}

export function ServerWorkerTerminal({
  agentId,
  workerId,
  execId,
  label,
  screenLabel,
  controlRequest,
  onControlChange,
  onError,
}: {
  agentId: string
  workerId: string
  execId?: string
  label: string
  screenLabel: string
  controlRequest: RunControl
  onControlChange(control: RunControl): void
  onError?(error: string | null): void
}) {
  const { workers: api } = useAssistant()
  const [control, setControl] = useState<RunControl>(controlRequest)
  const controlRef = useRef<RunControl>(controlRequest)
  const sessionIdRef = useRef<string | null>(null)
  const sizeRef = useRef<{ cols: number; rows: number }>({ cols: 80, rows: 24 })
  const dataListenersRef = useRef(new Set<(data: string) => void>())
  const statusListenersRef = useRef(
    new Set<(status: 'connected' | 'reconnecting' | 'disconnected') => void>(),
  )
  const cleanupSubRef = useRef<(() => void) | null>(null)
  const onErrorRef = useRef(onError)
  const onControlChangeRef = useRef(onControlChange)
  useEffect(() => {
    onErrorRef.current = onError
    onControlChangeRef.current = onControlChange
  })

  const detachCurrent = useCallback(() => {
    cleanupSubRef.current?.()
    cleanupSubRef.current = null
    if (sessionIdRef.current && api?.terminalDetach) {
      api.terminalDetach(sessionIdRef.current)
    }
    sessionIdRef.current = null
  }, [api])

  const openSession = useCallback(
    async (
      nextControl: RunControl,
      cols: number,
      rows: number,
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      if (!api?.terminalAttach || !api.onTerminalData || !api.onTerminalStatus) {
        return { ok: false, error: t('work.terminal.unavailable') }
      }
      sizeRef.current = { cols, rows }
      let result: Awaited<ReturnType<typeof api.terminalAttach>>
      try {
        result = await api.terminalAttach({
          agentId,
          workerId,
          ...(execId ? { execId } : {}),
          mode: toMode(nextControl),
          cols,
          rows,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        onErrorRef.current?.(message)
        return { ok: false, error: message }
      }
      if (!result.ok) {
        onErrorRef.current?.(result.error)
        return result
      }
      onErrorRef.current?.(null)
      detachCurrent()
      sessionIdRef.current = result.sessionId
      controlRef.current = result.mode === 'control' ? 'control' : 'watching'
      setControl(controlRef.current)
      onControlChangeRef.current(controlRef.current)
      const offData = api.onTerminalData(result.sessionId, (chunk) => {
        for (const listener of dataListenersRef.current) listener(chunk)
      })
      const offStatus = api.onTerminalStatus(result.sessionId, (status) => {
        if (status === 'disconnected' && sessionIdRef.current === result.sessionId) {
          sessionIdRef.current = null
        }
        for (const listener of statusListenersRef.current) listener(status)
      })
      cleanupSubRef.current = () => {
        offData()
        offStatus()
      }
      return { ok: true }
    },
    [agentId, workerId, execId, api, detachCurrent],
  )

  const switchControl = useCallback(
    async (next: RunControl): Promise<RunControl> => {
      if (next === controlRef.current && sessionIdRef.current !== null) return next
      const opened = await openSession(next, sizeRef.current.cols, sizeRef.current.rows)
      return opened.ok ? controlRef.current : controlRef.current
    },
    [openSession],
  )

  useEffect(() => {
    if (controlRequest === controlRef.current) return
    if (sessionIdRef.current === null) {
      controlRef.current = controlRequest
      setControl(controlRequest)
      return
    }
    void switchControl(controlRequest)
  }, [controlRequest, switchControl])

  const transport = useMemo<TerminalTransport>(
    () => ({
      attach: async (cols, rows) => {
        const opened = await openSession(controlRef.current, cols, rows)
        if (!opened.ok) return { kind: 'error', reason: opened.error }
        return { kind: 'live', control: controlRef.current }
      },
      detach: () => {
        detachCurrent()
      },
      input: (data) => {
        if (sessionIdRef.current && controlRef.current === 'control') {
          api?.terminalInput?.(sessionIdRef.current, data)
        }
      },
      resize: (cols, rows) => {
        sizeRef.current = { cols, rows }
        if (sessionIdRef.current) api?.terminalResize?.(sessionIdRef.current, cols, rows)
      },
      scroll: (lines) => {
        if (sessionIdRef.current) api?.terminalScroll?.(sessionIdRef.current, lines)
      },
      onData: (callback) => {
        dataListenersRef.current.add(callback)
        return () => dataListenersRef.current.delete(callback)
      },
      onStatus: (callback) => {
        statusListenersRef.current.add(callback)
        return () => statusListenersRef.current.delete(callback)
      },
      copy: (text) => window.classify?.clipboard?.writeText(text) ?? Promise.resolve(),
      readClipboard: () => window.classify?.clipboard?.readText() ?? Promise.resolve(''),
      placeDrop: (input) => placeServerTerminalDrop(input),
    }),
    [api, detachCurrent, openSession],
  )

  const terminal = useGhosttyTerminal(transport, { screenReader: false, activity: 'foreground' })
  const interactive = terminal.session.kind === 'live' && terminal.session.status !== 'disconnected'

  return (
    <section
      className="runs-terminal"
      data-variant="pane"
      data-control={control}
      aria-label={label}
    >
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
        error={terminal.session.kind === 'error' ? terminal.session.reason : null}
      />
      {interactive && (
        <WatchingPill control={control} request={switchControl} onChange={setControl} />
      )}
    </section>
  )
}
