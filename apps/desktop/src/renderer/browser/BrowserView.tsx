import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  clampBrowserZoom,
  type BrowserDownloadEvent,
  type BrowserHistoryEntry,
} from '../../shared/browser'
import { ARTIFACT_PARTITION, artifactPageName, isArtifactUrl } from '../../shared/artifacts'
import { ARTIFACT_PROMPT_CHANNEL, answerArtifactPrompt } from '../../shared/artifactPrompt'
import { useArtifactPageTitle } from '../workspace/useArtifactTabNames'
import { displayHost, normalizeAddress } from '../../shared/browser-address'
import { rankSuggestions, type BrowserSuggestion } from '../../shared/browser-suggestions'
import { Icon } from '../assistant/icons'
import { Hint } from '../assistant/ui'
import { t as translate, useT, type T } from '../i18n'
import { ArtifactControls } from './ArtifactControls'
import { ArtifactErrorBar } from './ArtifactErrorBar'
import { artifactErrorReport } from './artifactErrorReport'
import {
  createArtifactPageErrors,
  pageErrorKind,
  type ArtifactPageError,
  type ArtifactPageErrorKind,
} from './artifactPageErrors'
import { attachGuest, detachGuest, type BrowserGuestElement } from './guestRegistry'
import './BrowserView.css'

export type BrowserDownloadRow = Pick<
  BrowserDownloadEvent,
  'id' | 'fileName' | 'savePath' | 'receivedBytes' | 'totalBytes' | 'state'
>

type BrowserViewProps = {
  paneId: string
  src?: string
  zoom?: number
  history?: readonly BrowserHistoryEntry[]
  asideLabel?: string
  pointerPassthrough?: boolean
  active?: boolean
  downloads?: readonly BrowserDownloadRow[]
  className?: string
  poppedOut?: boolean
  onPopOut?: () => void
  onDockBack?: () => void
  onMaximize?: () => void
  onClose?: () => void
  onOpenInAside?: (url: string) => void
  onNewWindow?: (url: string) => void
  onVisit?: (url: string, title: string) => void
  onZoomChange?: (zoom: number) => void
  onDismissDownload?: (id: string) => void
  onShowDownload?: (path: string) => void
  onUrlChange?: (url: string) => void
  onGuestReady?: (webContentsId: number | null) => void
  onAskFix?: (report: string) => void
  askFixUnavailableReason?: string | null
  onPagePrompt?: (text: string) => boolean
}

type LoadState = 'idle' | 'loading' | 'failed' | 'crashed'

type NavEntry = { url: string; title: string }

type ElectronWebview = BrowserGuestElement

type ConsoleMessageDetail = Event & { level: number; message: string }

type LoadFailureDetail = Event & {
  isMainFrame: boolean
  errorCode: number
  errorDescription: string
}

const CONSOLE_ERROR_LEVEL = 3

function suggestionLabel(t: T, row: BrowserSuggestion): { title: string; detail: string } {
  if (row.kind === 'history') {
    return { title: row.title || displayHost(row.url), detail: row.url }
  }
  if (row.kind === 'navigate') {
    return { title: t('browser.goTo', { label: row.label }), detail: row.url }
  }
  return { title: t('browser.searchFor', { query: row.query }), detail: row.url }
}

function downloadProgress(t: T, row: BrowserDownloadRow): string {
  if (row.state === 'completed') return t('browser.download.done')
  if (row.state === 'cancelled') return t('browser.download.cancelled')
  if (row.state === 'interrupted') return t('browser.download.interrupted')
  if (row.totalBytes <= 0) return t('browser.download.downloading')
  const pct = Math.min(100, Math.round((row.receivedBytes / row.totalBytes) * 100))
  return t('browser.download.percent', { percent: pct })
}

export function BrowserView({
  paneId,
  src = '',
  zoom = 1,
  history = [],
  asideLabel,
  pointerPassthrough = false,
  active = false,
  downloads = [],
  className = '',
  poppedOut = false,
  onPopOut,
  onDockBack,
  onMaximize,
  onClose,
  onOpenInAside,
  onNewWindow,
  onVisit,
  onZoomChange,
  onDismissDownload,
  onShowDownload,
  onUrlChange,
  onGuestReady,
  onAskFix,
  askFixUnavailableReason = null,
  onPagePrompt,
}: BrowserViewProps) {
  const t = useT()
  const asideText = asideLabel ?? t('browser.openInBrowser')
  const webviewRef = useRef<ElectronWebview | null>(null)
  const mountRef = useRef<HTMLDivElement | null>(null)
  const addressRef = useRef<HTMLInputElement | null>(null)
  const loadStateRef = useRef<LoadState>('idle')
  const artifactGuestRef = useRef(false)
  const editingRef = useRef(false)
  const listId = useId()

  const [url, setUrl] = useState(src)
  const [title, setTitle] = useState('')
  const [editing, setEditing] = useState(false)
  const [addressFocused, setAddressFocused] = useState(false)
  const [draft, setDraft] = useState(src)
  const [loadState, setLoadState] = useState<LoadState>(src ? 'loading' : 'idle')
  const [loadError, setLoadError] = useState('')
  const [progress, setProgress] = useState(0)
  const [canBack, setCanBack] = useState(false)
  const [canForward, setCanForward] = useState(false)
  const [zoomFactor, setZoomFactor] = useState(() => clampBrowserZoom(zoom))
  const [zoomProp, setZoomProp] = useState(zoom)
  if (zoom !== zoomProp) {
    setZoomProp(zoom)
    setZoomFactor(clampBrowserZoom(zoom))
  }
  const [activeSuggestion, setActiveSuggestion] = useState(0)
  const [historyMenu, setHistoryMenu] = useState<{
    side: 'back' | 'forward'
    x: number
    y: number
    entries: NavEntry[]
  } | null>(null)
  const [localTrail, setLocalTrail] = useState<NavEntry[]>([])
  const [focused, setFocused] = useState(false)
  const [pageErrors, setPageErrors] = useState<readonly ArtifactPageError[]>([])
  const [pageErrorLog] = useState(createArtifactPageErrors)

  useLayoutEffect(() => {
    editingRef.current = editing
    loadStateRef.current = loadState
  })

  const artifact = isArtifactUrl(url || src)
  const pageName = artifact ? artifactPageName(title, url || src) : ''
  useArtifactPageTitle(paneId, artifact ? title : '')
  const addressEditing = editing && addressFocused && !artifact
  const suggestions = addressEditing ? rankSuggestions(draft, history) : []
  const artifactRef = useRef(artifact)
  const onPagePromptRef = useRef(onPagePrompt)
  const focusAddressRef = useRef(focusAddress)
  useLayoutEffect(() => {
    artifactRef.current = artifact
    onPagePromptRef.current = onPagePrompt
    focusAddressRef.current = focusAddress
  })

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return
    artifactGuestRef.current = isArtifactUrl(src ?? '')
    const guest = attachGuest(
      paneId,
      mount,
      artifactGuestRef.current ? ARTIFACT_PARTITION : undefined,
    )
    webviewRef.current = guest
    try {
      onGuestReady?.(guest.getWebContentsId())
    } catch {
      onGuestReady?.(null)
    }
    if (src) {
      try {
        const current = guest.getURL()
        if (!current || current === 'about:blank') guest.loadURL(src)
      } catch {
        if (!guest.getAttribute('src')) guest.src = src
      }
    }
    return () => {
      detachGuest(paneId)
      if (webviewRef.current === guest) webviewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId])

  useEffect(() => {
    const guest = webviewRef.current
    if (!guest) return
    try {
      guest.setZoomFactor(zoomFactor)
    } catch {} // oxlint-disable-line no-empty
  }, [zoomFactor])

  const srcRef = useRef(src)
  useEffect(() => {
    if (src === srcRef.current) return
    srcRef.current = src
    if (!src) return
    const artifactSrc = isArtifactUrl(src)
    if (artifactSrc !== artifactGuestRef.current) return
    if (artifactSrc) loadArtifact(src)
    else navigateTo(src)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src])

  useEffect(() => {
    const guest = webviewRef.current
    if (!guest) return

    const syncNav = () => {
      try {
        setCanBack(guest.canGoBack())
        setCanForward(guest.canGoForward())
      } catch {
        setCanBack(false)
        setCanForward(false)
      }
    }

    const syncErrors = () => setPageErrors(pageErrorLog.list())
    const record = (kind: ArtifactPageErrorKind, text: string) => {
      if (!artifactRef.current) return
      pageErrorLog.add(kind, text)
      syncErrors()
    }

    let stopped = false
    let progressTimer: number | undefined
    const onStart = () => {
      pageErrorLog.clear()
      syncErrors()
      setLoadError('')
      setLoadState('loading')
      setProgress(12)
    }
    const onStop = () => {
      setProgress(100)
      window.clearTimeout(progressTimer)
      progressTimer = window.setTimeout(() => setProgress(0), 160)
      if (loadStateRef.current !== 'crashed') setLoadState('idle')
      syncNav()
      if (!artifactRef.current || typeof guest.executeJavaScript !== 'function') return
      void guest
        .executeJavaScript('document.querySelector(".load-error p")?.textContent ?? ""')
        .then((read) => {
          if (stopped) return
          const text = typeof read === 'string' ? read.trim() : ''
          if (!text) return
          setLoadError(text)
          setLoadState('failed')
        })
        .catch(() => undefined)
    }
    const onFail = (event: Event) => {
      const detail = event as LoadFailureDetail
      if (detail.isMainFrame !== false && detail.errorCode !== -3) {
        const reason = detail.errorDescription || translate('browser.loadFailed')
        record('load', reason)
        setLoadError(reason)
      }
      setLoadState('failed')
      setProgress(0)
      syncNav()
    }
    const onConsoleMessage = (event: Event) => {
      const detail = event as ConsoleMessageDetail
      if (detail.level < CONSOLE_ERROR_LEVEL) return
      record(pageErrorKind(detail.message), detail.message)
    }
    const onCrash = () => {
      setLoadState('crashed')
      setProgress(0)
    }
    const onNavigate = () => {
      let next = ''
      let nextTitle = ''
      try {
        next = guest.getURL()
        nextTitle = guest.getTitle()
      } catch {
        return
      }
      if (!next || next === 'about:blank') return
      setUrl(next)
      setTitle(nextTitle)
      if (!editingRef.current) setDraft(displayHost(next))
      onUrlChange?.(next)
      onVisit?.(next, nextTitle)
      setLocalTrail((trail) => {
        if (trail.at(-1)?.url === next) {
          return trail.map((entry, i) =>
            i === trail.length - 1 ? { url: next, title: nextTitle || entry.title } : entry,
          )
        }
        return [...trail, { url: next, title: nextTitle }].slice(-40)
      })
      syncNav()
    }
    const onGuestNewWindow = (event: Event) => {
      const detail = event as Event & { url?: string }
      if (detail.url) onNewWindow?.(detail.url)
    }

    guest.addEventListener('did-start-loading', onStart)
    guest.addEventListener('did-stop-loading', onStop)
    guest.addEventListener('did-fail-load', onFail)
    guest.addEventListener('console-message', onConsoleMessage)
    guest.addEventListener('crashed', onCrash)
    guest.addEventListener('render-process-gone', onCrash)
    guest.addEventListener('did-navigate', onNavigate)
    guest.addEventListener('did-navigate-in-page', onNavigate)
    guest.addEventListener('page-title-updated', onNavigate)
    const onPagePromptMessage = (event: Event) => {
      if (!artifactGuestRef.current) return
      const message = event as Event & { channel?: string; args?: unknown[] }
      if (message.channel !== ARTIFACT_PROMPT_CHANNEL) return
      const reply = answerArtifactPrompt(
        message.args?.[0],
        (text) => onPagePromptRef.current?.(text) ?? false,
      )
      if (!reply || typeof guest.send !== 'function') return
      try {
        guest.send(ARTIFACT_PROMPT_CHANNEL, reply)
      } catch {} // oxlint-disable-line no-empty
    }

    guest.addEventListener('new-window', onGuestNewWindow)
    guest.addEventListener('ipc-message', onPagePromptMessage)
    syncNav()

    return () => {
      stopped = true
      window.clearTimeout(progressTimer)
      guest.removeEventListener('did-start-loading', onStart)
      guest.removeEventListener('did-stop-loading', onStop)
      guest.removeEventListener('did-fail-load', onFail)
      guest.removeEventListener('console-message', onConsoleMessage)
      guest.removeEventListener('crashed', onCrash)
      guest.removeEventListener('render-process-gone', onCrash)
      guest.removeEventListener('did-navigate', onNavigate)
      guest.removeEventListener('did-navigate-in-page', onNavigate)
      guest.removeEventListener('page-title-updated', onNavigate)
      guest.removeEventListener('new-window', onGuestNewWindow)
      guest.removeEventListener('ipc-message', onPagePromptMessage)
    }
  }, [paneId, onNewWindow, onUrlChange, onVisit, pageErrorLog])

  useEffect(() => {
    if (!active) return
    const api = window.classify?.browser
    if (!api?.onAppShortcut) return
    return api.onAppShortcut((shortcut) => {
      if (shortcut === 'address') {
        focusAddressRef.current()
        return
      }
      if (shortcut === 'reload') {
        webviewRef.current?.reload()
        return
      }
      if (shortcut === 'back') {
        webviewRef.current?.goBack()
        return
      }
      if (shortcut === 'forward') {
        webviewRef.current?.goForward()
        return
      }
      if (shortcut === 'zoom-in') {
        changeZoom(zoomFactor + 0.1)
        return
      }
      if (shortcut === 'zoom-out') {
        changeZoom(zoomFactor - 0.1)
        return
      }
      if (shortcut === 'zoom-reset') changeZoom(1)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, zoomFactor])

  function navigateTo(raw: string): boolean {
    const result = normalizeAddress(raw)
    if (result.kind === 'refuse') return false
    const next = result.url
    setLoadState('loading')
    setProgress(18)
    setUrl(next)
    setDraft(displayHost(next))
    setEditing(false)
    setHistoryMenu(null)
    leaveAddress(true)
    onUrlChange?.(next)
    const guest = webviewRef.current
    if (guest) {
      try {
        guest.loadURL(next)
      } catch {
        guest.src = next
      }
    }
    return true
  }

  function changeView(next: string): void {
    setUrl(next)
    setLoadState('loading')
    setProgress(18)
    try {
      webviewRef.current?.loadURL(next)
    } catch {} // oxlint-disable-line no-empty
  }

  function loadArtifact(raw: string): void {
    const guest = webviewRef.current
    if (!guest || raw === url) return
    setLoadState('loading')
    setProgress(18)
    setUrl(raw)
    setTitle('')
    setLocalTrail([])
    setEditing(false)
    setHistoryMenu(null)
    onUrlChange?.(raw)
    try {
      guest.loadURL(raw)
    } catch {
      guest.src = raw
    }
  }

  function submitAddress(event?: FormEvent): void {
    event?.preventDefault()
    const chosen = suggestions[activeSuggestion]
    if (chosen && addressEditing) {
      applySuggestion(chosen)
      return
    }
    navigateTo(draft)
  }

  function applySuggestion(row: BrowserSuggestion): void {
    if (!navigateTo(row.url)) cancelEdit()
  }

  function beginEdit(): void {
    if (artifact) return
    setAddressFocused(true)
    if (!editingRef.current) {
      setEditing(true)
      setDraft(url || draft)
      setActiveSuggestion(0)
    }
    requestAnimationFrame(() => addressRef.current?.select())
  }

  function focusAddress(): void {
    if (artifact) return
    const input = addressRef.current
    if (!input) return
    input.focus()
    if (document.activeElement === input) beginEdit()
  }

  function endEdit(): void {
    setAddressFocused(false)
    if (!document.hasFocus()) return
    setEditing(false)
    setDraft(url ? displayHost(url) : '')
  }

  function cancelEdit(): void {
    setEditing(false)
    setDraft(url ? displayHost(url) : '')
    leaveAddress(Boolean(url))
  }

  function leaveAddress(toPage: boolean): void {
    const input = addressRef.current
    if (!input || document.activeElement !== input) return
    input.blur()
    if (toPage) webviewRef.current?.focus()
  }

  function onAddressKey(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelEdit()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveSuggestion((i) => Math.min(i + 1, Math.max(suggestions.length - 1, 0)))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveSuggestion((i) => Math.max(i - 1, 0))
      return
    }
    if (event.key === 'Enter') submitAddress()
  }

  function changeZoom(next: number): void {
    const clamped = clampBrowserZoom(next)
    setZoomFactor(clamped)
    onZoomChange?.(clamped)
  }

  function onChromeKey(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const mac = navigator.platform.toLowerCase().includes('mac')
    const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (!mod || event.altKey) return
    if (!mac && !event.shiftKey) {
      if (event.key.toLowerCase() === 'l') {
        event.preventDefault()
        focusAddress()
      }
      return
    }
    if (mac && event.shiftKey) return

    const key = event.key.toLowerCase()
    if (key === 'l') {
      event.preventDefault()
      focusAddress()
      return
    }
    if (key === 'r') {
      event.preventDefault()
      webviewRef.current?.reload()
      return
    }
    if (key === '[' || event.code === 'BracketLeft') {
      event.preventDefault()
      webviewRef.current?.goBack()
      return
    }
    if (key === ']' || event.code === 'BracketRight') {
      event.preventDefault()
      webviewRef.current?.goForward()
      return
    }
    if (key === '=' || key === '+') {
      event.preventDefault()
      changeZoom(zoomFactor + 0.1)
      return
    }
    if (key === '-') {
      event.preventDefault()
      changeZoom(zoomFactor - 0.1)
      return
    }
    if (key === '0') {
      event.preventDefault()
      changeZoom(1)
    }
  }

  function openHistoryMenu(
    side: 'back' | 'forward',
    event: ReactMouseEvent<HTMLButtonElement>,
  ): void {
    event.preventDefault()
    if (artifact) return
    const entries =
      side === 'back' ? [...localTrail].reverse().slice(1, 9) : [...localTrail].slice(-8)
    if (entries.length === 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    setHistoryMenu({ side, x: rect.left, y: rect.bottom + 4, entries })
  }

  const showSuggestions = addressEditing && suggestions.length > 0
  const activeDownload = downloads[0]
  const classes = ['browser-view', className].filter(Boolean).join(' ')

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- region hosts ⌘L/zoom keys
    <div
      className={classes}
      role="region"
      aria-label={artifact ? pageName : title || url || t('browser.browser')}
      data-passthrough={pointerPassthrough ? 'true' : 'false'}
      data-focused={focused ? 'true' : 'false'}
      tabIndex={-1}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
      }}
      onKeyDown={onChromeKey}
    >
      <div className="browser-view-header">
        <div className="browser-view-nav">
          <Hint label={t('browser.back')}>
            <button
              type="button"
              className="icon-button"
              data-size="sm"
              aria-label={t('browser.back')}
              disabled={!canBack}
              onClick={() => webviewRef.current?.goBack()}
              onContextMenu={(event) => openHistoryMenu('back', event)}
            >
              <Icon name="chevronLeft" size={16} />
            </button>
          </Hint>
          <Hint label={t('browser.forward')}>
            <button
              type="button"
              className="icon-button"
              data-size="sm"
              aria-label={t('browser.forward')}
              disabled={!canForward}
              onClick={() => webviewRef.current?.goForward()}
              onContextMenu={(event) => openHistoryMenu('forward', event)}
            >
              <Icon name="chevronRight" size={16} />
            </button>
          </Hint>
          <Hint label={loadState === 'loading' ? t('browser.stop') : t('browser.reload')}>
            <button
              type="button"
              className="icon-button"
              data-size="sm"
              aria-label={loadState === 'loading' ? t('browser.stop') : t('browser.reload')}
              onClick={() => {
                if (loadState === 'loading') webviewRef.current?.stop()
                else webviewRef.current?.reload()
              }}
            >
              <Icon name={loadState === 'loading' ? 'stop' : 'retry'} size={16} />
            </button>
          </Hint>
        </div>

        {artifact ? (
          <div className="browser-view-address-wrap">
            <span className="browser-view-page-name" title={pageName}>
              {pageName}
            </span>
            <ArtifactControls url={url || src} title={pageName} onNavigate={changeView} />
          </div>
        ) : (
          <form className="browser-view-address-wrap" onSubmit={submitAddress}>
            <input
              ref={addressRef}
              className="browser-view-address"
              role="combobox"
              data-editing={addressEditing ? 'true' : 'false'}
              value={addressEditing ? draft : displayHost(url) || draft}
              aria-label={t('browser.address')}
              aria-autocomplete="list"
              aria-controls={showSuggestions ? listId : undefined}
              aria-expanded={showSuggestions}
              aria-activedescendant={
                showSuggestions ? `${listId}-${suggestions[activeSuggestion]?.id ?? ''}` : undefined
              }
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              onFocus={beginEdit}
              onBlur={endEdit}
              onChange={(event) => {
                setEditing(true)
                setDraft(event.target.value)
                setActiveSuggestion(0)
              }}
              onKeyDown={onAddressKey}
            />
            {showSuggestions && (
              <ul className="browser-view-suggestions" id={listId} role="listbox">
                {suggestions.map((row, index) => {
                  const label = suggestionLabel(t, row)
                  return (
                    <li key={row.id} role="presentation">
                      <button
                        type="button"
                        id={`${listId}-${row.id}`}
                        className="browser-view-suggestion"
                        role="option"
                        aria-selected={index === activeSuggestion}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => applySuggestion(row)}
                      >
                        <span className="browser-view-suggestion-title">{label.title}</span>
                        <span className="browser-view-suggestion-detail">{label.detail}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </form>
        )}

        <div className="browser-view-actions">
          {artifact ? null : (
            <Hint label={asideText}>
              <button
                type="button"
                className="icon-button"
                data-size="sm"
                aria-label={asideText}
                disabled={!url}
                onClick={() => url && onOpenInAside?.(url)}
              >
                <Icon name="share" size={16} />
              </button>
            </Hint>
          )}
          {poppedOut ? (
            onDockBack ? (
              <Hint label={t('browser.dockBack')}>
                <button
                  type="button"
                  className="icon-button"
                  data-size="sm"
                  aria-label={t('browser.dockBack')}
                  onClick={onDockBack}
                >
                  <Icon name="panelRight" size={16} />
                </button>
              </Hint>
            ) : null
          ) : onPopOut ? (
            <Hint label={t('browser.popOut')}>
              <button
                type="button"
                className="icon-button"
                data-size="sm"
                aria-label={t('browser.popOut')}
                onClick={onPopOut}
              >
                <Icon name="panelRight" size={16} />
              </button>
            </Hint>
          ) : null}
          {!poppedOut && onMaximize ? (
            <Hint label={t('browser.maximize')}>
              <button
                type="button"
                className="icon-button"
                data-size="sm"
                aria-label={t('browser.maximize')}
                onClick={onMaximize}
              >
                <Icon name="sidebar" size={16} />
              </button>
            </Hint>
          ) : null}
          {onClose && (
            <Hint label={t('common.close')}>
              <button
                type="button"
                className="icon-button"
                data-size="sm"
                aria-label={t('common.close')}
                onClick={onClose}
              >
                <Icon name="close" size={16} />
              </button>
            </Hint>
          )}
        </div>

        {progress > 0 && loadState === 'loading' && (
          <div
            className="browser-view-progress"
            style={{ ['--browser-progress' as string]: `${progress}%` }}
          >
            <span />
          </div>
        )}
      </div>

      {activeDownload && (
        <div className="browser-view-download">
          <Icon name="download" size={14} />
          <span className="browser-view-download-name">{activeDownload.fileName}</span>
          <span className="browser-view-download-meta">{downloadProgress(t, activeDownload)}</span>
          <div className="browser-view-download-actions">
            {activeDownload.state === 'completed' && (
              <button
                type="button"
                className="icon-button"
                data-size="sm"
                aria-label={t('browser.showInFolder')}
                onClick={() => onShowDownload?.(activeDownload.savePath)}
              >
                <Icon name="file" size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              data-size="sm"
              aria-label={t('browser.dismissDownload')}
              onClick={() => onDismissDownload?.(activeDownload.id)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>
      )}

      {artifact && pageErrors.length > 0 && (
        <ArtifactErrorBar
          errors={pageErrors}
          askUnavailableReason={askFixUnavailableReason}
          onAskFix={() => onAskFix?.(artifactErrorReport(pageName, pageErrors))}
        />
      )}

      <div className="browser-view-body">
        <div ref={mountRef} className="browser-view-guest-slot" />

        {loadState === 'failed' && (
          <div className="browser-view-state">
            <p>{loadError || t('browser.couldNotLoad')}</p>
            {url && !artifact ? <p className="browser-view-state-url">{url}</p> : null}
            <button
              type="button"
              onClick={() => {
                if (artifact) webviewRef.current?.reload()
                else navigateTo(url || draft)
              }}
            >
              {t('common.retry')}
            </button>
          </div>
        )}

        {loadState === 'crashed' && (
          <div className="browser-view-state">
            <p>{t('browser.crashed')}</p>
            <button
              type="button"
              onClick={() => {
                setLoadState('loading')
                webviewRef.current?.reload()
              }}
            >
              {t('browser.reload')}
            </button>
          </div>
        )}
      </div>

      {historyMenu && (
        <ul
          className="browser-view-history-menu"
          style={{ left: historyMenu.x, top: historyMenu.y }}
          role="menu"
        >
          {historyMenu.entries.map((entry) => (
            <li key={`${historyMenu.side}:${entry.url}`} role="none">
              <button type="button" role="menuitem" onClick={() => navigateTo(entry.url)}>
                {entry.title || entry.url}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
