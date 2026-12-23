import type { FindMatch } from './chatFind'

export const CHAT_FIND_ACTIVE_PREFIX = 'chat-find-active-'
export const CHAT_FIND_MATCH_PREFIX = 'chat-find-match-'

const SKIP_ANCESTOR =
  'button, script, style, .attachment-list, .attachment-card, [aria-hidden="true"]'

export function supportsChatFindHighlights(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    CSS !== null &&
    'highlights' in CSS &&
    typeof Highlight === 'function'
  )
}

let ownerCount = 0

export function nextChatFindOwner(): string {
  ownerCount += 1
  return String(ownerCount)
}

function escapeSelector(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/["\\]/g, '\\$&')
}

function messageElement(root: HTMLElement, match: FindMatch): HTMLElement | null {
  const id = escapeSelector(match.messageId)
  const key = escapeSelector(match.itemKey)
  return root.querySelector<HTMLElement>(`[data-message-id="${id}"], [data-find-id="${key}"]`)
}

function rangesInMessage(element: HTMLElement, query: string): Range[] {
  const doc = element.ownerDocument
  const content = element.querySelector('.bubble') ?? element
  const walker = doc.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  const parts: { node: Text; start: number; end: number }[] = []
  let combined = ''
  let current: Node | null = null
  while ((current = walker.nextNode())) {
    const node = current as Text
    const value = node.data
    if (!value) continue
    const parent = node.parentElement
    if (parent?.closest(SKIP_ANCESTOR)) continue
    const start = combined.length
    combined += value
    parts.push({ node, start, end: combined.length })
  }
  if (!combined || !query) return []
  const haystack = combined.toLowerCase()
  const needle = query.toLowerCase()
  if (!needle) return []
  const ranges: Range[] = []
  let from = 0
  while (from <= haystack.length - needle.length) {
    const start = haystack.indexOf(needle, from)
    if (start < 0) break
    const end = start + needle.length
    const startPart = parts.find((part) => start >= part.start && start < part.end)
    const endPart = parts.find((part) => end > part.start && end <= part.end)
    if (startPart && endPart) {
      const range = doc.createRange()
      range.setStart(startPart.node, start - startPart.start)
      range.setEnd(endPart.node, end - endPart.start)
      ranges.push(range)
    }
    from = start + Math.max(needle.length, 1)
  }
  return ranges
}

type RuleSheet = {
  style: HTMLStyleElement
  rules: Map<string, string>
}

const sheets = new WeakMap<Document, RuleSheet>()

function syncSheet(sheet: RuleSheet): void {
  sheet.style.textContent = [...sheet.rules.values()].join('\n')
}

function addRule(doc: Document, name: string, rule: string): void {
  let sheet = sheets.get(doc)
  if (!sheet) {
    const style = doc.createElement('style')
    style.dataset.classifyChatFind = ''
    doc.head.append(style)
    sheet = { style, rules: new Map() }
    sheets.set(doc, sheet)
  }
  if (sheet.rules.get(name) === rule) return
  sheet.rules.set(name, rule)
  syncSheet(sheet)
}

function removeRule(doc: Document, name: string): void {
  const sheet = sheets.get(doc)
  if (!sheet) return
  sheet.rules.delete(name)
  if (sheet.rules.size === 0) {
    sheet.style.remove()
    sheets.delete(doc)
    return
  }
  syncSheet(sheet)
}

export type ChatFindHighlightInput = {
  readonly owner: string
  readonly doc: Document
  readonly root: HTMLElement
  readonly query: string
  readonly matches: readonly FindMatch[]
  readonly activeKey: string | null
}

export function applyChatFindHighlights(input: ChatFindHighlightInput): () => void {
  const { owner, doc, root, query, matches, activeKey } = input
  const activeName = `${CHAT_FIND_ACTIVE_PREFIX}${owner}`
  const matchName = `${CHAT_FIND_MATCH_PREFIX}${owner}`
  if (!supportsChatFindHighlights() || !query || matches.length === 0) {
    return () => undefined
  }
  const registry = CSS.highlights
  const activeRanges: Range[] = []
  const matchRanges: Range[] = []
  const byMessage = new Map<string, Range[] | null>()
  for (const match of matches) {
    let ranges = byMessage.get(match.messageId)
    if (ranges === undefined) {
      const element = messageElement(root, match)
      ranges = element ? rangesInMessage(element, query) : null
      byMessage.set(match.messageId, ranges)
    }
    const range = ranges?.[match.ordinal]
    if (!range) continue
    if (match.key === activeKey) activeRanges.push(range)
    else matchRanges.push(range)
  }

  if (activeRanges.length > 0) {
    registry.set(activeName, new Highlight(...activeRanges))
    addRule(
      doc,
      activeName,
      `::highlight(${activeName}) { background-color: var(--chat-find-highlight-active-bg); color: var(--chat-find-highlight-active-text); }`,
    )
  } else {
    registry.delete(activeName)
    removeRule(doc, activeName)
  }
  if (matchRanges.length > 0) {
    registry.set(matchName, new Highlight(...matchRanges))
    addRule(
      doc,
      matchName,
      `::highlight(${matchName}) { background-color: var(--chat-find-highlight-bg); }`,
    )
  } else {
    registry.delete(matchName)
    removeRule(doc, matchName)
  }

  return () => {
    registry.delete(activeName)
    registry.delete(matchName)
    removeRule(doc, activeName)
    removeRule(doc, matchName)
  }
}
