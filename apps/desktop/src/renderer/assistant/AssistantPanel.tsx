import {
  createElement,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { useFreshFileOpener } from '../artifacts/files/freshFiles'
import type { AssistantApi } from '../../shared/assistant'
import type { ClassifyBridge } from '../../shared/bridge'
import type { ConnectionApi, PairLinkRequest } from '../../shared/connection'
import type { FeedbackApi, FeedbackDraft } from '../../shared/feedback'
import type { WorkersApi } from '../../shared/jobs'
import type { MemoryApi } from '../../shared/memory'
import type { ServerConnectorsApi } from '../../shared/server-connectors'
import type { ServerSettingsApi } from '../../shared/server-settings'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import type { TaskModelsApi } from '../../shared/task-models'
import type { WorkspaceLayoutApi } from '../../shared/workspace-layout'
import { feedbackApi, prepareFeedback } from './feedbackClient'
import { reopenGetStarted } from './getStartedPrefs'
import { useReleaseNotes } from './whatsNew'
import { matchGlobalAppShortcut } from '../appShortcuts'
import { createAndOpenDocument, searchDocuments } from '../artifacts/commands'
import {
  AssistantContext,
  useAssistant,
  useSteadyAssistantState,
  type AssistantEnvironment,
} from './context'
import { Workspace } from '../workspace/Workspace'
import { listPanes } from '../workspace/splitTree'
import { SIDEBAR_RAIL_WIDTH, sideAreaPressure } from '../workspace/workspaceFit'
import {
  flushWorkspaceLayout,
  startPaneWindows,
  startWorkspacePersistence,
  useWorkspaceState,
} from '../workspace/workspaceStore'
import { SIDEBAR_WIDTH } from './panelWidths'
import { useBotAppearanceSync, useBotAccent } from './botAppearance'
import { useNoticeAvatars } from './noticeAvatar'
import { notificationSettingsStore } from './notificationPrefs'
import { resolveTheme, useAppearance } from './settings'
import { Sidebar, type SettingsSection } from './Sidebar'
import { requestOpenConnectApps } from './connectAppsNav'
import {
  bindFeedbackNav,
  bindHelpNav,
  bindNewBotNav,
  bindSettingsNav,
  requestFeedback,
  requestHelp,
} from './settingsNav'
import type { LastChatStore } from './lastChat'
import { botConnection, useClassifyServerView, useRelayLimitNotice } from './connection'
import { useLegacyTeamsMigration } from './legacyTeams'
import { useLegacyQueueFlush } from './legacyQueue'
import { createAssistantStore, selectAgents, selectCurrentAgent } from './store'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { showToast } from './toasts'
import { TitleBar } from './TitleBar'
import { ToastHost } from './ToastHost'
import { ReleaseUpdate } from './ReleaseUpdate'
import { UiProvider } from './ui'
import { useNativeFullscreen } from './useNativeFullscreen'
import { usePanelWidth } from './usePanelWidth'
import { useDialogModule } from './useDialogModule'
import './fonts.css'
import './tokens.css'
import './panel.css'
import './motion.css'
import '../runs/runs.css'

const loadSettingsModal = () => import('./SettingsModal').then((mod) => mod.SettingsModal)
const loadCommandPalette = () => import('./CommandPalette').then((mod) => mod.CommandPalette)
const loadFeedbackDialog = () => import('./FeedbackDialog').then((mod) => mod.FeedbackDialog)
const loadShortcutsDialog = () => import('./HelpDialogs').then((mod) => mod.ShortcutsDialog)
const loadWhatsNewDialog = () => import('./HelpDialogs').then((mod) => mod.WhatsNewDialog)
const loadNewBotDialog = () => import('./NewBotDialog').then((mod) => mod.NewBotDialog)
const BotInfo = lazy(() => import('./BotInfo').then((mod) => ({ default: mod.BotInfo })))
const BotInfoRail = lazy(() => import('./BotInfo').then((mod) => ({ default: mod.BotInfoRail })))
const TeamInfoRail = lazy(() =>
  import('./TeamInfoRail').then((mod) => ({ default: mod.TeamInfoRail })),
)
const QuickChatPane = lazy(() =>
  import('./QuickChatPane').then((mod) => ({ default: mod.QuickChatPane })),
)
const HomeView = lazy(() => import('../home/HomeView').then((mod) => ({ default: mod.HomeView })))

function RailLoading() {
  return <div className="right-rail bot-info-rail" aria-hidden="true" />
}

type Overlay =
  | { kind: 'none' }
  | { kind: 'palette' }
  | { kind: 'new-bot' }
  | { kind: 'bot-info'; agentId: string }
  | {
      kind: 'settings'
      section: SettingsSection
      memoryAgentId?: string
      pairLink?: PairLinkRequest
    }
  | { kind: 'feedback'; api: FeedbackApi; draft: FeedbackDraft }
  | { kind: 'shortcuts' }
  | { kind: 'whats-new' }

function Panel() {
  const { store, platform, connection, workspaceLayout } = useAssistant()
  const state = useSteadyAssistantState()
  const serverView = useClassifyServerView(connection?.classifyServer)
  const link = botConnection(state.index, serverView)
  useRelayLimitNotice(serverView)
  const [collapsed, setCollapsed] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' })
  const pairLinkRequestId = useRef(0)
  const SettingsModal = useDialogModule(
    overlay.kind === 'settings' ? overlay : null,
    loadSettingsModal,
  )
  const CommandPalette = useDialogModule(
    overlay.kind === 'palette' ? overlay : null,
    loadCommandPalette,
  )
  const NewBotDialog = useDialogModule(
    overlay.kind === 'new-bot' ? overlay : null,
    loadNewBotDialog,
  )
  const FeedbackDialog = useDialogModule(
    overlay.kind === 'feedback' ? overlay : null,
    loadFeedbackDialog,
  )
  const ShortcutsDialog = useDialogModule(
    overlay.kind === 'shortcuts' ? overlay : null,
    loadShortcutsDialog,
  )
  const WhatsNewDialog = useDialogModule(
    overlay.kind === 'whats-new' ? overlay : null,
    loadWhatsNewDialog,
  )
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const sidebar = usePanelWidth(SIDEBAR_WIDTH)
  const nativeFullscreen = useNativeFullscreen()
  const appearance = useAppearance()
  const resolvedTheme = resolveTheme(appearance.theme)
  const workspace = useWorkspaceState()
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const currentAgent = selectCurrentAgent(state)
  const agents = selectAgents(state)
  const isHome = state.view?.kind === 'home'
  useBotAccent(state.view?.kind === 'agent' ? currentAgent : null)
  const hasChatPane = listPanes(workspace.tree).some((pane) => pane.kind === 'chat')
  const railAgent = hasChatPane && state.view?.kind === 'agent' ? currentAgent : null
  const viewGroupId = state.view?.kind === 'group' ? state.view.groupId : null
  const railTeam =
    hasChatPane && viewGroupId !== null
      ? (teams.find((team) => team.id === viewGroupId) ?? null)
      : null
  const [wideWindow, setWideWindow] = useState(
    () => window.matchMedia?.('(min-width: 900px)').matches ?? false,
  )
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const [botRailPreference, setBotRailPreference] = useState(false)
  const [quickChatBotId, setQuickChatBotId] = useState<string | null>(null)
  const quickChatAgent =
    quickChatBotId !== null ? (agents.find((agent) => agent.id === quickChatBotId) ?? null) : null
  const quickChatOpen = quickChatAgent !== null
  const railOpen = botRailPreference && (railAgent !== null || railTeam !== null) && !quickChatOpen

  useEffect(() => {
    const query = window.matchMedia?.('(min-width: 900px)')
    if (!query) return
    const onChange = () => setWideWindow(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (!root || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver((entries) => {
      const width = entries.at(-1)?.contentRect.width
      if (width) setWindowWidth(width)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [root])

  const sidePressure = sideAreaPressure({
    tree: workspace.tree,
    windowWidth,
    sidebarWidth: sidebar.width,
    railWidth: SIDEBAR_RAIL_WIDTH,
  })
  const autoCollapseSidebar = sidePressure?.needsCollapse ?? false
  const overlaySecondary = sidePressure?.overlay ?? false

  const toggleSidebar = () => setCollapsed((value) => !value)
  const sidebarCollapsed = collapsed || autoCollapseSidebar
  const collapseSidebarToRail = () => {
    setResizing(false)
    setCollapsed(true)
  }
  const setSidebarWidth = (next: number) => {
    setCollapsed(false)
    sidebar.setWidth(next)
  }
  const resetSidebarWidth = () => {
    setCollapsed(false)
    sidebar.resetWidth()
  }

  useEffect(() => store.start(), [store])
  useLegacyQueueFlush(store, link.connected)
  useLegacyTeamsMigration(store, link.connected)
  useEffect(() => notificationSettingsStore.start(), [])
  useBotAppearanceSync()
  useNoticeAvatars(state.index.agents)
  useEffect(() => {
    if (!workspaceLayout) return
    let cancelled = false
    let stopPaneWindows = () => {}
    void startWorkspacePersistence(workspaceLayout).then(() => {
      if (cancelled) return
      if (window.classify?.paneWindows)
        stopPaneWindows = startPaneWindows(window.classify.paneWindows)
    })
    const onHide = () => {
      void flushWorkspaceLayout()
    }
    window.addEventListener('pagehide', onHide)
    return () => {
      cancelled = true
      stopPaneWindows()
      window.removeEventListener('pagehide', onHide)
      void flushWorkspaceLayout()
    }
  }, [workspaceLayout])
  useEffect(() => {
    const onMeasure = () => {
      void import('../runs/terminal/useGhosttyTerminal')
      void import('./Markdown')
      void import('./SettingsModal')
    }
    window.addEventListener('classify:measure-memory-active', onMeasure)
    return () => window.removeEventListener('classify:measure-memory-active', onMeasure)
  }, [store])

  useEffect(() => {
    const openBot = (slot: number) => {
      const agent = selectAgents(store.getState())[slot - 1]
      if (!agent) return
      setOverlay({ kind: 'none' })
      store.dispatch({ type: 'select-agent', agentId: agent.id })
    }
    const togglePalette = () => {
      setOverlay((current) => (current.kind === 'palette' ? { kind: 'none' } : { kind: 'palette' }))
    }
    const toggleQuickChatShortcut = () => {
      setQuickChatBotId((current) => {
        if (current !== null) return null
        const latest = store.getState()
        const active = selectCurrentAgent(latest) ?? selectAgents(latest)[0] ?? null
        return active ? active.id : null
      })
    }

    const openSettingsShortcut = () => setOverlay({ kind: 'settings', section: 'general' })

    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = matchGlobalAppShortcut(event, platform)
      if (!shortcut) return
      event.preventDefault()
      switch (shortcut.type) {
        case 'settings':
          openSettingsShortcut()
          return
        case 'palette':
          togglePalette()
          return
        case 'quick-chat':
          toggleQuickChatShortcut()
          return
        case 'new-document':
          setOverlay({ kind: 'none' })
          void createAndOpenDocument()
          return
        case 'search-documents':
          setOverlay({ kind: 'none' })
          searchDocuments()
          return
        case 'bot':
          openBot(shortcut.slot)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    const stopBrowser = window.classify?.browser?.onAppShortcut((shortcut) => {
      if (shortcut === 'palette') {
        togglePalette()
        return
      }
      if (shortcut === 'settings') {
        openSettingsShortcut()
        return
      }
      const bot = /^bot-([1-8])$/.exec(shortcut)
      if (bot) openBot(Number(bot[1]))
    })

    const stopMenu = window.classify?.appMenu?.onAction((action) => {
      if (action === 'settings') openSettingsShortcut()
      if (action === 'sign-in-models') {
        setOverlay((current) =>
          current.kind === 'none' ? { kind: 'settings', section: 'account' } : current,
        )
      }
      if (action === 'sign-in-connectors') requestOpenConnectApps({ view: 'connected' })
      if (action === 'feedback') requestFeedback()
      if (action === 'get-started') void reopenGetStarted()
      if (action === 'shortcuts' || action === 'whats-new') requestHelp(action)
    })

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      stopBrowser?.()
      stopMenu?.()
    }
  }, [store, platform])

  useEffect(() => {
    const menu = window.classify?.appMenu
    if (!menu) return
    let live = true
    const take = () => {
      void menu.takePairLink().then((link) => {
        if (!live || link === null) return
        pairLinkRequestId.current += 1
        setOverlay({
          kind: 'settings',
          section: 'connection',
          pairLink: { id: pairLinkRequestId.current, link },
        })
      })
    }
    take()
    const stop = menu.onPairLink(take)
    return () => {
      live = false
      stop()
    }
  }, [])

  const openNewBot = () => setOverlay({ kind: 'new-bot' })
  const openDesigner = async () => {
    const design = window.classify?.assistant?.designBots
    if (!design) return
    const result = await design()
    if (result.ok) {
      store.dispatch({ type: 'select-agent', agentId: result.agentId })
      return
    }
    showToast(result.error, undefined, { tone: 'error' })
  }
  const openSettings = (section: SettingsSection, memoryAgentId?: string) =>
    setOverlay({ kind: 'settings', section, memoryAgentId })

  useEffect(() => bindSettingsNav(openSettings), [])
  useEffect(() => bindNewBotNav(openNewBot), [])
  useEffect(() => bindHelpNav((target) => setOverlay({ kind: target })), [])
  useEffect(
    () =>
      bindFeedbackNav(() => {
        const api = feedbackApi()
        setOverlay({ kind: 'none' })
        void prepareFeedback(api).then((draft) => {
          if (api && draft) setOverlay({ kind: 'feedback', api, draft })
        })
      }),
    [],
  )

  const openBotInfo = (agentId: string) => setOverlay({ kind: 'bot-info', agentId })
  const openQuickChat = (agentId: string) => setQuickChatBotId(agentId)
  const toggleCurrentQuickChat = railAgent
    ? () => setQuickChatBotId((current) => (current === railAgent.id ? null : railAgent.id))
    : undefined
  const toggleBotRail = railAgent
    ? () => {
        setQuickChatBotId(null)
        setBotRailPreference(!railOpen)
      }
    : undefined
  const toggleTeamRail = railTeam
    ? () => {
        setQuickChatBotId(null)
        setBotRailPreference(!railOpen)
      }
    : undefined
  const botInfoAgent =
    overlay.kind === 'bot-info'
      ? selectAgents(state).find((agent) => agent.id === overlay.agentId)
      : undefined
  const close = () => setOverlay({ kind: 'none' })
  const releaseNotes = useReleaseNotes()

  const panelStyle = {
    '--sidebar-width': `${sidebar.width}px`,
  } as CSSProperties

  return (
    <UiProvider container={root}>
      <div
        ref={setRoot}
        className="assistant"
        data-platform={platform}
        data-native-fullscreen={nativeFullscreen || undefined}
        data-theme={resolvedTheme}
        data-material={appearance.material}
        data-sidebar={sidebarCollapsed ? 'collapsed' : 'expanded'}
        data-rail={railOpen ? 'open' : 'closed'}
        data-quick-chat={quickChatOpen ? 'open' : 'closed'}
        data-has-view={state.view ? 'true' : 'false'}
        data-home={isHome ? 'true' : undefined}
        data-resizing={resizing ? 'true' : undefined}
        style={panelStyle}
      >
        <TitleBar
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
          onSearch={() => setOverlay({ kind: 'palette' })}
          onNewBot={openNewBot}
          botRailOpen={railOpen}
          onToggleBotRail={toggleBotRail}
          teamRailOpen={railOpen}
          onToggleTeamRail={toggleTeamRail}
          quickChatOpen={quickChatOpen}
          onToggleQuickChat={toggleCurrentQuickChat}
        />
        <ToastHost />
        <ToastHost placement="titlebar" />
        <ReleaseUpdate />
        <div className="assistant-body">
          <Sidebar
            collapsed={sidebarCollapsed}
            onOpenSettings={openSettings}
            onOpenBotInfo={openBotInfo}
            onOpenQuickChat={openQuickChat}
            onNewBot={openNewBot}
            onDesignBots={() => void openDesigner()}
            width={sidebar.width}
            widthMin={sidebar.min}
            widthMax={sidebar.max}
            onWidthChange={setSidebarWidth}
            onWidthReset={resetSidebarWidth}
            onCollapseToRail={collapseSidebarToRail}
            onResizeDragChange={setResizing}
          />
          <Workspace
            onOpenConnection={() => openSettings('connection')}
            onNewBot={openNewBot}
            onOpenAccount={() => openSettings('account')}
            overlaySecondary={overlaySecondary}
          />
          {isHome && (
            <Suspense fallback={null}>
              <HomeView onOpenSettings={openSettings} />
            </Suspense>
          )}
          {railOpen && railAgent && (
            <Suspense fallback={<RailLoading />}>
              <BotInfoRail
                key={railAgent.id}
                agent={railAgent}
                onClose={() => setBotRailPreference(false)}
                onOpenMemory={() => openSettings('memory', railAgent.id)}
              />
            </Suspense>
          )}
          {railOpen && railTeam && (
            <Suspense fallback={<RailLoading />}>
              <TeamInfoRail
                key={railTeam.id}
                group={railTeam}
                agents={agents}
                link={link}
                onClose={() => setBotRailPreference(false)}
                onDeleted={() => {
                  setBotRailPreference(false)
                  const current = store.getState().view
                  if (current?.kind === 'group' && current.groupId === railTeam.id) {
                    const fallback = agents.find((agent) => agent.isDefault) ?? agents[0]
                    if (fallback) store.dispatch({ type: 'select-agent', agentId: fallback.id })
                  }
                }}
              />
            </Suspense>
          )}
          {quickChatAgent && (
            <Suspense fallback={null}>
              <QuickChatPane
                key={quickChatAgent.id}
                agent={quickChatAgent}
                narrow={!wideWindow}
                onClose={() => setQuickChatBotId(null)}
                onContinued={(botId) => store.dispatch({ type: 'select-agent', agentId: botId })}
              />
            </Suspense>
          )}
        </div>
        {overlay.kind === 'palette' &&
          CommandPalette &&
          createElement(CommandPalette, { onClose: close, onOpenSettings: openSettings })}
        {overlay.kind === 'new-bot' &&
          NewBotDialog &&
          createElement(NewBotDialog, { onClose: close })}
        {botInfoAgent && (
          <Suspense fallback={null}>
            <BotInfo agent={botInfoAgent} onClose={close} onOpenSettings={openSettings} />
          </Suspense>
        )}
        {overlay.kind === 'shortcuts' &&
          ShortcutsDialog &&
          createElement(ShortcutsDialog, { platform, onClose: close })}
        {overlay.kind === 'whats-new' &&
          WhatsNewDialog &&
          createElement(WhatsNewDialog, {
            version: releaseNotes?.version ?? '',
            notes: releaseNotes?.text ?? '',
            onClose: close,
          })}
        {overlay.kind === 'feedback' &&
          FeedbackDialog &&
          createElement(FeedbackDialog, { draft: overlay.draft, api: overlay.api, onClose: close })}
        {overlay.kind === 'settings' &&
          SettingsModal &&
          createElement(SettingsModal, {
            section: overlay.section,
            memoryAgentId: overlay.memoryAgentId,
            connection,
            pairLink: overlay.pairLink,
            onSectionChange: openSettings,
            onClose: close,
          })}
      </div>
    </UiProvider>
  )
}

type AppProps = {
  api: AssistantApi
  platform: string
  versions: ClassifyBridge['versions'] | null
  hasApprovals: boolean
  connection: ConnectionApi | null
  memory?: MemoryApi | null
  workers?: WorkersApi | null
  subscriptions?: SubscriptionsApi | null
  serverSettings?: ServerSettingsApi | null
  taskModels?: TaskModelsApi | null
  serverConnectors?: ServerConnectorsApi | null
  workspaceLayout?: WorkspaceLayoutApi | null
  lastChat?: LastChatStore | null
}

export function AssistantApp({
  api,
  platform,
  versions,
  hasApprovals,
  connection,
  memory = null,
  workers = null,
  subscriptions = null,
  serverSettings = null,
  taskModels = null,
  serverConnectors = null,
  workspaceLayout = null,
  lastChat = null,
}: AppProps) {
  const [environment] = useState<AssistantEnvironment>(() => ({
    store: createAssistantStore(api, undefined, lastChat),
    platform,
    versions,
    hasApprovals,
    connection,
    memory,
    workers,
    subscriptions,
    serverSettings,
    taskModels,
    serverConnectors,
    workspaceLayout,
  }))
  useFreshFileOpener(environment.store)
  return (
    <AssistantContext.Provider value={environment}>
      <Panel />
    </AssistantContext.Provider>
  )
}
