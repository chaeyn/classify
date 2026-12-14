import type { PaneKind } from './splitTree'

export function focusPaneContent(paneId: string, kind: PaneKind): void {
  const slot = document.querySelector<HTMLElement>(`[data-pane-id="${CSS.escape(paneId)}"]`)
  if (!slot) return

  if (kind === 'chat') {
    const composer = slot.querySelector<HTMLElement>('.composer-input')
    if (composer) {
      composer.focus()
      return
    }
  }

  if (kind === 'terminal' || kind === 'run') {
    const textarea = slot.querySelector<HTMLElement>('.runs-terminal-screen textarea')
    if (textarea) {
      textarea.focus()
      return
    }
    const screen = slot.querySelector<HTMLElement>('.runs-terminal-screen')
    if (screen) {
      screen.focus()
      return
    }
  }

  if (kind === 'browser') {
    const frame = slot.querySelector<HTMLElement>('.desktop-live-frame')
    if (frame) {
      frame.focus()
      return
    }
    const address = slot.querySelector<HTMLInputElement>('.browser-view-address')
    const view = slot.querySelector<HTMLElement>('.browser-view')
    const webview = slot.querySelector<HTMLElement>('webview')
    const url = address?.value?.trim() ?? ''
    if (address && (!url || address.dataset.editing === 'true' || !webview)) {
      address.focus()
      return
    }
    if (webview) {
      webview.focus()
      return
    }
    view?.focus()
    return
  }

  if (kind === 'new') {
    const first = slot.querySelector<HTMLElement>('.pane-new-option')
    if (first) {
      first.focus()
      return
    }
  }

  if (kind === 'artifact') {
    const webview = slot.querySelector<HTMLElement>('webview')
    if (webview) {
      webview.focus()
      return
    }
    const view = slot.querySelector<HTMLElement>('.browser-view')
    if (view) {
      view.focus()
      return
    }
    const search = slot.querySelector<HTMLElement>('.documents-search')
    if (search) {
      search.focus()
      return
    }
    slot.querySelector<HTMLElement>('.documents-title')?.focus()
    return
  }

  if (kind === 'worker' || kind === 'subagent') {
    const composer = slot.querySelector<HTMLElement>('.composer-input')
    if (composer) {
      composer.focus()
      return
    }
    const back = slot.querySelector<HTMLElement>('.child-header button, .worker-pane-bar button')
    if (back) {
      back.focus()
      return
    }
  }

  const region = slot.querySelector<HTMLElement>('.workspace-pane')
  region?.focus()
}

type WorkspaceRegion = 'sidebar' | 'workspace'

const REGION_SELECTOR: Record<WorkspaceRegion, string> = {
  sidebar: '.sidebar',
  workspace: '.workspace',
}

function firstFocusable(root: HTMLElement): HTMLElement | null {
  const candidates = root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )
  for (const node of candidates) {
    if (node.closest('[aria-hidden="true"]')) continue
    if (node.getAttribute('inert') !== null) continue
    return node
  }
  return null
}

export function listWorkspaceRegions(): WorkspaceRegion[] {
  return ['sidebar', 'workspace']
}

export function focusWorkspaceRegion(region: WorkspaceRegion, root: ParentNode = document): void {
  const el = root.querySelector<HTMLElement>(REGION_SELECTOR[region])
  if (!el) return
  const focusable = firstFocusable(el)
  if (focusable) {
    focusable.focus()
    return
  }
  if (!el.hasAttribute('tabindex')) el.tabIndex = -1
  el.focus()
}

export function cycleWorkspaceRegion(): WorkspaceRegion | null {
  const regions = listWorkspaceRegions()
  if (regions.length === 0) return null
  const active = document.activeElement
  let index = -1
  if (active instanceof Element) {
    index = regions.findIndex((region) => active.closest(REGION_SELECTOR[region]))
  }
  const next = regions[(index + 1) % regions.length]
  if (!next) return null
  focusWorkspaceRegion(next)
  return next
}
