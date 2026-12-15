import {
  createDefaultWorkspaceLayout,
  isPane as sharedIsPane,
  isSplit as sharedIsSplit,
  isTabs as sharedIsTabs,
  parseWorkspaceLayoutDocument,
  type LayoutNode,
  type PaneKind,
  type PaneNode,
  type PaneRef,
  type SplitNode,
  type TabsNode,
  type WorkspaceLayoutDocument,
} from '../../shared/workspace-layout'

export type { LayoutNode, PaneKind, PaneNode, SplitNode, TabsNode }

export const isPane = sharedIsPane
export const isSplit = sharedIsSplit
export const isTabs = sharedIsTabs

type LeafNode = PaneNode | TabsNode

function isLeaf(node: LayoutNode): node is LeafNode {
  return !isSplit(node)
}

const SIZE_EPSILON = 1e-9

let nextId = 0

export function resetPaneIds(start = 0): void {
  nextId = start
}

export function reservePaneIds(ids: Iterable<string>): void {
  for (const id of ids) {
    const match = /(\d+)$/.exec(id)
    if (match) nextId = Math.max(nextId, Number(match[1]))
  }
}

export function reserveLayoutPaneIds(
  root: LayoutNode,
  extraIds: Iterable<string> = [],
): void {
  const ids: string[] = [...extraIds]
  const walk = (node: LayoutNode): void => {
    ids.push(node.id)
    if (isTabs(node)) {
      for (const tab of node.tabs) ids.push(tab.id)
      return
    }
    if (isSplit(node)) for (const child of node.children) walk(child)
  }
  walk(root)
  reservePaneIds(ids)
}

function newPaneId(prefix = 'pane'): string {
  nextId += 1
  return `${prefix}-${nextId}`
}

export function createPane(
  kind: PaneKind,
  ref: PaneRef = null,
  id: string = newPaneId(),
): PaneNode {
  return { type: 'pane', id, kind, ref }
}

export function createDefaultLayout(): PaneNode {
  return createPane('chat', null, newPaneId('chat'))
}

export function listPanes(node: LayoutNode): PaneNode[] {
  if (isPane(node)) return [node]
  if (isTabs(node)) return [...node.tabs]
  return node.children.flatMap(listPanes)
}

export function listTabGroups(node: LayoutNode): TabsNode[] {
  if (isPane(node)) return []
  if (isTabs(node)) return [node]
  return node.children.flatMap(listTabGroups)
}

export function findTabGroup(node: LayoutNode, paneId: string): TabsNode | null {
  return listTabGroups(node).find((group) => group.tabs.some((tab) => tab.id === paneId)) ?? null
}

function leafIdOf(root: LayoutNode, id: string): string | null {
  const node = findNode(root, id)
  if (!node || isSplit(node)) return null
  if (isTabs(node)) return node.id
  return findTabGroup(root, id)?.id ?? id
}

export function isActivePane(node: LayoutNode, paneId: string): boolean {
  const group = findTabGroup(node, paneId)
  return group ? group.activeId === paneId : findPane(node, paneId) !== null
}

export function findPane(node: LayoutNode, id: string): PaneNode | null {
  if (isPane(node)) return node.id === id ? node : null
  if (isTabs(node)) return node.tabs.find((tab) => tab.id === id) ?? null
  for (const child of node.children) {
    const found = findPane(child, id)
    if (found) return found
  }
  return null
}

export function findNode(node: LayoutNode, id: string): LayoutNode | null {
  if (node.id === id) return node
  if (isPane(node)) return null
  if (isTabs(node)) return node.tabs.find((tab) => tab.id === id) ?? null
  for (const child of node.children) {
    const found = findNode(child, id)
    if (found) return found
  }
  return null
}

export function findPaneByRef(node: LayoutNode, ref: string, kind?: PaneKind): PaneNode | null {
  for (const pane of listPanes(node)) {
    if (pane.ref === ref && (kind === undefined || pane.kind === kind)) return pane
  }
  return null
}

function sum(sizes: readonly number[]): number {
  return sizes.reduce((total, size) => total + size, 0)
}

function normalizeSizes(sizes: readonly number[]): number[] {
  const total = sum(sizes)
  if (total <= SIZE_EPSILON) {
    const even = 1 / Math.max(1, sizes.length)
    return sizes.map(() => even)
  }
  return sizes.map((size) => size / total)
}

function nextActiveAfterRemoval(tabs: readonly PaneNode[], removedIndex: number): string | null {
  return (tabs[removedIndex + 1] ?? tabs[removedIndex - 1])?.id ?? null
}

function replaceInTabs(group: TabsNode, id: string, next: LayoutNode | null): LayoutNode | null {
  const index = group.tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return group
  if (next !== null && !isPane(next)) return group
  if (next !== null) {
    const tabs = group.tabs.map((tab) => (tab.id === id ? next : tab))
    return { ...group, tabs, activeId: group.activeId === id ? next.id : group.activeId }
  }
  const tabs = group.tabs.filter((tab) => tab.id !== id)
  const fallback = nextActiveAfterRemoval(group.tabs, index)
  if (tabs.length === 0 || !fallback) return null
  return { ...group, tabs, activeId: group.activeId === id ? fallback : group.activeId }
}

function replaceNode(root: LayoutNode, id: string, next: LayoutNode | null): LayoutNode | null {
  if (root.id === id) return next
  if (isPane(root)) return root
  if (isTabs(root)) return replaceInTabs(root, id, next)

  const children: LayoutNode[] = []
  const sizes: number[] = []
  let changed = false

  for (let index = 0; index < root.children.length; index += 1) {
    const child = root.children[index]
    if (!child) continue
    const size = root.sizes[index] ?? 0
    const replaced = replaceNode(child, id, next)
    if (replaced === child) {
      children.push(child)
      sizes.push(size)
      continue
    }
    changed = true
    if (replaced === null) continue
    if (isSplit(replaced) && replaced.children.length === 1 && replaced.children[0]) {
      children.push(replaced.children[0])
      sizes.push(size)
    } else {
      children.push(replaced)
      sizes.push(size)
    }
  }

  if (!changed) return root
  if (children.length === 0) return null
  if (children.length === 1) return children[0] ?? null
  return { ...root, children, sizes: normalizeSizes(sizes) }
}

export function splitPane(
  root: LayoutNode,
  paneId: string,
  direction: 'row' | 'column',
  incoming: LayoutNode,
  side: 'before' | 'after' = 'after',
  sizes: readonly [number, number] = [0.5, 0.5],
): LayoutNode {
  const leafId = leafIdOf(root, paneId)
  if (!leafId) return root
  for (const id of isTabs(incoming)
    ? [incoming.id, ...incoming.tabs.map((tab) => tab.id)]
    : [incoming.id]) {
    if (findNode(root, id)) throw new Error(`Pane id already in tree: ${id}`)
  }

  const splitId = newPaneId('split')
  const apply = (node: LayoutNode): LayoutNode => {
    if (isLeaf(node)) {
      if (node.id !== leafId) return node
      const children = side === 'before' ? [incoming, node] : [node, incoming]
      return {
        type: 'split',
        id: splitId,
        direction,
        children,
        sizes: normalizeSizes(side === 'before' ? [sizes[1], sizes[0]] : sizes),
      }
    }
    const index = node.children.findIndex((child) => isLeaf(child) && child.id === leafId)
    if (index >= 0 && node.direction === direction) {
      const children = [...node.children]
      const share = 1 / (children.length + 1)
      const sizes = normalizeSizes(node.sizes).map((size) => size * (1 - share))
      const at = side === 'before' ? index : index + 1
      children.splice(at, 0, incoming)
      sizes.splice(at, 0, share)
      return { ...node, children, sizes: normalizeSizes(sizes) }
    }
    return { ...node, children: node.children.map(apply) }
  }

  return apply(root)
}

export function closePane(root: LayoutNode, paneId: string): LayoutNode {
  if (isPane(root) && root.id === paneId) return createDefaultLayout()
  const next = replaceNode(root, paneId, null)
  return next ?? createDefaultLayout()
}

export function createTabGroup(
  tabs: readonly PaneNode[],
  activeId: string = tabs.at(-1)?.id ?? '',
  id: string = newPaneId('tabs'),
): TabsNode {
  return { type: 'tabs', id, tabs: [...tabs], activeId }
}

export function addTab(
  root: LayoutNode,
  groupId: string,
  pane: PaneNode,
  index?: number,
): LayoutNode {
  if (findPane(root, pane.id)) throw new Error(`Pane id already in tree: ${pane.id}`)
  const apply = (node: LayoutNode): LayoutNode => {
    if (isPane(node)) return node
    if (isTabs(node)) {
      if (node.id !== groupId) return node
      const tabs = [...node.tabs]
      const at = index === undefined ? tabs.length : Math.max(0, Math.min(tabs.length, index))
      tabs.splice(at, 0, pane)
      return { ...node, tabs, activeId: pane.id }
    }
    return { ...node, children: node.children.map(apply) }
  }
  return apply(root)
}

export function activateTab(root: LayoutNode, paneId: string): LayoutNode {
  const group = findTabGroup(root, paneId)
  if (!group || group.activeId === paneId) return root
  return replaceNode(root, group.id, { ...group, activeId: paneId }) ?? root
}

export function reorderTab(root: LayoutNode, paneId: string, toIndex: number): LayoutNode {
  const group = findTabGroup(root, paneId)
  if (!group) return root
  const from = group.tabs.findIndex((tab) => tab.id === paneId)
  const tab = group.tabs[from]
  const to = Math.max(0, Math.min(group.tabs.length - 1, toIndex))
  if (!tab || from === to) return root
  const tabs = [...group.tabs]
  tabs.splice(from, 1)
  tabs.splice(to, 0, tab)
  return replaceNode(root, group.id, { ...group, tabs }) ?? root
}

export function moveIntoTabGroup(
  root: LayoutNode,
  paneId: string,
  groupId: string,
  index?: number,
): LayoutNode {
  const pane = findPane(root, paneId)
  const target = findNode(root, groupId)
  if (!pane || !target || !isTabs(target)) return root
  if (target.tabs.some((tab) => tab.id === paneId)) {
    return reorderTab(root, paneId, index ?? target.tabs.length - 1)
  }
  const without = replaceNode(root, paneId, null)
  if (!without || !findNode(without, groupId)) return root
  return addTab(without, groupId, pane, index)
}

export function detachTabToSplit(
  root: LayoutNode,
  paneId: string,
  direction: 'row' | 'column' = 'row',
  side: 'before' | 'after' = 'after',
): LayoutNode {
  const group = findTabGroup(root, paneId)
  const pane = findPane(root, paneId)
  if (!group || !pane) return root
  if (group.tabs.length === 1) return replaceNode(root, group.id, pane) ?? root
  const without = replaceNode(root, paneId, null)
  if (!without) return root
  return splitPane(without, group.id, direction, pane, side)
}

export function wrapInTabGroup(root: LayoutNode, paneId: string, groupId?: string): LayoutNode {
  const pane = findPane(root, paneId)
  if (!pane || findTabGroup(root, paneId)) return root
  return replaceNode(root, paneId, createTabGroup([pane], pane.id, groupId)) ?? root
}

function containsNode(node: LayoutNode, id: string): boolean {
  if (node.id === id) return true
  if (isPane(node)) return false
  if (isTabs(node)) return node.tabs.some((tab) => tab.id === id)
  return node.children.some((child) => containsNode(child, id))
}

export function setTabShare(root: LayoutNode, paneId: string, share: number): LayoutNode {
  if (!(share > 0 && share < 1)) return root
  const leafId = findTabGroup(root, paneId)?.id ?? paneId
  const apply = (node: LayoutNode): LayoutNode => {
    if (!isSplit(node)) return node
    const index = node.children.findIndex((child) => containsNode(child, leafId))
    if (index >= 0) {
      if (node.children.length !== 2) return node
      const sizes = index === 0 ? [share, 1 - share] : [1 - share, share]
      return { ...node, sizes }
    }
    let changed = false
    const children = node.children.map((child) => {
      const next = apply(child)
      if (next !== child) changed = true
      return next
    })
    return changed ? { ...node, children } : node
  }
  return apply(root)
}

export function tabShare(root: LayoutNode, paneId: string): number | null {
  const leafId = findTabGroup(root, paneId)?.id ?? paneId
  const find = (node: LayoutNode): number | null => {
    if (!isSplit(node)) return null
    const index = node.children.findIndex((child) => containsNode(child, leafId))
    if (index >= 0) {
      if (node.children.length !== 2) return null
      return node.sizes[index] ?? null
    }
    for (const child of node.children) {
      const share = find(child)
      if (share !== null) return share
    }
    return null
  }
  return find(root)
}

export function updatePane(
  root: LayoutNode,
  paneId: string,
  patch: Partial<Pick<PaneNode, 'kind' | 'ref'>>,
): LayoutNode {
  const apply = (node: LayoutNode): LayoutNode => {
    if (isPane(node)) {
      return node.id === paneId ? { ...node, ...patch } : node
    }
    if (isTabs(node)) {
      if (!node.tabs.some((tab) => tab.id === paneId)) return node
      return {
        ...node,
        tabs: node.tabs.map((tab) => (tab.id === paneId ? { ...tab, ...patch } : tab)),
      }
    }
    return { ...node, children: node.children.map(apply) }
  }
  return apply(root)
}

export function resizeSplit(
  root: LayoutNode,
  splitId: string,
  sizes: readonly number[],
): LayoutNode {
  const apply = (node: LayoutNode): LayoutNode => {
    if (!isSplit(node)) return node
    if (node.id !== splitId) return { ...node, children: node.children.map(apply) }
    if (sizes.length !== node.children.length) return node
    const positive = sizes.map((size) => Math.max(SIZE_EPSILON, size))
    return { ...node, sizes: normalizeSizes(positive) }
  }
  return apply(root)
}

export function evenSplit(root: LayoutNode, splitId: string): LayoutNode {
  const node = findNode(root, splitId)
  if (!node || !isSplit(node)) return root
  const even = 1 / node.children.length
  return resizeSplit(
    root,
    splitId,
    node.children.map(() => even),
  )
}

export function nudgeSplit(
  root: LayoutNode,
  splitId: string,
  index: number,
  delta: number,
): LayoutNode {
  const node = findNode(root, splitId)
  if (!node || !isSplit(node)) return root
  if (index < 0 || index >= node.children.length - 1) return root
  const sizes = [...node.sizes]
  const left = sizes[index] ?? 0
  const right = sizes[index + 1] ?? 0
  const pair = left + right
  const min = Math.min(0.05, pair / 2)
  const nextLeft = Math.min(pair - min, Math.max(min, left + delta * pair))
  sizes[index] = nextLeft
  sizes[index + 1] = pair - nextLeft
  return resizeSplit(root, splitId, sizes)
}

export function swapPanes(root: LayoutNode, aId: string, bId: string): LayoutNode {
  const a = findPane(root, aId)
  const b = findPane(root, bId)
  if (!a || !b || aId === bId) return root
  const swap = (node: PaneNode): PaneNode => {
    if (node.id === aId) return { ...b, id: aId }
    if (node.id === bId) return { ...a, id: bId }
    return node
  }
  const apply = (node: LayoutNode): LayoutNode => {
    if (isPane(node)) return swap(node)
    if (isTabs(node)) return { ...node, tabs: node.tabs.map(swap) }
    return { ...node, children: node.children.map(apply) }
  }
  return apply(root)
}

export type PaneDirection = 'left' | 'right' | 'up' | 'down'

type PaneBox = {
  readonly pane: PaneNode
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export function listPaneBoxes(
  node: LayoutNode,
  box: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: 1, h: 1 },
): PaneBox[] {
  if (isPane(node)) return [{ pane: node, ...box }]
  if (isTabs(node)) {
    const active = node.tabs.find((tab) => tab.id === node.activeId) ?? node.tabs[0]
    return active ? [{ pane: active, ...box }] : []
  }
  const out: PaneBox[] = []
  let offset = 0
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]
    const size = node.sizes[index] ?? 0
    if (!child) continue
    if (node.direction === 'row') {
      out.push(
        ...listPaneBoxes(child, { x: box.x + offset * box.w, y: box.y, w: size * box.w, h: box.h }),
      )
    } else {
      out.push(
        ...listPaneBoxes(child, { x: box.x, y: box.y + offset * box.h, w: box.w, h: size * box.h }),
      )
    }
    offset += size
  }
  return out
}

const EDGE = 1e-6

export function findNeighborPane(
  root: LayoutNode,
  paneId: string,
  direction: PaneDirection,
): PaneNode | null {
  const boxes = listPaneBoxes(root)
  const origin = boxes.find((entry) => entry.pane.id === paneId)
  if (!origin) return null

  const candidates: { pane: PaneNode; dist: number; cross: number }[] = []
  for (const other of boxes) {
    if (other.pane.id === paneId) continue
    if (direction === 'left' || direction === 'right') {
      const overlapY =
        Math.min(origin.y + origin.h, other.y + other.h) - Math.max(origin.y, other.y)
      if (overlapY <= EDGE) continue
      const dist =
        direction === 'left' ? origin.x - (other.x + other.w) : other.x - (origin.x + origin.w)
      if (dist < -EDGE) continue
      const cross = Math.abs(origin.y + origin.h / 2 - (other.y + other.h / 2))
      candidates.push({ pane: other.pane, dist: Math.max(0, dist), cross })
    } else {
      const overlapX =
        Math.min(origin.x + origin.w, other.x + other.w) - Math.max(origin.x, other.x)
      if (overlapX <= EDGE) continue
      const dist =
        direction === 'up' ? origin.y - (other.y + other.h) : other.y - (origin.y + origin.h)
      if (dist < -EDGE) continue
      const cross = Math.abs(origin.x + origin.w / 2 - (other.x + other.w / 2))
      candidates.push({ pane: other.pane, dist: Math.max(0, dist), cross })
    }
  }

  candidates.sort((a, b) => a.dist - b.dist || a.cross - b.cross)
  return candidates[0]?.pane ?? null
}

export function serializeLayout(
  tree: LayoutNode,
  focusedPaneId: string | null,
  maximizedPaneId: string | null,
): WorkspaceLayoutDocument {
  return {
    ...createDefaultWorkspaceLayout(tree),
    focusedPaneId,
    maximizedPaneId,
  }
}

export function parseLayoutDocument(raw: unknown): WorkspaceLayoutDocument | null {
  const parsed = parseWorkspaceLayoutDocument(raw)
  if ('error' in parsed) return null
  return parsed
}
