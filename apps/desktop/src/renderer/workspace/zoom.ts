import { fileUrlFromRef } from '../../shared/artifact-ref'
import { BROWSER_ZOOM_STEP, clampBrowserZoom } from '../../shared/browser'
import { findPane, listTabGroups } from './splitTree'
import type { ZoomStep } from './workspaceKeys'
import { getPaneZoom, getWorkspaceState, setPaneZoom } from './workspaceStore'

export { matchZoomKey } from './workspaceKeys'

type ZoomTarget =
  | { readonly kind: 'pane'; readonly paneId: string }
  | { readonly kind: 'window' }
  | { readonly kind: 'browser' }

const WINDOW_ZOOM_KEY = 'maru.window-zoom'

export function pointerPaneId(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  if (target.closest('[role="dialog"], [role="alertdialog"]')) return null
  const slotPaneId = target.closest<HTMLElement>('.workspace-slot[data-pane-id]')?.dataset['paneId']
  if (slotPaneId) return slotPaneId
  const tabId = target.closest<HTMLElement>('.workspace-tab[data-tab-id]')?.dataset['tabId']
  if (tabId) return tabId
  const tabsId = target.closest<HTMLElement>('.workspace-tabs[data-tabs-id]')?.dataset['tabsId']
  if (!tabsId) return null
  return (
    listTabGroups(getWorkspaceState().tree).find((group) => group.id === tabsId)?.activeId ?? null
  )
}

function paneIdForFocus(focus: Element | null, fallbackPaneId: string | null): string | null {
  if (!focus || focus === document.body || focus === document.documentElement) return fallbackPaneId
  return pointerPaneId(focus)
}

function targetForPane(paneId: string | null): ZoomTarget {
  if (!paneId) return { kind: 'window' }
  const pane = findPane(getWorkspaceState().tree, paneId)
  if (!pane) return { kind: 'window' }
  if (pane.kind === 'browser' || fileUrlFromRef(pane.ref)) return { kind: 'browser' }
  return { kind: 'pane', paneId }
}

export function zoomTarget(
  focus: Element | null,
  fallbackPaneId: string | null = null,
): ZoomTarget {
  return targetForPane(paneIdForFocus(focus, fallbackPaneId))
}

export function steppedZoom(current: number, step: ZoomStep): number {
  if (step === 'reset') return 1
  return clampBrowserZoom(current + (step === 'in' ? BROWSER_ZOOM_STEP : -BROWSER_ZOOM_STEP))
}

export function applyZoom(
  step: ZoomStep,
  focus: Element | null,
  fallbackPaneId: string | null = null,
): boolean {
  const target = zoomTarget(focus, fallbackPaneId)
  if (target.kind === 'browser') {
    if (focus?.closest('.workspace-slot[data-pane-id]')) return false
    const paneId = paneIdForFocus(focus, fallbackPaneId)
    if (!paneId) return false
    setPaneZoom(paneId, steppedZoom(getPaneZoom(paneId), step))
    return true
  }
  if (target.kind === 'pane') {
    setPaneZoom(target.paneId, steppedZoom(getPaneZoom(target.paneId), step))
    return true
  }
  const api = window.classify?.zoom
  if (!api) return false
  const next = steppedZoom(api.get(), step)
  api.set(next)
  try {
    localStorage.setItem(WINDOW_ZOOM_KEY, String(Math.round(next * 100)))
  } catch {
    return true
  }
  return true
}

export function restoreWindowZoom(): void {
  const api = window.classify?.zoom
  if (!api) return
  let stored: string | null = null
  try {
    stored = localStorage.getItem(WINDOW_ZOOM_KEY)
  } catch {
    return
  }
  const percent = stored === null ? Number.NaN : Number(stored)
  if (!Number.isFinite(percent)) return
  const factor = clampBrowserZoom(percent / 100)
  if (api.get() !== factor) api.set(factor)
}
