import { useEffect, useState } from 'react'
import type { WorkerView } from '@chaeyn/classify-jobs'
import type { Agent } from '../../shared/assistant'
import type { RunControl } from '../../shared/runs'
import { WatchingPill } from '../workspace/WatchingPill'
import { getWorkspaceState, openUrlInPane, setMaximizedPane } from '../workspace/workspaceStore'
import {
  botComputerStore,
  botStatusDetail,
  isComputerActive,
  useBotComputerStore,
  type BotComputer,
  type BotStatusDetail,
  type ToolComputerKind,
} from './botComputerModel'
import { useAssistant, useAssistantSelector, useNow } from './context'
import { formatDuration } from './format'
import { Icon } from './icons'
import { IconButton } from './ui'
import { t as translate, useT, type MessageKey } from '../i18n'
import { workerActivityLine, workerKindLabel, workerStatusLabel } from './workerView'
import { StatusMark } from './StatusMark'
import './bot-computer.css'

const KIND_LABEL: Record<ToolComputerKind, MessageKey> = {
  browser: 'work.computer.kind.browser',
  desktop: 'work.computer.kind.desktop',
  terminal: 'work.computer.kind.terminal',
}

function meta(computer: BotComputer, now: number): string {
  if (computer.source === 'worker') {
    const { worker } = computer
    const elapsed = formatDuration(Math.max(0, now - Date.parse(worker.startedAt)))
    return [
      worker.where.label,
      workerKindLabel(worker.kind),
      workerStatusLabel(worker),
      elapsed,
    ].join(' · ')
  }
  const time = computer.live
    ? formatDuration(Math.max(0, now - computer.startedAt))
    : translate('work.computer.lastUsed')
  return [computer.where, translate(KIND_LABEL[computer.kind]), time].join(' · ')
}

function title(computer: BotComputer): string {
  return computer.source === 'worker' ? computer.worker.title : computer.what
}

function Screen({ computer }: { computer: BotComputer }) {
  const t = useT()
  if (computer.source === 'worker') {
    return (
      <pre className="bot-computer-output">
        {workerActivityLine(computer.worker) ?? t('work.computer.noOutput')}
      </pre>
    )
  }
  return (
    <>
      {computer.url ? (
        <p className="bot-computer-url">
          <Icon name="globe" size={12} />
          <span>{computer.url}</span>
        </p>
      ) : null}
      {computer.imageUrl ? (
        <img
          className="bot-computer-frame"
          src={computer.imageUrl}
          alt={t('work.computer.latestScreen', { what: computer.what })}
        />
      ) : null}
      {computer.output ? <pre className="bot-computer-output">{computer.output}</pre> : null}
      {!computer.imageUrl && !computer.output ? (
        <p className="bot-computer-empty">{t('work.computer.noScreen')}</p>
      ) : null}
    </>
  )
}

export function BotComputerStatus({ agent }: { agent: Agent }) {
  const t = useT()
  const { view, workers } = useBotComputerStore()
  const active = useAssistantSelector((state) =>
    isComputerActive(agent, Object.values(state.runs), workers[agent.id] ?? []),
  )
  if (!active) return null
  const open = !view?.teamId && view?.agentId === agent.id
  return (
    <IconButton
      label={open ? t('work.computer.hide') : t('work.computer.showPreview')}
      icon="computer"
      iconSize={16}
      className="icon-button bot-computer-status"
      aria-pressed={open}
      onClick={() => botComputerStore.togglePreview(agent.id)}
    />
  )
}

const STATUS_LABEL: Record<Exclude<BotStatusDetail, 'idle'>, MessageKey> = {
  working: 'sidebar.working',
  computer: 'work.computer.inUse',
  waiting: 'work.computer.waiting',
}

export function BotStatusMark({ agent }: { agent: Agent }) {
  const t = useT()
  const { workers } = useBotComputerStore()
  const now = useNow(true, 15_000)
  const detail = useAssistantSelector((state) =>
    botStatusDetail(agent, state, workers[agent.id] ?? [], now),
  )
  if (detail === 'idle') return null
  return (
    <StatusMark
      status={detail === 'waiting' ? 'waiting' : 'working'}
      label={t(STATUS_LABEL[detail])}
      className="bot-status-mark"
    />
  )
}

export function BotComputerPreview({
  computer,
  agentId,
  now,
}: {
  computer: BotComputer
  agentId: string
  now: number
}) {
  const t = useT()
  return (
    <aside
      className="worker-pane bot-computer-pane"
      aria-label={t('work.computer.label', { title: title(computer) })}
    >
      <header className="worker-pane-header">
        <div>
          <p className="worker-pane-kicker">{t('work.computer.kicker')}</p>
          <h2 className="worker-pane-title">{title(computer)}</h2>
          <p className="worker-pane-meta">{meta(computer, now)}</p>
        </div>
        <div className="worker-pane-header-actions">
          <IconButton
            label={t('work.computer.fullScreen')}
            icon="maximize"
            iconSize={16}
            onClick={() => botComputerStore.open(agentId, 'takeover')}
          />
          <IconButton
            label={t('work.computer.close')}
            icon="close"
            iconSize={16}
            onClick={() => botComputerStore.close()}
          />
        </div>
      </header>
      <section className="worker-pane-body">
        <Screen computer={computer} />
      </section>
    </aside>
  )
}

function useWorkerControl(agentId: string, worker: WorkerView | null) {
  const { workers } = useAssistant()
  const [error, setError] = useState<string | null>(null)
  const can = (cap: WorkerView['capabilities'][number]) =>
    Boolean(workers && worker?.capabilities.includes(cap))
  const request = async (next: RunControl): Promise<RunControl> => {
    if (!workers || !worker) return next === 'control' ? 'watching' : 'control'
    setError(null)
    const input = { agentId, workerId: worker.id }
    const result = await (next === 'control' ? workers.takeControl(input) : workers.release(input))
    if (result.ok) return next
    setError(result.error)
    return next === 'control' ? 'watching' : 'control'
  }
  return { controllable: can('takeControl'), canSteer: can('steer'), request, error, setError }
}

export function BotComputerTakeover({
  computer,
  agentId,
  now,
}: {
  computer: BotComputer
  agentId: string
  now: number
}) {
  const t = useT()
  const { workers } = useAssistant()
  const worker = computer.source === 'worker' ? computer.worker : null
  const control = useWorkerControl(agentId, worker)
  const [mode, setMode] = useState<RunControl>('watching')
  const [steer, setSteer] = useState('')
  const url = computer.source === 'tool' ? computer.url : (worker?.links?.url ?? null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      botComputerStore.exitTakeover()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const openInBrowserPane = () => {
    if (!url) return
    openUrlInPane(url)
    setMaximizedPane(getWorkspaceState().focusedPaneId)
    botComputerStore.close()
  }

  return (
    <div
      className="bot-computer-takeover"
      role="dialog"
      aria-modal="true"
      aria-label={t('work.computer.label', { title: title(computer) })}
    >
      <header className="bot-computer-takeover-bar">
        <Icon name="computer" size={16} />
        <div className="bot-computer-takeover-text">
          <span className="bot-computer-takeover-title">{title(computer)}</span>
          <span className="bot-computer-takeover-meta">{meta(computer, now)}</span>
        </div>
        {url && computer.source === 'tool' && computer.kind === 'browser' ? (
          <button type="button" className="link-button" onClick={openInBrowserPane}>
            {t('work.computer.openInBrowserPane')}
          </button>
        ) : null}
        <IconButton
          label={t('work.computer.exitFullScreen')}
          icon="restore"
          iconSize={16}
          onClick={() => botComputerStore.exitTakeover()}
        />
      </header>
      <div className="bot-computer-takeover-stage">
        <Screen computer={computer} />
        {mode === 'control' && worker && control.canSteer && workers ? (
          <form
            className="worker-pane-steer"
            onSubmit={(event) => {
              event.preventDefault()
              const text = steer.trim()
              if (!text) return
              void workers.steer({ agentId, workerId: worker.id, text }).then((result) => {
                if (result.ok) setSteer('')
                else control.setError(result.error)
              })
            }}
          >
            <input
              value={steer}
              onChange={(event) => setSteer(event.target.value)}
              placeholder={t('work.computer.steerPlaceholder')}
              aria-label={t('work.computer.steerLabel')}
            />
            <button type="submit" className="link-button" disabled={!steer.trim()}>
              {t('work.send')}
            </button>
          </form>
        ) : null}
        {control.error ? <p className="worker-pane-error">{control.error}</p> : null}
        {control.controllable ? (
          <WatchingPill control={mode} request={control.request} onChange={setMode} />
        ) : (
          <p className="bot-computer-note">{t('work.computer.watching')}</p>
        )}
      </div>
    </div>
  )
}
