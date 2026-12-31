import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  LOCAL_LOCATION,
  parseSessionKey,
  runName,
  sessionKey as makeSessionKey,
  type SessionKey,
  type SessionRef,
  type TerminalEnded,
} from '../../shared/runs'
import { teamChatKeys } from '../../shared/teams'
import { useResolvedAppearance } from '../assistant/botAppearance'
import { Conversation } from '../assistant/Conversation'
import { useAssistant, useSteadyAssistantState } from '../assistant/context'
import { selectCurrentAgent } from '../assistant/store'
import { loadBotTeams, subscribeBotTeams } from '../assistant/teams'
import { useJobs } from '../assistant/useJobs'
import { chatWorkers, settleWorker, workerSessionKey } from '../assistant/workerView'
import { WorkerPane, type TeamWorkersContext } from '../assistant/WorkerPane'
import { SubagentPane } from '../assistant/SubagentsPanel'
import { IconButton } from '../assistant/ui'
import { locationLabel, runStateLabel } from '../runs/format'
import { remoteCwd, remoteLabel, useRemoteShell } from '../runs/remoteShell'
import { LocationBadge } from '../runs/TerminalsSection'
import { TerminalPlaceDialog } from '../runs/LaunchDialogs'
import { openNewTerminal } from '../runs/newTerminal'
import { ConfirmAction } from '../runs/ConfirmAction'
import type { SessionPaneApi } from '../runs/SessionTerminal'
import { refreshRuns, sessionOpened, useRuns } from '../runs/useRuns'
import { DesktopLivePane } from '../desktop/DesktopLivePane'
import { isDesktopRef } from '../../shared/linux-desktop'
import { BrowserPaneBody } from './BrowserPaneBody'
import { NewPanePicker } from './NewPanePicker'
import { PaneHeader } from './PaneHeader'
import { usePaneChrome } from './paneChrome'
import { artifactPaneBranch, documentIdFromRef } from '../../shared/artifact-ref'
import { useArtifactPaneTitle, useDocumentsSnapshot } from '../artifacts/catalog'
import { DocumentPageMenu } from '../artifacts/page/DocumentPageMenu'
import { DocumentSaveMark } from '../artifacts/page/DocumentSaveMark'
import { LazyArtifactPaneContent } from '../artifacts/LazyArtifactPane'
import { paneAccessibleName } from './paneLabel'
import { parseSubagentPaneRef, parseWorkerPaneRef } from './workerPaneRef'
import { setWorkerPaneTitle } from './workerPaneTitles'
import { useClosePane, usePaneWindowMode } from './paneWindowContext'
import type { PaneNode } from './splitTree'
import { usePaneActivity } from './usePaneActivity'
import { paneShortcutLabels } from './workspaceKeys'
import { restoreSessionStatus } from './restoreSessionStatus'
import { noteTerminalPlace } from './closedTabs'
import {
  consumeCloseRequest,
  replacePaneSession,
  requestDockBack,
  requestPopOut,
  subscribeCloseRequest,
  toggleMaximize,
  usePaneZoom,
} from './workspaceStore'
import { InheritedCssZoomContext, TerminalZoomContext } from '../runs/terminal/zoomContext'
import { useT } from '../i18n'

const SessionTerminal = lazy(() =>
  import('../runs/SessionTerminal').then((mod) => ({ default: mod.SessionTerminal })),
)

export { PaneWindowProvider } from './paneWindowContext'

export function CloseTerminalDialog({
  open,
  name,
  onOpenChange,
  onConfirm,
  onCloseAnyway,
}: {
  open: boolean
  name: string
  onOpenChange: (open: boolean) => void
  onConfirm: () => Promise<void>
  onCloseAnyway: () => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open && failure) closeButtonRef.current?.focus()
  }, [open, failure])

  async function confirm() {
    setBusy(true)
    setFailure(null)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch {
      setFailure(t('runs.closeTerminalFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => onOpenChange(next && !busy)}>
      <Dialog.Portal>
        <Dialog.Overlay className="runs-dialog-overlay" />
        <Dialog.Content
          className="runs-dialog"
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            closeButtonRef.current?.focus()
          }}
        >
          <Dialog.Title className="runs-dialog-title">
            {t('runs.close.title', { name })}
          </Dialog.Title>
          <Dialog.Description className="runs-dialog-description">
            {t('runs.close.description')}
          </Dialog.Description>
          {failure && (
            <p className="runs-terminal-failure" role="alert">
              {failure}
            </p>
          )}
          <div className="runs-dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="runs-button" disabled={busy}>
                {t('common.cancel')}
              </button>
            </Dialog.Close>
            {failure ? (
              <button
                ref={closeButtonRef}
                type="button"
                className="runs-button runs-button-danger"
                onClick={() => {
                  onOpenChange(false)
                  onCloseAnyway()
                }}
              >
                {t('runs.close.anyway')}
              </button>
            ) : (
              <button
                ref={closeButtonRef}
                type="button"
                className="runs-button runs-button-danger"
                disabled={busy}
                onClick={() => void confirm()}
              >
                {busy ? t('runs.close.closing') : t('runs.close.confirm')}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PaneShell({
  pane,
  focused,
  maximized,
  concealed,
  title,
  accessibleName,
  secondary,
  leadingActions,
  onClose,
  header = true,
  children,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  title: string
  accessibleName: string
  secondary?: ReactNode
  leadingActions?: ReactNode
  onClose: () => void
  header?: boolean
  children: ReactNode
}) {
  const { platform } = useAssistant()
  const shortcuts = paneShortcutLabels(platform)
  const { poppedOut, windowId } = usePaneWindowMode()
  const chrome = usePaneChrome(pane, title)
  const zoom = usePaneZoom(pane.id)
  const terminal = pane.kind === 'terminal' || pane.kind === 'run'
  const scaled = !terminal && pane.kind !== 'browser' && zoom !== 1

  useEffect(() => {
    return subscribeCloseRequest(() => {
      if (consumeCloseRequest(pane.id)) onClose()
    })
  }, [pane.id, onClose])

  return (
    <section
      className="workspace-pane"
      tabIndex={-1}
      data-kind={pane.kind}
      data-focused={focused || undefined}
      data-popped-out={poppedOut || undefined}
      data-in-tabs={chrome.inTabs || undefined}
      data-concealed={concealed || undefined}
      aria-label={accessibleName}
      aria-hidden={concealed || undefined}
    >
      {header ? (
        <PaneHeader
          kind={pane.kind}
          title={title}
          secondary={secondary}
          focused={focused}
          leadingActions={leadingActions}
          maximized={maximized}
          maximizeShortcut={shortcuts.maximize}
          closeShortcut={shortcuts.close}
          popOutShortcut={shortcuts.popOut}
          poppedOut={poppedOut}
          moveActions={chrome.moveActions}
          inTabs={chrome.inTabs}
          tabSlot={chrome.slot}
          onTitlePointerDown={chrome.onTitlePointerDown}
          dockDragId={chrome.dockDragId}
          onPopOut={poppedOut ? undefined : () => requestPopOut(pane.id, title)}
          onDockBack={poppedOut && windowId ? () => requestDockBack(windowId) : undefined}
          onMaximize={() => toggleMaximize(pane.id)}
          onClose={onClose}
        />
      ) : null}
      <div className="workspace-pane-body" style={scaled ? { zoom } : undefined}>
        <TerminalZoomContext.Provider value={zoom}>
          <InheritedCssZoomContext.Provider value={scaled ? zoom : 1}>
            {children}
          </InheritedCssZoomContext.Provider>
        </TerminalZoomContext.Provider>
      </div>
    </section>
  )
}

function ChatPaneBody({
  pane,
  focused,
  maximized,
  concealed,
  onOpenConnection,
  onNewBot,
  onOpenAccount,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  onOpenConnection(): void
  onNewBot?(): void
  onOpenAccount?(): void
}) {
  const t = useT()
  const state = useSteadyAssistantState()
  const agent = selectCurrentAgent(state)
  const appearance = useResolvedAppearance(agent?.id ?? '', agent?.name ?? '')
  const rawSessionTitle =
    state.view?.session?.kind === 'existing'
      ? state.index.sessions.find((session) => session.key === state.view?.session?.key)?.title
      : null
  const sessionTitle =
    rawSessionTitle && rawSessionTitle.toLowerCase() !== 'main' ? rawSessionTitle : null
  const title = appearance.displayName || sessionTitle || t('workspace.kind.chat')
  const secondary = sessionTitle && sessionTitle !== title ? sessionTitle : undefined
  const closePane = useClosePane(pane.id)

  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName('chat', title)}
      secondary={secondary}
      header={false}
      onClose={closePane}
    >
      <Conversation
        onOpenConnection={onOpenConnection}
        onNewBot={onNewBot}
        onOpenAccount={onOpenAccount}
        visible={!concealed}
      />
    </PaneShell>
  )
}

function SessionPaneMenu({
  api,
  onChangePlace,
}: {
  api: SessionPaneApi | null
  onChangePlace?: () => void
}) {
  const t = useT()
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <IconButton
          className="pane-header-button"
          label={t('runs.menu.more')}
          icon="more"
          iconSize={14}
          size="sm"
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" side="bottom" align="end" sideOffset={6}>
          {onChangePlace ? (
            <DropdownMenu.Item className="menu-item" onSelect={onChangePlace}>
              {t('runs.menu.changePlace')}
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.CheckboxItem
            className="menu-item"
            checked={api?.screenReader ?? false}
            disabled={!api}
            onCheckedChange={(on) => api?.setScreenReader(on)}
          >
            {t('runs.menu.screenReader')}
          </DropdownMenu.CheckboxItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function SessionPaneBody({
  pane,
  focused,
  maximized,
  concealed,
  sessionKey,
  sessionRef,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  sessionKey: SessionKey
  sessionRef: SessionRef
}) {
  const t = useT()
  const { listing } = useRuns()
  const [paneApi, setPaneApi] = useState<SessionPaneApi | null>(null)
  const [placeOpen, setPlaceOpen] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [restartFailure, setRestartFailure] = useState<string | null>(null)
  const [paneEl, setPaneEl] = useState<HTMLElement | null>(null)
  const onPaneApi = useCallback((api: SessionPaneApi | null) => setPaneApi(api), [])
  const closePane = useClosePane(pane.id)
  const activity = usePaneActivity({
    focused,
    concealed: Boolean(concealed),
    element: paneEl,
  })

  const isTerm = sessionRef.kind === 'term'
  const run = listing?.runs.find((candidate) => candidate.key === sessionKey)
  const terminal = listing?.terminals.find((candidate) => candidate.key === sessionKey)
  const name = isTerm ? (terminal?.name ?? sessionRef.id) : (run?.name ?? runName(sessionRef.id))
  const location = locationLabel(listing?.locations, sessionRef.location)
  const terminalsUnread = listing?.locations.some(
    (entry) => entry.id === sessionRef.location && entry.terminalsUnread,
  )
  const remote = useRemoteShell(sessionKey, isTerm)
  const cwd = remoteCwd(terminal?.cwd, remote)
  const title = name
  const [lastCwd, setLastCwd] = useState('~')
  if (terminal?.cwd && terminal.cwd !== lastCwd) setLastCwd(terminal.cwd)
  useEffect(() => {
    if (!isTerm || !terminal?.cwd) return
    noteTerminalPlace(sessionKey, { location: sessionRef.location, folder: terminal.cwd })
  }, [isTerm, sessionKey, sessionRef.location, terminal?.cwd])
  const disconnected = Boolean(paneApi && !paneApi.interactive && paneApi.canReconnect)
  const shellEnded =
    isTerm &&
    disconnected &&
    (sessionRef.location === LOCAL_LOCATION || (listing !== null && !terminal && !terminalsUnread))
  useEffect(() => {
    if (isTerm && disconnected) refreshRuns()
  }, [isTerm, disconnected])
  const secondary = (
    <>
      <LocationBadge label={remoteLabel(location, remote)} />
      {paneApi ? (
        <span className="pane-header-state" role="status">
          {shellEnded ? t('runs.shellEnded') : paneApi.status}
        </span>
      ) : null}
      {!isTerm && run && <span className="pane-header-state">{runStateLabel(run.state)}</span>}
      {isTerm && cwd ? <span className="pane-header-cwd">{cwd}</span> : null}
    </>
  )

  async function endShellAndClose() {
    const result = await window.classify.runs.closeTerminal(sessionKey)
    if (!result.ok) throw new Error(result.reason)
    refreshRuns()
    closePane()
  }

  function closeEndedShell() {
    void window.classify.runs
      .closeTerminal(sessionKey)
      .catch(() => undefined)
      .finally(refreshRuns)
    closePane()
  }

  async function restartShell() {
    setRestarting(true)
    setRestartFailure(null)
    const result = await window.classify.runs
      .openTerminal({ location: sessionRef.location, folder: lastCwd })
      .catch(() => ({ ok: false as const, reason: t('runs.openTerminalFailed') }))
    setRestarting(false)
    if (!result.ok) {
      setRestartFailure(result.reason)
      return
    }
    void window.classify.runs.closeTerminal(sessionKey).catch(() => undefined)
    sessionOpened(result.terminal.key)
    replacePaneSession(pane.id, result.terminal.key)
  }

  function onClose() {
    if (shellEnded) {
      closeEndedShell()
      return
    }
    if (isTerm) {
      setConfirmClose(true)
      return
    }
    closePane()
  }

  return (
    <div ref={setPaneEl} className="workspace-pane-host" data-activity={activity}>
      <PaneShell
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
        title={title}
        accessibleName={paneAccessibleName(isTerm ? 'terminal' : 'run', title, location)}
        secondary={secondary}
        leadingActions={
          <>
            {shellEnded ? (
              <button
                type="button"
                className="runs-button"
                disabled={restarting}
                onClick={() => void restartShell()}
              >
                {restarting ? t('runs.restarting') : t('runs.restartShell')}
              </button>
            ) : paneApi?.canReconnect ? (
              <button type="button" className="runs-button" onClick={paneApi.reconnect}>
                {t('runs.reconnect')}
              </button>
            ) : null}
            {!isTerm && paneApi?.interactive && run?.state === 'running' ? (
              <ConfirmAction
                label={t('runs.stop.label')}
                busyLabel={t('runs.stop.busy')}
                title={t('runs.stop.title', { name })}
                description={t('runs.stop.description')}
                confirmLabel={t('runs.stop.confirm')}
                failureReason={t('runs.stop.failed')}
                run={() => window.classify.runs.stop(sessionKey)}
              />
            ) : null}
            <IconButton
              className="pane-header-button"
              label={t('runs.find')}
              icon="search"
              iconSize={14}
              size="sm"
              aria-pressed={paneApi?.findOpen || undefined}
              onClick={() => {
                if (!paneApi) return
                if (paneApi.findOpen) paneApi.closeFind()
                else paneApi.openFind()
              }}
            />
            <SessionPaneMenu
              api={paneApi}
              onChangePlace={isTerm ? () => setPlaceOpen(true) : undefined}
            />
          </>
        }
        onClose={onClose}
      >
        {isTerm ? (
          <Suspense fallback={null}>
            <SessionTerminal
              sessionKey={sessionKey}
              kind="term"
              activity={activity}
              label={t('runs.terminalLabel', { name })}
              screenLabel={t('runs.terminalScreen', { name })}
              onPaneApi={onPaneApi}
            />
          </Suspense>
        ) : (
          <Suspense fallback={null}>
            <SessionTerminal
              sessionKey={sessionKey}
              kind="run"
              activity={activity}
              label={t('runs.runLabel', { name })}
              screenLabel={t('runs.runScreen', { name })}
              onPaneApi={onPaneApi}
            />
          </Suspense>
        )}
        {restartFailure && (
          <p className="runs-terminal-failure" role="alert">
            {restartFailure}
          </p>
        )}
        {isTerm && (
          <TerminalPlaceDialog
            open={placeOpen}
            onOpenChange={setPlaceOpen}
            onSubmit={async (place) => {
              const result = await openNewTerminal({ place })
              if (!result.ok) return result
              replacePaneSession(pane.id, result.key)
              return { ok: true }
            }}
          />
        )}
        {isTerm && (
          <CloseTerminalDialog
            open={confirmClose}
            name={name}
            onOpenChange={setConfirmClose}
            onConfirm={endShellAndClose}
            onCloseAnyway={closePane}
          />
        )}
      </PaneShell>
    </div>
  )
}

function NewPaneBody({
  pane,
  focused,
  maximized,
  concealed,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
}) {
  const t = useT()
  const closePane = useClosePane(pane.id)
  const title = t('workspace.kind.new')
  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName('new', title)}
      onClose={closePane}
    >
      <NewPanePicker paneId={pane.id} />
    </PaneShell>
  )
}

function ReconnectingSessionPane({
  pane,
  focused,
  maximized,
  concealed,
  sessionRef,
  label,
  problem,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  sessionRef: SessionRef
  label: string
  problem: string
}) {
  const t = useT()
  const isTerm = sessionRef.kind === 'term'
  const title = isTerm ? sessionRef.id : runName(sessionRef.id)
  const closePane = useClosePane(pane.id)
  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName(isTerm ? 'terminal' : 'run', title, label)}
      secondary={<LocationBadge label={label} />}
      onClose={closePane}
    >
      <div className="pane-empty pane-reconnecting" role="status">
        <p className="rail-empty">{t('runs.reconnectingTo', { location: label })}</p>
        <p className="pane-restore-detail">{problem}</p>
      </div>
    </PaneShell>
  )
}

function UnavailableSessionPane({
  pane,
  focused,
  maximized,
  concealed,
  sessionRef,
  folder,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  sessionRef: SessionRef
  folder: string
}) {
  const t = useT()
  const { listing } = useRuns()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const isTerm = sessionRef.kind === 'term'
  const title = isTerm ? sessionRef.id : runName(sessionRef.id)
  const location = locationLabel(listing?.locations, sessionRef.location)
  const closePane = useClosePane(pane.id)
  const message = isTerm ? t('runs.terminalEnded') : t('runs.runUnavailable')

  async function openNewTerminal() {
    setBusy(true)
    setFailure(null)
    const result = await window.classify.runs
      .openTerminal({ location: sessionRef.location, folder })
      .catch(() => ({ ok: false as const, reason: t('runs.openTerminalFailed') }))
    setBusy(false)
    if (!result.ok) {
      setFailure(result.reason)
      return
    }
    sessionOpened(result.terminal.key)
    replacePaneSession(pane.id, result.terminal.key)
  }

  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName(isTerm ? 'terminal' : 'run', title, location)}
      secondary={<LocationBadge label={location} />}
      onClose={closePane}
    >
      <div className="pane-empty pane-unavailable" role="status">
        <p className="rail-empty">{message}</p>
        {isTerm && (
          <div className="pane-unavailable-actions">
            <button
              type="button"
              className="runs-button runs-button-primary"
              disabled={busy}
              onClick={() => void openNewTerminal()}
            >
              {busy ? t('runs.opening') : t('runs.newTerminal')}
            </button>
          </div>
        )}
        {failure && (
          <p className="runs-terminal-failure" role="alert">
            {failure}
          </p>
        )}
      </div>
    </PaneShell>
  )
}

function EndedTerminalPane({
  pane,
  focused,
  maximized,
  concealed,
  sessionKey,
  sessionRef,
  name,
  folder,
  ended,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  sessionKey: SessionKey
  sessionRef: SessionRef
  name: string
  folder: string
  ended: TerminalEnded
}) {
  const t = useT()
  const closePane = useClosePane(pane.id)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const title = sessionRef.kind === 'term' ? name : runName(sessionRef.id)
  const location = sessionRef.location

  const onClose = () => {
    void window.classify?.runs
      ?.closeTerminal(sessionKey)
      .catch(() => undefined)
      .finally(refreshRuns)
    closePane()
  }

  const restart = async () => {
    if (!window.classify?.runs) return
    setBusy(true)
    setFailure(null)
    const result = await window.classify.runs
      .openTerminal({ location, folder })
      .catch(() => ({ ok: false as const, reason: t('runs.openTerminalFailed') }))
    setBusy(false)
    if (!result.ok) {
      setFailure(result.reason)
      return
    }
    void window.classify.runs.closeTerminal(sessionKey).catch(() => undefined)
    sessionOpened(result.terminal.key)
    replacePaneSession(pane.id, result.terminal.key)
  }

  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName(
        sessionRef.kind === 'term' ? 'terminal' : 'run',
        title,
        location,
      )}
      secondary={
        <span className="pane-header-state" role="status">
          {t('runs.shellEnded')}
        </span>
      }
      leadingActions={
        <button
          type="button"
          className="runs-button"
          disabled={busy}
          onClick={() => void restart()}
        >
          {busy ? t('runs.restarting') : t('runs.restartShell')}
        </button>
      }
      onClose={onClose}
    >
      <div className="pane-empty pane-unavailable pane-ended" role="status">
        <p className="rail-empty">
          {ended.code === null
            ? t('runs.shellExited')
            : t('runs.shellExitCode', { code: String(ended.code) })}
        </p>
        {ended.output.trim() !== '' && (
          <>
            <p className="pane-restore-detail">{t('runs.lastOutput')}</p>
            <pre className="pane-terminal-output">{ended.output}</pre>
          </>
        )}
        {failure && (
          <p className="runs-terminal-failure" role="alert">
            {failure}
          </p>
        )}
      </div>
    </PaneShell>
  )
}

function RestoredSessionPane({
  pane,
  focused,
  maximized,
  concealed,
  sessionKey,
  sessionRef,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  sessionKey: SessionKey
  sessionRef: SessionRef
}) {
  const { listing, opening } = useRuns()
  const [folder, setFolder] = useState('~')
  const status = restoreSessionStatus(listing, sessionKey, sessionRef, opening.has(sessionKey))
  const terminal =
    sessionRef.kind === 'term'
      ? listing?.terminals.find((candidate) => candidate.key === sessionKey)
      : undefined
  const cwd = terminal?.cwd ?? null
  if (cwd && cwd !== folder) {
    setFolder(cwd)
  }

  if (status.kind === 'reconnecting') {
    return (
      <ReconnectingSessionPane
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
        sessionRef={sessionRef}
        label={status.label}
        problem={status.problem}
      />
    )
  }

  if (terminal?.ended) {
    return (
      <EndedTerminalPane
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
        sessionKey={sessionKey}
        sessionRef={sessionRef}
        name={terminal.name}
        folder={cwd ?? folder}
        ended={terminal.ended}
      />
    )
  }

  if (status.kind === 'ended' || status.kind === 'unavailable') {
    return (
      <UnavailableSessionPane
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
        sessionRef={sessionRef}
        folder={folder}
      />
    )
  }

  return (
    <SessionPaneBody
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      sessionKey={sessionKey}
      sessionRef={sessionRef}
    />
  )
}

function WorkerPaneTabBody({
  pane,
  focused,
  maximized,
  concealed,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
}) {
  const t = useT()
  const state = useSteadyAssistantState()
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const parsed = parseWorkerPaneRef(pane.ref)
  const team = parsed?.teamId ? teams.find((entry) => entry.id === parsed.teamId) : undefined
  const sessionKey = parsed?.sessionKey ?? team?.sessionKey ?? null
  const teamScope = useMemo(
    () => (team ? { teamId: team.id, memberIds: team.memberIds } : null),
    [team],
  )
  const snapshot = useJobs(parsed?.agentId ?? null, sessionKey, teamScope)
  const { listing } = useRuns()
  const workers = useMemo(
    () =>
      chatWorkers(
        (snapshot?.workers ?? []).map((worker) => settleWorker(worker, listing)),
      ).reverse(),
    [snapshot, listing],
  )
  const teamContext = useMemo<TeamWorkersContext | null>(() => {
    if (!team) return null
    const names = Object.fromEntries(state.index.agents.map((agent) => [agent.id, agent.name]))
    return {
      id: team.id,
      name: team.name,
      memberIds: team.memberIds,
      memberNames: names,
      sessionKeys: new Set(teamChatKeys(team)),
    }
  }, [team, state.index.agents])
  const worker = parsed?.workerId
    ? workers.find((candidate) => candidate.id === parsed.workerId)
    : undefined
  const title = worker?.title ?? t('work.workers')
  const closePane = useClosePane(pane.id)

  const dotKey = worker ? (workerSessionKey(worker) ?? worker.id) : undefined
  useEffect(() => {
    setWorkerPaneTitle(pane.id, title, dotKey)
  }, [pane.id, title, dotKey])

  if (!parsed)
    return <NewPaneBody pane={pane} focused={focused} maximized={maximized} concealed={concealed} />

  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName('worker', title)}
      header={false}
      onClose={closePane}
    >
      <WorkerPane
        agentId={parsed.agentId}
        workers={workers}
        workerId={parsed.workerId}
        team={teamContext}
        sessionKey={sessionKey}
        onClose={closePane}
      />
    </PaneShell>
  )
}

function SubagentPaneBody({
  pane,
  focused,
  maximized,
  concealed,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
}) {
  const t = useT()
  const state = useSteadyAssistantState()
  const sessionKey = parseSubagentPaneRef(pane.ref)
  const title = (sessionKey && state.subagents[sessionKey]?.label) || t('workspace.kind.subagent')
  const closePane = useClosePane(pane.id)

  useEffect(() => {
    setWorkerPaneTitle(pane.id, title)
  }, [pane.id, title])

  if (!sessionKey) {
    return <NewPaneBody pane={pane} focused={focused} maximized={maximized} concealed={concealed} />
  }

  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName('subagent', title)}
      header={false}
      onClose={closePane}
    >
      <SubagentPane sessionKey={sessionKey} onBack={closePane} />
    </PaneShell>
  )
}

export function PaneBody({
  pane,
  focused,
  maximized,
  concealed = false,
  pointerPassthrough = false,
  onOpenConnection,
  onNewBot,
  onOpenAccount,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  pointerPassthrough?: boolean
  onOpenConnection(): void
  onNewBot?(): void
  onOpenAccount?(): void
}) {
  if (pane.kind === 'chat') {
    return (
      <ChatPaneBody
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
        onOpenConnection={onOpenConnection}
        onNewBot={onNewBot}
        onOpenAccount={onOpenAccount}
      />
    )
  }

  if (pane.kind === 'worker') {
    return (
      <WorkerPaneTabBody
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
      />
    )
  }

  if (pane.kind === 'subagent') {
    return (
      <SubagentPaneBody pane={pane} focused={focused} maximized={maximized} concealed={concealed} />
    )
  }

  if (pane.kind === 'browser' && isDesktopRef(pane.ref)) {
    return <DesktopLivePane paneId={pane.id} refValue={pane.ref} />
  }

  if (pane.kind === 'browser' || artifactPaneBranch(pane) === 'file') {
    return (
      <BrowserPaneBody
        pane={pane}
        focused={focused}
        maximized={maximized}
        concealed={concealed}
        pointerPassthrough={pointerPassthrough}
      />
    )
  }

  if (pane.kind === 'artifact') {
    return (
      <ArtifactPaneBody pane={pane} focused={focused} maximized={maximized} concealed={concealed} />
    )
  }

  if ((pane.kind === 'terminal' || pane.kind === 'run') && pane.ref) {
    const sessionRef = parseSessionKey(pane.ref)
    if (sessionRef) {
      return (
        <RestoredSessionPane
          pane={pane}
          focused={focused}
          maximized={maximized}
          concealed={concealed}
          sessionKey={makeSessionKey(sessionRef)}
          sessionRef={sessionRef}
        />
      )
    }
  }

  return <NewPaneBody pane={pane} focused={focused} maximized={maximized} concealed={concealed} />
}

function ArtifactPaneBody({
  pane,
  focused,
  maximized,
  concealed,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
}) {
  useT()
  const title = useArtifactPaneTitle(pane)
  const snapshot = useDocumentsSnapshot()
  const closePane = useClosePane(pane.id)
  const documentId = artifactPaneBranch(pane) === 'document' ? documentIdFromRef(pane.ref) : null
  const record = documentId
    ? (snapshot.documents.find((document) => document.id === documentId) ?? null)
    : null
  const page = documentId !== null && record !== null && record.kind !== 'collection'
  return (
    <PaneShell
      pane={pane}
      focused={focused}
      maximized={maximized}
      concealed={concealed}
      title={title}
      accessibleName={paneAccessibleName(pane.kind, title)}
      secondary={page && documentId ? <DocumentSaveMark documentId={documentId} /> : undefined}
      leadingActions={page && documentId ? <DocumentPageMenu documentId={documentId} /> : undefined}
      onClose={closePane}
    >
      <LazyArtifactPaneContent pane={pane} />
    </PaneShell>
  )
}
