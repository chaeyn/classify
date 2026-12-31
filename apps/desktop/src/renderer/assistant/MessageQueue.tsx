import * as Collapsible from '@radix-ui/react-collapsible'
import {
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useT } from '../i18n'
import { isImeComposing } from './escapeStop'
import { Icon } from './icons'
import type { QueueAction, QueuedMessage } from '../../shared/assistant'
import { IconButton } from './ui'

type Props = {
  items: readonly QueuedMessage[]
  names?: Readonly<Record<string, string>>
  onAction(action: QueueAction): void
}

function QueueRow({
  item,
  waitingFor,
  index,
  total,
  dragFromRef,
  onEdit,
  onRemove,
  onMove,
  onReorder,
  onSendNow,
}: {
  item: QueuedMessage
  waitingFor: string | null
  index: number
  total: number
  dragFromRef: RefObject<number | null>
  onEdit(text: string): void
  onRemove(): void
  onMove(delta: -1 | 1, pointer?: boolean): void
  onReorder(from: number, to: number): void
  onSendNow(): void
}) {
  const t = useT()
  const rowRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const editing = draft !== null
  const value = draft ?? item.text

  useLayoutEffect(() => {
    const element = textRef.current
    if (!element) return
    const fit = () => {
      element.style.height = 'auto'
      element.style.height = String(element.scrollHeight) + 'px'
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    let width = element.offsetWidth
    const observer = new ResizeObserver(() => {
      if (width === element.offsetWidth) return
      width = element.offsetWidth
      fit()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [value])

  useLayoutEffect(() => {
    const element = textRef.current
    if (!element) return
    if (editing) {
      element.focus()
      element.setSelectionRange(element.value.length, element.value.length)
      const activity = element.closest('.composer-activity')
      if (!activity || typeof ResizeObserver === 'undefined') return
      const reveal = () => {
        if (document.activeElement === element) {
          const bounds = activity.getBoundingClientRect()
          const row = (rowRef.current ?? element).getBoundingClientRect()
          const top =
            bounds.top + (activity.querySelector('.message-queue-header')?.clientHeight ?? 0)
          if (row.top < top || row.bottom > bounds.bottom) {
            activity.scrollTop += row.top - top - (bounds.bottom - top - row.height) / 2
          }
        }
      }
      const observer = new ResizeObserver(reveal)
      observer.observe(activity)
      observer.observe(element)
      return () => observer.disconnect()
    } else if (document.activeElement === element) {
      rowRef.current?.focus()
    }
  }, [editing])

  const startEditing = () => {
    if (!editing && waitingFor === null) setDraft(item.text)
  }

  const finishEditing = (save: boolean) => {
    if (draft === null) return
    if (save && draft.trim() && draft !== item.text) onEdit(draft)
    setDraft(null)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'ArrowUp' && !event.altKey) {
      event.preventDefault()
      onMove(-1)
    } else if (event.key === 'ArrowDown' && !event.altKey) {
      event.preventDefault()
      onMove(1)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      onRemove()
    }
  }

  const onDragStart = (event: DragEvent<HTMLButtonElement>) => {
    dragFromRef.current = index
    event.currentTarget.closest('.message-queue-item')?.setAttribute('data-dragging', 'true')
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.turnId)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }

  const clearDragging = (event: DragEvent) => {
    event.currentTarget.closest('.message-queue-item')?.removeAttribute('data-dragging')
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const from = dragFromRef.current
    dragFromRef.current = null
    clearDragging(event)
    if (from === null || from === index) return
    onReorder(from, index)
  }

  const text = (
    <textarea
      ref={textRef}
      className="message-queue-text"
      rows={1}
      value={value}
      readOnly={!editing}
      tabIndex={editing ? 0 : -1}
      data-editing={editing || undefined}
      aria-label={t('composer.queue.edit', { index: index + 1 })}
      onClick={startEditing}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finishEditing(true)}
      onKeyDown={(event) => {
        if (!editing || isImeComposing(event.nativeEvent)) return
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          finishEditing(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          finishEditing(false)
        }
      }}
    />
  )

  return (
    <div
      ref={rowRef}
      className="message-queue-item"
      data-waiting={waitingFor === null ? undefined : true}
      role="option"
      aria-selected="false"
      aria-label={t('composer.queue.item', { index: index + 1, total })}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={clearDragging}
    >
      <button
        type="button"
        className="message-queue-handle"
        aria-label={t('composer.queue.reorder', { index: index + 1 })}
        draggable
        onDragStart={onDragStart}
      >
        <Icon name="grip" size={14} />
      </button>
      {waitingFor === null && !item.replyTo ? (
        text
      ) : (
        <div className="message-queue-body">
          {waitingFor !== null && (
            <span className="message-queue-waiting">
              {t('composer.queue.waitingFor', { name: waitingFor })}
            </span>
          )}
          {item.replyTo && (
            <span className="message-queue-waiting">
              {item.replyTo.sender && t('composer.replyingTo', { name: item.replyTo.sender })}
              {item.replyTo.sender && item.replyTo.text && ' · '}
              {item.replyTo.text}
            </span>
          )}
          {text}
        </div>
      )}
      <div className="message-queue-actions">
        <IconButton
          label={t('composer.queue.moveUp')}
          icon="chevronUp"
          iconSize={14}
          size="sm"
          disabled={index === 0}
          onClick={(event) => onMove(-1, event.detail > 0)}
        />
        <IconButton
          label={t('composer.queue.moveDown')}
          icon="chevronDown"
          iconSize={14}
          size="sm"
          disabled={index >= total - 1}
          onClick={(event) => onMove(1, event.detail > 0)}
        />
        <button type="button" className="message-queue-send-now" onClick={onSendNow}>
          {t('composer.queue.sendNow')}
        </button>
        {waitingFor === null && (
          <IconButton
            label={t('composer.queue.edit', { index: index + 1 })}
            icon="edit"
            iconSize={14}
            size="sm"
            onMouseDown={(event) => event.preventDefault()}
            onClick={startEditing}
          />
        )}
        <IconButton
          label={
            waitingFor === null
              ? t('composer.queue.remove')
              : t('composer.queue.cancelFor', { name: waitingFor })
          }
          icon="close"
          iconSize={12}
          size="sm"
          onClick={onRemove}
        />
      </div>
    </div>
  )
}

export function MessageQueue({ items: queue, names, onAction }: Props): ReactNode {
  const t = useT()
  const dragFromRef = useRef<number | null>(null)
  const [pointerToggle, setPointerToggle] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const savedScroll = useRef<number | null>(null)
  const restoreList = () => {
    const activity = list.current?.closest('.composer-activity')
    if (activity && savedScroll.current !== null) {
      activity.scrollTop = savedScroll.current
      savedScroll.current = null
    }
  }
  const positions = useRef<Map<Element, number> | null>(null)
  useLayoutEffect(() => {
    const previous = positions.current
    if (!previous || !list.current) return
    positions.current = null
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const style = getComputedStyle(list.current)
    const duration = parseFloat(style.getPropertyValue('--duration')) * 1000
    const easing = style.getPropertyValue('--easing-out').trim()
    if (!duration || !easing) return
    for (const [row, top] of previous) {
      if (!row.isConnected) continue
      const delta = top - row.getBoundingClientRect().top
      if (delta)
        row.animate?.([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }], {
          duration,
          easing,
        })
    }
  }, [queue])
  if (queue.length === 0) return null
  const own = queue.filter((item) => !item.waitingFor).length
  const move = (from: number, to: number, pointer = true) => {
    const moved = queue[from]
    if (moved && to >= 0 && to < queue.length && to !== from) {
      positions.current =
        pointer && list.current
          ? new Map(
              Array.from(list.current.children, (row) => [row, row.getBoundingClientRect().top]),
            )
          : null
      onAction({ kind: 'move', turnId: moved.turnId, index: to })
    }
  }

  return (
    <Collapsible.Root
      defaultOpen
      className="message-queue"
      data-testid="message-queue"
      data-pointer-toggle={pointerToggle || undefined}
    >
      <Collapsible.Trigger
        className="message-queue-header"
        onClick={(event) => {
          setPointerToggle(event.detail > 0)
          const activity = event.currentTarget.closest('.composer-activity')
          if (event.currentTarget.getAttribute('aria-expanded') === 'true') {
            savedScroll.current = activity?.scrollTop ?? null
          } else {
            requestAnimationFrame(() => {
              if (!list.current?.parentElement?.getAnimations?.().length) restoreList()
            })
          }
        }}
      >
        <span className="message-queue-title">
          {own > 0
            ? t('composer.queue.count', { count: own })
            : t('composer.queue.waitingCount', { count: queue.length })}
        </span>
        {own === 0 && <span className="message-queue-hint">{t('composer.queue.waitingHint')}</span>}
        <Icon name="chevronRight" size={12} />
      </Collapsible.Trigger>
      <Collapsible.Content
        className="message-queue-content"
        onAnimationEnd={(event) => {
          if (event.currentTarget === event.target && event.currentTarget.dataset.state === 'open')
            restoreList()
        }}
      >
        <div
          ref={list}
          className="message-queue-list"
          role="listbox"
          aria-label={t('composer.queue.label')}
        >
          {queue.map((item, index) => (
            <QueueRow
              key={item.waitingFor ? item.turnId : item.messageId}
              item={item}
              waitingFor={item.waitingFor ? (names?.[item.waitingFor] ?? item.waitingFor) : null}
              index={index}
              total={queue.length}
              dragFromRef={dragFromRef}
              onEdit={(text) => onAction({ kind: 'edit', turnId: item.turnId, text })}
              onRemove={() => onAction({ kind: 'remove', turnId: item.turnId })}
              onMove={(delta, pointer = false) => move(index, index + delta, pointer)}
              onReorder={move}
              onSendNow={() => onAction({ kind: 'send-now', turnId: item.turnId })}
            />
          ))}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  )
}
