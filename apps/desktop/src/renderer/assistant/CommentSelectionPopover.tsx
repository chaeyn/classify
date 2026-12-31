import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  COMMENT_QUOTE_MAX,
  COMMENT_TEXT_MAX,
  MESSAGE_COMMENTS_MAX,
} from '@chaeyn/classify-protocol'
import type { CommentRef } from '../../shared/assistant'
import { Icon } from './icons'
import { useT } from '../i18n'
import { isImeComposing } from './escapeStop'
import { EXCLUDED_SELECTION_SELECTOR, quoteFromSelection } from './commentSelection'

type Pending = {
  source: string
  quote: string
  occurrence: number
  sender: string | null
  range: Range
  anchor: DOMRect
  accent: string
  ink: string
  full: boolean
}

type Position = {
  left: number
  top: number
  placement: 'below' | 'above'
}

const POPOVER_MARGIN = 8
const POPOVER_GAP = 6
const POPOVER_FALLBACK_WIDTH = 280
const POPOVER_FALLBACK_HEIGHT = 48

function placePopover(pending: Pending, element: HTMLElement | null, editing: boolean): Position {
  const boxes = Array.from(pending.range.getClientRects?.() ?? []).filter(
    (rect) => rect.width && rect.height,
  )
  const first = boxes[0] ?? pending.anchor
  const last = boxes.at(-1) ?? first
  const width = element?.offsetWidth || POPOVER_FALLBACK_WIDTH
  const height = element?.offsetHeight || POPOVER_FALLBACK_HEIGHT
  const viewportWidth = window.innerWidth || 1024
  const viewportHeight = window.innerHeight || 768
  let placement: Position['placement'] = 'below'
  let top = last.bottom + POPOVER_GAP
  const end = pending.range.endContainer
  const bubble = (end instanceof Element ? end : end.parentElement)?.closest('.bubble')
  const content = document.createRange()
  if (bubble) content.selectNodeContents(bubble)
  const overlapsText =
    !editing &&
    bubble &&
    Array.from(content.getClientRects?.() ?? []).some(
      (rect) =>
        rect.top >= last.bottom - 1 &&
        rect.top < top + height &&
        rect.right > last.right + POPOVER_GAP &&
        rect.left < last.right + POPOVER_GAP + width,
    )
  if (
    (top + height > viewportHeight - POPOVER_MARGIN ||
      overlapsText ||
      (!editing &&
        last.right + width + POPOVER_GAP > viewportWidth - POPOVER_MARGIN &&
        first.left > width + POPOVER_GAP + POPOVER_MARGIN)) &&
    first.top - POPOVER_GAP - height >= POPOVER_MARGIN
  ) {
    placement = 'above'
    top = first.top - POPOVER_GAP - height
  }
  top = Math.min(
    Math.max(POPOVER_MARGIN, top),
    Math.max(POPOVER_MARGIN, viewportHeight - POPOVER_MARGIN - height),
  )
  const anchor = placement === 'below' ? last.right + POPOVER_GAP : first.left - POPOVER_GAP - width
  const left = Math.min(
    Math.max(POPOVER_MARGIN, anchor),
    Math.max(POPOVER_MARGIN, viewportWidth - POPOVER_MARGIN - width),
  )
  return { left, top, placement }
}

export function CommentSelectionPopover({
  rootRef,
  enabled,
  commentCount,
  resolveSender,
  onAdd,
}: {
  rootRef: RefObject<HTMLElement | null>
  enabled: boolean
  commentCount(): number
  resolveSender(source: string): string | null
  onAdd(comment: CommentRef): void
}) {
  const t = useT()
  const [pending, setPending] = useState<Pending | null>(null)
  const [editing, setEditing] = useState(false)
  const [comment, setComment] = useState('')
  const [position, setPosition] = useState<Position | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const openRef = useRef(false)

  const close = useCallback(() => {
    openRef.current = false
    setPending(null)
    setEditing(false)
    setComment('')
    setPosition(null)
  }, [])

  const readSelection = useCallback(() => {
    if (!enabled || openRef.current) return
    const root = rootRef.current
    if (!root) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    const bubbleOf = (node: Node): HTMLElement | null => {
      const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
      return element?.closest<HTMLElement>('.bubble') ?? null
    }
    const startBubble = bubbleOf(range.startContainer)
    const endBubble = bubbleOf(range.endContainer)
    if (!startBubble || !endBubble || startBubble !== endBubble) return
    if (!root.contains(startBubble)) return
    const endpointElement = (node: Node): Element | null =>
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
    const startElement = endpointElement(range.startContainer)
    const endElement = endpointElement(range.endContainer)
    if (!startElement || !endElement) return
    if (
      startElement.closest(EXCLUDED_SELECTION_SELECTOR) ||
      endElement.closest(EXCLUDED_SELECTION_SELECTOR)
    ) {
      return
    }
    const selected = quoteFromSelection(startBubble, range, selection.toString())
    if (!selected) return
    const article = startBubble.closest<HTMLElement>('[data-message-id]')
    const source = article?.dataset.messageId
    if (!article || !source || !root.contains(article)) return
    const colors = getComputedStyle(startBubble)
    openRef.current = true
    setComment('')
    setPosition(null)
    setPending({
      source,
      quote: selected.quote,
      occurrence: selected.occurrence,
      sender: resolveSender(source),
      range,
      anchor: range.getBoundingClientRect(),
      accent: colors.getPropertyValue('--accent'),
      ink: colors.getPropertyValue('--on-accent'),
      full: commentCount() >= MESSAGE_COMMENTS_MAX,
    })
  }, [enabled, rootRef, resolveSender, commentCount])

  if (!enabled && pending !== null) {
    setPending(null)
    setEditing(false)
    setComment('')
    setPosition(null)
  }

  useEffect(() => {
    if (!enabled) {
      openRef.current = false
      return
    }
    let selecting = false
    let scheduled = 0
    const insideRoot = (target: EventTarget | null) =>
      target instanceof Node && rootRef.current?.contains(target) === true
    const scheduleRead = () => {
      window.cancelAnimationFrame(scheduled)
      scheduled = window.requestAnimationFrame(() => {
        if (!openRef.current && !selecting) readSelection()
      })
    }
    const onPointerDown = (event: Event) => {
      if (openRef.current) {
        const popover = popoverRef.current
        if (popover && event.target instanceof Node && popover.contains(event.target)) return
        close()
      }
      if (insideRoot(event.target)) selecting = true
    }
    const onPointerUp = (event: Event) => {
      selecting = false
      if (!insideRoot(event.target)) return
      const target = event.target instanceof Element ? event.target : null
      if (target && !target.closest('.bubble')) return
      readSelection()
      scheduleRead()
    }
    const onSelectionChange = () => {
      if (selecting || openRef.current) return
      scheduleRead()
    }
    const onKeyUp = () => {
      if (openRef.current) return
      scheduleRead()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('mouseup', onPointerUp, true)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.cancelAnimationFrame(scheduled)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('mouseup', onPointerUp, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('keyup', onKeyUp, true)
    }
  }, [enabled, rootRef, readSelection, close])

  useEffect(() => {
    if (!pending) return
    if (editing) inputRef.current?.focus({ preventScroll: true })
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault()
        event.stopPropagation()
        close()
        window.getSelection()?.removeAllRanges()
      } else if (
        !editing &&
        event.key === 'Tab' &&
        !event.shiftKey &&
        !popoverRef.current?.contains(document.activeElement)
      ) {
        event.preventDefault()
        popoverRef.current?.querySelector('button')?.focus()
      }
    }
    const changed = () => {
      if (
        !editing &&
        window.getSelection()?.isCollapsed &&
        !popoverRef.current?.contains(document.activeElement)
      )
        close()
    }
    document.addEventListener('keydown', keyDown, true)
    document.addEventListener('selectionchange', changed)
    return () => {
      document.removeEventListener('keydown', keyDown, true)
      document.removeEventListener('selectionchange', changed)
    }
  }, [pending, editing, close])

  const tooLong = pending !== null && pending.quote.length > COMMENT_QUOTE_MAX
  const full = pending?.full === true

  useLayoutEffect(() => {
    if (!pending) return
    const update = () => {
      const next = placePopover(pending, popoverRef.current, editing)
      setPosition((current) =>
        current &&
        current.left === next.left &&
        current.top === next.top &&
        current.placement === next.placement
          ? current
          : next,
      )
    }
    update()
    window.addEventListener('resize', update)
    const scroll = (e: Event) => {
      if (e.target instanceof Node && popoverRef.current?.contains(e.target)) return
      const edge = pending.range.getBoundingClientRect()
      const root = rootRef.current?.getBoundingClientRect()
      if (!editing && root && (edge.top > root.bottom || edge.bottom < root.top)) close()
      else update()
    }
    window.addEventListener('scroll', scroll, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [pending, tooLong, full, editing, close, rootRef])

  if (!enabled || !pending) return null

  const canSave = !tooLong && !full
  const hint = tooLong
    ? t('chat.comments.tooLong', { max: COMMENT_QUOTE_MAX })
    : full
      ? t('chat.comments.limitReached', { max: MESSAGE_COMMENTS_MAX })
      : null
  const save = () => {
    if (!canSave) return
    const trimmed = comment.trim()
    onAdd({
      source: pending.source,
      quote: pending.quote,
      ...(trimmed ? { comment: trimmed } : {}),
      occurrence: pending.occurrence,
      sender: pending.sender,
    })
    close()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      if (isImeComposing(event.nativeEvent)) return
      event.preventDefault()
      event.stopPropagation()
      save()
    }
  }
  const style = {
    left: position?.left ?? 0,
    top: position?.top ?? 0,
    '--accent': pending.accent,
    '--on-accent': pending.ink,
  }
  return createPortal(
    <div
      ref={popoverRef}
      className={editing ? 'comment-popover' : 'comment-anchor'}
      data-comment-popover=""
      data-placement={position?.placement ?? 'below'}
      role={editing ? 'dialog' : undefined}
      aria-label={editing ? t('chat.comments.popoverLabel') : undefined}
      style={style}
    >
      {!editing ? (
        <button
          type="button"
          className="comment-trigger"
          aria-label={t('chat.comments.popoverLabel')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setEditing(true)}
        >
          <Icon name="sparkles" size={14} />
        </button>
      ) : (
        <>
          <div className="comment-popover-quote">{pending.quote}</div>
          <div className="comment-popover-row">
            <input
              ref={inputRef}
              className="comment-popover-input"
              type="text"
              value={comment}
              placeholder={t('chat.comments.inputPlaceholder')}
              aria-label={t('chat.comments.inputLabel')}
              maxLength={COMMENT_TEXT_MAX}
              onChange={(event) => setComment(event.target.value.slice(0, COMMENT_TEXT_MAX))}
              onKeyDown={onKeyDown}
            />
            <button
              type="button"
              className="comment-popover-save"
              aria-label={t('chat.comments.save')}
              disabled={!canSave}
              onClick={save}
            >
              <Icon name="check" size={16} />
            </button>
          </div>
          {hint && (
            <p className="comment-popover-hint" role="status">
              {hint}
            </p>
          )}
        </>
      )}
    </div>,
    document.body,
  )
}
