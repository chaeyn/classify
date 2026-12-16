export type RowAnchor = {
  key: string
  viewportOffset: number
  offsetTop: number
}

type HoldInput = {
  grew: number
  measuredTop: number
  scrollTop: number
  measuredOffset: number | null
  anchorOffsetTop: number | null
  allowGrowthFallback: boolean
}

const SLOP_PX = 1

export function heldScrollTop(input: HoldInput): number | null {
  if (input.measuredOffset !== null && input.anchorOffsetTop !== null) {
    const rowShift = input.anchorOffsetTop - input.measuredOffset
    const next = input.measuredTop + rowShift
    const rowMoved = Math.abs(rowShift) >= SLOP_PX
    const userMoved = Math.abs(input.scrollTop - input.measuredTop) >= SLOP_PX
    if (!rowMoved && userMoved) return null
    if (Math.abs(next - input.scrollTop) < SLOP_PX) return null
    return next
  }
  if (!input.allowGrowthFallback || input.grew <= 0) return null
  if (Math.abs(input.scrollTop - input.measuredTop - input.grew) < SLOP_PX) return null
  return input.scrollTop + input.grew
}

export const SCROLL_SETTLE_MS = 120

export function chunkWaitMs(sinceUserScrollMs: number, following: boolean): number {
  if (following || sinceUserScrollMs >= SCROLL_SETTLE_MS) return 0
  return SCROLL_SETTLE_MS - sinceUserScrollMs
}

function threadRows(scroller: HTMLElement): HTMLElement[] {
  const thread = scroller.querySelector('.thread')
  if (!thread) return []
  return Array.from(thread.children).filter(
    (node): node is HTMLElement => node instanceof HTMLElement,
  )
}

function rowAnchorKey(element: HTMLElement): string | null {
  if (element.dataset.messageId) return element.dataset.messageId
  if (element.dataset.workKey) return `work:${element.dataset.workKey}`
  if (element.dataset.divider) return `divider:${element.dataset.divider}`
  if (element.classList.contains('history-older')) return 'history-older'
  if (element.classList.contains('history-start')) return 'history-start'
  if (element.classList.contains('day-stamp')) return `day:${element.textContent ?? ''}`
  if (element.classList.contains('system-line')) return `system:${element.textContent ?? ''}`
  return null
}

export function measureRow(scroller: HTMLElement, row: HTMLElement): RowAnchor | null {
  const key = rowAnchorKey(row)
  if (!key) return null
  const offsetTop = row.offsetTop
  return { key, viewportOffset: offsetTop - scroller.scrollTop, offsetTop }
}

function rowUnderPointer(scroller: HTMLElement, clientY: number | null): HTMLElement | null {
  const rect = scroller.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  if (typeof document.elementsFromPoint !== 'function') return null
  const y =
    clientY !== null && clientY >= rect.top && clientY <= rect.bottom
      ? clientY
      : rect.top + rect.height / 2
  const x = rect.left + rect.width / 2
  for (const hit of document.elementsFromPoint(x, y)) {
    if (!(hit instanceof Element)) continue
    const row = hit.closest<HTMLElement>('.thread > *')
    if (!row || !scroller.contains(row) || row.getBoundingClientRect().height <= 0) continue
    return row
  }
  return null
}

function rowIsVisible(row: HTMLElement, scrollTop: number): boolean {
  if (row.offsetHeight > 0) return row.offsetTop + row.offsetHeight > scrollTop
  return row.offsetTop >= scrollTop
}

export function captureAnchor(
  scroller: HTMLElement,
  clientY: number | null = null,
): RowAnchor | null {
  const pointed = rowUnderPointer(scroller, clientY)
  if (pointed) return measureRow(scroller, pointed)
  if (scroller.getBoundingClientRect().height > 0) return null
  const scrollTop = scroller.scrollTop
  for (const row of threadRows(scroller)) {
    if (!rowIsVisible(row, scrollTop)) continue
    const measured = measureRow(scroller, row)
    if (measured) return measured
  }
  return null
}

function rowForKey(scroller: HTMLElement, key: string): HTMLElement | null {
  const thread = scroller.querySelector('.thread')
  if (!thread) return null
  if (key.startsWith('divider:')) {
    const name = CSS.escape(key.slice('divider:'.length))
    return thread.querySelector<HTMLElement>(`[data-divider="${name}"]`)
  }
  if (key.startsWith('work:')) {
    return thread.querySelector<HTMLElement>(`[data-work-key="${CSS.escape(key.slice(5))}"]`)
  }
  if (key === 'history-older') return thread.querySelector<HTMLElement>('.history-older')
  if (key === 'history-start') return thread.querySelector<HTMLElement>('.history-start')
  const message = thread.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(key)}"]`)
  if (message) return message
  for (const row of thread.querySelectorAll<HTMLElement>('.day-stamp, .system-line')) {
    if (rowAnchorKey(row) === key) return row
  }
  return null
}

function anchorOffsetTop(scroller: HTMLElement, key: string): number | null {
  return rowForKey(scroller, key)?.offsetTop ?? null
}

export function remeasureAnchor(scroller: HTMLElement, anchor: RowAnchor): RowAnchor | null {
  const row = rowForKey(scroller, anchor.key)
  if (!row) return null
  const offsetTop = row.offsetTop
  return { key: anchor.key, viewportOffset: offsetTop - scroller.scrollTop, offsetTop }
}

export function correctionFor(
  scroller: HTMLElement,
  before: { scrollTop: number; scrollHeight: number },
  anchor: RowAnchor | null,
  allowGrowthFallback: boolean,
): number | null {
  const measuredTop = before.scrollTop
  const measuredHeight = before.scrollHeight
  const measuredOffset = anchor?.offsetTop ?? null
  const grew = scroller.scrollHeight - measuredHeight
  return heldScrollTop({
    grew,
    measuredTop,
    scrollTop: scroller.scrollTop,
    measuredOffset,
    anchorOffsetTop: anchor ? anchorOffsetTop(scroller, anchor.key) : null,
    allowGrowthFallback,
  })
}
