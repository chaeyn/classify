import { useCallback, useEffect, useRef, useState } from 'react'
import 'pdfjs-dist/web/pdf_viewer.css'
import { Icon } from '../../assistant/icons'
import { showToast } from '../../assistant/toasts'
import { IconButton } from '../../assistant/ui'
import { t as translate, useT } from '../../i18n'
import { BundledPdfData, PDF_DATA_BASES } from './pdfAssets'
import { loadPdfjs, type PdfViewerHandle } from './pdfjs'
import { openPdfLink } from './pdfLinks'
import { printPdf } from './pdfPrint'

const MIN_SCALE = 0.25
const MAX_SCALE = 5
const STEP = 1.2

type Matches = { readonly current: number; readonly total: number }

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

export function PdfView({
  bytes,
  onError,
}: {
  bytes: Uint8Array
  onError(reason: 'password' | 'failed', message: string): void
}) {
  const t = useT()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const viewerRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<PdfViewerHandle | null>(null)
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(1)
  const [pageDraft, setPageDraft] = useState<string | null>(null)
  const [scale, setScale] = useState(1)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Matches | null>(null)
  const findRef = useRef<HTMLInputElement | null>(null)
  const [printing, setPrinting] = useState(false)
  const print = useCallback(() => {
    const handle = handleRef.current
    if (!handle || printing) return
    setPrinting(true)
    void printPdf(handle)
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error)
        showToast(translate('artifacts.file.printFailed', { reason }), undefined, {
          tone: 'error',
        })
      })
      .finally(() => setPrinting(false))
  }, [printing])

  useEffect(() => {
    const container = containerRef.current
    const viewer = viewerRef.current
    if (!container || !viewer) return
    let disposed = false
    let handle: PdfViewerHandle | null = null
    void (async () => {
      try {
        const pdfjs = await loadPdfjs()
        if (disposed) return
        handle = await pdfjs.open({
          container,
          viewer,
          data: bytes.slice(),
          BinaryDataFactory: BundledPdfData,
          ...PDF_DATA_BASES,
          onPages: (count) => setPages(count),
          onPage: (next) => setPage(next),
          onScale: (next) => setScale(next),
          onMatches: (next) => setMatches(next),
          onLink: openPdfLink,
        })
        if (disposed) {
          handle.destroy()
          return
        }
        handleRef.current = handle
      } catch (error) {
        if (disposed) return
        const name = error instanceof Error ? error.name : ''
        const message = error instanceof Error ? error.message : String(error)
        onError(name === 'PasswordException' ? 'password' : 'failed', message)
      }
    })()
    return () => {
      disposed = true
      handleRef.current = null
      handle?.destroy()
    }
  }, [bytes, onError])

  const zoomBy = useCallback((factor: number) => {
    const handle = handleRef.current
    if (handle) handle.setScale(clampScale(handle.getScale() * factor))
  }, [])

  const goTo = useCallback(
    (next: number) => {
      const handle = handleRef.current
      if (!handle || pages === 0) return
      handle.setPage(Math.min(pages, Math.max(1, Math.round(next))))
    },
    [pages],
  )

  const find = useCallback((text: string, again: boolean, previous = false) => {
    handleRef.current?.find(text, again, previous)
    if (!text) setMatches(null)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onWheel = (event: globalThis.WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomBy(Math.exp(-event.deltaY / 300))
    }
    container.addEventListener('wheel', onWheel, { passive: false })
    return () => container.removeEventListener('wheel', onWheel)
  }, [zoomBy])

  const rootRef = useRef<HTMLDivElement | null>(null)
  const printRef = useRef(print)
  useEffect(() => {
    printRef.current = print
  }, [print])
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (!mod) return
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
      if (key === 'f') {
        event.preventDefault()
        event.stopImmediatePropagation()
        findRef.current?.focus()
        findRef.current?.select()
      } else if (key === '=' || key === '+') {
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
        handleRef.current?.fitWidth()
      } else if (key === 'p') {
        event.preventDefault()
        event.stopImmediatePropagation()
        printRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [zoomBy])

  const matchText = !query
    ? ''
    : matches && matches.total > 0
      ? t('artifacts.file.matches', { current: matches.current, total: matches.total })
      : matches
        ? t('artifacts.file.noMatches')
        : ''

  return (
    <div className="file-pdf" ref={rootRef}>
      <div className="file-pdf-bar" role="toolbar" aria-label={t('artifacts.file.pages')}>
        <div className="file-pdf-group">
          <IconButton
            label={t('artifacts.file.previousPage')}
            icon="chevronUp"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={page <= 1}
            onClick={() => goTo(page - 1)}
          />
          <IconButton
            label={t('artifacts.file.nextPage')}
            icon="chevronDown"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={pages === 0 || page >= pages}
            onClick={() => goTo(page + 1)}
          />
          <input
            className="file-pdf-page"
            aria-label={t('artifacts.file.page')}
            inputMode="numeric"
            value={pageDraft ?? String(page)}
            onChange={(event) => setPageDraft(event.target.value.replace(/\D/g, ''))}
            onBlur={() => setPageDraft(null)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              if (pageDraft) goTo(Number(pageDraft))
              setPageDraft(null)
            }}
          />
          <span className="file-pdf-count">
            {t('artifacts.file.pageOf', { count: pages || '–' })}
          </span>
        </div>
        <div className="file-pdf-group">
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
            className="file-pdf-scale"
            aria-label={t('artifacts.file.fitWidth')}
            onClick={() => handleRef.current?.fitWidth()}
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
        <div className="file-pdf-group file-pdf-find">
          <label className="file-pdf-find-field">
            <Icon name="search" size={13} />
            <input
              ref={findRef}
              type="search"
              aria-label={t('artifacts.file.find')}
              placeholder={t('artifacts.file.find')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                find(event.target.value, false)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  find(query, true, event.shiftKey)
                } else if (event.key === 'Escape' && query) {
                  event.preventDefault()
                  event.stopPropagation()
                  setQuery('')
                  find('', false)
                }
              }}
            />
          </label>
          <span className="file-pdf-matches" aria-live="polite">
            {matchText}
          </span>
          <IconButton
            label={t('artifacts.file.findPrevious')}
            icon="chevronLeft"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={!matches || matches.total === 0}
            onClick={() => find(query, true, true)}
          />
          <IconButton
            label={t('artifacts.file.findNext')}
            icon="chevronRight"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={!matches || matches.total === 0}
            onClick={() => find(query, true)}
          />
        </div>
        <div className="file-pdf-group">
          <IconButton
            label={t('artifacts.file.print')}
            icon="printer"
            iconSize={14}
            className="icon-button file-bar-button"
            disabled={pages === 0 || printing}
            onClick={print}
          />
        </div>
      </div>
      <div className="file-pdf-stage">
        <div className="file-pdf-scroll" ref={containerRef}>
          <div className="pdfViewer" ref={viewerRef} />
        </div>
      </div>
    </div>
  )
}
