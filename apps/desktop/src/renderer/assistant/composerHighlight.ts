import { mentionColor, type BotAppearanceMap } from '../../shared/bot-appearance'
import type { TeamMemberName } from '../../shared/teamRouting'
import { tokenizeTeamMentions } from './teamMentions'

export type MentionHighlight = {
  color: string
  start: number
  end: number
}

const TEAM_COLOR = 'var(--accent-text)'

export function supportsMentionHighlights(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    CSS !== null &&
    'highlights' in CSS &&
    typeof Highlight === 'function'
  )
}

export function mentionHighlights(
  text: string,
  members: readonly TeamMemberName[],
  teams: readonly TeamMemberName[],
  appearances: BotAppearanceMap,
): MentionHighlight[] {
  if (!text) return []
  const highlights: MentionHighlight[] = []
  let offset = 0
  for (const segment of tokenizeTeamMentions(text, members, teams)) {
    const start = offset
    offset += segment.text.length
    if (segment.kind !== 'mention') continue
    highlights.push({
      start,
      end: offset,
      color:
        segment.target === 'team'
          ? TEAM_COLOR
          : mentionColor(segment.agentId, segment.displayName, appearances[segment.agentId]),
    })
  }
  return highlights
}

type RuleSheet = {
  style: HTMLStyleElement
  rules: Map<string, string>
}

const sheets = new WeakMap<Document, RuleSheet>()

function syncSheet(sheet: RuleSheet): void {
  sheet.style.textContent = [...sheet.rules]
    .map(
      ([name, color]) =>
        `::highlight(${name}) { color: oklch(from ${color} var(--mention-lightness) c h); }`,
    )
    .join('\n')
}

function addRule(doc: Document, name: string, color: string): void {
  let sheet = sheets.get(doc)
  if (!sheet) {
    const style = doc.createElement('style')
    style.dataset.classifyComposerHighlights = ''
    doc.head.append(style)
    sheet = { style, rules: new Map() }
    sheets.set(doc, sheet)
  }
  if (sheet.rules.get(name) === color) return
  sheet.rules.set(name, color)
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

let ownerCount = 0

export function nextMentionHighlightOwner(): string {
  ownerCount += 1
  return `classify-composer-mention-${String(ownerCount)}`
}

export function applyMentionHighlights(
  owner: string,
  node: Text,
  highlights: readonly MentionHighlight[],
): () => void {
  if (!supportsMentionHighlights()) return () => undefined
  const doc = node.ownerDocument
  const registry = CSS.highlights
  const grouped = new Map<string, Range[]>()
  for (const highlight of highlights) {
    if (highlight.start >= highlight.end || highlight.end > node.data.length) continue
    const range = doc.createRange()
    range.setStart(node, highlight.start)
    range.setEnd(node, highlight.end)
    const ranges = grouped.get(highlight.color)
    if (ranges) ranges.push(range)
    else grouped.set(highlight.color, [range])
  }
  const names: string[] = []
  let index = 0
  for (const [color, ranges] of grouped) {
    const name = `${owner}-${String(index)}`
    index += 1
    registry.set(name, new Highlight(...ranges))
    addRule(doc, name, color)
    names.push(name)
  }
  return () => {
    for (const name of names) {
      registry.delete(name)
      removeRule(doc, name)
    }
  }
}
