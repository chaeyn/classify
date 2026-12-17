import { useSyncExternalStore } from 'react'
import { isArtifactUrl } from '../../shared/artifacts'
import { desktopRef } from '../../shared/linux-desktop'
import { fileArtifactRef, NOTES_REF, paneKeepsGuest } from '../../shared/artifact-ref'
import { planFileArtifactOpen } from '../artifacts/openFileArtifact'
import { clampBrowserZoom } from '../../shared/browser'
import { normalizeAddress } from '../../shared/browser-address'
import type { PaneDockTarget, PaneWindowsApi } from '../../shared/pane-windows'
import { parseSessionKey, type SessionKey } from '../../shared/runs'
import { destroyGuest, transferGuests } from '../browser/guestRegistry'
import { recordClosedPane, resetClosedTabs } from './closedTabs'
import {
  forgetArtifactName,
  resetArtifactTabNames,
  setArtifactOpenedName,
} from './artifactTabNames'
import { fixSavedDocument } from '../../shared/fixed-chat'
import { t } from '../i18n'
import {
  type PoppedOutWindowV1,
  type WindowBounds,
  type WorkspaceLayoutApi,
  type WorkspaceLayoutDocument,
  type WorkspaceLayoutLoadNotice,
  type WorkspaceLayoutPatch,
} from '../../shared/workspace-layout'
import {
  activateTab,
  addTab,
  closePane,
  createDefaultLayout,
  createPane,
  createTabGroup,
  detachTabToSplit,
  evenSplit,
  findNeighborPane,
  findNode,
  findPane,
  findPaneByRef,
  findTabGroup,
  isActivePane,
  isTabs,
  listPanes,
  listTabGroups,
  moveIntoTabGroup,
  nudgeSplit,
  reserveLayoutPaneIds,
  resizeSplit,
  setTabShare,
  splitPane,
  swapPanes,
  tabShare,
  updatePane,
  wrapInTabGroup,
  type LayoutNode,
  type PaneDirection,
  type PaneKind,
  type PaneNode,
  type TabsNode,
} from './splitTree'
import { forgetWorkerPaneTitle, resetWorkerPaneTitles } from './workerPaneTitles'
import { parseWorkerPaneRef, subagentPaneRef, workerPaneRef } from './workerPaneRef'

type WorkspaceState = {
  readonly tree: LayoutNode
  readonly focusedPaneId: string
  readonly maximizedPaneId: string | null
  readonly sidePaneCollapsed: boolean
  readonly poppedOutPaneIds: readonly string[]
  readonly hydrated: boolean
  readonly loadNotice: string | null
}

type Listener = () => void

const listeners = new Set<Listener>()
const zoomListeners = new Set<Listener>()
const SAVE_DEBOUNCE_MS = 300

function defaultState(): WorkspaceState {
  const tree = createDefaultLayout()
  return {
    tree,
    focusedPaneId: tree.id,
    maximizedPaneId: null,
    sidePaneCollapsed: false,
    poppedOutPaneIds: [],
    hydrated: false,
    loadNotice: null,
  }
}

let state: WorkspaceState = defaultState()
let persistApi: WorkspaceLayoutApi | null = null
let paneWindowsApi: PaneWindowsApi | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let saveChain: Promise<unknown> = Promise.resolve()
let paneZooms: Record<string, number> = {}
let poppedOutEntries: PoppedOutWindowV1[] = []

function emit(): void {
  for (const listener of listeners) listener()
}

function dropAbandonedPicker(previous: WorkspaceState, next: WorkspaceState): WorkspaceState {
  if (previous.focusedPaneId === next.focusedPaneId) return next
  const picker = findPane(next.tree, previous.focusedPaneId)
  if (!picker || picker.kind !== 'new') return next
  const tree = closePane(next.tree, picker.id)
  return {
    ...next,
    tree,
    focusedPaneId: ensureFocus(tree, next.focusedPaneId),
    maximizedPaneId:
      next.maximizedPaneId && findPane(tree, next.maximizedPaneId) ? next.maximizedPaneId : null,
  }
}

function hasSidePanes(tree: LayoutNode): boolean {
  return listPanes(tree).some((pane) => pane.kind !== 'chat')
}

function chatPaneOf(tree: LayoutNode): PaneNode | null {
  return listPanes(tree).find((pane) => pane.kind === 'chat') ?? null
}

function normalizeCollapsed(next: WorkspaceState): WorkspaceState {
  if (!next.sidePaneCollapsed) return next
  if (!hasSidePanes(next.tree)) return { ...next, sidePaneCollapsed: false }
  const focused = findPane(next.tree, next.focusedPaneId)
  if (focused && focused.kind !== 'chat') return { ...next, sidePaneCollapsed: false }
  return next
}

function withActiveFocus(next: WorkspaceState): WorkspaceState {
  const tree = activateTab(next.tree, next.focusedPaneId)
  return tree === next.tree ? next : { ...next, tree }
}

function setState(next: WorkspaceState): void {
  state = normalizeCollapsed(withActiveFocus(dropAbandonedPicker(state, next)))
  emit()
  scheduleSave()
}

function ensureFocus(tree: LayoutNode, preferred: string | null): string {
  if (preferred && findPane(tree, preferred)) return preferred
  const panes = listPanes(tree)
  return (
    panes.find((pane) => isActivePane(tree, pane.id))?.id ??
    panes[0]?.id ??
    createDefaultLayout().id
  )
}

function focusAfterRemoval(
  previous: LayoutNode,
  next: LayoutNode,
  paneId: string,
  focusedPaneId: string,
): string {
  if (focusedPaneId !== paneId) return ensureFocus(next, focusedPaneId)
  const group = findTabGroup(previous, paneId)
  const survivor = group ? findNode(next, group.id) : null
  if (survivor && isTabs(survivor)) return survivor.activeId
  return ensureFocus(next, neighborPreference(previous, paneId))
}

export function defaultTabGroup(
  tree: LayoutNode = state.tree,
  focusedPaneId: string = state.focusedPaneId,
): TabsNode | null {
  return findTabGroup(tree, focusedPaneId) ?? listTabGroups(tree)[0] ?? null
}

const PICKER_SHARE = 0.28
const CONTENT_SHARE = 0.42

function widenFilledTab(tree: LayoutNode, paneId: string): LayoutNode {
  const share = tabShare(tree, paneId)
  if (share === null || Math.abs(share - PICKER_SHARE) > 0.001) return tree
  return setTabShare(tree, paneId, CONTENT_SHARE)
}

function withTab(
  current: WorkspaceState,
  pane: PaneNode,
  target?: { readonly groupId?: string; readonly index?: number },
): WorkspaceState {
  const named = target?.groupId ? findNode(current.tree, target.groupId) : null
  const group =
    named && isTabs(named) ? named : defaultTabGroup(current.tree, current.focusedPaneId)
  if (group) {
    const tree = addTab(current.tree, group.id, pane, target?.index)
    return {
      ...current,
      tree: pane.kind === 'new' ? tree : widenFilledTab(tree, pane.id),
      focusedPaneId: pane.id,
      maximizedPaneId: null,
      sidePaneCollapsed: false,
    }
  }
  const anchor = findPane(current.tree, current.focusedPaneId)?.id ?? listPanes(current.tree)[0]?.id
  const created = createTabGroup([pane])
  const share = pane.kind === 'new' ? PICKER_SHARE : CONTENT_SHARE
  return {
    ...current,
    tree: anchor
      ? splitPane(current.tree, anchor, 'row', created, 'after', [1 - share, share])
      : created,
    focusedPaneId: pane.id,
    maximizedPaneId: null,
    sidePaneCollapsed: false,
  }
}

function toPatch(current: WorkspaceState): WorkspaceLayoutPatch {
  return {
    tree: current.tree,
    focusedPaneId: current.focusedPaneId,
    maximizedPaneId: current.maximizedPaneId,
    poppedOut: poppedOutEntries,
    paneZooms,
  }
}

function scheduleSave(): void {
  if (!persistApi || !state.hydrated) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void flushWorkspaceLayout()
  }, SAVE_DEBOUNCE_MS)
}

function neighborPreference(tree: LayoutNode, paneId: string): string | null {
  return (
    findNeighborPane(tree, paneId, 'right')?.id ??
    findNeighborPane(tree, paneId, 'left')?.id ??
    findNeighborPane(tree, paneId, 'down')?.id ??
    findNeighborPane(tree, paneId, 'up')?.id ??
    null
  )
}

export function getWorkspaceState(): WorkspaceState {
  return state
}

export function resetWorkspaceState(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  persistApi = null
  paneWindowsApi = null
  paneZooms = {}
  poppedOutEntries = []
  resetArtifactTabNames()
  resetWorkerPaneTitles()
  resetClosedTabs()
  state = defaultState()
  emit()
}

export function getPaneZoom(paneId: string): number {
  const percent = paneZooms[paneId]
  return percent === undefined ? 1 : clampBrowserZoom(percent / 100)
}

export function setPaneZoom(paneId: string, factor: number): void {
  const percent = Math.round(clampBrowserZoom(factor) * 100)
  if (paneZooms[paneId] === percent) return
  paneZooms = { ...paneZooms, [paneId]: percent }
  scheduleSave()
  for (const listener of zoomListeners) listener()
}

function subscribePaneZoom(listener: Listener): () => void {
  zoomListeners.add(listener)
  return () => {
    zoomListeners.delete(listener)
  }
}

export function usePaneZoom(paneId: string): number {
  return useSyncExternalStore(
    subscribePaneZoom,
    () => getPaneZoom(paneId),
    () => getPaneZoom(paneId),
  )
}

function subscribeWorkspace(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useWorkspaceState(): WorkspaceState {
  return useSyncExternalStore(subscribeWorkspace, getWorkspaceState, getWorkspaceState)
}

function withoutPickers(tree: LayoutNode): LayoutNode {
  return listPanes(tree)
    .filter((pane) => pane.kind === 'new')
    .reduce((next, picker) => closePane(next, picker.id), tree)
}

export function hydrateWorkspace(
  document: WorkspaceLayoutDocument,
  notice: string | null,
  options?: { readonly collapseSidePanes?: boolean },
): void {
  const fixed = fixSavedDocument(document)
  const tree = withoutPickers(fixed.tree)
  const saved = fixed.focusedPaneId
  const restoredFocus =
    saved && !findPane(tree, saved)
      ? focusAfterRemoval(fixed.tree, tree, saved, saved)
      : ensureFocus(tree, saved)
  const activeTree = activateTab(tree, restoredFocus)
  reserveLayoutPaneIds(activeTree, [
    ...fixed.poppedOut.flatMap((entry) => [entry.id, entry.pane.id]),
    ...Object.keys(paneZooms),
  ])
  const chat = chatPaneOf(activeTree)
  const collapse = (options?.collapseSidePanes ?? true) && hasSidePanes(activeTree) && chat !== null
  const focusedPaneId = collapse ? chat.id : restoredFocus
  paneZooms = { ...fixed.paneZooms }
  poppedOutEntries = [...fixed.poppedOut]
  state = {
    tree: activeTree,
    focusedPaneId,
    maximizedPaneId:
      !collapse && fixed.maximizedPaneId && findPane(tree, fixed.maximizedPaneId)
        ? fixed.maximizedPaneId
        : null,
    sidePaneCollapsed: collapse,
    poppedOutPaneIds: fixed.poppedOut.map((entry) => entry.pane.id),
    hydrated: true,
    loadNotice: notice,
  }
  emit()
}

export function dismissWorkspaceLoadNotice(): void {
  if (!state.loadNotice) return
  state = { ...state, loadNotice: null }
  emit()
}

function layoutNoticeText(notice: WorkspaceLayoutLoadNotice): string {
  switch (notice.kind) {
    case 'invalid':
      return t('workspace.notice.invalid', { detail: notice.detail })
    case 'newer':
      return t('workspace.notice.newer', { version: notice.version })
    case 'migrated':
      return t('workspace.notice.migrated', { version: notice.fromVersion })
  }
}

export async function startWorkspacePersistence(api: WorkspaceLayoutApi): Promise<string | null> {
  persistApi = api
  const result = await api.get()
  const notice = result.notice ? layoutNoticeText(result.notice) : null
  hydrateWorkspace(result.document, notice)
  return notice
}

export function startPaneWindows(api: PaneWindowsApi): () => void {
  paneWindowsApi = api
  const stopDock = api.onDockRequest((pane, target) => {
    dockPaneIntoWorkspace(pane, target)
  })
  const stopClosed = api.onClosedPane((paneId) => {
    markPaneClosedFromPopout(paneId)
  })
  return () => {
    stopDock()
    stopClosed()
    if (paneWindowsApi === api) paneWindowsApi = null
  }
}

export async function flushWorkspaceLayout(): Promise<void> {
  if (!persistApi || !state.hydrated) return
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  const patch = toPatch(state)
  const api = persistApi
  saveChain = saveChain.then(() => api.set(patch)).catch(() => undefined)
  await saveChain
}

export function focusPane(paneId: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane) return
  const expanding = state.sidePaneCollapsed && pane.kind !== 'chat'
  if (state.focusedPaneId === paneId && state.maximizedPaneId === null && !expanding) return
  setState({
    ...state,
    focusedPaneId: paneId,
    sidePaneCollapsed: expanding ? false : state.sidePaneCollapsed,
    maximizedPaneId:
      pane.kind === 'chat' ? null : state.maximizedPaneId ? paneId : state.maximizedPaneId,
  })
}

export function setMaximizedPane(paneId: string | null): void {
  if (paneId) {
    const pane = findPane(state.tree, paneId)
    if (!pane || pane.kind === 'chat') return
  }
  setState({
    ...state,
    maximizedPaneId: paneId,
    focusedPaneId: paneId ?? state.focusedPaneId,
  })
}

export function toggleMaximize(paneId: string): void {
  setMaximizedPane(state.maximizedPaneId === paneId ? null : paneId)
}

export function resizeWorkspaceSplit(splitId: string, sizes: readonly number[]): void {
  const tree = resizeSplit(state.tree, splitId, sizes)
  if (tree === state.tree) return
  setState({ ...state, tree })
}

export function evenWorkspaceSplit(splitId: string): void {
  const tree = evenSplit(state.tree, splitId)
  if (tree === state.tree) return
  setState({ ...state, tree })
}

export function nudgeWorkspaceSplit(splitId: string, index: number, delta: number): void {
  const tree = nudgeSplit(state.tree, splitId, index, delta)
  if (tree === state.tree) return
  setState({ ...state, tree })
}

export function openSessionInPane(key: SessionKey, opts?: { intoPaneId?: string }): void {
  const parsed = parseSessionKey(key)
  if (!parsed) return
  const kind: PaneKind = parsed.kind === 'term' ? 'terminal' : 'run'
  const existing = findPaneByRef(state.tree, key, kind)
  if (existing) {
    setState({
      ...state,
      focusedPaneId: existing.id,
      maximizedPaneId: state.maximizedPaneId === existing.id ? existing.id : state.maximizedPaneId,
    })
    return
  }

  const picker = opts?.intoPaneId ? findPane(state.tree, opts.intoPaneId) : null
  if (picker && (picker.kind === 'new' || (picker.kind === kind && picker.ref === null))) {
    const tree = widenFilledTab(updatePane(state.tree, picker.id, { kind, ref: key }), picker.id)
    setState({ ...state, tree, focusedPaneId: picker.id, maximizedPaneId: null })
    return
  }

  const focused = findPane(state.tree, state.focusedPaneId)
  if (focused && (focused.kind === 'new' || (focused.kind === kind && focused.ref === null))) {
    const tree = widenFilledTab(updatePane(state.tree, focused.id, { kind, ref: key }), focused.id)
    setState({ ...state, tree, focusedPaneId: focused.id, maximizedPaneId: null })
    return
  }

  setState(withTab(state, createPane(kind, key)))
}

function resolveOpenUrl(raw: string): string | null {
  if (isArtifactUrl(raw)) return raw
  const result = normalizeAddress(raw)
  if (result.kind === 'refuse') return null
  return result.url
}

export function openArtifactVersion(
  raw: string,
  siblingUrls: readonly string[],
  opts?: { name?: string; fromPaneId?: string },
): void {
  const url = resolveOpenUrl(raw)
  if (!url || !isArtifactUrl(url)) return

  const plan = planFileArtifactOpen({
    panes: listPanes(state.tree),
    focusedPaneId: state.focusedPaneId,
    url,
    siblingUrls,
    fromPaneId: opts?.fromPaneId,
  })
  if (plan.type === 'focus') {
    rememberOpenedName(plan.paneId, opts?.name)
    focusPane(plan.paneId)
    return
  }
  if (plan.type === 'replace' || plan.type === 'fill') {
    rememberOpenedName(plan.paneId, opts?.name)
    const tree = updatePane(state.tree, plan.paneId, { kind: 'artifact', ref: plan.ref })
    setState({
      ...state,
      tree,
      focusedPaneId: plan.paneId,
      maximizedPaneId: plan.type === 'replace' && state.maximizedPaneId ? plan.paneId : null,
    })
    return
  }

  const pane = createPane('artifact', plan.ref)
  rememberOpenedName(pane.id, opts?.name)
  if (plan.beside && findPane(state.tree, plan.beside)) {
    const group = findTabGroup(state.tree, plan.beside)
    const index = group ? group.tabs.findIndex((tab) => tab.id === plan.beside) + 1 : undefined
    setState(withTab(state, pane, { groupId: group?.id, index }))
    return
  }
  setState(withTab(state, pane))
}

export function openUrlInPane(raw: string, opts?: { fromPaneId?: string; name?: string }): void {
  const url = resolveOpenUrl(raw)
  if (!url) return
  if (isArtifactUrl(url)) {
    openArtifactVersion(url, [], opts)
    return
  }

  const existing = findPaneByRef(state.tree, url, 'browser')
  if (existing && !opts?.fromPaneId) {
    rememberOpenedName(existing.id, opts?.name)
    setState({
      ...state,
      focusedPaneId: existing.id,
      maximizedPaneId: state.maximizedPaneId === existing.id ? existing.id : state.maximizedPaneId,
    })
    return
  }

  if (opts?.fromPaneId && findPane(state.tree, opts.fromPaneId)) {
    const group = findTabGroup(state.tree, opts.fromPaneId)
    const index = group ? group.tabs.findIndex((tab) => tab.id === opts.fromPaneId) + 1 : undefined
    const pane = createPane('browser', url)
    rememberOpenedName(pane.id, opts.name)
    setState(withTab(state, pane, { groupId: group?.id, index }))
    return
  }

  const focused = findPane(state.tree, state.focusedPaneId)
  if (
    focused &&
    (focused.kind === 'new' ||
      (focused.kind === 'browser' &&
        (focused.ref === null || focused.ref === '') &&
        !isArtifactUrl(url)))
  ) {
    rememberOpenedName(focused.id, opts?.name)
    const tree = widenFilledTab(
      updatePane(state.tree, focused.id, { kind: 'browser', ref: url }),
      focused.id,
    )
    setState({ ...state, tree, focusedPaneId: focused.id, maximizedPaneId: null })
    return
  }

  const pane = createPane('browser', url)
  rememberOpenedName(pane.id, opts?.name)
  setState(withTab(state, pane))
}

function rememberOpenedName(paneId: string, name: string | undefined): void {
  if (name) setArtifactOpenedName(paneId, name)
}

export function resetLayout(): void {
  const api = paneWindowsBridge()
  for (const entry of [...poppedOutEntries]) {
    void api?.closePane(entry.id)
  }
  poppedOutEntries = []
  for (const pane of listPanes(state.tree)) {
    if (paneKeepsGuest(pane)) destroyGuest(pane.id)
  }
  paneZooms = {}
  resetClosedTabs()
  const tree = createDefaultLayout()
  setState({
    tree,
    focusedPaneId: tree.id,
    maximizedPaneId: null,
    sidePaneCollapsed: false,
    poppedOutPaneIds: [],
    hydrated: state.hydrated,
    loadNotice: state.loadNotice,
  })
}

export function fillNewPaneAsBrowser(paneId: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind !== 'new') return
  const tree = widenFilledTab(
    updatePane(state.tree, paneId, { kind: 'browser', ref: null }),
    paneId,
  )
  setState({ ...state, tree, focusedPaneId: paneId, maximizedPaneId: null })
}

export function fillNewPaneAsDocument(paneId: string, documentId: string): boolean {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind !== 'new') return false
  const tree = widenFilledTab(
    updatePane(state.tree, paneId, { kind: 'artifact', ref: `doc:${documentId}` }),
    paneId,
  )
  setState({ ...state, tree, focusedPaneId: paneId, maximizedPaneId: null })
  return true
}

export function fillNewPaneAsNotes(paneId: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind !== 'new') return
  const tree = widenFilledTab(
    updatePane(state.tree, paneId, { kind: 'artifact', ref: NOTES_REF }),
    paneId,
  )
  setState({ ...state, tree, focusedPaneId: paneId, maximizedPaneId: null })
}

export function fillNewPaneAsChat(paneId: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind !== 'new') return
  const chat = listPanes(state.tree).find((entry) => entry.kind === 'chat')
  closeWorkspacePane(paneId)
  if (chat) focusPane(chat.id)
}

export function setDesktopPaneBot(paneId: string, bot: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind !== 'browser') return
  const ref = desktopRef(bot)
  if (pane.ref === ref) return
  setState({ ...state, tree: updatePane(state.tree, paneId, { ref }) })
}

export function setArtifactPaneRef(paneId: string, ref: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind !== 'artifact' || pane.ref === ref) return
  setState({ ...state, tree: updatePane(state.tree, paneId, { ref }) })
}

export function updateBrowserPaneUrl(paneId: string, url: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane) return
  if (pane.kind === 'artifact') {
    if (!isArtifactUrl(url)) return
    const next = fileArtifactRef(url)
    if (pane.ref === next) return
    setState({ ...state, tree: updatePane(state.tree, paneId, { ref: next }) })
    return
  }
  if (pane.kind !== 'browser') return
  if (pane.ref === url) return
  setState({ ...state, tree: updatePane(state.tree, paneId, { ref: url }) })
}

export function replacePaneSession(paneId: string, key: SessionKey): void {
  const parsed = parseSessionKey(key)
  if (!parsed || !findPane(state.tree, paneId)) return
  const kind: PaneKind = parsed.kind === 'term' ? 'terminal' : 'run'
  const tree = updatePane(state.tree, paneId, { kind, ref: key })
  setState({
    ...state,
    tree,
    focusedPaneId: paneId,
    maximizedPaneId: state.maximizedPaneId === paneId ? paneId : state.maximizedPaneId,
  })
}

export function placeRestoredTab(
  pane: PaneNode,
  target: { readonly groupId: string; readonly index: number },
): string {
  if (findPane(state.tree, pane.id)) return pane.id
  const group = findNode(state.tree, target.groupId)
  if (group && isTabs(group)) {
    setState({
      ...state,
      tree: addTab(state.tree, group.id, pane, target.index),
      focusedPaneId: pane.id,
      maximizedPaneId: null,
    })
    return pane.id
  }
  const created = findNode(state.tree, target.groupId)
    ? createTabGroup([pane])
    : createTabGroup([pane], pane.id, target.groupId)
  const anchor = findPane(state.tree, state.focusedPaneId)?.id ?? listPanes(state.tree)[0]?.id
  const tree = anchor ? splitPane(state.tree, anchor, 'row', created, 'after') : created
  setState({
    ...state,
    tree,
    focusedPaneId: pane.id,
    maximizedPaneId: null,
  })
  return pane.id
}

export function closeWorkspacePane(paneId: string): void {
  const pane = findPane(state.tree, paneId)
  if (pane?.kind === 'chat') return
  if (pane) recordClosedPane(pane, findTabGroup(state.tree, pane.id))
  if (paneKeepsGuest(pane)) destroyGuest(paneId)
  forgetArtifactName(paneId)
  forgetWorkerPaneTitle(paneId)
  if (paneId in paneZooms) {
    const restZooms: Record<string, number> = {}
    for (const [id, value] of Object.entries(paneZooms)) {
      if (id !== paneId) restZooms[id] = value
    }
    paneZooms = restZooms
  }
  const tree = closePane(state.tree, paneId)
  const focusedPaneId = focusAfterRemoval(state.tree, tree, paneId, state.focusedPaneId)
  setState({
    tree,
    focusedPaneId,
    maximizedPaneId:
      state.maximizedPaneId && findPane(tree, state.maximizedPaneId) ? state.maximizedPaneId : null,
    sidePaneCollapsed: state.sidePaneCollapsed,
    poppedOutPaneIds: state.poppedOutPaneIds.filter((id) => id !== paneId),
    hydrated: state.hydrated,
    loadNotice: state.loadNotice,
  })
}

export function bindChatPane(sessionKey: string | null): void {
  const panes = listPanes(state.tree).filter((pane) => pane.kind === 'chat')
  const focused = findPane(state.tree, state.focusedPaneId)
  const target =
    focused?.kind === 'chat'
      ? focused
      : (panes.find((pane) => pane.id === state.focusedPaneId) ?? panes.at(-1) ?? null)
  if (!target) {
    const chat = createPane('chat', sessionKey)
    const focus = findPane(state.tree, state.focusedPaneId)
    if (!focus) {
      setState({ ...state, tree: chat, focusedPaneId: chat.id, maximizedPaneId: null })
      return
    }
    const tree = splitPane(state.tree, focus.id, 'row', chat, 'before')
    setState({ ...state, tree, focusedPaneId: chat.id, maximizedPaneId: null })
    return
  }
  if (target.ref === sessionKey) return
  const tree = updatePane(state.tree, target.id, { ref: sessionKey })
  setState({ ...state, tree, focusedPaneId: target.id, maximizedPaneId: null })
}

export function revealChatPane(): void {
  const chat = chatPaneOf(state.tree)
  if (!chat) return
  if (state.focusedPaneId === chat.id && state.maximizedPaneId === null) return
  setState({ ...state, focusedPaneId: chat.id, maximizedPaneId: null })
}

export function focusedChatPane(tree: LayoutNode, focusedPaneId: string): PaneNode | null {
  const focused = findPane(tree, focusedPaneId)
  if (focused?.kind === 'chat') return focused
  return listPanes(tree).find((pane) => pane.kind === 'chat') ?? null
}

export function restoredChatSessionKey(tree: LayoutNode = state.tree): string | null {
  const chat = listPanes(tree).find((pane) => pane.kind === 'chat' && pane.ref)
  return chat?.ref ?? null
}

export function replaceChatPaneRef(paneId: string, sessionKey: string | null): void {
  if (!findPane(state.tree, paneId)) return
  const tree = updatePane(state.tree, paneId, { ref: sessionKey })
  setState({ ...state, tree })
}

export function splitFocusedPane(direction: 'row' | 'column'): string | null {
  const openPicker = listPanes(state.tree).find((pane) => pane.kind === 'new')
  if (openPicker) {
    focusPane(openPicker.id)
    return openPicker.id
  }
  const focus = findPane(state.tree, state.focusedPaneId)
  if (!focus) return null
  const incoming = createPane('new', null)
  const tree = splitPane(
    state.tree,
    focus.id,
    focus.kind === 'chat' ? 'row' : direction,
    incoming,
    'after',
  )
  setState({
    ...state,
    tree,
    focusedPaneId: incoming.id,
    maximizedPaneId: null,
  })
  return incoming.id
}

export function openPaneAsTab(pane: PaneNode): string {
  setState(withTab(state, pane))
  return pane.id
}

type WorkerTabInput = {
  readonly agentId: string
  readonly workerId?: string | null
  readonly teamId?: string | null
  readonly sessionKey?: string | null
}

export function openWorkerTab(input: WorkerTabInput): string {
  const ref = workerPaneRef({
    agentId: input.agentId,
    sessionKey: input.sessionKey ?? null,
    teamId: input.teamId ?? null,
    workerId: input.workerId ?? null,
  })
  const existing = findPaneByRef(state.tree, ref, 'worker')
  if (existing) {
    focusPane(existing.id)
    return existing.id
  }
  const pane = createPane('worker', ref)
  setState(withTab(state, pane))
  return pane.id
}

export function openWorkersTab(input: Omit<WorkerTabInput, 'workerId'>): string {
  return openWorkerTab(input)
}

export function openSubagentTab(sessionKey: string): string {
  const ref = subagentPaneRef(sessionKey)
  const existing = findPaneByRef(state.tree, ref, 'subagent')
  if (existing) {
    focusPane(existing.id)
    return existing.id
  }
  const pane = createPane('subagent', ref)
  setState(withTab(state, pane))
  return pane.id
}

export function focusedWorkerPane(): ReturnType<typeof parseWorkerPaneRef> {
  const pane = findPane(state.tree, state.focusedPaneId)
  return pane?.kind === 'worker' ? parseWorkerPaneRef(pane.ref) : null
}

export function whenWorkspaceHydrated(): Promise<void> {
  if (state.hydrated) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = subscribeWorkspace(() => {
      if (!state.hydrated) return
      stop()
      resolve()
    })
  })
}

export function openNewTab(): string | null {
  const openPicker = listPanes(state.tree).find((pane) => pane.kind === 'new')
  if (openPicker) {
    focusPane(openPicker.id)
    return openPicker.id
  }
  const picker = createPane('new', null)
  setState(withTab(state, picker))
  return picker.id
}

function tabGroupForKeys(): TabsNode | null {
  return defaultTabGroup(state.tree, state.focusedPaneId)
}

export function selectTab(position: number): string | null {
  const group = tabGroupForKeys()
  if (!group || position < 1) return null
  const tab = position >= 9 ? group.tabs.at(-1) : group.tabs[position - 1]
  if (!tab) return null
  focusPane(tab.id)
  return tab.id
}

export function cycleTab(delta: 1 | -1): string | null {
  const group = tabGroupForKeys()
  if (!group) return null
  const current = group.tabs.findIndex((tab) => tab.id === group.activeId)
  const next = group.tabs[(current + delta + group.tabs.length) % group.tabs.length]
  if (!next) return null
  focusPane(next.id)
  return next.id
}

export function moveTab(paneId: string, toIndex: number, groupId?: string): void {
  if (findPane(state.tree, paneId)?.kind === 'chat') return
  const targetId = groupId ?? findTabGroup(state.tree, paneId)?.id
  if (!targetId) return
  const tree = moveIntoTabGroup(state.tree, paneId, targetId, toIndex)
  if (tree === state.tree) return
  setState({ ...state, tree, focusedPaneId: paneId, maximizedPaneId: null })
}

type TabDetachTarget =
  | {
      readonly kind: 'pane'
      readonly direction?: 'row' | 'column'
      readonly side?: 'before' | 'after'
    }
  | { readonly kind: 'window'; readonly title?: string }

export function detachTab(paneId: string, target: TabDetachTarget = { kind: 'pane' }): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind === 'chat' || !findTabGroup(state.tree, paneId)) return
  if (target.kind === 'window') {
    requestPopOut(paneId, target.title ?? pane.ref ?? pane.kind)
    return
  }
  const tree = detachTabToSplit(state.tree, paneId, target.direction, target.side)
  if (tree === state.tree) return
  setState({ ...state, tree, focusedPaneId: paneId, maximizedPaneId: null })
}

export function mergePaneIntoTabs(paneId: string, groupId?: string): void {
  if (findPane(state.tree, paneId)?.kind === 'chat') return
  const popped = poppedOutEntries.find((entry) => entry.pane.id === paneId)
  if (popped) {
    void paneWindowsBridge()?.dock(popped.id, 'tabs')
    return
  }
  if (!findPane(state.tree, paneId)) return
  const own = findTabGroup(state.tree, paneId)
  const named = groupId ? findNode(state.tree, groupId) : null
  const target =
    named && isTabs(named)
      ? named
      : (listTabGroups(state.tree).find((group) => group.id !== own?.id) ?? null)
  if (!target) {
    if (own) return
    setState({ ...state, tree: wrapInTabGroup(state.tree, paneId), focusedPaneId: paneId })
    return
  }
  moveTab(paneId, target.tabs.length, target.id)
}

export function closeTabOrPane(paneId: string): void {
  const pane = findPane(state.tree, paneId)
  if (!pane) return
  if (pane.kind === 'terminal' && pane.ref) {
    requestClosePane(pane.id)
    return
  }
  closeWorkspacePane(pane.id)
}

export function focusNeighborPane(direction: PaneDirection): string | null {
  const neighbor = findNeighborPane(state.tree, state.focusedPaneId, direction)
  if (!neighbor) return null
  focusPane(neighbor.id)
  return neighbor.id
}

export function moveFocusedPane(direction: PaneDirection): string | null {
  const focusId = state.focusedPaneId
  const neighbor = findNeighborPane(state.tree, focusId, direction)
  if (!neighbor) return null
  const focus = findPane(state.tree, focusId)
  if (focus?.kind === 'chat' || neighbor.kind === 'chat') return null
  transferGuests(focusId, neighbor.id)
  const zoomA = paneZooms[focusId]
  const zoomB = paneZooms[neighbor.id]
  const nextZooms: Record<string, number> = {}
  for (const [id, value] of Object.entries(paneZooms)) {
    if (id !== focusId && id !== neighbor.id) nextZooms[id] = value
  }
  if (zoomB !== undefined) nextZooms[focusId] = zoomB
  if (zoomA !== undefined) nextZooms[neighbor.id] = zoomA
  paneZooms = nextZooms
  const tree = swapPanes(state.tree, focusId, neighbor.id)
  const nextFocus = neighbor.id
  setState({
    ...state,
    tree,
    focusedPaneId: nextFocus,
    maximizedPaneId:
      state.maximizedPaneId === focusId
        ? nextFocus
        : state.maximizedPaneId === neighbor.id
          ? focusId
          : state.maximizedPaneId,
  })
  return nextFocus
}

export function toggleMaximizeFocused(): void {
  toggleMaximize(state.focusedPaneId)
}

function newPopoutWindowId(paneId: string): string {
  return `popout-${paneId}`
}

function suggestPopOutBounds(paneEl: HTMLElement | null): WindowBounds {
  const fallback: WindowBounds = { x: 80, y: 80, width: 480, height: 360 }
  if (!paneEl || typeof window === 'undefined') return fallback
  const rect = paneEl.getBoundingClientRect()
  const width = Math.max(240, Math.round(rect.width))
  const height = Math.max(160, Math.round(rect.height))
  return {
    x: Math.round(window.screenX + window.outerWidth + 12),
    y: Math.round(window.screenY + Math.max(0, rect.top)),
    width,
    height,
  }
}

export function requestPopOut(paneId: string, title = t('workspace.pane')): void {
  const pane = findPane(state.tree, paneId)
  if (!pane || pane.kind === 'chat' || !paneWindowsApi) return
  if (state.poppedOutPaneIds.includes(paneId)) return

  const slot =
    typeof document !== 'undefined'
      ? document.querySelector(`[data-pane-id="${CSS.escape(paneId)}"]`)
      : null
  const bounds = suggestPopOutBounds(
    slot && typeof HTMLElement !== 'undefined' && slot instanceof HTMLElement ? slot : null,
  )
  const windowId = newPopoutWindowId(paneId)
  if (paneKeepsGuest(pane)) destroyGuest(paneId)
  const entry: PoppedOutWindowV1 = {
    id: windowId,
    pane,
    bounds,
    displayId: null,
  }

  const tree = closePane(state.tree, paneId)
  const focusedPaneId = focusAfterRemoval(state.tree, tree, paneId, state.focusedPaneId)
  poppedOutEntries = [...poppedOutEntries.filter((item) => item.pane.id !== paneId), entry]
  setState({
    tree,
    focusedPaneId,
    maximizedPaneId:
      state.maximizedPaneId && findPane(tree, state.maximizedPaneId) ? state.maximizedPaneId : null,
    sidePaneCollapsed: state.sidePaneCollapsed,
    poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
    hydrated: state.hydrated,
    loadNotice: state.loadNotice,
  })

  void paneWindowsApi.open({
    id: windowId,
    pane,
    bounds,
    displayId: null,
    title,
  })
}

export function dockPaneIntoWorkspace(pane: PaneNode, target: PaneDockTarget = 'split'): void {
  if (pane.kind === 'chat') {
    poppedOutEntries = poppedOutEntries.filter((item) => item.pane.id !== pane.id)
    const existing = listPanes(state.tree).find((entry) => entry.kind === 'chat')
    const tree =
      existing && !existing.ref && pane.ref
        ? updatePane(state.tree, existing.id, { ref: pane.ref })
        : state.tree
    setState({
      ...state,
      tree,
      poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
      focusedPaneId: existing?.id ?? state.focusedPaneId,
    })
    return
  }
  poppedOutEntries = poppedOutEntries.filter((item) => item.pane.id !== pane.id)
  if (target === 'tabs' && !findPane(state.tree, pane.id)) {
    setState({
      ...withTab(state, pane),
      poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
    })
    return
  }
  if (findPane(state.tree, pane.id)) {
    setState({
      ...state,
      poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
      focusedPaneId: pane.id,
      maximizedPaneId: null,
    })
    return
  }

  const focus = findPane(state.tree, state.focusedPaneId)
  const focusId = focus?.id ?? listPanes(state.tree)[0]?.id
  if (!focusId) {
    setState({
      tree: pane,
      focusedPaneId: pane.id,
      maximizedPaneId: null,
      sidePaneCollapsed: false,
      poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
      hydrated: state.hydrated,
      loadNotice: state.loadNotice,
    })
    return
  }

  const tree = splitPane(state.tree, focusId, 'row', pane, 'after')
  setState({
    tree,
    focusedPaneId: pane.id,
    maximizedPaneId: null,
    sidePaneCollapsed: false,
    poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
    hydrated: state.hydrated,
    loadNotice: state.loadNotice,
  })
}

export function markPaneClosedFromPopout(paneId: string): void {
  poppedOutEntries = poppedOutEntries.filter((item) => item.pane.id !== paneId)
  setState({
    ...state,
    poppedOutPaneIds: poppedOutEntries.map((item) => item.pane.id),
  })
}

function paneWindowsBridge(): PaneWindowsApi | null {
  return (
    paneWindowsApi ?? (typeof window !== 'undefined' ? (window.maru?.paneWindows ?? null) : null)
  )
}

export function requestDockBack(windowId: string, target: PaneDockTarget = 'split'): void {
  void paneWindowsBridge()?.dock(windowId, target)
}

export function requestDockAllPoppedOut(): void {
  const api = paneWindowsBridge()
  if (!api) return
  for (const entry of [...poppedOutEntries]) {
    void api.dock(entry.id)
  }
}

export function requestClosePopoutPane(windowId: string): void {
  void paneWindowsBridge()?.closePane(windowId)
}

let closeRequestId: string | null = null
const closeRequestListeners = new Set<Listener>()

export function requestClosePane(paneId: string): void {
  closeRequestId = paneId
  for (const listener of closeRequestListeners) listener()
}

export function subscribeCloseRequest(listener: Listener): () => void {
  closeRequestListeners.add(listener)
  return () => {
    closeRequestListeners.delete(listener)
  }
}

export function consumeCloseRequest(paneId: string): boolean {
  if (closeRequestId !== paneId) return false
  closeRequestId = null
  return true
}
