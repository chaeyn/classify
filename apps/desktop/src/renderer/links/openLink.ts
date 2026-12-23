import { isExternalUrl } from '../../shared/browser'
import { writeClipboardText } from '../clipboard'
import { focusPaneContent } from '../workspace/focusPaneContent'
import { findPane } from '../workspace/splitTree'
import { getWorkspaceState, openUrlInPane } from '../workspace/workspaceStore'
import { httpLinkFromHref, isOpenableHttpUrl } from './httpLink'

function focusOpenedPane(): void {
  const paneId = getWorkspaceState().focusedPaneId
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

export function openLinkInBrowserPane(raw: string): void {
  const url = httpLinkFromHref(raw) ?? (isOpenableHttpUrl(raw) ? raw.trim() : null)
  if (!url) return
  openUrlInPane(url)
  focusOpenedPane()
}

export function openLinkInAside(raw: string): void {
  const url = raw.trim()
  if (!isExternalUrl(url)) return
  void window.classify?.browser?.openExternal(url)
}

export async function copyLink(raw: string): Promise<boolean> {
  const url = httpLinkFromHref(raw) ?? (isOpenableHttpUrl(raw) ? raw.trim() : null)
  if (!url) return false
  await writeClipboardText(url)
  return true
}

type LinkGesture = Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>

export function linkOpenTarget(event: LinkGesture): 'pane' | 'aside' {
  return event.shiftKey || event.metaKey || event.ctrlKey ? 'aside' : 'pane'
}

function isGoogleSignInUrl(raw: string): boolean {
  try {
    return new URL(raw.trim()).hostname === 'accounts.google.com'
  } catch {
    return false
  }
}

export function openLinkFromGesture(raw: string, event: LinkGesture): void {
  if (linkOpenTarget(event) === 'pane' && !isGoogleSignInUrl(raw)) openLinkInBrowserPane(raw)
  else openLinkInAside(raw)
}
