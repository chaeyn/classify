import * as Tooltip from '@radix-ui/react-tooltip'
import {
  useEffect,
  type ComponentProps,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react'
import { PortalContainer, usePortalContainer } from './context'
import { Icon, type IconName } from './icons'

const FOCUS_NAV_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'F6',
])

type FocusTracker = {
  count: number
  keyboardNavigating: boolean
  resetTimer: ReturnType<typeof setTimeout> | null
  detach(): void
}

const focusTrackers = new WeakMap<Document, FocusTracker>()

function isFocusNavigationKey(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && FOCUS_NAV_KEYS.has(event.key)
}

function acquireFocusTracker(doc: Document): () => void {
  let tracker = focusTrackers.get(doc)
  if (!tracker) {
    const win = doc.defaultView
    const clear = () => {
      if (!tracker) return
      tracker.keyboardNavigating = false
      if (tracker.resetTimer !== null) {
        clearTimeout(tracker.resetTimer)
        tracker.resetTimer = null
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!tracker) return
      if (isFocusNavigationKey(event)) {
        tracker.keyboardNavigating = true
        if (tracker.resetTimer !== null) clearTimeout(tracker.resetTimer)
        tracker.resetTimer = setTimeout(clear, 0)
      } else {
        clear()
      }
    }
    const onPointer = () => clear()
    const onFocusIn = () => clear()
    doc.addEventListener('keydown', onKeyDown, true)
    doc.addEventListener('pointerdown', onPointer, true)
    doc.addEventListener('mousedown', onPointer, true)
    win?.addEventListener('focusin', onFocusIn, false)
    tracker = {
      count: 0,
      keyboardNavigating: false,
      resetTimer: null,
      detach() {
        clear()
        doc.removeEventListener('keydown', onKeyDown, true)
        doc.removeEventListener('pointerdown', onPointer, true)
        doc.removeEventListener('mousedown', onPointer, true)
        win?.removeEventListener('focusin', onFocusIn, false)
      },
    }
    focusTrackers.set(doc, tracker)
  }
  tracker.count += 1
  const active = tracker
  return () => {
    active.count -= 1
    if (active.count <= 0) {
      active.detach()
      focusTrackers.delete(doc)
    }
  }
}

function matchesFocusVisible(target: Element): boolean {
  try {
    return target.matches(':focus-visible')
  } catch {
    return true
  }
}

function shouldOpenHintOnFocus(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const tracker = focusTrackers.get(target.ownerDocument)
  return Boolean(tracker?.keyboardNavigating) && matchesFocusVisible(target)
}

function useKeyboardFocusTracker(container: HTMLElement | null) {
  const doc = container?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
  useEffect(() => {
    if (!doc) return
    return acquireFocusTracker(doc)
  }, [doc])
}

export function UiProvider({
  container,
  children,
}: {
  container: HTMLElement | null
  children: ReactNode
}) {
  useKeyboardFocusTracker(container)
  return (
    <PortalContainer.Provider value={container}>
      <Tooltip.Provider delayDuration={500} skipDelayDuration={300}>
        {children}
      </Tooltip.Provider>
    </PortalContainer.Provider>
  )
}

type Side = 'top' | 'right' | 'bottom' | 'left'

export function Hint({
  label,
  side = 'bottom',
  railExtension,
  content,
  children,
}: {
  label: string
  content?: ReactNode
  side?: Side
  railExtension?: { selectedColor?: string }
  children: ReactElement
}) {
  const container = usePortalContainer()
  const selectedColor = railExtension?.selectedColor
  useKeyboardFocusTracker(container)
  return (
    <Tooltip.Root
      delayDuration={railExtension ? 0 : undefined}
      disableHoverableContent={railExtension ? true : undefined}
    >
      <Tooltip.Trigger
        asChild
        onFocus={(event) => {
          if (!shouldOpenHintOnFocus(event.target)) event.preventDefault()
        }}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal container={container}>
        <Tooltip.Content
          className="tooltip"
          data-rail-extension={railExtension ? '' : undefined}
          data-selected={selectedColor ? true : undefined}
          style={
            selectedColor ? ({ '--rail-bot-color': selectedColor } as CSSProperties) : undefined
          }
          side={side}
          sideOffset={railExtension ? -1 : 6}
          collisionPadding={8}
        >
          {railExtension ? (
            <span className="bot-rail-hint-label">{label}</span>
          ) : (
            (content ?? label)
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

type GlassButtonProps = ComponentProps<'button'>

export function GlassButton({ className, type = 'button', ...props }: GlassButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={className ? `glass-chip ${className}` : 'glass-chip'}
    />
  )
}

type IconButtonProps = Omit<ComponentProps<'button'>, 'children'> & {
  label: string
  icon: IconName
  iconSize?: number
  size?: 'sm'
  hintSide?: Side
}

export function IconButton({
  label,
  icon,
  iconSize = 18,
  size,
  hintSide,
  className = 'icon-button',
  ...props
}: IconButtonProps) {
  return (
    <Hint label={label} side={hintSide}>
      <button type="button" className={className} data-size={size} aria-label={label} {...props}>
        <Icon name={icon} size={iconSize} />
      </button>
    </Hint>
  )
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-group">
      <h4 className="settings-group-title">{title}</h4>
      <div className="settings-card">{children}</div>
    </section>
  )
}

export function Row({
  label,
  description,
  children,
}: {
  label: string
  description: string
  children: ReactNode
}) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-label">{label}</span>
        <span className="settings-row-description">{description}</span>
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  )
}
