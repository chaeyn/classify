import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { prepareVisualize, type VisualizePalette } from '@chaeyn/classify-visualize'
import { useT } from '../i18n'

export const VISUALIZE_MIN_HEIGHT = 24
export const VISUALIZE_MAX_HEIGHT = 640
export const VISUALIZE_PLACEHOLDER_HEIGHT = 48

const FALLBACK_PALETTE: VisualizePalette = {
  card: '#1c1c1e',
  card2: '#2c2c2e',
  fg: '#ffffff',
  muted: '#a1a1a6',
  border: '#3a3a3c',
  accent: '#0a84ff',
  good: '#30d158',
  warn: '#ffd60a',
  bad: '#ff453a',
  font: 'system-ui, sans-serif',
  fontSize: '14px',
}

function resolveToken(style: CSSStyleDeclaration, value: string): string {
  let current = value.trim()
  for (let depth = 0; depth < 4; depth += 1) {
    const match = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/.exec(current)
    if (!match?.[1]) return current
    const next = style.getPropertyValue(match[1]).trim()
    current = (next || match[2]?.trim() || '').trim()
  }
  return current
}

function readToken(style: CSSStyleDeclaration, names: readonly string[], fallback: string): string {
  for (const name of names) {
    const value = resolveToken(style, style.getPropertyValue(name))
    if (value.length > 0) return value
  }
  return fallback
}

export function readVisualizePalette(element: Element | null): VisualizePalette {
  if (typeof document === 'undefined') return FALLBACK_PALETTE
  const host = element?.closest('[data-theme]') ?? document.documentElement
  if (host === null) return FALLBACK_PALETTE
  const style = getComputedStyle(host)
  return {
    card: readToken(style, ['--surface-raised', '--code-bg'], FALLBACK_PALETTE.card),
    card2: readToken(style, ['--surface-2'], FALLBACK_PALETTE.card2),
    fg: readToken(style, ['--text'], FALLBACK_PALETTE.fg),
    muted: readToken(style, ['--text-muted'], FALLBACK_PALETTE.muted),
    border: readToken(style, ['--border'], FALLBACK_PALETTE.border),
    accent: readToken(style, ['--accent'], FALLBACK_PALETTE.accent),
    good: readToken(style, ['--success'], FALLBACK_PALETTE.good),
    warn: readToken(style, ['--warning'], FALLBACK_PALETTE.warn),
    bad: readToken(style, ['--danger'], FALLBACK_PALETTE.bad),
    font: readToken(style, ['--font-sans'], FALLBACK_PALETTE.font),
    fontSize: readToken(style, ['--font-size-md'], FALLBACK_PALETTE.fontSize),
  }
}

function samePalette(left: VisualizePalette, right: VisualizePalette): boolean {
  return (
    left.card === right.card &&
    left.card2 === right.card2 &&
    left.fg === right.fg &&
    left.muted === right.muted &&
    left.border === right.border &&
    left.accent === right.accent &&
    left.good === right.good &&
    left.warn === right.warn &&
    left.bad === right.bad &&
    left.font === right.font &&
    left.fontSize === right.fontSize
  )
}

function clampHeight(height: number): number {
  return Math.min(VISUALIZE_MAX_HEIGHT, Math.max(VISUALIZE_MIN_HEIGHT, height))
}

function visualizeContentHeight(document: Document): number {
  const scrollHeight = (element: Element | null): number => {
    const height = element?.scrollHeight
    return typeof height === 'number' && Number.isFinite(height) ? height : 0
  }
  const rectHeight = (element: Element | null): number => {
    const rect = element?.getBoundingClientRect?.()
    const height = rect?.height
    return typeof height === 'number' && Number.isFinite(height) ? height : 0
  }
  const root = document.documentElement
  const body = document.body
  return Math.max(scrollHeight(root), scrollHeight(body), rectHeight(root), rectHeight(body))
}

export function VisualizePlaceholder() {
  const t = useT()
  return (
    <figure className="md-visualize" data-streaming="true">
      <p className="md-visualize-placeholder">{t('chat.visualize.drawing')}</p>
    </figure>
  )
}

interface VisualizeFigureProps {
  readonly source: string
  readonly fallback: ReactNode
}

function VisualizeFigureImpl({ source, fallback }: VisualizeFigureProps) {
  const t = useT()
  const figureRef = useRef<HTMLElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [palette, setPalette] = useState<VisualizePalette | null>(null)
  const [height, setHeight] = useState(VISUALIZE_PLACEHOLDER_HEIGHT)
  const [heightSource, setHeightSource] = useState(source)

  if (heightSource !== source) {
    setHeightSource(source)
    setHeight(VISUALIZE_PLACEHOLDER_HEIGHT)
  }

  const prepared = useMemo(
    () => (palette === null ? null : prepareVisualize(source, palette)),
    [source, palette],
  )
  const showFigure = prepared === null || 'html' in prepared

  const measure = useCallback(() => {
    const document = iframeRef.current?.contentDocument
    if (!document) return
    const raw = visualizeContentHeight(document)
    if (!Number.isFinite(raw)) return
    setHeight(clampHeight(Math.ceil(raw)))
  }, [])

  useLayoutEffect(() => {
    if (!showFigure) return
    const figure = figureRef.current
    if (figure === null) return
    const refresh = () => {
      const next = readVisualizePalette(figure)
      setPalette((current) => (current !== null && samePalette(current, next) ? current : next))
    }
    refresh()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(refresh)
    const options: MutationObserverInit = {
      attributes: true,
      attributeFilter: ['data-theme', 'style', 'class'],
    }
    observer.observe(document.documentElement, options)
    const host = figure.closest('[data-theme]')
    if (host !== null && host !== document.documentElement) observer.observe(host, options)
    return () => observer.disconnect()
  }, [showFigure])

  useEffect(() => {
    const figure = figureRef.current
    if (!showFigure || figure === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(figure)
    return () => observer.disconnect()
  }, [measure, showFigure])

  if (prepared !== null && !('html' in prepared)) return <>{fallback}</>

  return (
    <figure ref={figureRef} className="md-visualize">
      {prepared !== null && 'html' in prepared && (
        <iframe
          ref={iframeRef}
          className="md-visualize-frame"
          sandbox="allow-same-origin"
          title={t('chat.visualize.title')}
          referrerPolicy="no-referrer"
          srcDoc={prepared.html}
          height={height}
          style={{ height }}
          onLoad={measure}
        />
      )}
    </figure>
  )
}

export const VisualizeFigure = memo(
  VisualizeFigureImpl,
  (previous, next) => previous.source === next.source,
)
