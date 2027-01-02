import * as Collapsible from '@radix-ui/react-collapsible'
import { useLayoutEffect, useRef, useState } from 'react'
import { PANE_SHOWN_EVENT } from './stickToBottom'
import type { WorkerView } from '../../shared/jobs'
import { AgentAvatar } from './Avatar'
import { CompactTitle } from './CompactTitle'
import { useAssistantSelector, useNow } from './context'
import { formatAgo, formatDuration } from './format'
import { Icon } from './icons'
import { SubagentDot } from './Subagents'
import { IconButton } from './ui'
import { useT } from '../i18n'
import {
  focusedWorkerPane,
  openWorkersTab,
  openWorkerTab,
  useWorkspaceState,
} from '../workspace/workspaceStore'
import {
  isLiveWorker,
  showsWorkerDeviceChip,
  workerEngineLabel,
  workerActivityLine,
  workerActivityTitle,
  workerElapsedMs,
  workerSessionKey,
  workerStatusLabel,
  type WorkerDock as WorkerDockState,
} from './workerView'
import './workers.css'

function useWorkerModel(worker: WorkerView): string | null {
  const key = workerSessionKey(worker)
  return useAssistantSelector((state) => (key ? (state.subagents[key]?.model ?? null) : null))
}

export function WorkerDot({ worker }: { worker: WorkerView }) {
  return <SubagentDot sessionKey={workerSessionKey(worker) ?? worker.id} />
}

export function WorkerDeviceChip({ worker }: { worker: WorkerView }) {
  const t = useT()
  if (!showsWorkerDeviceChip(worker)) return null
  const deviceName = worker.deviceName ?? t('work.device.unknown')
  const label = [deviceName, worker.placement].filter(Boolean).join(' · ')
  const title = worker.deviceId && !worker.deviceName ? `${label} (${worker.deviceId})` : label
  const blocked =
    worker.status === 'waiting' &&
    Boolean(
      worker.placement &&
      (worker.placement.includes('but ') || worker.placement.includes('no device')),
    )
  return (
    <span className="worker-device-chip" data-blocked={blocked || undefined} title={title}>
      <Icon name="computer" size={11} />
      <span className="worker-device-name">{deviceName}</span>
    </span>
  )
}

function WorkerWhen({ worker }: { worker: WorkerView }) {
  const live = isLiveWorker(worker)
  const now = useNow(true, live ? 1000 : 30_000)
  return (
    <span className="worker-row-when">
      {live
        ? formatDuration(workerElapsedMs(worker, now))
        : formatAgo(Date.parse(worker.updatedAt), now)}
    </span>
  )
}

function WorkerRow({
  worker,
  selected,
  showOwner,
  ownerName,
  onSelect,
}: {
  worker: WorkerView
  selected: boolean
  showOwner?: boolean
  ownerName?: string
  onSelect(): void
}) {
  const t = useT()
  const engine = workerEngineLabel(worker, useWorkerModel(worker))
  const live = isLiveWorker(worker)
  const line = workerActivityLine(worker) ?? (live ? null : workerStatusLabel(worker))
  const lineTitle = workerActivityTitle(worker)
  const ownerId = showOwner ? (worker.agentId ?? null) : null
  const ownerLabel = ownerId ? (ownerName ?? ownerId) : null
  return (
    <li>
      <button
        type="button"
        className="worker-row"
        data-live={live || undefined}
        data-status={worker.status}
        aria-current={selected || undefined}
        onClick={onSelect}
      >
        {ownerId && ownerLabel ? (
          <AgentAvatar id={ownerId} name={ownerLabel} size="xs" />
        ) : (
          <WorkerDot worker={worker} />
        )}
        <span className="worker-row-text">
          <span className="worker-row-title" title={worker.title}>
            <CompactTitle title={worker.title} />
          </span>
          {ownerLabel ? (
            <span className="worker-row-sub">
              <span className="worker-row-owner">{ownerLabel}</span>
              {line ? (
                <span className="worker-row-result" title={lineTitle}>
                  {line}
                </span>
              ) : null}
            </span>
          ) : line ? (
            <span className="worker-row-result" title={lineTitle}>
              {line}
            </span>
          ) : null}
          <WorkerDeviceChip worker={worker} />
        </span>
        <span className="worker-row-meta">
          {worker.status === 'failed' ? (
            <span className="worker-row-failed">{t('work.status.failed')}</span>
          ) : null}
          <span className="worker-row-engine" title={engine}>
            {engine}
          </span>
          <WorkerWhen worker={worker} />
        </span>
      </button>
    </li>
  )
}

export function WorkerList({
  agentId,
  teamId,
  showOwner,
  memberNames,
  workers,
  label,
  position,
  sessionKey = null,
}: {
  agentId: string
  teamId?: string
  showOwner?: boolean
  memberNames?: Readonly<Record<string, string>>
  workers: readonly WorkerView[]
  label: string
  position?: { read(): number; save(value: number): void }
  sessionKey?: string | null
}) {
  useWorkspaceState()
  const active = focusedWorkerPane()
  const list = useRef<HTMLUListElement>(null)
  const localScroll = useRef(0)
  useLayoutEffect(() => {
    const element = list.current
    const host = element?.closest('.workspace-slot-host')
    if (!element) return
    const restore = () => {
      element.scrollTop = position?.read() ?? localScroll.current
    }
    restore()
    host?.addEventListener(PANE_SHOWN_EVENT, restore)
    return () => host?.removeEventListener(PANE_SHOWN_EVENT, restore)
  }, [position])
  return (
    <ul
      className="worker-list"
      aria-label={label}
      ref={list}
      onScroll={(event) => {
        localScroll.current = event.currentTarget.scrollTop
        position?.save(localScroll.current)
      }}
    >
      {workers.map((worker) => {
        const ownerId = worker.agentId ?? agentId
        return (
          <WorkerRow
            key={worker.id}
            worker={worker}
            selected={
              (active?.teamId ?? null) === (teamId ?? null) && active?.workerId === worker.id
            }
            showOwner={showOwner}
            ownerName={memberNames?.[ownerId]}
            onSelect={() =>
              openWorkerTab({
                agentId,
                workerId: worker.id,
                teamId,
                sessionKey,
              })
            }
          />
        )
      })}
    </ul>
  )
}

function FinishedSummary({
  agentId,
  teamId,
  sessionKey,
  count,
  onSeen,
}: {
  agentId: string
  teamId?: string
  sessionKey?: string | null
  count: number
  onSeen(): void
}) {
  const t = useT()
  return (
    <>
      <button
        type="button"
        className="worker-dock-summary"
        onClick={() => {
          onSeen()
          openWorkersTab({ agentId, teamId, sessionKey })
        }}
      >
        <Icon name="subagents" size={14} />
        {t('work.dock.finished', { count })}
      </button>
      <IconButton label={t('work.dismiss')} icon="close" iconSize={12} size="sm" onClick={onSeen} />
    </>
  )
}

export function WorkerDock({
  agentId,
  teamId,
  showOwner,
  memberNames,
  dock,
  onSeen,
  sessionKey = null,
}: {
  agentId: string
  teamId?: string
  showOwner?: boolean
  memberNames?: Readonly<Record<string, string>>
  dock: WorkerDockState
  onSeen(): void
  sessionKey?: string | null
}) {
  const t = useT()
  const [open, setOpen] = useState(true)
  const [pointerToggle, setPointerToggle] = useState(false)
  const [position] = useState(() => {
    let top = 0
    return {
      read: () => top,
      save: (value: number) => {
        top = value
      },
    }
  })
  if (dock.kind === 'hidden') return null
  if (dock.kind === 'finished') {
    return (
      <section className="worker-dock" data-state="finished" aria-label={t('work.dock.inChat')}>
        <FinishedSummary
          agentId={agentId}
          teamId={teamId}
          sessionKey={sessionKey}
          count={dock.finished.length}
          onSeen={onSeen}
        />
      </section>
    )
  }
  return (
    <Collapsible.Root asChild open={open} onOpenChange={setOpen}>
      <section
        className="worker-dock"
        data-state="live"
        data-pointer-toggle={pointerToggle || undefined}
        aria-label={t('work.dock.inChat')}
      >
        <Collapsible.Trigger
          className="worker-dock-toggle"
          onClick={(event) => setPointerToggle(event.detail > 0)}
        >
          <Icon name="subagents" size={14} />
          <span className="worker-dock-title">{t('work.workers')}</span>
          <span className="worker-dock-count">
            {t('work.dock.running', { count: dock.running.length })}
          </span>
          <Icon name="chevronRight" size={12} />
        </Collapsible.Trigger>
        <Collapsible.Content className="worker-dock-content">
          <WorkerList
            agentId={agentId}
            teamId={teamId}
            showOwner={showOwner}
            memberNames={memberNames}
            workers={dock.running}
            position={position}
            label={t('work.workers')}
            sessionKey={sessionKey}
          />
        </Collapsible.Content>
        {dock.finished.length > 0 && (
          <div className="worker-dock-finished">
            <FinishedSummary
              agentId={agentId}
              teamId={teamId}
              sessionKey={sessionKey}
              count={dock.finished.length}
              onSeen={onSeen}
            />
          </div>
        )}
      </section>
    </Collapsible.Root>
  )
}
