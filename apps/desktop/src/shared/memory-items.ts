import { MEMORY_FACTS_SOFT_CAP_CHARS, MEMORY_RECALL_ROOM_CHARS } from './memory-layout'

interface MemoryItem {
  readonly index: number
  readonly text: string
  readonly date: string | null
  readonly superseded: boolean
  readonly raw: string
  readonly firstLine: number
  readonly lastLine: number
}

export interface ActiveFactItem extends MemoryItem {
  readonly fits: boolean
}

interface SupersededFactItem {
  readonly index: number
  readonly text: string
  readonly asOf: string | null
  readonly supersededDate: string | null
  readonly replacedBy: string | null
  readonly raw: string
  readonly firstLine: number
  readonly lastLine: number
  readonly source: 'superseded' | 'facts'
}

const MEMORY_ITEM_TEXT_CAP = 240

const HEADING = /^\s{0,3}#{1,6}(\s|$)/
const MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/
const AS_OF = /\s*\(as of (\d{4}-\d{2}-\d{2})\)\s*$/i
const LEADING_DATE = /^\[(\d{4}-\d{2}-\d{2})\]\s*/
const SUPERSEDED = /\(superseded\b/i
const SUPERSEDED_CLAUSE = /\s*\(superseded(?:\s+(\d{4}-\d{2}-\d{2}))?(?::\s*([^]*))?\)\s*$/i
const STRUCK = /^~~(.+)~~$/s
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  )
}

export function parseItems(source: string): MemoryItem[] {
  const lines = source.split('\n')
  const items: MemoryItem[] = []
  let open: { first: number; last: number; list: boolean } | null = null
  const close = (): void => {
    if (open === null) return
    items.push(itemOf(items.length, lines, open.first, open.last))
    open = null
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim().length === 0 || HEADING.test(line)) {
      close()
      continue
    }
    const current: { first: number; last: number; list: boolean } | null = open
    if (current !== null && current.list && /^\s+/.test(line) && !MARKER.test(line)) {
      current.last = index
      continue
    }
    close()
    open = { first: index, last: index, list: MARKER.test(line) }
  }
  close()
  return items
}

function stripDates(input: string): { readonly text: string; readonly date: string | null } {
  const tail = AS_OF.exec(input)
  if (tail !== null) {
    return { text: input.slice(0, tail.index).trim(), date: tail[1] ?? null }
  }
  const head = LEADING_DATE.exec(input)
  if (head !== null) {
    return { text: input.slice(head[0].length).trim(), date: head[1] ?? null }
  }
  return { text: input, date: null }
}

function bodyOf(raw: string): string {
  return raw
    .split('\n')
    .map((line, at) => (at === 0 ? line.replace(MARKER, '') : line.trim()))
    .join(' ')
    .trim()
}

function itemOf(index: number, lines: readonly string[], first: number, last: number): MemoryItem {
  const raw = lines.slice(first, last + 1).join('\n')
  const body = bodyOf(raw)
  const superseded = SUPERSEDED.test(body) || STRUCK.test(body)
  const { text, date } = stripDates(body)
  return { index, text, date, superseded, raw, firstLine: first, lastLine: last }
}

export function activeItems(source: string): MemoryItem[] {
  return parseItems(source).filter((item) => !item.superseded)
}

export function activeText(source: string): string {
  const retired = parseItems(source).filter((item) => item.superseded)
  if (retired.length === 0) return source
  return withoutLines(source, retired)
}

function itemKey(text: string): string {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')
}

function formatFactLine(text: string, date: string | null, prefix = '- '): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const suffix = date ? ` (as of ${date})` : ''
  return `${prefix}${clean}${suffix}`
}

function appendLine(source: string, line: string): string {
  if (source.length === 0) return `${line}\n`
  return `${source.endsWith('\n') ? source : `${source}\n`}${line}\n`
}

function newestFirst(items: readonly MemoryItem[]): MemoryItem[] {
  let carried = ''
  const dated = items.map((item) => {
    if (item.date !== null && item.date > carried) carried = item.date
    return { item, date: item.date ?? carried }
  })
  return dated
    .sort((left, right) =>
      left.date === right.date
        ? right.item.index - left.item.index
        : left.date < right.date
          ? 1
          : -1,
    )
    .map((entry) => entry.item)
}

export function listActiveFactItems(
  source: string,
  cap = MEMORY_FACTS_SOFT_CAP_CHARS,
  recallRoom = MEMORY_RECALL_ROOM_CHARS,
): {
  readonly items: readonly ActiveFactItem[]
  readonly overBudget: boolean
  readonly notLoadedCount: number
} {
  const active = activeItems(source)
  const activeSource = activeText(source)
  if (activeSource.length <= cap) {
    return {
      items: active.map((item) => ({ ...item, fits: true })),
      overBudget: false,
      notLoadedCount: 0,
    }
  }
  const cutCap = Math.max(0, cap - recallRoom)
  const kept = new Set<number>()
  let used = 0
  for (const item of newestFirst(active)) {
    const cost = item.raw.length + (kept.size === 0 ? 0 : 1)
    if (used + cost > cutCap) {
      if (kept.size === 0) kept.add(item.index)
      break
    }
    used += cost
    kept.add(item.index)
  }
  const items = active.map((item) => ({ ...item, fits: kept.has(item.index) }))
  const notLoadedCount = items.filter((item) => !item.fits).length
  return { items, overBudget: true, notLoadedCount }
}

function parseSupersededEntry(
  item: MemoryItem,
  source: 'superseded' | 'facts',
): SupersededFactItem {
  let body = bodyOf(item.raw)
  const struck = STRUCK.exec(body)
  if (struck?.[1]) body = struck[1].trim()
  let supersededDate: string | null = null
  let replacedBy: string | null = null
  const clause = SUPERSEDED_CLAUSE.exec(body)
  if (clause !== null) {
    supersededDate = clause[1] ?? null
    const reason = clause[2]?.trim() ?? ''
    replacedBy = reason.length > 0 ? reason : null
    body = body.slice(0, clause.index).trim()
  }
  const { text, date: asOf } = stripDates(body)
  return {
    index: item.index,
    text,
    asOf,
    supersededDate,
    replacedBy,
    raw: item.raw,
    firstLine: item.firstLine,
    lastLine: item.lastLine,
    source,
  }
}

export function listSupersededFactItems(
  supersededSource: string,
  factsSource = '',
): SupersededFactItem[] {
  const fromFile = parseItems(supersededSource)
    .map((item) => parseSupersededEntry(item, 'superseded'))
    .reverse()
  const inline = parseItems(factsSource)
    .filter((item) => item.superseded)
    .map((item) => parseSupersededEntry(item, 'facts'))
    .reverse()
  return [...fromFile, ...inline]
}

export function editFactItem(
  source: string,
  index: number,
  text: string,
  date: string | null,
): string | null {
  const item = parseItems(source).find((candidate) => candidate.index === index)
  if (item === undefined || item.superseded) return null
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length === 0) return null
  const normalizedDate = date === null ? null : date.trim() || null
  if (normalizedDate !== null && !isIsoDate(normalizedDate)) return null
  const lines = source.split('\n')
  const first = lines[item.firstLine] ?? ''
  const prefix = MARKER.exec(first)?.[0] ?? ''
  const replacement = formatFactLine(clean, normalizedDate, prefix)
  return [...lines.slice(0, item.firstLine), replacement, ...lines.slice(item.lastLine + 1)].join(
    '\n',
  )
}

export function deleteFactItem(source: string, index: number): string | null {
  const item = parseItems(source).find(
    (candidate) => candidate.index === index && !candidate.superseded,
  )
  if (item === undefined) return null
  return withoutLines(source, [item])
}

export function retireFactItem(
  factsSource: string,
  supersededSource: string,
  index: number,
  date: string,
  by = '',
): { readonly facts: string; readonly superseded: string; readonly line: string } | null {
  const item = parseItems(factsSource).find((candidate) => candidate.index === index)
  if (item === undefined || item.superseded) return null
  const when = item.date === null ? '' : ` (as of ${item.date})`
  const reason = by.replace(/\s+/g, ' ').trim().slice(0, MEMORY_ITEM_TEXT_CAP)
  const line = `- ${item.text}${when} (superseded ${date}${reason.length === 0 ? '' : `: ${reason}`})`
  return {
    facts: withoutLines(factsSource, [item]),
    superseded: appendLine(supersededSource, line),
    line,
  }
}

export function restoreSupersededItem(
  factsSource: string,
  supersededSource: string,
  target: Pick<SupersededFactItem, 'index' | 'source'>,
): {
  readonly facts: string
  readonly superseded: string
  readonly changedFacts: boolean
  readonly changedSuperseded: boolean
} | null {
  if (target.source === 'superseded') {
    const found = parseItems(supersededSource).find((candidate) => candidate.index === target.index)
    if (found === undefined) return null
    const parsed = parseSupersededEntry(found, 'superseded')
    const key = itemKey(parsed.text)
    const duplicate =
      key.length === 0 || activeItems(factsSource).some((item) => itemKey(item.text) === key)
    return {
      facts: duplicate
        ? factsSource
        : appendLine(factsSource, formatFactLine(parsed.text, parsed.asOf)),
      superseded: withoutLines(supersededSource, [found]),
      changedFacts: !duplicate,
      changedSuperseded: true,
    }
  }
  const found = parseItems(factsSource).find((candidate) => candidate.index === target.index)
  if (found === undefined || !found.superseded) return null
  const parsed = parseSupersededEntry(found, 'facts')
  const key = itemKey(parsed.text)
  const duplicate =
    key.length === 0 || activeItems(factsSource).some((item) => itemKey(item.text) === key)
  if (duplicate) {
    return {
      facts: withoutLines(factsSource, [found]),
      superseded: supersededSource,
      changedFacts: true,
      changedSuperseded: false,
    }
  }
  const lines = factsSource.split('\n')
  const first = lines[found.firstLine] ?? ''
  const prefix = MARKER.exec(first)?.[0] ?? '- '
  const replacement = formatFactLine(parsed.text, parsed.asOf, prefix)
  return {
    facts: [
      ...lines.slice(0, found.firstLine),
      replacement,
      ...lines.slice(found.lastLine + 1),
    ].join('\n'),
    superseded: supersededSource,
    changedFacts: true,
    changedSuperseded: false,
  }
}

function withoutLines(source: string, items: readonly MemoryItem[]): string {
  const drop = new Set<number>()
  for (const item of items) {
    for (let line = item.firstLine; line <= item.lastLine; line += 1) drop.add(line)
  }
  return source
    .split('\n')
    .filter((_, index) => !drop.has(index))
    .join('\n')
}
