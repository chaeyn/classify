import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { renderAsync } from 'docx-preview'
import { IconButton } from '../../assistant/ui'
import { useT } from '../../i18n'
import { httpLinkFromHref } from '../../links/httpLink'
import { openLinkFromGesture, openLinkInAside } from '../../links/openLink'
import { sanitizeDocxTree } from './docxSanitize'

const MIN_SCALE = 0.25
const MAX_SCALE = 5
const STEP = 1.2
const FIT_GUTTER = 24
const DOCX_SCOPE = '.file-docx-pages'

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

function declaredPageWidth(section: HTMLElement): number {
  const raw = section.style.width.trim()
  const match = /^([\d.]+)\s*(pt|px|in|cm|mm)?$/i.exec(raw)
  if (!match) return 0
  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) return 0
  switch ((match[2] ?? 'px').toLowerCase()) {
    case 'pt':
      return (value * 96) / 72
    case 'in':
      return value * 96
    case 'cm':
      return (value * 96) / 2.54
    case 'mm':
      return (value * 96) / 25.4
    default:
      return value
  }
}

function revokeBlobUrls(root: ParentNode): void {
  const seen = new Set<string>()
  const collect = (text: string) => {
    const pattern = /blob:[^\s"')]+/g
    let match = pattern.exec(text)
    while (match !== null) {
      seen.add(match[0])
      match = pattern.exec(text)
    }
  }
  const elements =
    root instanceof Element
      ? [root, ...Array.from(root.querySelectorAll('*'))]
      : Array.from(root.querySelectorAll('*'))
  for (const element of elements) {
    for (const attribute of Array.from(element.attributes)) collect(attribute.value)
    if (element.localName.toLowerCase() === 'style') collect(element.textContent ?? '')
  }
  for (const url of seen) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      void 0
    }
  }
}

function findAnchor(container: Element, id: string): Element | null {
  const find = (value: string) => {
    for (const element of Array.from(container.querySelectorAll('[id]'))) {
      if (element.id === value) return element
    }
    return null
  }
  const direct = find(id)
  if (direct) return direct
  try {
    return find(decodeURIComponent(id))
  } catch {
    return null
  }
}

export function DocxView({
  bytes,
  onError,
  onText,
}: {
  bytes: Uint8Array
  onError(message: string): void
  onText?(text: string): void
}) {
  const t = useT()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pagesRef = useRef<HTMLDivElement | null>(null)
  const styleRef = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(1)
  const scaleRef = useRef(1)
  const manualRef = useRef(false)
  const onErrorRef = useRef(onError)
  const onTextRef = useRef(onText)

  useEffect(() => {
    onErrorRef.current = onError
  }, [onError])

  useEffect(() => {
    onTextRef.current = onText
  }, [onText])

  const applyScale = useCallback((next: number) => {
    const value = clampScale(next)
    scaleRef.current = value
    setScale(value)
  }, [])

  const fitScale = useCallback(() => {
    const scroll = scrollRef.current
    const pages = pagesRef.current
    if (!scroll || !pages) return 1
    const section = pages.querySelector<HTMLElement>('section.docx')
    if (!section) return 1
    const natural =
      declaredPageWidth(section) ||
      (section.offsetWidth > 0 ? section.offsetWidth / scaleRef.current : 0)
    if (natural <= 0) return 1
    const width = scroll.clientWidth
    if (width <= 0) return 1
    return clampScale(width / (natural + FIT_GUTTER))
  }, [])

  const fitWidth = useCallback(() => {
    manualRef.current = false
    applyScale(fitScale())
  }, [applyScale, fitScale])

  const zoomBy = useCallback(
    (factor: number) => {
      manualRef.current = true
      applyScale(scaleRef.current * factor)
    },
    [applyScale],
  )

  useEffect(() => {
    const pages = pagesRef.current
    const styleHost = styleRef.current
    if (!pages || !styleHost) return
    let disposed = false
    const rawBody = document.createElement('div')
    const rawStyle = document.createElement('div')
    void (async () => {
      try {
        await renderAsync(bytes.slice(), rawBody, rawStyle, {
          inWrapper: true,
          className: 'docx',
          breakPages: true,
          ignoreFonts: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          renderAltChunks: false,
          useBase64URL: false,
        })
        if (disposed) {
          revokeBlobUrls(rawBody)
          revokeBlobUrls(rawStyle)
          return
        }
        sanitizeDocxTree(rawStyle, DOCX_SCOPE)
        sanitizeDocxTree(rawBody, DOCX_SCOPE)
        styleHost.replaceChildren()
        pages.replaceChildren()
        while (rawStyle.firstChild) styleHost.appendChild(rawStyle.firstChild)
        while (rawBody.firstChild) pages.appendChild(rawBody.firstChild)
        manualRef.current = false
        applyScale(fitScale())
        onTextRef.current?.(pages.textContent ?? '')
      } catch (error) {
        if (disposed) return
        onErrorRef.current(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => {
      disposed = true
      revokeBlobUrls(rawBody)
      revokeBlobUrls(rawStyle)
      revokeBlobUrls(styleHost)
      revokeBlobUrls(pages)
      styleHost.replaceChildren()
      pages.replaceChildren()
    }
  }, [bytes, applyScale, fitScale])

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const onWheel = (event: globalThis.WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomBy(Math.exp(-event.deltaY / 300))
    }
    scroll.addEventListener('wheel', onWheel, { passive: false })
    return () => scroll.removeEventListener('wheel', onWheel)
  }, [zoomBy])

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const refit = () => {
      if (!manualRef.current) applyScale(fitScale())
    }
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => refit())
    observer?.observe(scroll)
    window.addEventListener('resize', refit)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', refit)
    }
  }, [applyScale, fitScale])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) return
      const root = rootRef.current
      if (!root) return
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"]')
      ) {
        return
      }
      const pane = root.closest<HTMLElement>('.workspace-pane')
      if (pane) {
        const active = document.activeElement
        const activePane = active instanceof Element ? active.closest('.workspace-pane') : null
        if (activePane && activePane !== pane) return
        if (pane.dataset['focused'] === undefined && !pane.contains(active)) return
      }
      const key = event.key.toLowerCase()
      if (key === '=' || key === '+') {
        event.preventDefault()
        event.stopImmediatePropagation()
        zoomBy(STEP)
      } else if (key === '-') {
        event.preventDefault()
        event.stopImmediatePropagation()
        zoomBy(1 / STEP)
      } else if (key === '0') {
        event.preventDefault()
        event.stopImmediatePropagation()
        fitWidth()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [zoomBy, fitWidth])

  const followLink = useCallback((event: globalThis.MouseEvent) => {
    const element = event.target instanceof Element ? event.target.closest('a') : null
    const container = scrollRef.current
    if (!element || !container || !container.contains(element)) return
    const href = element.getAttribute('href')
    if (href === null) return
    event.preventDefault()
    const trimmed = href.trim()
    if (trimmed.startsWith('#')) {
      const anchor = findAnchor(container, trimmed.slice(1))
      if (!anchor) return
      const top =
        anchor.getBoundingClientRect().top -
        container.getBoundingClientRect().top +
        container.scrollTop -
        12
      container.scrollTop = Math.max(0, top)
      return
    }
    if (httpLinkFromHref(trimmed)) {
      openLinkFromGesture(trimmed, event)
      return
    }
    if (/^mailto:/i.test(trimmed)) openLinkInAside(trimmed)
  }, [])

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    scroll.addEventListener('click', followLink)
    scroll.addEventListener('auxclick', followLink)
    return () => {
      scroll.removeEventListener('click', followLink)
      scroll.removeEventListener('auxclick', followLink)
    }
  }, [followLink])

  const style = { '--file-docx-scale': String(scale) } as CSSProperties

  return (
    <div className="file-docx" ref={rootRef}>
      <div className="file-docx-bar" role="toolbar" aria-label={t('artifacts.file.zoom')}>
        <div className="file-docx-group">
          <IconButton
            label={t('artifacts.file.zoomOut')}
            icon="zoomOut"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={scale <= MIN_SCALE}
            onClick={() => zoomBy(1 / STEP)}
          />
          <button
            type="button"
            className="file-docx-scale"
            aria-label={t('artifacts.file.fitWidth')}
            onClick={fitWidth}
          >
            {`${String(Math.round(scale * 100))}%`}
          </button>
          <IconButton
            label={t('artifacts.file.zoomIn')}
            icon="zoomIn"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={scale >= MAX_SCALE}
            onClick={() => zoomBy(STEP)}
          />
        </div>
      </div>
      <div className="file-docx-stage">
        <div className="file-docx-scroll" ref={scrollRef}>
          <div className="file-docx-pages" ref={pagesRef} style={style} />
        </div>
      </div>
      <div className="file-docx-styles" ref={styleRef} />
    </div>
  )
}
