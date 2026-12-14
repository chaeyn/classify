import { isPane, listPanes, type LayoutNode, type PaneNode } from './splitTree'

export const PANE_MIN_WIDTH = 240
export const PANE_MIN_HEIGHT = 120
export const CHAT_MIN_WIDTH = 480
export const SECONDARY_MIN_WIDTH = 360
export const SIDEBAR_RAIL_WIDTH = 56

export type WorkspaceSize = {
  readonly width: number
  readonly height: number
}

type PaneMinimums = {
  readonly width: number
  readonly height: number
}

export function workspaceMinSize(
  tree: LayoutNode,
  minimums: PaneMinimums = { width: PANE_MIN_WIDTH, height: PANE_MIN_HEIGHT },
): WorkspaceSize {
  if (!isSplit(tree)) return { width: minimums.width, height: minimums.height }
  if (tree.children.length === 0) return { width: 0, height: 0 }

  const children = tree.children.map((child) => workspaceMinSize(child, minimums))
  if (tree.direction === 'row') {
    return {
      width: children.reduce((total, child) => total + child.width, 0),
      height: Math.max(...children.map((child) => child.height)),
    }
  }
  return {
    width: Math.max(...children.map((child) => child.width)),
    height: children.reduce((total, child) => total + child.height, 0),
  }
}

export function workspaceFits(
  tree: LayoutNode,
  size: WorkspaceSize,
  minimums: PaneMinimums = { width: PANE_MIN_WIDTH, height: PANE_MIN_HEIGHT },
): boolean {
  if (!(size.width > 0 && size.height > 0)) return true
  const needed = workspaceMinSize(tree, minimums)
  return size.width >= needed.width && size.height >= needed.height
}

type SideArea = {
  readonly chat: PaneNode
  readonly secondary: LayoutNode
}

export function sideAreaOf(tree: LayoutNode): SideArea | null {
  if (tree.type !== 'split' || tree.direction !== 'row' || tree.children.length !== 2) return null
  const [first, second] = tree.children
  if (!first || !second) return null
  if (isPane(first) && first.kind === 'chat' && !hasChat(second)) {
    return { chat: first, secondary: second }
  }
  if (isPane(second) && second.kind === 'chat' && !hasChat(first)) {
    return { chat: second, secondary: first }
  }
  return null
}

function hasChat(node: LayoutNode): boolean {
  return listPanes(node).some((pane) => pane.kind === 'chat')
}

type SideAreaPressure = {
  readonly needsCollapse: boolean
  readonly overlay: boolean
}

export function sideAreaPressure(input: {
  readonly tree: LayoutNode
  readonly windowWidth: number
  readonly sidebarWidth: number
  readonly railWidth: number
}): SideAreaPressure | null {
  if (!sideAreaOf(input.tree)) return null
  const required = CHAT_MIN_WIDTH + SECONDARY_MIN_WIDTH
  if (input.windowWidth - input.sidebarWidth >= required) {
    return { needsCollapse: false, overlay: false }
  }
  if (input.windowWidth - input.railWidth >= required) {
    return { needsCollapse: true, overlay: false }
  }
  return { needsCollapse: true, overlay: true }
}

function isSplit(node: LayoutNode): node is Extract<LayoutNode, { type: 'split' }> {
  return node.type === 'split'
}
