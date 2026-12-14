import { artifactListSupport } from '../artifacts/listClient'
import type { IconName } from './icons'
import type { SettingsSection } from './Sidebar'
import { appearanceStore, type ThemePreference, type WindowMaterial } from './settings'
import { openNewTerminal } from '../runs/newTerminal'
import { paneShortcutLabels } from '../workspace/workspaceKeys'
import {
  closeWorkspacePane,
  cycleTab,
  detachTab,
  focusPane,
  getWorkspaceState,
  mergePaneIntoTabs,
  moveFocusedPane,
  openNewTab,
  openUrlInPane,
  openWorkersTab,
  requestClosePane,
  requestDockAllPoppedOut,
  requestPopOut,
  resetLayout,
  splitFocusedPane,
  toggleMaximizeFocused,
} from '../workspace/workspaceStore'
import { findPane, findTabGroup, listTabGroups } from '../workspace/splitTree'
import { documentShortcutLabel } from '../appShortcuts'
import { createAndOpenDocument, searchDocuments } from '../artifacts/commands'
import { openNotes } from '../notes/client'
import { focusPaneContent } from '../workspace/focusPaneContent'
import { hasClosedTab } from '../workspace/closedTabs'
import { reopenClosedTab } from '../workspace/reopenClosedTab'
import { paneTabTitle } from '../workspace/paneLabel'
import { requestFeedback, requestHelp } from './settingsNav'
import { selectCurrentAgent, type AssistantStore } from './store'
import { t } from '../i18n'

export type PaletteActionGroup = 'workspace' | 'open' | 'settings'

export type PaletteNestedKind =
  'focus-pane' | 'move-pane' | 'open-session' | 'open-url' | 'open-artifact'

export type PaletteActionContext = {
  readonly platform: string
  readonly store: AssistantStore
  readonly openSettings: (section: SettingsSection) => void
  readonly browserHistoryClear: (() => Promise<unknown>) | null
}

export type PaletteAction = {
  readonly id: string
  readonly group: PaletteActionGroup
  readonly title: string
  readonly icon: IconName
  readonly keywords?: readonly string[]
  readonly shortcut?: (platform: string) => string | null
  readonly nested?: PaletteNestedKind
  readonly disabled?: (ctx: PaletteActionContext) => boolean
  readonly run?: (ctx: PaletteActionContext) => void
}

const RECENT_MAX = 5

const registry: PaletteAction[] = []
const recentIds: string[] = []
let builtinsRegistered = false

export function registerPaletteAction(action: PaletteAction): void {
  const index = registry.findIndex((entry) => entry.id === action.id)
  if (index >= 0) {
    registry[index] = action
    return
  }
  registry.push(action)
}

export function listPaletteActions(): readonly PaletteAction[] {
  return registry
}

export function rememberPaletteAction(id: string): void {
  const next = [id, ...recentIds.filter((candidate) => candidate !== id)].slice(0, RECENT_MAX)
  recentIds.length = 0
  recentIds.push(...next)
}

export function recentPaletteActionIds(): readonly string[] {
  return recentIds
}

export function resetPaletteActions(): void {
  registry.length = 0
  recentIds.length = 0
  builtinsRegistered = false
  registerBuiltinPaletteActions()
}

function focusAfter(paneId: string | null): void {
  if (!paneId) return
  const pane = findPane(getWorkspaceState().tree, paneId)
  if (!pane) return
  const focus = () => {
    if (typeof document === 'undefined') return
    focusPaneContent(pane.id, pane.kind)
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(focus)
    return
  }
  focus()
}

function focusedIsChat(): boolean {
  const state = getWorkspaceState()
  return findPane(state.tree, state.focusedPaneId)?.kind === 'chat'
}

function closeFocused(): void {
  const state = getWorkspaceState()
  const pane = findPane(state.tree, state.focusedPaneId)
  if (!pane) return
  if (pane.kind === 'terminal' && pane.ref) {
    requestClosePane(pane.id)
    return
  }
  closeWorkspacePane(pane.id)
  focusAfter(getWorkspaceState().focusedPaneId)
}

function setTheme(theme: ThemePreference): void {
  appearanceStore.set({ ...appearanceStore.get(), theme })
}

function setMaterial(material: WindowMaterial): void {
  appearanceStore.set({ ...appearanceStore.get(), material })
}

function registerBuiltinPaletteActions(): void {
  if (builtinsRegistered) return
  builtinsRegistered = true

  const labels = (platform: string) => paneShortcutLabels(platform)

  registerPaletteAction({
    id: 'workspace:new-tab',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.newTab')
    },
    icon: 'plus',
    keywords: ['tab', 'pane', 'picker', 'new'],
    shortcut: (platform) => labels(platform).newTab,
    run: () => focusAfter(openNewTab()),
  })
  registerPaletteAction({
    id: 'workspace:next-tab',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.nextTab')
    },
    icon: 'chevronRight',
    keywords: ['tab', 'switch', 'next'],
    shortcut: (platform) => labels(platform).nextTab,
    disabled: () => listTabGroups(getWorkspaceState().tree).length === 0,
    run: () => focusAfter(cycleTab(1)),
  })
  registerPaletteAction({
    id: 'workspace:previous-tab',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.previousTab')
    },
    icon: 'chevronLeft',
    keywords: ['tab', 'switch', 'previous'],
    shortcut: (platform) => labels(platform).previousTab,
    disabled: () => listTabGroups(getWorkspaceState().tree).length === 0,
    run: () => focusAfter(cycleTab(-1)),
  })
  registerPaletteAction({
    id: 'workspace:move-to-pane',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.moveTabToPane')
    },
    icon: 'panelRight',
    keywords: ['tab', 'detach', 'split', 'pane'],
    disabled: () => {
      const state = getWorkspaceState()
      return focusedIsChat() || !findTabGroup(state.tree, state.focusedPaneId)
    },
    run: () => {
      const id = getWorkspaceState().focusedPaneId
      detachTab(id)
      focusAfter(id)
    },
  })
  registerPaletteAction({
    id: 'workspace:move-to-tabs',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.movePaneToTabs')
    },
    icon: 'plus',
    keywords: ['tab', 'merge', 'pane'],
    disabled: () => {
      const state = getWorkspaceState()
      return focusedIsChat() || Boolean(findTabGroup(state.tree, state.focusedPaneId))
    },
    run: () => {
      const id = getWorkspaceState().focusedPaneId
      mergePaneIntoTabs(id)
      focusAfter(id)
    },
  })
  registerPaletteAction({
    id: 'workspace:split-right',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.splitRight')
    },
    icon: 'panelRight',
    keywords: ['split', 'pane'],
    shortcut: (platform) => labels(platform).splitRight,
    run: () => focusAfter(splitFocusedPane('row')),
  })
  registerPaletteAction({
    id: 'workspace:split-down',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.splitDown')
    },
    icon: 'chevronDown',
    keywords: ['split', 'pane'],
    shortcut: (platform) => labels(platform).splitDown,
    run: () => focusAfter(splitFocusedPane('column')),
  })
  registerPaletteAction({
    id: 'workspace:focus-pane',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.focusPane')
    },
    icon: 'eye',
    keywords: ['focus', 'pane', 'jump'],
    nested: 'focus-pane',
  })
  registerPaletteAction({
    id: 'workspace:move-pane',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.movePane')
    },
    icon: 'grip',
    keywords: ['move', 'swap', 'pane'],
    nested: 'move-pane',
    disabled: () => focusedIsChat(),
  })
  registerPaletteAction({
    id: 'workspace:maximize',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.maximizePane')
    },
    icon: 'maximize',
    keywords: ['maximize', 'restore', 'pane'],
    shortcut: (platform) => labels(platform).maximize,
    disabled: () => focusedIsChat(),
    run: () => {
      toggleMaximizeFocused()
      focusAfter(getWorkspaceState().focusedPaneId)
    },
  })
  registerPaletteAction({
    id: 'workspace:pop-out',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.popOutPane')
    },
    icon: 'share',
    keywords: ['pop', 'out', 'window'],
    shortcut: (platform) => labels(platform).popOut,
    disabled: () => focusedIsChat(),
    run: () => {
      const state = getWorkspaceState()
      const pane = findPane(state.tree, state.focusedPaneId)
      if (!pane) return
      const title =
        pane.kind === 'chat'
          ? t('sidebar.palette.chatPane')
          : pane.kind === 'artifact'
            ? paneTabTitle(pane)
            : pane.kind === 'browser'
              ? (pane.ref ?? t('sidebar.palette.browserPane'))
              : (pane.ref ?? pane.kind)
      requestPopOut(pane.id, title)
    },
  })
  registerPaletteAction({
    id: 'workspace:dock-back',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.dockBackPane')
    },
    icon: 'inbox',
    keywords: ['dock', 'pop', 'window'],
    shortcut: (platform) => labels(platform).popOut,
    disabled: () => getWorkspaceState().poppedOutPaneIds.length === 0,
    run: () => requestDockAllPoppedOut(),
  })
  registerPaletteAction({
    id: 'workspace:close',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.closePane')
    },
    icon: 'close',
    keywords: ['close', 'pane'],
    shortcut: (platform) => labels(platform).close,
    disabled: () => focusedIsChat(),
    run: () => closeFocused(),
  })
  registerPaletteAction({
    id: 'workspace:reopen-closed-tab',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.reopenClosedTab')
    },
    icon: 'retry',
    keywords: ['reopen', 'closed', 'tab', 'undo'],
    shortcut: (platform) => labels(platform).reopenClosedTab,
    disabled: () => !hasClosedTab(),
    run: () => {
      void reopenClosedTab().then((id) => focusAfter(id))
    },
  })
  registerPaletteAction({
    id: 'workspace:reset-layout',
    group: 'workspace',
    get title() {
      return t('sidebar.palette.resetLayout')
    },
    icon: 'retry',
    keywords: ['reset', 'layout', 'default'],
    run: () => {
      resetLayout()
      focusAfter(getWorkspaceState().focusedPaneId)
    },
  })

  registerPaletteAction({
    id: 'open:workers',
    group: 'open',
    get title() {
      return t('sidebar.palette.workers')
    },
    icon: 'bolt',
    keywords: ['worker', 'subagent', 'jobs'],
    disabled: (ctx) => selectCurrentAgent(ctx.store.getState()) === null,
    run: (ctx) => {
      const state = ctx.store.getState()
      const agent = selectCurrentAgent(state)
      if (!agent) return
      const teamId = state.view?.kind === 'group' ? state.view.groupId : undefined
      openWorkersTab({
        agentId: agent.id,
        teamId,
        sessionKey: state.view?.session?.key ?? null,
      })
    },
  })
  registerPaletteAction({
    id: 'open:new-terminal',
    group: 'open',
    get title() {
      return t('sidebar.palette.newTerminal')
    },
    icon: 'terminal',
    keywords: ['shell', 'tmux'],
    run: () => {
      void openNewTerminal()
    },
  })
  registerPaletteAction({
    id: 'open:session',
    group: 'open',
    get title() {
      return t('sidebar.palette.openRun')
    },
    icon: 'terminal',
    keywords: ['terminal', 'run', 'open', 'focus'],
    nested: 'open-session',
  })
  registerPaletteAction({
    id: 'open:url',
    group: 'open',
    get title() {
      return t('sidebar.palette.openUrl')
    },
    icon: 'globe',
    keywords: ['browser', 'url', 'http', 'https', 'web'],
    nested: 'open-url',
  })
  registerPaletteAction({
    id: 'open:artifact',
    group: 'open',
    get title() {
      return t('sidebar.palette.openArtifact')
    },
    icon: 'file',
    keywords: ['artifact', 'page', 'html', 'markdown', 'svg', 'file'],
    nested: 'open-artifact',
    disabled: () => artifactListSupport() !== 'yes',
  })

  registerPaletteAction({
    id: 'open:feedback',
    group: 'open',
    get title() {
      return t('feedback.palette')
    },
    icon: 'chat',
    keywords: ['feedback', 'bug', 'report', 'problem', 'logs', 'screenshot', 'issue'],
    run: () => requestFeedback(),
  })

  registerPaletteAction({
    id: 'open:shortcuts',
    group: 'open',
    get title() {
      return t('help.shortcuts.title')
    },
    icon: 'chat',
    keywords: ['keyboard', 'shortcuts', 'keys', 'help'],
    run: () => requestHelp('shortcuts'),
  })

  registerPaletteAction({
    id: 'open:whats-new',
    group: 'open',
    get title() {
      return t('help.whatsNew.title')
    },
    icon: 'chat',
    keywords: ['new', 'release', 'notes', 'changes', 'help'],
    run: () => requestHelp('whats-new'),
  })

  registerPaletteAction({
    id: 'settings:general',
    group: 'settings',
    get title() {
      return t('sidebar.palette.settings')
    },
    icon: 'settings',
    run: (ctx) => ctx.openSettings('general'),
  })
  registerPaletteAction({
    id: 'settings:connection',
    group: 'settings',
    get title() {
      return t('sidebar.palette.serverConnection')
    },
    icon: 'globe',
    run: (ctx) => ctx.openSettings('connection'),
  })
  registerPaletteAction({
    id: 'settings:account',
    group: 'settings',
    get title() {
      return t('sidebar.palette.accountSettings')
    },
    icon: 'bolt',
    keywords: ['models', 'provider', 'api key', 'oauth', 'subscription', 'tools', 'skills'],
    run: (ctx) => ctx.openSettings('account'),
  })
  registerPaletteAction({
    id: 'settings:memory',
    group: 'settings',
    get title() {
      return t('sidebar.palette.memory')
    },
    icon: 'file',
    keywords: ['profile', 'facts', 'episodic', 'artifacts', 'history'],
    run: (ctx) => ctx.openSettings('memory'),
  })
  registerPaletteAction({
    id: 'settings:workspaces',
    group: 'settings',
    get title() {
      return t('sidebar.palette.workspacesSettings')
    },
    icon: 'terminal',
    run: (ctx) => ctx.openSettings('workspaces'),
  })
  registerPaletteAction({
    id: 'settings:setup',
    group: 'settings',
    get title() {
      return t('sidebar.palette.setupCheck')
    },
    icon: 'shield',
    keywords: ['tmux', 'tools', 'deps', 'install'],
    run: (ctx) => ctx.openSettings('setup'),
  })
  registerPaletteAction({
    id: 'settings:usage',
    group: 'settings',
    get title() {
      return t('sidebar.palette.usage')
    },
    icon: 'usage',
    run: (ctx) => ctx.openSettings('usage'),
  })
  registerPaletteAction({
    id: 'settings:theme-system',
    group: 'settings',
    get title() {
      return t('sidebar.palette.themeSystem')
    },
    icon: 'settings',
    keywords: ['appearance', 'theme'],
    run: () => setTheme('system'),
  })
  registerPaletteAction({
    id: 'settings:theme-light',
    group: 'settings',
    get title() {
      return t('sidebar.palette.themeLight')
    },
    icon: 'settings',
    keywords: ['appearance', 'theme'],
    run: () => setTheme('light'),
  })
  registerPaletteAction({
    id: 'settings:theme-dark',
    group: 'settings',
    get title() {
      return t('sidebar.palette.themeDark')
    },
    icon: 'settings',
    keywords: ['appearance', 'theme'],
    run: () => setTheme('dark'),
  })
  registerPaletteAction({
    id: 'settings:material-solid',
    group: 'settings',
    get title() {
      return t('sidebar.palette.materialSolid')
    },
    icon: 'settings',
    keywords: ['appearance', 'transparency', 'opaque'],
    run: () => setMaterial('solid'),
  })
  registerPaletteAction({
    id: 'settings:material-transparent',
    group: 'settings',
    get title() {
      return t('sidebar.palette.materialTransparent')
    },
    icon: 'settings',
    keywords: ['appearance', 'transparency', 'glass'],
    run: () => setMaterial('transparent'),
  })
  registerPaletteAction({
    id: 'open:new-document',
    group: 'open',
    get title() {
      return t('sidebar.palette.newDocument')
    },
    icon: 'fileText',
    keywords: ['document', 'page', 'create'],
    shortcut: (platform) => documentShortcutLabel('new-document', platform),
    run: () => {
      void createAndOpenDocument()
    },
  })
  registerPaletteAction({
    id: 'open:search-documents',
    group: 'open',
    get title() {
      return t('sidebar.palette.searchDocuments')
    },
    icon: 'search',
    keywords: ['document', 'find', 'filter'],
    shortcut: (platform) => documentShortcutLabel('search-documents', platform),
    run: () => searchDocuments(),
  })
  registerPaletteAction({
    id: 'open:notes',
    group: 'open',
    get title() {
      return t('notes.open')
    },
    icon: 'folder',
    keywords: ['notes', 'vault', 'obsidian', 'markdown'],
    run: () => {
      openNotes()
    },
  })
  registerPaletteAction({
    id: 'settings:clear-browsing-history',
    group: 'settings',
    get title() {
      return t('sidebar.palette.clearHistory')
    },
    icon: 'close',
    keywords: ['browser', 'history', 'clear'],
    disabled: (ctx) => !ctx.browserHistoryClear,
    run: (ctx) => {
      void ctx.browserHistoryClear?.()
    },
  })
}

export function focusPaneById(paneId: string): void {
  focusPane(paneId)
  focusAfter(paneId)
}

export function movePaneByDirection(direction: 'left' | 'right' | 'up' | 'down'): void {
  focusAfter(moveFocusedPane(direction))
}

export function openUrlFromPalette(raw: string): void {
  openUrlInPane(raw)
  focusAfter(getWorkspaceState().focusedPaneId)
}

registerBuiltinPaletteActions()
