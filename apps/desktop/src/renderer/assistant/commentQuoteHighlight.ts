import {
  addHighlightRule,
  rangesInMessage,
  removeHighlightRule,
  supportsHighlights,
} from './chatFindHighlight'

export const COMMENT_QUOTE_HIGHLIGHT_PREFIX = 'chat-comment-quote-'

let ownerCount = 0

export function nextCommentQuoteOwner(): string {
  ownerCount += 1
  return String(ownerCount)
}

export function chooseQuoteRange(
  element: HTMLElement,
  quote: string,
  occurrence: number,
): Range | null {
  const exact = rangesInMessage(element, quote, true)
  if (exact.length > 0) return exact[occurrence] ?? exact[0] ?? null
  return rangesInMessage(element, quote, false)[0] ?? null
}

export function applyCommentQuoteHighlight(input: {
  owner: string
  doc: Document
  element: HTMLElement
  quote: string
  occurrence: number
}): (() => void) | null {
  const { owner, doc, element, quote, occurrence } = input
  if (!supportsHighlights() || !quote) return null
  const range = chooseQuoteRange(element, quote, occurrence)
  if (!range) return null
  const name = `${COMMENT_QUOTE_HIGHLIGHT_PREFIX}${owner}`
  const registry = CSS.highlights
  registry.set(name, new Highlight(range))
  addHighlightRule(
    doc,
    name,
    `::highlight(${name}) { background-color: var(--comment-quote-highlight-bg); }`,
  )
  return () => {
    registry.delete(name)
    removeHighlightRule(doc, name)
  }
}
