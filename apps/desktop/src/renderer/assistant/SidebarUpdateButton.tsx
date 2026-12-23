import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { UpdaterSnapshot } from '../../shared/updater'
import { useAssistant } from './context'
import { Icon } from './icons'
import { t, useT } from '../i18n'
import { OptionalUpdateDialog } from './ReleaseUpdate'
import { assistantWorkRunning, installReadyUpdate } from './release-update'
import {
  fakeSidebarUpdate,
  nextSidebarUpdate,
  sidebarUpdateLabel,
  sidebarUpdateActionable,
  sidebarUpdateLines,
  sidebarUpdateProgress,
  sidebarUpdateTarget,
  sidebarUpdateWaiting,
  type SidebarUpdate,
  type SidebarUpdateRow,
} from './sidebar-update'
import './sidebar-update.css'
import { Hint } from './ui'
import { WaitingDevicesDialog } from './WaitingDevicesDialog'

type HintSide = 'top' | 'right'

function fakeUpdate(): ReturnType<typeof fakeSidebarUpdate> {
  return typeof window === 'undefined' ? null : fakeSidebarUpdate(window.location.search)
}

function useOfferedUpdate(fake: ReturnType<typeof fakeSidebarUpdate>) {
  const [live, setLive] = useState<{ update: SidebarUpdate; percent: number | null }>({
    update: [],
    percent: null,
  })
  useEffect(() => {
    if (fake) return
    const api = window.classify?.updater
    if (!api) return
    let active = true
    let receivedChange = false
    let previous: SidebarUpdate = []
    const apply = (snapshot: UpdaterSnapshot) => {
      if (!active) return
      previous = nextSidebarUpdate(previous, snapshot)
      setLive({
        update: previous,
        percent:
          snapshot.gate.kind !== 'forced' && snapshot.status.kind === 'downloading'
            ? Math.floor(snapshot.status.percent)
            : null,
      })
    }
    const stop = api.onChange((snapshot) => {
      receivedChange = true
      apply(snapshot)
    })
    void api.get().then((snapshot) => {
      if (!receivedChange) apply(snapshot)
    })
    return () => {
      active = false
      stop()
    }
  }, [fake])
  return fake ?? live
}

const DOWNLOAD_COUNT_MS = 220

function DownloadPercentage({ percent }: { percent: number }) {
  const [shown, setShown] = useState(percent)
  const current = useRef(percent)

  useEffect(() => {
    const start = current.current
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const show = (value: number) => {
      current.current = value
      setShown(Math.floor(value))
    }
    if (motion?.matches || percent <= start) {
      show(percent)
      return
    }

    let frame = 0
    let startedAt: number | undefined
    const tick = (now: number) => {
      startedAt ??= now
      const elapsed = Math.min(1, (now - startedAt) / DOWNLOAD_COUNT_MS)
      const eased = 1 - (1 - elapsed) ** 3
      show(Math.min(percent, start + (percent - start) * eased))
      if (elapsed < 1) frame = requestAnimationFrame(tick)
    }
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (!event.matches) return
      cancelAnimationFrame(frame)
      show(percent)
    }
    frame = requestAnimationFrame(tick)
    motion?.addEventListener?.('change', onMotionChange)
    return () => {
      cancelAnimationFrame(frame)
      motion?.removeEventListener?.('change', onMotionChange)
    }
  }, [percent])

  return (
    <span className="sidebar-update-percent" aria-hidden="true">
      {shown}%
    </span>
  )
}

async function workspaceRunning(): Promise<boolean> {
  try {
    const list = window.classify?.runs?.list
    if (!list) return false
    const listing = await list()
    return Boolean(listing?.runs.some((run) => run.state === 'running'))
  } catch {
    return false
  }
}

export function SidebarUpdateButton({ hintSide = 'top' }: { hintSide?: HintSide }) {
  const translate = useT()
  const progressId = useId()
  const fake = fakeUpdate()
  const offered = useOfferedUpdate(fake)
  const { percent } = offered
  const target = sidebarUpdateTarget(offered.update)
  const { store } = useAssistant()
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [dialog, setDialog] = useState(false)
  const [waiting, setWaiting] = useState<readonly SidebarUpdateRow[]>(fake?.waiting ?? [])
  const offeredUpdate = offered.update

  const go = useCallback(
    async (confirmed: boolean) => {
      setBusy(true)
      setDialog(false)
      setProblem(null)
      setFailure(null)
      const api = window.classify?.updater
      if (fake || !api || !target) return
      const waitingRows = sidebarUpdateWaiting(offeredUpdate)
      try {
        if (target === 'devices') {
          const outcome = await api.updateDevices()
          setBusy(false)
          if (!outcome.ok) {
            setWarning(false)
            setProblem(outcome.message)
            setFailure(outcome.message)
            setDialog(true)
          } else setWaiting(waitingRows)
          return
        }
        if (target === 'server') {
          await api.updateDevices()
          const outcome = await api.updateServer()
          setBusy(false)
          if (!outcome.ok) {
            setWarning(false)
            setProblem(outcome.message)
            setFailure(outcome.message)
            setDialog(true)
          } else setWaiting(waitingRows)
          return
        }
        const result = await installReadyUpdate({
          get: () => api.get(),
          check: () => api.check(),
          restart: () => api.restartToUpdate(),
          onChange: (listener) => api.onChange(listener),
          assistantRunning: assistantWorkRunning(store.getState()),
          workspaceRunning,
          confirmed,
        })
        if (result.kind === 'confirm') {
          setWarning(true)
          setDialog(true)
          setBusy(false)
          return
        }
        if (result.kind === 'failed') {
          setWarning(false)
          setProblem(result.message)
          setFailure(result.message)
          setDialog(true)
          setBusy(false)
          return
        }
      } catch (error) {
        setWarning(false)
        const message = error instanceof Error ? error.message : t('sidebar.update.didNotStart')
        setProblem(message)
        setFailure(message)
        setDialog(true)
        setBusy(false)
      }
    },
    [fake, store, target, offeredUpdate],
  )

  const actionable = sidebarUpdateActionable(offered.update)
  if (!actionable && percent === null && waiting.length === 0) return null
  const actionLabel = translate('sidebar.update.update')
  const progressLabel =
    percent === null ? undefined : translate('system.updates.status.downloading', { percent })
  const rows = sidebarUpdateProgress(offered.update, { busy, failure })
  const lines = sidebarUpdateLines(rows, translate)
  const hintLabel = sidebarUpdateLabel(rows, translate)
  const hint =
    lines.length === 0 ? undefined : (
      <ul className="sidebar-update-hint">
        {lines.map((line) => (
          <li key={line.key} className="sidebar-update-hint-row">
            <span className="sidebar-update-hint-name">{line.name}</span>
            <span className="sidebar-update-hint-versions">{line.versions}</span>
            <span className="sidebar-update-hint-state">{line.state}</span>
            {line.retry !== null && (
              <button
                type="button"
                className="sidebar-update-hint-retry"
                onClick={() => {
                  if (line.retry !== null) void window.classify?.updater?.updateDevice(line.retry)
                }}
              >
                {translate('sidebar.update.retry')}
              </button>
            )}
          </li>
        ))}
      </ul>
    )

  return (
    <>
      {actionable || percent !== null ? (
        <Hint label={hintLabel || actionLabel} content={hint} side={hintSide}>
          <button
            type="button"
            className="sidebar-footer-update"
            aria-label={hintLabel ? `${actionLabel}. ${hintLabel}` : actionLabel}
            aria-describedby={progressLabel ? progressId : undefined}
            aria-busy={busy || percent !== null}
            aria-disabled={!target || undefined}
            disabled={busy || (!target && percent !== null)}
            onClick={() => {
              if (target) void go(false)
            }}
          >
            {percent !== null ? (
              <DownloadPercentage percent={percent} />
            ) : busy ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <Icon name="cloudDownload" size={18} />
            )}
          </button>
        </Hint>
      ) : null}
      {progressLabel && (
        <span id={progressId} className="sr-only">
          {progressLabel}
        </span>
      )}
      {waiting.length > 0 ? (
        <WaitingDevicesDialog rows={waiting} onClose={() => setWaiting([])} />
      ) : null}
      {dialog ? (
        <OptionalUpdateDialog
          text={problem ?? translate('sidebar.update.newerReady')}
          open
          busy={busy}
          warning={warning}
          problem={null}
          onLater={() => {
            setDialog(false)
            setWarning(false)
            setProblem(null)
            setBusy(false)
          }}
          onRestart={() => void go(true)}
        />
      ) : null}
    </>
  )
}
