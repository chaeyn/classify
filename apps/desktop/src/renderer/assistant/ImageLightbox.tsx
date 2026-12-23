import * as Dialog from '@radix-ui/react-dialog'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { PREVIEW_MAX_EDGE } from '../../shared/local-files'
import { useT } from '../i18n'
import type { PreviewImage } from './attachmentModel'
import { usePortalContainer } from './context'
import { formatBytes } from './format'
import {
  ImageActionMenu,
  type ImageDetailEntry,
  type ImageZoomAction,
  type MenuAnchor,
} from './ImageActionMenu'
import {
  FIT_EPSILON,
  clampLightboxZoom,
  clampPan,
  classifyWheelEvent,
  computeFitScale,
  doubleClickZoomTarget,
  isAtFitZoom,
  matchLightboxZoomKey,
  stepLightboxZoom,
  zoomAroundPoint,
  type Point,
  type Size,
} from './lightboxZoom'
import { IconButton } from './ui'

type Props = {
  images: PreviewImage[]
  index: number
  open: boolean
  onOpenChange(open: boolean): void
  onIndexChange(index: number): void
}

type ViewState = {
  readonly scale: number | null
  readonly pan: Point
  readonly animated: boolean
}

type DragState = {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly startPan: Point
  moved: boolean
}

const ZOOM_BADGE_HIDE_MS = 1200

function currentPlatform(): string {
  if (typeof window !== 'undefined' && window.classify?.platform) return window.classify.platform
  if (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)) return 'darwin'
  return 'linux'
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function clampMenuAnchor(anchor: MenuAnchor, viewport: Size): MenuAnchor {
  if (viewport.width <= 0 || viewport.height <= 0) return anchor
  return {
    x: Math.max(8, Math.min(viewport.width - 8, anchor.x)),
    y: Math.max(8, Math.min(viewport.height - 8, anchor.y)),
  }
}

function renderedSizeFor(naturalSize: Size, scale: number): Size {
  if (naturalSize.width <= 0 || naturalSize.height <= 0) return { width: 0, height: 0 }
  return { width: naturalSize.width * scale, height: naturalSize.height * scale }
}

function useLargeRendition(image: PreviewImage): PreviewImage {
  const [src, setSrc] = useState<string | null>(null)
  const { localPath } = image
  useEffect(() => {
    if (!localPath || !window.classify?.localFiles) return
    let cancelled = false
    void window.classify.localFiles.thumbnail(localPath, PREVIEW_MAX_EDGE).then((result) => {
      if (!cancelled && result.ok) setSrc(result.url)
    })
    return () => {
      cancelled = true
    }
  }, [localPath])
  return src ? { ...image, src } : image
}

function LightboxBody({
  image: given,
  index,
  total,
  onIndexChange,
  onClose,
}: {
  image: PreviewImage
  index: number
  total: number
  onIndexChange(index: number): void
  onClose(): void
}) {
  const t = useT()
  const image = useLargeRendition(given)
  const stageRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const [broken, setBroken] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null)
  const [naturalSize, setNaturalSize] = useState<Size>({ width: 0, height: 0 })
  const [viewport, setViewport] = useState<Size>(() => ({
    width: typeof window === 'undefined' ? 0 : window.innerWidth,
    height: typeof window === 'undefined' ? 0 : window.innerHeight,
  }))
  const [fitBox, setFitBox] = useState<Size>({ width: 0, height: 0 })
  const [view, setView] = useState<ViewState>({
    scale: null,
    pan: { x: 0, y: 0 },
    animated: false,
  })
  const [dragging, setDragging] = useState(false)
  const [zoomBadgeVisible, setZoomBadgeVisible] = useState(false)

  const badgeTimerRef = useRef<number | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const backdropDownRef = useRef(false)
  const lastTrackpadRef = useRef<number | null>(null)

  const fitScale = useMemo(() => computeFitScale(naturalSize, fitBox), [fitBox, naturalSize])
  const effectiveScale = view.scale === null ? fitScale : clampLightboxZoom(view.scale, fitScale)
  const zoomed = !isAtFitZoom(effectiveScale, fitScale)
  const relativeScale = fitScale > 0 ? effectiveScale / fitScale : 1
  const currentRendered = useMemo(
    () => renderedSizeFor(naturalSize, effectiveScale),
    [effectiveScale, naturalSize],
  )
  const effectivePan = useMemo(
    () => (zoomed ? clampPan(view.pan, currentRendered, viewport) : { x: 0, y: 0 }),
    [currentRendered, view.pan, viewport, zoomed],
  )
  const canPan =
    zoomed && (currentRendered.width > viewport.width || currentRendered.height > viewport.height)
  const clampedMenuAnchor = menuAnchor ? clampMenuAnchor(menuAnchor, viewport) : null

  const stateRef = useRef({
    fitScale,
    effectiveScale,
    zoomed,
    pan: effectivePan,
    viewport,
    naturalSize,
    menuOpen: menuAnchor !== null,
  })

  useEffect(() => {
    stateRef.current = {
      fitScale,
      effectiveScale,
      zoomed,
      pan: effectivePan,
      viewport,
      naturalSize,
      menuOpen: menuAnchor !== null,
    }
  }, [effectivePan, effectiveScale, fitScale, menuAnchor, naturalSize, viewport, zoomed])

  const showZoomBadge = useCallback(() => {
    setZoomBadgeVisible(true)
    if (badgeTimerRef.current !== null) window.clearTimeout(badgeTimerRef.current)
    badgeTimerRef.current = window.setTimeout(() => {
      setZoomBadgeVisible(false)
      badgeTimerRef.current = null
    }, ZOOM_BADGE_HIDE_MS)
  }, [])

  useEffect(() => {
    return () => {
      if (badgeTimerRef.current !== null) window.clearTimeout(badgeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const stage = stageRef.current
    const fit = fitRef.current
    if (!stage || !fit) return
    const keep = (next: Size) => (current: Size) =>
      current.width === next.width && current.height === next.height ? current : next
    const update = () => {
      const stageRect = stage.getBoundingClientRect()
      const stageSize: Size = {
        width: stageRect.width || window.innerWidth,
        height: stageRect.height || window.innerHeight,
      }
      const fitRect = fit.getBoundingClientRect()
      setViewport(keep(stageSize))
      setFitBox(
        keep(fitRect.width > 0 ? { width: fitRect.width, height: fitRect.height } : stageSize),
      )
    }
    update()
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(update)
      observer.observe(stage)
      observer.observe(fit)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  useEffect(() => {
    const img = imgRef.current
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const { naturalWidth, naturalHeight } = img
      const frame = requestAnimationFrame(() => {
        setNaturalSize((current) =>
          current.width === naturalWidth && current.height === naturalHeight
            ? current
            : { width: naturalWidth, height: naturalHeight },
        )
      })
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [image.src])

  const applyZoom = useCallback(
    (targetScale: number, pointer: Point | null, animate: boolean) => {
      const {
        fitScale: fit,
        effectiveScale: oldScale,
        pan: oldPan,
        viewport: vp,
        naturalSize: nat,
      } = stateRef.current
      const clamped = clampLightboxZoom(targetScale, fit)
      const atFit = isAtFitZoom(clamped, fit)
      const shouldAnimate = animate && !prefersReducedMotion()
      if (atFit) {
        setView({ scale: null, pan: { x: 0, y: 0 }, animated: shouldAnimate })
      } else {
        const nextRawPan = pointer ? zoomAroundPoint(oldPan, oldScale, clamped, pointer) : oldPan
        const nextPan = clampPan(nextRawPan, renderedSizeFor(nat, clamped), vp)
        setView({ scale: clamped, pan: nextPan, animated: shouldAnimate })
      }
      showZoomBadge()
    },
    [showZoomBadge],
  )

  const pointerFromStageCenter = useCallback((clientX: number, clientY: number): Point => {
    const stage = stageRef.current
    if (!stage) return { x: 0, y: 0 }
    const rect = stage.getBoundingClientRect()
    const width = rect.width || window.innerWidth
    const height = rect.height || window.innerHeight
    return {
      x: clientX - (rect.left + width / 2),
      y: clientY - (rect.top + height / 2),
    }
  }, [])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      if (stateRef.current.menuOpen) return
      event.preventDefault()
      const now = event.timeStamp || Date.now()
      const result = classifyWheelEvent(
        {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
        },
        {
          zoomed: stateRef.current.zoomed,
          lastTrackpadAt: lastTrackpadRef.current,
          now,
        },
      )
      if (result.kind === 'zoom') {
        lastTrackpadRef.current = null
        const pointer = pointerFromStageCenter(event.clientX, event.clientY)
        applyZoom(stateRef.current.effectiveScale * result.factor, pointer, false)
        return
      }
      if (result.isTrackpad) lastTrackpadRef.current = now
      if (result.kind === 'pan') {
        const { effectiveScale: scale, pan, viewport: vp, naturalSize: nat } = stateRef.current
        const nextPan = clampPan(
          { x: pan.x + result.dx, y: pan.y + result.dy },
          renderedSizeFor(nat, scale),
          vp,
        )
        setView((current) => ({ ...current, pan: nextPan, animated: false }))
      }
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [applyZoom, pointerFromStageCenter])

  useEffect(() => {
    const platform = currentPlatform()
    const onKeyDown = (event: KeyboardEvent) => {
      const zoomStep = matchLightboxZoomKey(event, platform)
      if (zoomStep) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (stateRef.current.menuOpen) setMenuAnchor(null)
        const next = stepLightboxZoom(
          stateRef.current.effectiveScale,
          stateRef.current.fitScale,
          zoomStep,
        )
        applyZoom(next, { x: 0, y: 0 }, true)
        return
      }
      if (stateRef.current.menuOpen || stateRef.current.zoomed) return
      const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (step === 0) return
      event.preventDefault()
      const next = index + step
      if (next >= 0 && next < total) onIndexChange(next)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [applyZoom, index, onIndexChange, total])

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    backdropDownRef.current = event.button === 0 && event.target === stageRef.current
  }

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const shouldClose = backdropDownRef.current && event.target === stageRef.current
    backdropDownRef.current = false
    if (shouldClose) onClose()
  }

  const handleImageDoubleClick = (event: ReactMouseEvent<HTMLImageElement>) => {
    event.stopPropagation()
    const target = doubleClickZoomTarget(effectiveScale, fitScale)
    const pointer = pointerFromStageCenter(event.clientX, event.clientY)
    applyZoom(target, pointer, true)
  }

  const handleImagePointerDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (event.button !== 0 || !canPan) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPan: effectivePan,
      moved: false,
    }
    setDragging(true)
  }

  const handleImagePointerMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true
    const nextPan = clampPan(
      { x: drag.startPan.x + dx, y: drag.startPan.y + dy },
      renderedSizeFor(naturalSize, effectiveScale),
      viewport,
    )
    setView((current) => ({ ...current, pan: nextPan, animated: false }))
  }

  const handleImagePointerEnd = (event: ReactPointerEvent<HTMLImageElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId)
    }
    dragRef.current = null
    setDragging(false)
  }

  const revealLabel =
    currentPlatform() === 'darwin'
      ? t('composer.open.showInFinder')
      : t('composer.open.showInFolder')

  const zoomAction: ImageZoomAction = zoomed
    ? {
        label: t('composer.image.zoomToFit'),
        icon: 'zoomOut',
        onSelect: () => applyZoom(fitScale, { x: 0, y: 0 }, true),
      }
    : {
        label: t('composer.image.actualSize'),
        icon: 'zoomIn',
        disabled: fitScale >= 1 - FIT_EPSILON,
        onSelect: () => applyZoom(1, { x: 0, y: 0 }, true),
      }

  const details: ImageDetailEntry[] = []
  if (image.name) {
    details.push({ key: 'name', label: t('composer.image.detail.name'), value: image.name })
  }
  if (naturalSize.width > 0 && naturalSize.height > 0) {
    details.push({
      key: 'dimensions',
      label: t('composer.image.detail.dimensions'),
      value: `${naturalSize.width} × ${naturalSize.height}`,
    })
  }
  if (image.size > 0) {
    details.push({
      key: 'size',
      label: t('composer.image.detail.size'),
      value: formatBytes(image.size),
    })
  }
  if (image.mimeType) {
    details.push({ key: 'type', label: t('composer.image.detail.type'), value: image.mimeType })
  }
  const trimmedAlt = image.alt.trim()
  if (trimmedAlt && trimmedAlt !== image.name.trim()) {
    details.push({ key: 'alt', label: t('composer.image.detail.alt'), value: trimmedAlt })
  }

  const imageStyle: CSSProperties =
    zoomed || effectivePan.x !== 0 || effectivePan.y !== 0
      ? {
          transform: `translate3d(${effectivePan.x}px, ${effectivePan.y}px, 0) scale(${relativeScale})`,
          borderRadius: `calc(var(--radius-xl) / ${relativeScale})`,
        }
      : {}

  return (
    <>
      <Dialog.Title className="sr-only">{image.name}</Dialog.Title>
      <Dialog.Description className="sr-only">{image.alt || image.name}</Dialog.Description>
      <div
        ref={stageRef}
        role="presentation"
        className="lightbox-stage"
        data-zoomed={zoomed || undefined}
        data-dragging={dragging || undefined}
        onPointerDown={handleStagePointerDown}
        onClick={handleStageClick}
      >
        <div ref={fitRef} className="lightbox-fit" data-group={total > 1 || undefined}>
          {broken ? (
            <div className="lightbox-fallback" role="status">
              <p>{t('composer.image.loadFailed')}</p>
              <p className="lightbox-fallback-name">{image.name}</p>
            </div>
          ) : (
            <img
              ref={imgRef}
              className="lightbox-image"
              src={image.src}
              alt={image.alt}
              draggable={false}
              data-zoomed={zoomed || undefined}
              data-pannable={canPan || undefined}
              data-dragging={dragging || undefined}
              data-animated={view.animated || undefined}
              style={imageStyle}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setNaturalSize({ width: naturalWidth, height: naturalHeight })
                }
              }}
              onError={() => setBroken(true)}
              onDoubleClick={handleImageDoubleClick}
              onPointerDown={handleImagePointerDown}
              onPointerMove={handleImagePointerMove}
              onPointerUp={handleImagePointerEnd}
              onPointerCancel={handleImagePointerEnd}
              onTransitionEnd={() => {
                setView((current) => (current.animated ? { ...current, animated: false } : current))
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                setMenuAnchor(clampMenuAnchor({ x: event.clientX, y: event.clientY }, viewport))
              }}
            />
          )}
        </div>
        {total > 1 && (
          <>
            <span className="lightbox-count" aria-live="polite">
              {index + 1} / {total}
            </span>
            {index > 0 && (
              <IconButton
                className="icon-button lightbox-nav lightbox-nav-prev"
                label={t('composer.image.previous')}
                icon="chevronLeft"
                iconSize={16}
                onClick={() => onIndexChange(index - 1)}
              />
            )}
            {index < total - 1 && (
              <IconButton
                className="icon-button lightbox-nav lightbox-nav-next"
                label={t('composer.image.next')}
                icon="chevronRight"
                iconSize={16}
                onClick={() => onIndexChange(index + 1)}
              />
            )}
          </>
        )}
        <Dialog.Close asChild>
          <IconButton
            className="icon-button lightbox-close"
            label={t('common.close')}
            icon="close"
          />
        </Dialog.Close>
        {zoomBadgeVisible && (
          <span className="lightbox-zoom-badge" role="status" aria-live="polite">
            {Math.round(effectiveScale * 100)}%
          </span>
        )}
      </div>
      <ImageActionMenu
        image={image}
        open={clampedMenuAnchor !== null}
        onOpenChange={(next) => {
          if (!next) setMenuAnchor(null)
        }}
        anchor={clampedMenuAnchor}
        revealLabel={revealLabel}
        localRevealOnly
        zoomAction={zoomAction}
        details={details}
      />
    </>
  )
}

export function ImageLightbox({ images, index, open, onOpenChange, onIndexChange }: Props) {
  const container = usePortalContainer()
  const image = images[index]

  if (!image) return null

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim lightbox-scrim" data-align="center">
          <Dialog.Content className="lightbox" onOpenAutoFocus={(event) => event.preventDefault()}>
            <LightboxBody
              key={`${image.src}-${index}`}
              image={image}
              index={index}
              total={images.length}
              onIndexChange={onIndexChange}
              onClose={() => onOpenChange(false)}
            />
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
