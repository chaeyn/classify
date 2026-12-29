import { collectBubbleText, type TextPart } from './chatFindHighlight'

export const EXCLUDED_SELECTION_SELECTOR =
  'button, .message-actions, .attachment-list, .attachment-card, input, textarea, [contenteditable]'

function boundaryOffset(
  container: Node,
  offset: number,
  parts: readonly TextPart[],
  combinedLength: number,
): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    const part = parts.find((candidate) => candidate.node === container)
    return part ? part.start + Math.min(offset, part.node.data.length) : null
  }
  const doc = container.ownerDocument
  if (!doc) return combinedLength
  const boundary = doc.createRange()
  boundary.setStart(container, offset)
  boundary.collapse(true)
  for (const part of parts) {
    if (boundary.comparePoint(part.node, 0) >= 0) return part.start
  }
  return combinedLength
}

function countOccurrences(text: string, query: string): number {
  if (!query || !text) return 0
  let count = 0
  let from = 0
  while (from <= text.length - query.length) {
    const at = text.indexOf(query, from)
    if (at < 0) break
    count += 1
    from = at + query.length
  }
  return count
}

export function quoteFromSelection(
  bubble: HTMLElement,
  range: Range,
  selectedText: string,
): { quote: string; occurrence: number } | null {
  const selected = selectedText.trim()
  if (!selected) return null
  const { combined, parts } = collectBubbleText(bubble)
  if (!combined) return null
  const start = boundaryOffset(range.startContainer, range.startOffset, parts, combined.length)
  const end = boundaryOffset(range.endContainer, range.endOffset, parts, combined.length)
  if (start === null || end === null || end <= start) return null
  const raw = combined.slice(start, end)
  const quote = raw.trim()
  if (!quote || quote.replace(/\s+/g, '') !== selected.replace(/\s+/g, '')) return null
  const leading = raw.length - raw.trimStart().length
  return {
    quote,
    occurrence: countOccurrences(combined.slice(0, start + leading), quote),
  }
}

export function commentExcerpt(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}
