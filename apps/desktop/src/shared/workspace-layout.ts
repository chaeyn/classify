import { isArtifactUrl } from './artifacts'
import { fileArtifactRef } from './artifact-ref'
import { fixSavedDocument, fixSavedPatch } from './fixed-chat'

export const WORKSPACE_LAYOUT_VERSION = 6 as const

export const WORKSPACE_LAYOUT_CHANNELS = {
  get: 'workspace-layout:get',
  set: 'workspace-layout:set',
} as const

export type PaneKind =
  'chat' | 'terminal' | 'run' | 'browser' | 'new' | 'artifact' | 'worker' | 'subagent'

export type PaneRef = string | null

export type PaneNode = {
  readonly type: 'pane'
  readonly id: string
  readonly kind: PaneKind
  readonly ref: PaneRef
}

export type SplitNode = {
  readonly type: 'split'
  readonly id: string
  readonly direction: 'row' | 'column'
  readonly children: readonly LayoutNode[]
  readonly sizes: readonly number[]
}

export type TabsNode = {
  readonly type: 'tabs'
  readonly id: string
  readonly tabs: readonly PaneNode[]
  readonly activeId: string
}

type SplitNodeV1 = Omit<SplitNode, 'children'> & {
  readonly children: readonly LayoutNodeV1[]
}

type LayoutNodeV1 = PaneNode | SplitNodeV1

export type LayoutNode = PaneNode | SplitNode | TabsNode

export type WindowBounds = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type PoppedOutWindowV1 = {
  readonly id: string
  readonly pane: PaneNode
  readonly bounds: WindowBounds
  readonly displayId: number | null
}

type WorkspaceLayoutDocumentV1 = {
  readonly version: 1
  readonly tree: LayoutNodeV1
  readonly focusedPaneId: string | null
  readonly maximizedPaneId: string | null
  readonly mainWindow: {
    readonly bounds: WindowBounds
    readonly isMaximized: boolean
    readonly displayId: number | null
  } | null
  readonly poppedOut: readonly PoppedOutWindowV1[]
  readonly paneZooms: Readonly<Record<string, number>>
}

type WorkspaceLayoutDocumentV2 = Omit<WorkspaceLayoutDocumentV1, 'version' | 'tree'> & {
  readonly version: 2
  readonly tree: LayoutNode
}

export type WorkspaceLayoutDocumentV6 = Omit<WorkspaceLayoutDocumentV1, 'version' | 'tree'> & {
  readonly version: 6
  readonly tree: LayoutNode
}

export type WorkspaceLayoutDocument = WorkspaceLayoutDocumentV6

export type WorkspaceLayoutLoadNotice =
  | { readonly kind: 'invalid'; readonly detail: string }
  | { readonly kind: 'newer'; readonly version: number }
  | { readonly kind: 'migrated'; readonly fromVersion: number }

export type WorkspaceLayoutGetResult = {
  readonly document: WorkspaceLayoutDocument
  readonly notice: WorkspaceLayoutLoadNotice | null
}

export type WorkspaceLayoutPatch = {
  readonly tree: LayoutNode
  readonly focusedPaneId: string | null
  readonly maximizedPaneId: string | null
  readonly poppedOut: readonly PoppedOutWindowV1[]
  readonly paneZooms: Readonly<Record<string, number>>
}

export type WorkspaceLayoutApi = {
  get(): Promise<WorkspaceLayoutGetResult>
  set(patch: WorkspaceLayoutPatch): Promise<WorkspaceLayoutDocument>
}

const PANE_KINDS = new Set<string>([
  'chat',
  'terminal',
  'run',
  'browser',
  'new',
  'artifact',
  'worker',
  'subagent',
])
const SIZE_EPSILON = 1e-6

function sum(sizes: readonly number[]): number {
  return sizes.reduce((total, size) => total + size, 0)
}

export function isPane(node: LayoutNode): node is PaneNode {
  return node.type === 'pane'
}

export function isSplit(node: LayoutNode): node is SplitNode {
  return node.type === 'split'
}

export function isTabs(node: LayoutNode): node is TabsNode {
  return node.type === 'tabs'
}

function migratedPane(
  kind: string,
  ref: string | null,
): { kind: PaneKind; ref: string | null } | null {
  if (kind === 'browser' && ref !== null && isArtifactUrl(ref)) {
    return { kind: 'artifact', ref: fileArtifactRef(ref) }
  }
  if (PANE_KINDS.has(kind)) return { kind: kind as PaneKind, ref }
  if (kind === 'notes') return { kind: 'artifact', ref: 'list' }
  if (kind === 'note') {
    if (ref === null || ref.length === 0) return { kind: 'artifact', ref: null }
    return { kind: 'artifact', ref: ref.startsWith('doc:') ? ref : `doc:${ref}` }
  }
  return null
}

function isPaneNode(value: unknown): value is PaneNode {
  if (!value || typeof value !== 'object') return false
  const node = value as { type?: unknown; id?: unknown; kind?: unknown; ref?: unknown }
  if (node.type !== 'pane' || typeof node.id !== 'string' || node.id.length === 0) return false
  if (node.ref !== null && typeof node.ref !== 'string') return false
  if (typeof node.kind !== 'string') return false
  const next = migratedPane(node.kind, node.ref)
  if (!next) return false
  const writable = value as { kind: string; ref: string | null }
  writable.kind = next.kind
  writable.ref = next.ref
  return true
}

function isTabsNode(value: unknown): value is TabsNode {
  if (!value || typeof value !== 'object') return false
  const node = value as Partial<TabsNode>
  return (
    node.type === 'tabs' &&
    typeof node.id === 'string' &&
    node.id.length > 0 &&
    Array.isArray(node.tabs) &&
    node.tabs.length >= 1 &&
    node.tabs.every(isPaneNode) &&
    typeof node.activeId === 'string' &&
    node.tabs.some((tab) => tab.id === node.activeId)
  )
}

function hasUniqueIds(node: LayoutNode): boolean {
  const ids = listNodeIds(node)
  return new Set(ids).size === ids.length
}

function listNodeIds(node: LayoutNode): string[] {
  if (node.type === 'pane') return [node.id]
  if (node.type === 'tabs') return [node.id, ...node.tabs.map((tab) => tab.id)]
  return [node.id, ...node.children.flatMap(listNodeIds)]
}

function isLayoutNodeV1(value: unknown): value is LayoutNodeV1 {
  if (isPaneNode(value)) return true
  return isSplitShape(value, isLayoutNodeV1)
}

function isSplitShape(value: unknown, child: (value: unknown) => boolean): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as Partial<SplitNode>
  return (
    node.type === 'split' &&
    typeof node.id === 'string' &&
    node.id.length > 0 &&
    (node.direction === 'row' || node.direction === 'column') &&
    Array.isArray(node.children) &&
    Array.isArray(node.sizes) &&
    node.children.length === node.sizes.length &&
    node.children.length >= 2 &&
    node.children.every(child) &&
    node.sizes.every((size) => typeof size === 'number' && Number.isFinite(size) && size > 0) &&
    Math.abs(sum(node.sizes) - 1) < SIZE_EPSILON
  )
}

function isLayoutNode(value: unknown): value is LayoutNode {
  if (isPaneNode(value) || isTabsNode(value)) return true
  return isSplitShape(value, isLayoutNode)
}

function isWindowBounds(value: unknown): value is WindowBounds {
  if (!value || typeof value !== 'object') return false
  const bounds = value as Partial<WindowBounds>
  return (
    typeof bounds.x === 'number' &&
    Number.isFinite(bounds.x) &&
    typeof bounds.y === 'number' &&
    Number.isFinite(bounds.y) &&
    typeof bounds.width === 'number' &&
    Number.isFinite(bounds.width) &&
    bounds.width >= 1 &&
    typeof bounds.height === 'number' &&
    Number.isFinite(bounds.height) &&
    bounds.height >= 1
  )
}

function parsePaneZooms(raw: unknown): Record<string, number> | null {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const zooms: Record<string, number> = {}
  for (const [paneId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof paneId !== 'string' || paneId.length === 0) return null
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    if (value < 50 || value > 300) return null
    zooms[paneId] = Math.round(value)
  }
  return zooms
}

function parsePoppedOut(raw: unknown): PoppedOutWindowV1[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const list: PoppedOutWindowV1[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null
    const item = entry as Partial<PoppedOutWindowV1>
    if (typeof item.id !== 'string' || item.id.length === 0) return null
    if (!isPaneNode(item.pane)) return null
    if (!isWindowBounds(item.bounds)) return null
    if (
      item.displayId !== null &&
      item.displayId !== undefined &&
      (typeof item.displayId !== 'number' || !Number.isFinite(item.displayId))
    ) {
      return null
    }
    list.push({
      id: item.id,
      pane: item.pane,
      bounds: item.bounds,
      displayId: item.displayId ?? null,
    })
  }
  return list
}

function parseMainWindow(raw: unknown): WorkspaceLayoutDocumentV1['mainWindow'] | null | undefined {
  if (raw === undefined) return null
  if (raw === null) return null
  if (!raw || typeof raw !== 'object') return undefined
  const window = raw as {
    bounds?: unknown
    isMaximized?: unknown
    displayId?: unknown
  }
  if (!isWindowBounds(window.bounds)) return undefined
  if (window.isMaximized !== undefined && typeof window.isMaximized !== 'boolean') return undefined
  if (
    window.displayId !== undefined &&
    window.displayId !== null &&
    (typeof window.displayId !== 'number' || !Number.isFinite(window.displayId))
  ) {
    return undefined
  }
  return {
    bounds: window.bounds,
    isMaximized: window.isMaximized === true,
    displayId: typeof window.displayId === 'number' ? window.displayId : null,
  }
}

export function createDefaultTree(paneId = 'chat-1'): PaneNode {
  return { type: 'pane', id: paneId, kind: 'chat', ref: null }
}

export function createDefaultWorkspaceLayout(
  tree: LayoutNode = createDefaultTree(),
): WorkspaceLayoutDocument {
  const focused = tree.type === 'pane' ? tree.id : firstPaneId(tree)
  return {
    version: WORKSPACE_LAYOUT_VERSION,
    tree,
    focusedPaneId: focused,
    maximizedPaneId: null,
    mainWindow: null,
    poppedOut: [],
    paneZooms: {},
  }
}

function firstPaneId(node: LayoutNode): string {
  if (node.type === 'pane') return node.id
  if (node.type === 'tabs') return node.activeId
  for (const child of node.children) {
    const id = firstPaneId(child)
    if (id) return id
  }
  return 'chat-1'
}

export function listPaneIds(node: LayoutNode): string[] {
  if (node.type === 'pane') return [node.id]
  if (node.type === 'tabs') return node.tabs.map((tab) => tab.id)
  return node.children.flatMap(listPaneIds)
}

export function parseWorkspaceLayoutDocument(
  raw: unknown,
): WorkspaceLayoutDocument | { error: string; newerVersion?: number } {
  if (raw === undefined) return createDefaultWorkspaceLayout()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'not an object' }
  }
  const doc = raw as { version?: unknown }
  if (typeof doc.version !== 'number' || !Number.isInteger(doc.version)) {
    return { error: 'missing version' }
  }
  if (doc.version > WORKSPACE_LAYOUT_VERSION) {
    return { error: `newer version ${doc.version}`, newerVersion: doc.version }
  }
  if (doc.version < 1) return { error: `unknown version ${doc.version}` }

  if (doc.version === 1) {
    const v1 = raw as Partial<WorkspaceLayoutDocumentV1>
    if (!v1.tree || !isLayoutNodeV1(v1.tree)) return { error: 'invalid tree' }
    return parseCurrent(v1, true)
  }
  if (doc.version === 2 || doc.version === 3 || doc.version === 4) {
    return parseCurrent(raw as Partial<WorkspaceLayoutDocumentV2>, true)
  }
  if (doc.version === 5 || doc.version === 6) {
    return parseCurrent(raw as Partial<WorkspaceLayoutDocumentV2>, false)
  }
  return { error: `unmigrated version ${doc.version}` }
}

function parseCurrent(
  raw: Partial<Omit<WorkspaceLayoutDocumentV2, 'version' | 'tree'>> & {
    tree?: LayoutNode | LayoutNodeV1
  },
  fixChat: boolean,
): WorkspaceLayoutDocument | { error: string } {
  if (!raw.tree || !isLayoutNode(raw.tree) || !hasUniqueIds(raw.tree)) {
    return { error: 'invalid tree' }
  }
  const paneIds = new Set(listPaneIds(raw.tree))
  const focused =
    typeof raw.focusedPaneId === 'string' && paneIds.has(raw.focusedPaneId)
      ? raw.focusedPaneId
      : (paneIds.values().next().value ?? null)
  const maximized =
    typeof raw.maximizedPaneId === 'string' && paneIds.has(raw.maximizedPaneId)
      ? raw.maximizedPaneId
      : null
  const mainWindow = parseMainWindow(raw.mainWindow)
  if (mainWindow === undefined) return { error: 'invalid mainWindow' }
  const poppedOut = parsePoppedOut(raw.poppedOut)
  if (poppedOut === null) return { error: 'invalid poppedOut' }
  const paneZooms = parsePaneZooms(raw.paneZooms)
  if (paneZooms === null) return { error: 'invalid paneZooms' }
  const document: WorkspaceLayoutDocument = {
    version: WORKSPACE_LAYOUT_VERSION,
    tree: raw.tree,
    focusedPaneId: focused,
    maximizedPaneId: maximized,
    mainWindow,
    poppedOut,
    paneZooms,
  }
  return fixChat ? fixSavedDocument(document) : document
}

export function parseWorkspaceLayoutPatch(raw: unknown): WorkspaceLayoutPatch | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not an object'
  const patch = raw as Partial<WorkspaceLayoutPatch>
  if (!patch.tree || !isLayoutNode(patch.tree) || !hasUniqueIds(patch.tree)) return 'invalid tree'
  const paneIds = new Set(listPaneIds(patch.tree))
  const focused =
    patch.focusedPaneId === null
      ? null
      : typeof patch.focusedPaneId === 'string' && paneIds.has(patch.focusedPaneId)
        ? patch.focusedPaneId
        : null
  const maximized =
    patch.maximizedPaneId === null || patch.maximizedPaneId === undefined
      ? null
      : typeof patch.maximizedPaneId === 'string' && paneIds.has(patch.maximizedPaneId)
        ? patch.maximizedPaneId
        : null
  const poppedOut = parsePoppedOut(patch.poppedOut ?? [])
  if (poppedOut === null) return 'invalid poppedOut'
  const paneZooms = parsePaneZooms(patch.paneZooms ?? {})
  if (paneZooms === null) return 'invalid paneZooms'
  return fixSavedPatch({
    tree: patch.tree,
    focusedPaneId: focused ?? paneIds.values().next().value ?? null,
    maximizedPaneId: maximized,
    poppedOut,
    paneZooms,
  })
}

export function describeLayoutNotice(notice: WorkspaceLayoutLoadNotice): string {
  switch (notice.kind) {
    case 'invalid':
      return `Workspace layout was reset (${notice.detail}).`
    case 'newer':
      return `Workspace layout was reset (saved by a newer Maru, version ${notice.version}).`
    case 'migrated':
      return `Workspace layout was upgraded from version ${notice.fromVersion}.`
  }
}
