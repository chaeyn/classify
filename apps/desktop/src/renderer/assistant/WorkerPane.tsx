import * as Collapsible from '@radix-ui/react-collapsible'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as RadioGroup from '@radix-ui/react-radio-group'
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type {
  WorkerAccountOption,
  WorkerView,
  WorkersApi,
  WorkersControlResult,
} from '../../shared/jobs'
import { codexSignInDevice, deviceActionInput } from '../../shared/provider-rows'
import { workerTranscriptKey } from '../../shared/worker-transcript'
import type { RunControl, SessionKey } from '../../shared/runs'
import { MarkdownLink } from '../links/MarkdownLink'
import { openLinkFromGesture } from '../links/openLink'
import { requestRunControl } from '../runs/controlRequests'
import { useRuns } from '../runs/useRuns'
import { AgentAvatar } from './Avatar'
import { botComputerStore } from './botComputerModel'
import { Composer } from './Composer'
import {
  useAssistant,
  useAssistantSelector,
  useDraftAssistantState,
  useNow,
  usePortalContainer,
} from './context'
import { formatDuration } from './format'
import { Icon } from './icons'
import { CompactTitle } from './CompactTitle'
import { SignInStrip } from './SignInStrip'
import { StartWorkerDialog } from './StartWorkerDialog'
import { selectAgents, selectRecentSubagents, selectSessionTimeline } from './store'
import { SubagentList } from './Subagents'
import { Thread } from './Thread'
import { IconButton } from './ui'
import { useSubscriptions } from './useSubscriptions'
import { t as translate, useT, type MessageKey } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { WorkerDeviceChip, WorkerDot, WorkerList } from './WorkerRows'
import { workerPstackRow } from './workerPstack'
import { workerRunKey } from './workerRun'
import { isWorkerProgressReport, formatWorkerReport } from './workerReport'
import { workerStopButton, type WorkerStopButton } from './workerStop'
import { workerTimeline } from './workerTimeline'
import { withWorkerDraft } from './workerStream'
import { setWorkerViewMode, useWorkerViewMode, type WorkerViewMode } from './workerViewMode'
import {
  isLiveWorker,
  showsWorkerDeviceChip,
  workerElapsedMs,
  workerEngineLabel,
  workerSessionKey,
  workerSections,
  workerStatusLabel,
  type TeamWorkerScope,
  type WorkerSections,
} from './workerView'
import { openWorkersTab } from '../workspace/workspaceStore'
import './workers.css'

const Markdown = lazy(() => import('./Markdown').then((mod) => ({ default: mod.Markdown })))
const ServerWorkerTerminal = lazy(() =>
  import('./ServerWorkerTerminal').then((mod) => ({ default: mod.ServerWorkerTerminal })),
)
const SessionTerminal = lazy(() =>
  import('../runs/SessionTerminal').then((mod) => ({ default: mod.SessionTerminal })),
)

const WORKED: Record<WorkerView['status'], MessageKey> = {
  queued: 'work.pane.workingFor',
  running: 'work.pane.workingFor',
  waiting: 'work.pane.workingFor',
  blocked: 'work.pane.workingFor',
  stale: 'work.pane.workedFor',
  done: 'work.pane.workedFor',
  failed: 'work.pane.failedAfter',
  cancelled: 'work.pane.stoppedAfter',
}

function workedLine(worker: WorkerView, now: number): string {
  const key = worker.stale ? 'work.pane.workedFor' : WORKED[worker.status]
  return translate(key, { duration: formatDuration(workerElapsedMs(worker, now)) })
}

function CloseButton({ onClose }: { onClose?: () => void }) {
  const t = useT()
  return (
    <IconButton
      label={t('work.pane.close')}
      icon="close"
      iconSize={16}
      size="sm"
      onClick={onClose ?? (() => botComputerStore.close())}
    />
  )
}

type Notice = { tone: 'info' | 'error'; text: string }

const CLAUDE_ENGINES = new Set(['claude', 'claude-code'])

function canSwitchAccount(worker: WorkerView): boolean {
  return (
    CLAUDE_ENGINES.has(worker.engine ?? '') &&
    worker.capabilities.includes('rerun') &&
    worker.where.kind !== 'node' &&
    worker.where.kind !== 'cloud'
  )
}

function SwitchAccountMenu({
  worker,
  agentId,
  onNotice,
}: {
  worker: WorkerView
  agentId: string
  onNotice(notice: Notice | null): void
}) {
  const t = useT()
  const { workers: api } = useAssistant()
  const container = usePortalContainer()
  const [accounts, setAccounts] = useState<readonly WorkerAccountOption[] | null>(null)
  const load = (open: boolean) => {
    if (!open || accounts !== null || !api?.startOptions) return
    void api.startOptions().then(
      (options) => setAccounts(options.accounts),
      () => setAccounts([]),
    )
  }
  const choices = (accounts ?? []).filter((account) => account.id !== worker.account)
  const switchTo = async (account: WorkerAccountOption) => {
    if (!api?.switchAccount) return
    onNotice(null)
    const result = await api.switchAccount({ agentId, workerId: worker.id, account: account.id })
    onNotice(
      result.ok
        ? { tone: 'info', text: t('work.pane.switched', { account: account.label }) }
        : { tone: 'error', text: result.error },
    )
  }
  return (
    <DropdownMenu.Sub onOpenChange={load}>
      <DropdownMenu.SubTrigger className="menu-item">
        <Icon name="usage" />
        <span className="menu-item-title">{t('work.pane.switchAccount')}</span>
        <Icon name="chevronRight" size={12} />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.SubContent className="menu" sideOffset={6}>
          {accounts === null ? (
            <DropdownMenu.Item className="menu-item" disabled>
              {t('work.pane.switchLoading')}
            </DropdownMenu.Item>
          ) : choices.length === 0 ? (
            <DropdownMenu.Item className="menu-item" disabled>
              {t('work.pane.switchNone')}
            </DropdownMenu.Item>
          ) : (
            choices.map((account) => (
              <DropdownMenu.Item
                key={account.id}
                className="menu-item"
                disabled={!account.signedIn}
                onSelect={() => void switchTo(account)}
              >
                <span className="menu-item-title">{account.label}</span>
                {account.signedIn ? null : (
                  <span className="menu-item-detail">{t('work.start.signedOut')}</span>
                )}
              </DropdownMenu.Item>
            ))
          )}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  )
}

function WorkerMenu({
  worker,
  agentId,
  teamId,
  runKey,
  stopButton,
  onStop,
  onServerControl,
  onNotice,
}: {
  worker: WorkerView
  agentId: string
  teamId?: string
  runKey: SessionKey | null
  stopButton: WorkerStopButton
  onStop(): void
  onServerControl(control: RunControl): void
  onNotice(notice: Notice | null): void
}) {
  const t = useT()
  const { workers: api } = useAssistant()
  const container = usePortalContainer()
  const switchFeature = useServerFeature('worker.switch')
  const can = (cap: WorkerView['capabilities'][number]) => worker.capabilities.includes(cap)
  const target = { agentId, workerId: worker.id }
  const url = worker.links?.url ?? worker.links?.prUrl
  const run = async (action: () => Promise<WorkersControlResult>) => {
    onNotice(null)
    const result = await action()
    if (!result.ok) onNotice({ tone: 'error', text: result.error })
  }
  const takeControl = async () => {
    if (!api) return
    onNotice(null)
    if (worker.serverTerminal) {
      onServerControl('control')
      setWorkerViewMode('terminal')
      return
    }
    const result = await api.takeControl(target)
    if (!result.ok) {
      onNotice({ tone: 'error', text: result.error })
      return
    }
    if (runKey) {
      requestRunControl(runKey, 'control')
      setWorkerViewMode('terminal')
      return
    }
    onNotice({
      tone: 'info',
      text: t('work.pane.attachOn', {
        where: result.where.label,
        target: result.attach.target,
      }),
    })
  }
  const release = async () => {
    if (!api) return
    if (worker.serverTerminal) {
      onServerControl('watching')
      return
    }
    if (runKey) requestRunControl(runKey, 'watching')
    await run(() => api.release(target))
  }
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="icon-button"
        data-size="sm"
        aria-label={t('work.pane.actions')}
      >
        <Icon name="more" size={16} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content className="menu" side="bottom" align="end" sideOffset={6}>
          {api && can('takeControl') ? (
            <DropdownMenu.Item className="menu-item" onSelect={() => void takeControl()}>
              <Icon name="terminal" />
              {t('work.pane.takeControl')}
            </DropdownMenu.Item>
          ) : null}
          {api && can('release') ? (
            <DropdownMenu.Item className="menu-item" onSelect={() => void release()}>
              <Icon name="restore" />
              {t('work.pane.release')}
            </DropdownMenu.Item>
          ) : null}
          {api && can('rerun') ? (
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => void run(() => api.rerun(target))}
            >
              <Icon name="retry" />
              {t('work.pane.rerun')}
            </DropdownMenu.Item>
          ) : null}
          {api?.switchAccount && switchFeature.kind === 'ready' && canSwitchAccount(worker) ? (
            <SwitchAccountMenu worker={worker} agentId={agentId} onNotice={onNotice} />
          ) : null}
          {can('open') && url ? (
            <DropdownMenu.Item
              className="menu-item"
              onClick={(event) => openLinkFromGesture(url, event)}
            >
              <Icon name="globe" />
              {t('work.pane.openLink')}
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() =>
              botComputerStore.open(
                agentId,
                'takeover',
                { kind: 'worker', workerId: worker.id },
                teamId,
              )
            }
          >
            <Icon name="maximize" />
            {t('work.computer.fullScreen')}
          </DropdownMenu.Item>
          {stopButton === 'stop' ? (
            <DropdownMenu.Item className="menu-item" data-variant="danger" onSelect={onStop}>
              <Icon name="stop" />
              {t('work.pane.stop')}
            </DropdownMenu.Item>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function WorkedLine({ worker }: { worker: WorkerView }) {
  const now = useNow(isLiveWorker(worker), 1000)
  return <p className="worker-transcript-worked">{workedLine(worker, now)}</p>
}

function RecordTranscript({ worker }: { worker: WorkerView }) {
  const t = useT()
  const links = [worker.links?.prUrl, worker.links?.url].filter((link): link is string =>
    Boolean(link),
  )
  const report =
    worker.output ??
    (worker.kind === 'command' || isWorkerProgressReport(worker.progress)
      ? (worker.progress ?? null)
      : null)
  const formatted = useMemo(() => (report === null ? null : formatWorkerReport(report)), [report])
  return (
    <section className="worker-record" aria-label={t('work.record', { name: worker.title })}>
      <WorkedLine worker={worker} />
      {formatted ? (
        <div className="worker-transcript-output">
          <Suspense fallback={<p className="plain-text">{report}</p>}>
            <Markdown text={formatted} breaks />
          </Suspense>
        </div>
      ) : (
        <p className="worker-transcript-note">
          {worker.progress ??
            (isLiveWorker(worker) ? t('work.working') : workerStatusLabel(worker))}
        </p>
      )}
      {links.length > 0 ? (
        <ul className="worker-transcript-links">
          {links.map((link) => (
            <li key={link}>
              <MarkdownLink href={link}>{link}</MarkdownLink>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

function TurnTranscript({ worker }: { worker: WorkerView }) {
  const t = useT()
  const items = useMemo(() => withWorkerDraft(workerTimeline(worker), worker), [worker])
  return <Thread items={items} label={t('work.conversation', { name: worker.title })} />
}

const VIEW_LABELS: Record<WorkerViewMode, MessageKey> = {
  conversation: 'work.pane.view.conversation',
  terminal: 'work.pane.view.terminal',
}

function ViewToggle({
  view,
  terminal,
  hintId,
  onChange,
}: {
  view: WorkerViewMode
  terminal: boolean
  hintId: string | undefined
  onChange: (mode: WorkerViewMode) => void
}) {
  const t = useT()
  return (
    <RadioGroup.Root
      className="segmented worker-view-toggle"
      aria-label={t('work.pane.viewLabel')}
      orientation="horizontal"
      value={view}
      onValueChange={(value) => {
        if (value === 'conversation' || value === 'terminal') onChange(value)
      }}
    >
      {(['conversation', 'terminal'] as const).map((mode) => {
        const disabled = mode === 'terminal' && !terminal
        return (
          <RadioGroup.Item
            key={mode}
            value={mode}
            className="segment"
            disabled={disabled}
            aria-describedby={disabled ? hintId : undefined}
          >
            {t(VIEW_LABELS[mode])}
          </RadioGroup.Item>
        )
      })}
    </RadioGroup.Root>
  )
}

function TerminalHint({ worker, id }: { worker: WorkerView; id: string }) {
  const t = useT()
  if (!worker.attach || worker.serverTerminal) return null
  return (
    <span id={id} hidden>
      {t('work.pane.terminalHintBefore', { where: worker.where.label })}{' '}
      <code>tmux attach -t {worker.attach.target}</code> {t('work.pane.terminalHintAfter')}
    </span>
  )
}

function SessionTranscript({ worker, sessionKey }: { worker: WorkerView; sessionKey: string }) {
  const t = useT()
  const { store } = useAssistant()
  const timelineState = useDraftAssistantState()
  const transcript = useAssistantSelector((state) => state.transcripts[sessionKey])
  const older = useAssistantSelector((state) => state.historyPaging[sessionKey]?.older ?? 'hidden')
  const now = useNow(isLiveWorker(worker), 60_000)
  useEffect(() => store.loadTranscript(sessionKey), [store, sessionKey])
  const onLoadOlder = useCallback(() => store.loadOlder(sessionKey), [store, sessionKey])
  const items = useMemo(
    () => selectSessionTimeline(timelineState, sessionKey, now),
    [timelineState, sessionKey, now],
  )
  if (transcript?.status === 'ready' && items.length > 0) {
    return (
      <Thread
        key={sessionKey}
        items={items}
        label={t('work.conversation', { name: worker.title })}
        older={older}
        onLoadOlder={onLoadOlder}
      />
    )
  }
  if (transcript?.status === 'ready' || transcript?.status === 'failed') {
    return <RecordTranscript worker={worker} />
  }
  return <p className="worker-pane-empty">{t('common.loading')}</p>
}

function AttachedWorkerDetail({
  worker,
  agentId,
  listAgentId,
  teamId,
  ownerName,
  onClose,
  onBack,
}: {
  worker: WorkerView
  agentId: string
  listAgentId: string
  teamId?: string
  ownerName?: string | null
  onClose?: () => void
  onBack?: () => void
}) {
  const { listing } = useRuns()
  return (
    <WorkerDetailView
      worker={worker}
      agentId={agentId}
      listAgentId={listAgentId}
      teamId={teamId}
      ownerName={ownerName}
      onClose={onClose}
      onBack={onBack}
      runKey={workerRunKey(listing, worker.id)}
    />
  )
}

function WorkerDetail({
  worker,
  agentId,
  listAgentId,
  teamId,
  ownerName,
  onClose,
  onBack,
}: {
  worker: WorkerView
  agentId: string
  listAgentId: string
  teamId?: string
  ownerName?: string | null
  onClose?: () => void
  onBack?: () => void
}) {
  return worker.attach && !worker.serverTerminal ? (
    <AttachedWorkerDetail
      worker={worker}
      agentId={agentId}
      listAgentId={listAgentId}
      teamId={teamId}
      ownerName={ownerName}
      onClose={onClose}
      onBack={onBack}
    />
  ) : (
    <WorkerDetailView
      worker={worker}
      agentId={agentId}
      listAgentId={listAgentId}
      teamId={teamId}
      ownerName={ownerName}
      onClose={onClose}
      onBack={onBack}
      runKey={null}
    />
  )
}

function rerunOnce(
  api: WorkersApi,
  target: { agentId: string; workerId: string },
  busy: { current: boolean },
  onError: (error: string) => void,
) {
  if (busy.current) return
  busy.current = true
  void api.rerun(target).then((result) => {
    busy.current = false
    if (!result.ok) onError(result.error)
  })
}

function CodexSignIn({ worker, agentId }: { worker: WorkerView; agentId: string }) {
  const t = useT()
  const { workers: api, subscriptions } = useAssistant()
  const { snapshot } = useSubscriptions()
  const device = codexSignInDevice(snapshot, worker.deviceId)
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(false)
  const rerunning = useRef(false)
  const ready = device?.status === 'signed-in'
  const workerId = worker.id
  useEffect(() => {
    if (!asked.current || !ready || !api) return
    asked.current = false
    rerunOnce(api, { agentId, workerId }, rerunning, setError)
  }, [ready, api, agentId, workerId])
  if (!api || !subscriptions || !device) return null
  const name = worker.deviceName ?? device.deviceName
  const signIn = async () => {
    setError(null)
    if (ready) {
      rerunOnce(api, { agentId, workerId }, rerunning, setError)
      return
    }
    asked.current = true
    const result = await subscriptions.signIn(deviceActionInput(device))
    if (!result.ok) {
      asked.current = false
      setError(result.error)
    }
  }
  return (
    <div className="worker-pane-signin">
      {device.signingIn ? (
        <SignInStrip device={device} api={subscriptions} />
      ) : (
        <button
          type="button"
          className="text-button"
          data-variant="primary"
          onClick={() => void signIn()}
        >
          {t('work.pane.signInCodex', { device: name })}
        </button>
      )}
      {error ? (
        <p className="worker-pane-message" data-tone="error" role="status">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function WorkerDetailView({
  worker,
  agentId,
  listAgentId,
  teamId,
  ownerName,
  onClose,
  onBack,
  runKey,
}: {
  worker: WorkerView
  agentId: string
  listAgentId: string
  teamId?: string
  ownerName?: string | null
  onClose?: () => void
  onBack?: () => void
  runKey: SessionKey | null
}) {
  const t = useT()
  const { workers: api } = useAssistant()
  const [notice, setNotice] = useState<Notice | null>(null)
  const [serverControl, setServerControl] = useState<RunControl>('watching')
  const [commandView, setCommandView] = useState<WorkerViewMode>('conversation')
  const preferred = useWorkerViewMode()
  const sessionKey =
    workerSessionKey(worker) ??
    (worker.transcriptConversation ? workerTranscriptKey(worker.transcriptConversation) : null)
  const hintId = useId()
  const hasServerTerminal = Boolean(worker.serverTerminal && api?.terminalAttach)
  const terminal = runKey !== null || hasServerTerminal
  const hasAttach = Boolean(worker.attach || hasServerTerminal)
  const pstackRow = workerPstackRow(worker)
  const command = worker.kind === 'command'
  const view = hasAttach && terminal ? (command ? commandView : preferred) : 'conversation'
  const changeView = (mode: WorkerViewMode) => {
    if (command) setCommandView(mode)
    else setWorkerViewMode(mode)
  }
  const [stopRequestedFor, setStopRequestedFor] = useState<string | null>(null)
  const stopButton = workerStopButton(worker, { canControl: Boolean(api), stopRequestedFor })
  const stop = () => {
    if (!api || stopButton !== 'stop') return
    const run = worker.startedAt
    setNotice(null)
    setStopRequestedFor(run)
    const failed = (error: string) => {
      setStopRequestedFor((current) => (current === run ? null : current))
      setNotice({ tone: 'error', text: error })
    }
    api.stop({ agentId, workerId: worker.id }).then(
      (result) => {
        if (!result.ok) failed(result.error)
      },
      (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
    )
  }
  return (
    <>
      <header className="worker-pane-bar">
        <IconButton
          label={t('work.pane.back')}
          icon="chevronLeft"
          iconSize={16}
          size="sm"
          onClick={
            onBack ??
            (() => botComputerStore.open(listAgentId, 'preview', { kind: 'workers' }, teamId))
          }
        />
        {ownerName ? (
          <AgentAvatar id={agentId} name={ownerName} size="xs" />
        ) : (
          <WorkerDot worker={worker} />
        )}
        <h2 className="worker-pane-name" title={worker.title}>
          <CompactTitle title={worker.title} />
        </h2>
        {hasAttach ? (
          <ViewToggle
            view={view}
            terminal={terminal}
            hintId={terminal ? undefined : hintId}
            onChange={changeView}
          />
        ) : null}
        <span className="worker-pane-state">
          {ownerName ? `${ownerName} · ` : ''}
          {workerStatusLabel(worker)} · {workerEngineLabel(worker)}
        </span>
        <WorkerMenu
          worker={worker}
          agentId={agentId}
          teamId={teamId}
          runKey={runKey}
          stopButton={stopButton}
          onStop={stop}
          onServerControl={setServerControl}
          onNotice={setNotice}
        />
        <CloseButton onClose={onClose} />
      </header>
      {worker.placement || showsWorkerDeviceChip(worker) ? (
        <div className="worker-pane-placement">
          <WorkerDeviceChip worker={worker} />
          {worker.placement ? (
            <span className="worker-pane-placement-reason">{worker.placement}</span>
          ) : null}
        </div>
      ) : null}
      {pstackRow ? (
        <p className="worker-pane-pstack" data-state={pstackRow.state}>
          {pstackRow.text}
        </p>
      ) : null}
      <div className="worker-pane-scroll" data-view={view}>
        {view === 'terminal' && hasServerTerminal ? (
          <Suspense fallback={null}>
            <ServerWorkerTerminal
              agentId={agentId}
              workerId={worker.id}
              label={t('work.pane.terminalFor', { title: worker.title })}
              screenLabel={t('work.pane.terminalForWorker', { title: worker.title })}
              controlRequest={serverControl}
              onControlChange={setServerControl}
              onError={(error) => setNotice(error ? { tone: 'error', text: error } : null)}
            />
          </Suspense>
        ) : view === 'terminal' && runKey ? (
          <Suspense fallback={null}>
            <SessionTerminal
              sessionKey={runKey}
              kind="run"
              label={t('work.pane.terminalFor', { title: worker.title })}
              screenLabel={t('work.pane.terminalForWorker', { title: worker.title })}
            />
          </Suspense>
        ) : sessionKey ? (
          <SessionTranscript worker={worker} sessionKey={sessionKey} />
        ) : worker.transcript?.length ? (
          <TurnTranscript worker={worker} />
        ) : (
          <RecordTranscript worker={worker} />
        )}
      </div>
      {worker.attach && !terminal ? <TerminalHint worker={worker} id={hintId} /> : null}
      {worker.codexSignIn ? <CodexSignIn worker={worker} agentId={agentId} /> : null}
      {notice ? (
        <p className="worker-pane-message" data-tone={notice.tone} role="status">
          {notice.text}
        </p>
      ) : null}
      {api && worker.kind !== 'command' && worker.capabilities.includes('steer') ? (
        <div className="worker-pane-composer">
          <Composer
            key={worker.id}
            draftKey={`worker:${agentId}:${worker.id}`}
            placeholder={t('work.pane.followUp')}
            compact
            running={stopButton !== 'hidden'}
            stopping={stopButton === 'stopping'}
            runningSendLabel={t('work.send')}
            disabled={false}
            onSend={(text) => {
              setNotice(null)
              void api.steer({ agentId, workerId: worker.id, text }).then((result) => {
                if (!result.ok) setNotice({ tone: 'error', text: result.error })
              })
            }}
            onAbort={stop}
          />
        </div>
      ) : null}
    </>
  )
}

const RECENT_SUBAGENTS = 6

export type TeamWorkersContext = {
  readonly id: string
  readonly name: string
  readonly memberIds: readonly string[]
  readonly memberNames: Readonly<Record<string, string>>
  readonly sessionKeys: ReadonlySet<string>
}

function RecentSubagents({
  agentId,
  memberIds,
}: {
  agentId: string
  memberIds?: readonly string[]
}) {
  const t = useT()
  const subagentMap = useAssistantSelector((state) => state.subagents)
  const now = useNow(true, 60_000)
  const subagents = useMemo(() => {
    const state = { subagents: subagentMap }
    if (!memberIds || memberIds.length === 0) {
      return selectRecentSubagents(state, agentId).slice(0, RECENT_SUBAGENTS)
    }
    const seen = new Set<string>()
    return memberIds
      .flatMap((id) => selectRecentSubagents(state, id))
      .filter((subagent) => {
        if (seen.has(subagent.sessionKey)) return false
        seen.add(subagent.sessionKey)
        return true
      })
      .sort(
        (a, b) =>
          Number(b.state === 'running') - Number(a.state === 'running') ||
          b.startedAt - a.startedAt,
      )
      .slice(0, RECENT_SUBAGENTS)
  }, [subagentMap, agentId, memberIds])
  if (subagents.length === 0) return null
  return (
    <section className="worker-pane-subagents" aria-label={t('work.pane.subagents')}>
      <h3 className="worker-section-title">{t('work.pane.subagents')}</h3>
      <SubagentList subagents={subagents} now={now} label={t('work.pane.recentSubagents')} />
    </section>
  )
}

const SECTION_TITLES: Record<keyof WorkerSections, MessageKey> = {
  running: 'work.status.running',
  finished: 'work.pane.finished',
}

const SECTION_LABELS: Record<keyof WorkerSections, MessageKey> = {
  running: 'work.pane.runningWorkers',
  finished: 'work.pane.finishedWorkers',
}

function WorkerSection({
  title,
  count,
  children,
}: {
  title: string
  count: number
  children: React.ReactNode
}) {
  const id = useId()
  const [pointer, setPointer] = useState(false)
  return (
    <Collapsible.Root defaultOpen asChild>
      <section
        className="worker-section"
        aria-labelledby={id}
        data-pointer-toggle={pointer || undefined}
      >
        <h3 id={id} className="worker-section-title">
          <Collapsible.Trigger
            className="worker-section-toggle"
            onClick={(event) => setPointer(event.detail > 0)}
          >
            {title}
            <span aria-hidden="true">{count}</span>
            <Icon name="chevronRight" size={12} />
          </Collapsible.Trigger>
        </h3>
        <Collapsible.Content className="worker-section-content">{children}</Collapsible.Content>
      </section>
    </Collapsible.Root>
  )
}

function WorkerSectionList({
  agentId,
  team,
  sections,
  sessionKey,
}: {
  agentId: string
  team?: TeamWorkersContext | null
  sections: WorkerSections
  sessionKey: string | null
}) {
  const t = useT()
  const shown = (['running', 'finished'] as const).filter((key) => sections[key].length > 0)
  if (shown.length === 0) {
    return (
      <p className="worker-pane-empty">{t(team ? 'work.pane.emptyTeam' : 'work.pane.empty')}</p>
    )
  }
  return shown.map((key) => (
    <WorkerSection key={key} title={t(SECTION_TITLES[key])} count={sections[key].length}>
      <WorkerList
        agentId={agentId}
        teamId={team?.id}
        showOwner={Boolean(team)}
        memberNames={team?.memberNames}
        workers={sections[key]}
        label={t(SECTION_LABELS[key])}
        sessionKey={sessionKey}
      />
    </WorkerSection>
  ))
}

function MemberFilterChips({
  team,
  counts,
  total,
  selected,
  onSelect,
}: {
  team: TeamWorkersContext
  counts: ReadonlyMap<string, number>
  total: number
  selected: string | null
  onSelect(memberId: string | null): void
}) {
  const t = useT()
  const activeMembers = team.memberIds.filter((id) => (counts.get(id) ?? 0) > 0)
  if (activeMembers.length < 2) return null
  return (
    <div className="worker-member-filters" role="group" aria-label={t('work.pane.filterByMember')}>
      <button
        type="button"
        className="worker-member-chip"
        aria-pressed={selected === null}
        onClick={() => onSelect(null)}
      >
        <span>{t('work.pane.filterAll')}</span>
        <span className="worker-member-chip-count">{total}</span>
      </button>
      {activeMembers.map((memberId) => {
        const name = team.memberNames[memberId] ?? memberId
        const count = counts.get(memberId) ?? 0
        const pressed = selected === memberId
        return (
          <button
            key={memberId}
            type="button"
            className="worker-member-chip"
            aria-pressed={pressed}
            onClick={() => onSelect(pressed ? null : memberId)}
          >
            <AgentAvatar id={memberId} name={name} size="xs" />
            <span className="worker-member-chip-name">{name}</span>
            <span className="worker-member-chip-count">{count}</span>
          </button>
        )
      })}
    </div>
  )
}

export function WorkerPane({
  agentId,
  workers,
  workerId,
  team,
  sessionKey = null,
  onClose,
  onBack,
}: {
  agentId: string
  workers: readonly WorkerView[]
  workerId: string | null
  team?: TeamWorkersContext | null
  sessionKey?: string | null
  onClose?: () => void
  onBack?: () => void
}) {
  const t = useT()
  const { workers: api } = useAssistant()
  const now = useNow(true, 60_000)
  const [starting, setStarting] = useState(false)
  const [memberFilter, setMemberFilter] = useState<string | null>(null)
  const activeFilter =
    team && memberFilter && team.memberIds.includes(memberFilter) ? memberFilter : null
  const teamScope = useMemo<TeamWorkerScope | null>(
    () => (team ? { teamId: team.id, sessionKeys: team.sessionKeys } : null),
    [team],
  )
  const allSections = useMemo(
    () => workerSections(workers, now, teamScope),
    [workers, now, teamScope],
  )
  const memberCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!team) return counts
    for (const row of [...allSections.running, ...allSections.finished]) {
      const owner = row.agentId ?? agentId
      counts.set(owner, (counts.get(owner) ?? 0) + 1)
    }
    return counts
  }, [team, allSections, agentId])
  const visibleSections = useMemo<WorkerSections>(() => {
    if (!activeFilter) return allSections
    return {
      running: allSections.running.filter((row) => (row.agentId ?? agentId) === activeFilter),
      finished: allSections.finished.filter((row) => (row.agentId ?? agentId) === activeFilter),
    }
  }, [allSections, activeFilter, agentId])
  const totalVisible = allSections.running.length + allSections.finished.length
  const startAgentId = activeFilter ?? agentId
  const storedStartName = useAssistantSelector(
    (state) => selectAgents(state).find((candidate) => candidate.id === startAgentId)?.name,
  )
  const startAgentName = team?.memberNames[startAgentId] ?? storedStartName ?? startAgentId
  const startMembers = useMemo(
    () =>
      team
        ? team.memberIds.map((id) => ({
            id,
            name: team.memberNames[id] ?? id,
          }))
        : undefined,
    [team],
  )
  const worker = workers.find((candidate) => candidate.id === workerId)
  const ownerId = worker?.agentId ?? agentId
  return (
    <aside
      className="worker-pane"
      aria-label={team ? t('work.team.workers', { team: team.name }) : t('work.workers')}
    >
      {worker ? (
        <WorkerDetail
          key={worker.id}
          worker={worker}
          agentId={ownerId}
          listAgentId={agentId}
          teamId={team?.id}
          ownerName={team ? (team.memberNames[ownerId] ?? ownerId) : null}
          onClose={onClose}
          onBack={
            onBack ??
            (() =>
              openWorkersTab({
                agentId,
                teamId: team?.id,
                sessionKey,
              }))
          }
        />
      ) : (
        <>
          <header className="worker-pane-bar">
            <h2 className="worker-pane-tab">{t('work.workers')}</h2>
            {api?.start ? (
              <IconButton
                label={t('work.newWorker')}
                icon="plus"
                iconSize={16}
                size="sm"
                onClick={() => setStarting(true)}
              />
            ) : null}
            <CloseButton onClose={onClose} />
          </header>
          <div className="worker-pane-scroll">
            {team ? (
              <MemberFilterChips
                team={team}
                counts={memberCounts}
                total={totalVisible}
                selected={activeFilter}
                onSelect={setMemberFilter}
              />
            ) : null}
            <WorkerSectionList
              agentId={agentId}
              team={team}
              sections={visibleSections}
              sessionKey={sessionKey}
            />
            <RecentSubagents agentId={agentId} memberIds={team?.memberIds} />
          </div>
          {api?.start ? (
            <StartWorkerDialog
              agentId={startAgentId}
              agentName={startAgentName}
              teamId={team?.id}
              sessionKey={sessionKey}
              members={startMembers}
              open={starting}
              onOpenChange={setStarting}
            />
          ) : null}
        </>
      )}
    </aside>
  )
}
