import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { type BrowserDownloadEvent } from '../../shared/browser'
import { isArtifactUrl } from '../../shared/artifacts'
import { fileUrlFromRef } from '../../shared/artifact-ref'
import { normalizeAddress } from '../../shared/browser-address'
import { useBrowserChrome } from '../browser/browserChromeStore'
import { BrowserView, type BrowserDownloadRow } from '../browser/BrowserView'
import { destroyGuest, guestWebContentsId } from '../browser/guestRegistry'
import { useAssistant } from '../assistant/context'
import { askFixKey, subscribeAskFix } from '../assistant/artifactOrigins'
import { composerFill } from '../assistant/composerFill'
import { usePaneChrome } from './paneChrome'
import { PaneHeader } from './PaneHeader'
import { useClosePane, useDockBack, usePaneWindowMode } from './paneWindowContext'
import type { PaneNode } from './splitTree'
import { usePaneActivity } from './usePaneActivity'
import { paneShortcutLabels } from './workspaceKeys'
import { useT } from '../i18n'
import {
  openUrlInPane,
  requestPopOut,
  setPaneZoom,
  toggleMaximize,
  updateBrowserPaneUrl,
  usePaneZoom,
} from './workspaceStore'

function resolvePaneUrl(ref: string | null): string {
  const shown = fileUrlFromRef(ref) ?? ref
  if (!shown) return ''
  if (isArtifactUrl(shown)) return shown
  const result = normalizeAddress(shown)
  if (result.kind !== 'refuse') return result.url
  try {
    const url = new URL(shown)
    if (url.protocol === 'http:' || url.protocol === 'https:') return shown
  } catch {} // oxlint-disable-line no-empty
  return ''
}

export function BrowserPaneBody({
  pane,
  focused,
  maximized,
  concealed = false,
  pointerPassthrough,
}: {
  pane: PaneNode
  focused: boolean
  maximized: boolean
  concealed?: boolean
  pointerPassthrough: boolean
}) {
  const t = useT()
  const { poppedOut } = usePaneWindowMode()
  const closePane = useClosePane(pane.id)
  const dockBack = useDockBack()
  const { history, asideLabel } = useBrowserChrome()
  const [hostEl, setHostEl] = useState<HTMLElement | null>(null)
  const activity = usePaneActivity({ focused, concealed, element: hostEl })
  const [downloads, setDownloads] = useState<readonly BrowserDownloadRow[]>([])
  const [guestId, setGuestId] = useState<number | null>(null)
  const zoom = usePaneZoom(pane.id)

  useEffect(() => {
    const api = window.classify?.browser
    if (!api) return
    return api.onDownload((event: BrowserDownloadEvent) => {
      const id = guestId ?? guestWebContentsId(pane.id)
      if (id == null || event.guestWebContentsId !== id) return
      setDownloads((rows) => {
        const next: BrowserDownloadRow = {
          id: event.id,
          fileName: event.fileName,
          savePath: event.savePath,
          receivedBytes: event.receivedBytes,
          totalBytes: event.totalBytes,
          state: event.state,
        }
        const without = rows.filter((row) => row.id !== event.id)
        return [next, ...without]
      })
    })
  }, [guestId, pane.id])

  useEffect(() => {
    const api = window.classify?.browser
    if (!api) return
    return api.onGuestCrashed((event) => {
      const id = guestId ?? guestWebContentsId(pane.id)
      if (id == null || event.guestWebContentsId !== id) return
      const guest = document.querySelector(`[data-pane-id="${CSS.escape(pane.id)}"] webview`)
      guest?.dispatchEvent(new Event('crashed'))
    })
  }, [guestId, pane.id])

  const onClose = useCallback(() => {
    destroyGuest(pane.id)
    closePane()
  }, [closePane, pane.id])

  const onUrlChange = useCallback(
    (url: string) => {
      updateBrowserPaneUrl(pane.id, url)
    },
    [pane.id],
  )

  const onZoomChange = useCallback(
    (next: number) => {
      setPaneZoom(pane.id, next)
    },
    [pane.id],
  )

  const onNewWindow = useCallback(
    (url: string) => {
      openUrlInPane(url, { fromPaneId: pane.id })
    },
    [pane.id],
  )

  const onVisit = useCallback((url: string, title: string) => {
    void window.classify?.browser?.historyRecord(url, title)
  }, [])

  const onOpenInAside = useCallback((url: string) => {
    void window.classify?.browser?.openExternal(url)
  }, [])

  const onShowDownload = useCallback((path: string) => {
    void window.classify?.browser?.showInFolder(path)
  }, [])

  const onDismissDownload = useCallback((id: string) => {
    setDownloads((rows) => rows.filter((row) => row.id !== id))
  }, [])

  const pageUrl = resolvePaneUrl(pane.ref)
  const artifactFile = fileUrlFromRef(pane.ref) !== null
  const pageTitle = isArtifactUrl(pageUrl)
    ? t('workspace.page')
    : pageUrl || t('workspace.kind.browser')
  const canFillComposer = useSyncExternalStore(
    subscribeAskFix,
    () => askFixKey(pageUrl || null) !== null,
    () => false,
  )
  const onAskFix = useCallback(
    (report: string) => {
      const key = askFixKey(pageUrl || null)
      if (key) composerFill.fill(key, report)
    },
    [pageUrl],
  )
  const suspended = activity === 'suspended'
  const chrome = usePaneChrome(pane, pageTitle)
  const { platform } = useAssistant()
  const shortcuts = paneShortcutLabels(platform)

  return (
    <section
      ref={setHostEl}
      className="workspace-pane workspace-pane-browser"
      tabIndex={-1}
      data-kind={pane.kind}
      data-focused={focused || undefined}
      data-maximized={maximized || undefined}
      data-popped-out={poppedOut || undefined}
      data-in-tabs={chrome.inTabs || undefined}
      data-activity={activity}
      data-concealed={concealed || undefined}
      aria-label={artifactFile ? t('workspace.kind.artifact') : t('workspace.kind.browser')}
      aria-hidden={concealed || undefined}
    >
      {chrome.inTabs ? (
        <PaneHeader
          kind={pane.kind}
          title={pageTitle}
          focused={focused}
          maximized={maximized}
          maximizeShortcut={shortcuts.maximize}
          popOutShortcut={shortcuts.popOut}
          moveActions={chrome.moveActions}
          inTabs
          tabSlot={chrome.slot}
          onPopOut={() => requestPopOut(pane.id, pageTitle)}
          onMaximize={() => toggleMaximize(pane.id)}
          onClose={onClose}
        />
      ) : null}
      <BrowserView
        paneId={pane.id}
        src={pageUrl}
        zoom={zoom}
        history={history}
        asideLabel={asideLabel}
        pointerPassthrough={pointerPassthrough || suspended}
        active={focused && !suspended}
        downloads={downloads}
        poppedOut={poppedOut}
        onPopOut={poppedOut || chrome.inTabs ? undefined : () => requestPopOut(pane.id, pageTitle)}
        onDockBack={dockBack}
        onMaximize={poppedOut || chrome.inTabs ? undefined : () => toggleMaximize(pane.id)}
        onClose={chrome.inTabs ? undefined : onClose}
        onOpenInAside={onOpenInAside}
        onNewWindow={onNewWindow}
        onVisit={onVisit}
        onZoomChange={onZoomChange}
        onDismissDownload={onDismissDownload}
        onShowDownload={onShowDownload}
        onUrlChange={onUrlChange}
        onGuestReady={setGuestId}
        onAskFix={onAskFix}
        askFixUnavailableReason={canFillComposer ? null : t('workspace.browser.askUnavailable')}
        onPagePrompt={(text) => {
          const key = askFixKey(pageUrl || null)
          return key !== null && composerFill.fill(key, text)
        }}
      />
    </section>
  )
}
