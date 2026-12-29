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
import { useT } from '../i18n'
import { isImeComposing } from './escapeStop'
import { EXCLUDED_SELECTION_SELECTOR, quoteFromSelection } from './commentSelection'

type SelectionRect = {
  top: number
  bottom: number
  left: number
  width: number
  height: number
}

type Pending = {
  source: string
  quote: string
  occurrence: number
  sender: string | null
  rect: SelectionRect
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

function placePopover(pending: Pending, element: HTMLElement | null): Position {
  const width = element?.offsetWidth || POPOVER_FALLBACK_WIDTH
  const height = element?.offsetHeight || POPOVER_FALLBACK_HEIGHT
  const viewportWidth = window.innerWidth || 1024
  const viewportHeight = window.innerHeight || 768
  let placement: Position['placement'] = 'below'
  let top = pending.rect.bottom + POPOVER_GAP
  if (
    top + height > viewportHeight - POPOVER_MARGIN &&
    pending.rect.top - POPOVER_GAP - height >= POPOVER_MARGIN
  ) {
    placement = 'above'
    top = pending.rect.top - POPOVER_GAP - height
  }
  top = Math.min(
    Math.max(POPOVER_MARGIN, top),
    Math.max(POPOVER_MARGIN, viewportHeight - POPOVER_MARGIN - height),
  )
  const centered = pending.rect.left + pending.rect.width / 2 - width / 2
  const left = Math.min(
    Math.max(POPOVER_MARGIN, centered),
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
  const [comment, setComment] = useState('')
  const [position, setPosition] = useState<Position | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const openRef = useRef(false)

  const close = useCallback(() => {
    openRef.current = false
    setPending(null)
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
    const rect = range.getBoundingClientRect()
    const rects = range.getClientRects?.()
    const box = rect.height > 0 || rect.width > 0 ? rect : (rects?.[0] ?? rect)
    openRef.current = true
    setComment('')
    setPosition(null)
    setPending({
      source,
      quote: selected.quote,
      occurrence: selected.occurrence,
      sender: resolveSender(source),
      rect: {
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        width: box.width,
        height: box.height,
      },
      full: commentCount() >= MESSAGE_COMMENTS_MAX,
    })
  }, [enabled, rootRef, resolveSender, commentCount])

  if (!enabled && pending !== null) {
    setPending(null)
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
    if (pending) inputRef.current?.focus()
  }, [pending])

  const tooLong = pending !== null && pending.quote.length > COMMENT_QUOTE_MAX
  const full = pending?.full === true

  useLayoutEffect(() => {
    if (!pending) return
    const update = () => {
      const next = placePopover(pending, popoverRef.current)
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
    return () => window.removeEventListener('resize', update)
  }, [pending, tooLong, full])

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
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  const style = position
    ? { left: position.left, top: position.top }
    : { left: pending.rect.left, top: pending.rect.bottom + POPOVER_GAP }
  return createPortal(
    <div
      ref={popoverRef}
      className="comment-popover"
      data-comment-popover=""
      data-placement={position?.placement ?? 'below'}
      role="dialog"
      aria-label={t('chat.comments.popoverLabel')}
      style={style}
    >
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
        <button type="button" className="comment-popover-save" disabled={!canSave} onClick={save}>
          {t('chat.comments.save')}
        </button>
      </div>
      {hint && (
        <p className="comment-popover-hint" role="status">
          {hint}
        </p>
      )}
    </div>,
    document.body,
  )
}
