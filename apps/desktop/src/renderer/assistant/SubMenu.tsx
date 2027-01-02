import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { usePortalContainer } from './context'
import { SUBMENU_GRACE_MS } from './subMenuTiming'

const SUBMENU_REST_MS = 150
const CORRIDOR_PAD = 10

type Point = { x: number; y: number }

function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x))
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: Point[] = []
  for (const point of sorted) {
    while (lower.length >= 2) {
      const first = lower[lower.length - 2]
      const second = lower[lower.length - 1]
      if (!first || !second || cross(first, second, point) > 0) break
      lower.pop()
    }
    lower.push(point)
  }
  const upper: Point[] = []
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2) {
      const first = upper[upper.length - 2]
      const second = upper[upper.length - 1]
      if (!first || !second || cross(first, second, point) > 0) break
      upper.pop()
    }
    upper.push(point)
  }
  lower.pop()
  upper.pop()
  return lower.concat(upper)
}

function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  if (polygon.length < 3) return false
  let inside = false
  for (
    let index = 0, previous = polygon.length - 1;
    index < polygon.length;
    previous = index, index += 1
  ) {
    const a = polygon[index]
    const b = polygon[previous]
    if (!a || !b) continue
    const crosses =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    if (crosses) inside = !inside
  }
  return inside
}

function inCorridor(
  point: Point,
  trigger: DOMRect,
  content: DOMRect,
  side: string | undefined,
): boolean {
  const left = content.left >= trigger.left
  const opensLeft = side === 'left' || (!left && side !== 'right')
  const nearX = opensLeft ? content.right - CORRIDOR_PAD : content.left + CORRIDOR_PAD
  const top = content.top - CORRIDOR_PAD
  const bottom = content.bottom + CORRIDOR_PAD
  const triggerPoints: Point[] = [
    { x: trigger.left - CORRIDOR_PAD, y: trigger.top - CORRIDOR_PAD },
    { x: trigger.right + CORRIDOR_PAD, y: trigger.top - CORRIDOR_PAD },
    { x: trigger.right + CORRIDOR_PAD, y: trigger.bottom + CORRIDOR_PAD },
    { x: trigger.left - CORRIDOR_PAD, y: trigger.bottom + CORRIDOR_PAD },
  ]
  const hull = convexHull([...triggerPoints, { x: nearX, y: top }, { x: nearX, y: bottom }])
  return pointInPolygon(point, hull)
}

function insideRect(point: Point, rect: DOMRect): boolean {
  return (
    point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
  )
}

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'

export type SubMenuProps = {
  readonly trigger: ReactNode
  readonly children: ReactNode
  readonly triggerClassName?: string
  readonly triggerLabel?: string
  readonly triggerTitle?: string
  readonly disabled?: boolean
  readonly contentClassName?: string
  readonly sideOffset?: number
  readonly collisionPadding?: number
  readonly onOpenChange?: (open: boolean) => void
}

export function SubMenu({
  trigger,
  children,
  triggerClassName = 'menu-item',
  triggerLabel,
  triggerTitle,
  disabled,
  contentClassName,
  sideOffset = 0,
  collisionPadding = 8,
  onOpenChange,
}: SubMenuProps) {
  const container = usePortalContainer()
  const [open, setOpen] = useState(false)
  const openRef = useRef(false)
  const triggerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const onOpenChangeRef = useRef(onOpenChange)

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange
  }, [onOpenChange])

  const changeOpen = useCallback((next: boolean) => {
    if (openRef.current === next) return
    openRef.current = next
    setOpen(next)
    onOpenChangeRef.current?.(next)
  }, [])

  useEffect(() => {
    if (!open) return
    const triggerElement = triggerRef.current
    const doc = triggerElement?.ownerDocument
    if (!triggerElement || !doc) return
    let graceTimer: number | null = null
    let restTimer: number | null = null
    let restTarget: Element | null = null

    const cancelGrace = () => {
      if (graceTimer !== null) {
        window.clearTimeout(graceTimer)
        graceTimer = null
      }
    }
    const clearRest = () => {
      if (restTimer !== null) {
        window.clearTimeout(restTimer)
        restTimer = null
      }
      restTarget = null
    }
    const scheduleGrace = () => {
      if (graceTimer !== null) return
      graceTimer = window.setTimeout(() => {
        graceTimer = null
        const parent = parentOf(triggerElement)
        if (parent) parent.focus({ preventScroll: true })
        changeOpen(false)
      }, SUBMENU_GRACE_MS)
    }
    const armRest = (item: Element) => {
      if (restTarget !== item) {
        if (restTimer !== null) window.clearTimeout(restTimer)
        restTarget = item
      }
      if (restTimer !== null) window.clearTimeout(restTimer)
      restTimer = window.setTimeout(() => {
        restTimer = null
        const target = restTarget
        restTarget = null
        if (!target || !target.isConnected) return
        if (target instanceof HTMLElement) target.focus({ preventScroll: true })
        changeOpen(false)
      }, SUBMENU_REST_MS)
    }

    const parentOf = (element: Element | null): HTMLElement | null =>
      element ? element.closest<HTMLElement>('[data-radix-menu-content]') : null

    const siblingItemAt = (target: EventTarget | null, parent: Element, triggerEl: Element) => {
      if (!(target instanceof Element) || !parent.contains(target)) return null
      const item = target.closest(MENU_ITEM_SELECTOR)
      if (!item || item === triggerEl || !parent.contains(item)) return null
      return item
    }
    const inSubContent = (target: EventTarget | null) =>
      target instanceof Node && contentRef.current ? contentRef.current.contains(target) : false

    const handlePointer = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const contentElement = contentRef.current
      const parentElement = parentOf(triggerElement)
      if (!contentElement || !parentElement) return
      const point = { x: event.clientX, y: event.clientY }
      const parentRect = parentElement.getBoundingClientRect()
      const contentRect = contentElement.getBoundingClientRect()
      const triggerRect = triggerElement.getBoundingClientRect()
      const item = siblingItemAt(event.target, parentElement, triggerElement)
      const overContent = inSubContent(event.target) || insideRect(point, contentRect)
      const overParent = insideRect(point, parentRect)
      const corridor = inCorridor(point, triggerRect, contentRect, contentElement.dataset.side)

      if (event.type === 'pointerout') {
        const target = event.target
        const fromParent =
          target instanceof Node &&
          parentElement.contains(target) &&
          !contentElement.contains(target)
        if (fromParent) {
          event.stopPropagation()
          clearRest()
          const related = event.relatedTarget
          if (
            (related instanceof Node && contentElement.contains(related)) ||
            insideRect(point, contentRect) ||
            insideRect(point, parentRect)
          ) {
            cancelGrace()
          } else {
            scheduleGrace()
          }
          return
        }
      }

      if (event.type === 'pointerover') {
        if (item && corridor) {
          event.stopPropagation()
          cancelGrace()
          armRest(item)
          return
        }
        if (overContent) {
          cancelGrace()
          clearRest()
          return
        }
        if (overParent) {
          cancelGrace()
          if (item) armRest(item)
          else clearRest()
          return
        }
        clearRest()
        scheduleGrace()
        return
      }

      if (overContent) {
        cancelGrace()
        clearRest()
        return
      }

      if (overParent) {
        cancelGrace()
        if (item) {
          armRest(item)
          if (corridor) {
            event.stopPropagation()
            return
          }
          return
        }
        clearRest()
        return
      }

      clearRest()
      scheduleGrace()
    }

    const handleLeave = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      clearRest()
      scheduleGrace()
    }

    doc.addEventListener('pointermove', handlePointer, true)
    doc.addEventListener('pointerover', handlePointer, true)
    doc.addEventListener('pointerout', handlePointer, true)
    doc.documentElement.addEventListener('pointerleave', handleLeave)
    return () => {
      cancelGrace()
      clearRest()
      doc.removeEventListener('pointermove', handlePointer, true)
      doc.removeEventListener('pointerover', handlePointer, true)
      doc.removeEventListener('pointerout', handlePointer, true)
      doc.documentElement.removeEventListener('pointerleave', handleLeave)
    }
  }, [open, changeOpen])

  return (
    <DropdownMenu.Sub open={open} onOpenChange={changeOpen}>
      <DropdownMenu.SubTrigger
        ref={triggerRef}
        className={triggerClassName}
        disabled={disabled}
        aria-label={triggerLabel}
        title={triggerTitle}
      >
        {trigger}
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.SubContent
          ref={contentRef}
          className={contentClassName ? `menu ${contentClassName}` : 'menu'}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
        >
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  )
}
