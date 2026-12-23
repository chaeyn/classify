import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { findNode, findTabGroup, isTabs, type PaneKind } from './splitTree'
import {
  detachTab,
  focusPane,
  getWorkspaceState,
  mergePaneIntoTabs,
  moveTab,
  requestDockBack,
} from './workspaceStore'

export const POPOUT_DRAG_TYPE = 'application/x-classify-pane-window'

const DRAG_THRESHOLD = 4
const EDGE_FRACTION = 0.25

type TabDragSource =
  | {
      readonly kind: 'tab' | 'pane'
      readonly paneId: string
      readonly paneKind: PaneKind
      readonly title: string
    }
  | { readonly kind: 'popout' }

export type TabDropTarget =
  | { readonly kind: 'strip'; readonly groupId: string; readonly index: number }
  | {
      readonly kind: 'edge'
      readonly groupId: string
      readonly direction: 'row' | 'column'
      readonly side: 'before' | 'after'
    }
  | { readonly kind: 'window' }

type TabDragState = {
  readonly source: TabDragSource
  readonly x: number
  readonly y: number
  readonly target: TabDropTarget | null
}

let drag: TabDragState | null = null
let suppressClick = false
let cancelActive: (() => void) | null = null
const listeners = new Set<() => void>()

function setDrag(next: TabDragState | null): void {
  drag = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getTabDrag(): TabDragState | null {
  return drag
}

export function useTabDrag(): TabDragState | null {
  return useSyncExternalStore(subscribe, getTabDrag, getTabDrag)
}

export function consumeDragClick(): boolean {
  const suppressed = suppressClick
  suppressClick = false
  return suppressed
}

export function cancelTabDrag(): void {
  cancelActive?.()
}

function inside(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom
}

function stripTabs(strip: Element): HTMLElement[] {
  return [...strip.querySelectorAll<HTMLElement>('.workspace-tab[data-tab-id]')]
}

function gapAt(strip: Element, x: number): number {
  return stripTabs(strip).filter((tab) => {
    const rect = tab.getBoundingClientRect()
    return rect.left + rect.width / 2 < x
  }).length
}

export function tabStripElement(groupId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `.workspace-tab-strip[data-tabs-id="${CSS.escape(groupId)}"]`,
  )
}

export function tabGroupBodyElement(groupId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `.workspace-tabs[data-tabs-id="${CSS.escape(groupId)}"] > .workspace-tabs-body`,
  )
}

function edgeAt(rect: DOMRect, x: number, y: number) {
  const edges = [
    { direction: 'row', side: 'before', reach: (x - rect.left) / rect.width },
    { direction: 'row', side: 'after', reach: (rect.right - x) / rect.width },
    { direction: 'column', side: 'before', reach: (y - rect.top) / rect.height },
    { direction: 'column', side: 'after', reach: (rect.bottom - y) / rect.height },
  ] as const
  const nearest = edges.reduce((best, edge) => (edge.reach < best.reach ? edge : best))
  return nearest.reach <= EDGE_FRACTION ? nearest : null
}

function outsideWindow(x: number, y: number): boolean {
  return x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight
}

function dropTargetAt(source: TabDragSource, x: number, y: number): TabDropTarget | null {
  if (source.kind === 'tab' && outsideWindow(x, y)) return { kind: 'window' }
  for (const strip of document.querySelectorAll<HTMLElement>(
    '.workspace-tab-strip[data-tabs-id]',
  )) {
    const groupId = strip.dataset.tabsId
    if (!groupId || !inside(strip.getBoundingClientRect(), x, y)) continue
    const index = source.kind === 'popout' ? stripTabs(strip).length : gapAt(strip, x)
    return { kind: 'strip', groupId, index }
  }
  if (source.kind !== 'tab') return null
  const group = findTabGroup(getWorkspaceState().tree, source.paneId)
  if (!group || group.tabs.length < 2) return null
  const body = tabGroupBodyElement(group.id)
  if (!body) return null
  const rect = body.getBoundingClientRect()
  if (!inside(rect, x, y)) return null
  const edge = edgeAt(rect, x, y)
  return edge
    ? { kind: 'edge', groupId: group.id, direction: edge.direction, side: edge.side }
    : null
}

export function commitTabDrop(
  source: TabDragSource,
  target: TabDropTarget | null,
  windowId?: string,
): void {
  if (!target) return
  if (source.kind === 'popout') {
    if (target.kind !== 'strip' || !windowId) return
    const group = findNode(getWorkspaceState().tree, target.groupId)
    if (group && isTabs(group)) focusPane(group.activeId)
    requestDockBack(windowId, 'tabs')
    return
  }
  if (target.kind === 'window') {
    if (source.kind === 'tab') detachTab(source.paneId, { kind: 'window', title: source.title })
    return
  }
  if (target.kind === 'edge') {
    if (source.kind === 'tab') {
      detachTab(source.paneId, { kind: 'pane', direction: target.direction, side: target.side })
    }
    return
  }
  if (source.kind === 'pane') {
    mergePaneIntoTabs(source.paneId, target.groupId)
    moveTab(source.paneId, target.index, target.groupId)
    return
  }
  const from = findTabGroup(getWorkspaceState().tree, source.paneId)
  if (from?.id !== target.groupId) {
    moveTab(source.paneId, target.index, target.groupId)
    return
  }
  const current = from.tabs.findIndex((tab) => tab.id === source.paneId)
  const index = target.index > current ? target.index - 1 : target.index
  if (index !== current) moveTab(source.paneId, index)
}

export function startTabDrag(
  event: ReactPointerEvent<HTMLElement>,
  source: Exclude<TabDragSource, { kind: 'popout' }>,
): void {
  if (event.button !== 0 || drag || cancelActive) return
  const element = event.currentTarget
  const pointerId = event.pointerId
  const startX = event.clientX
  const startY = event.clientY
  let started = false
  suppressClick = false

  const update = (x: number, y: number) =>
    setDrag({ source, x, y, target: dropTargetAt(source, x, y) })

  const stop = () => {
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', onCancel)
    if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId)
    cancelActive = null
    if (drag) setDrag(null)
  }

  function onMove(next: PointerEvent): void {
    if (next.pointerId !== pointerId) return
    if (!started) {
      if (Math.hypot(next.clientX - startX, next.clientY - startY) < DRAG_THRESHOLD) return
      started = true
      suppressClick = true
      element.setPointerCapture?.(pointerId)
    }
    next.preventDefault()
    update(next.clientX, next.clientY)
  }

  function onUp(next: PointerEvent): void {
    if (next.pointerId !== pointerId) return
    const target = started ? dropTargetAt(source, next.clientX, next.clientY) : null
    stop()
    if (started) commitTabDrop(source, target)
  }

  function onCancel(): void {
    stop()
  }

  function onKey(next: KeyboardEvent): void {
    if (next.key !== 'Escape' || !started) return
    next.preventDefault()
    next.stopPropagation()
    stop()
  }

  cancelActive = stop
  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onCancel, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', onCancel)
}

export function trackPopoutDragOver(x: number, y: number): TabDropTarget | null {
  const source: TabDragSource = { kind: 'popout' }
  const target = dropTargetAt(source, x, y)
  setDrag(target ? { source, x, y, target } : null)
  return target
}

export function endPopoutDrag(): void {
  if (drag?.source.kind === 'popout') setDrag(null)
}
