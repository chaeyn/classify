type Offsets = {
  line: number
  column: number
  offset?: number
}

type Position = {
  start: Offsets
  end: Offsets
}

type MarkdownNode = {
  type: string
  value?: string
  align?: (string | null)[]
  children?: MarkdownNode[]
  position?: Position
}

type RawLine = {
  text: string
  start: number
  end: number
}

type Row = {
  count: number
  delimiter: boolean
  leadingPipe: boolean
  trailingPipe: boolean
}

type Segment =
  { kind: 'prose'; start: number; end: number } | { kind: 'table'; start: number; end: number }

const BLOCK_START = /^(#{1,6}\s|>\s?|[-+*]\s|\d+[.)]\s)/

function rawLines(raw: string): RawLine[] {
  const lines: RawLine[] = []
  let start = 0
  for (let index = 0; index <= raw.length; index += 1) {
    if (index < raw.length && raw[index] !== '\n') continue
    const end = index > start && raw[index - 1] === '\r' ? index - 1 : index
    lines.push({ text: raw.slice(start, end), start, end })
    start = index + 1
  }
  return lines
}

function escapedAt(text: string, index: number): boolean {
  let backslashes = 0
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at -= 1) backslashes += 1
  return backslashes % 2 === 1
}

function splitCells(inner: string): string[] {
  const cells: string[] = []
  let start = 0
  for (let index = 0; index < inner.length; index += 1) {
    if (inner[index] === '\\') {
      index += 1
      continue
    }
    if (inner[index] === '|') {
      cells.push(inner.slice(start, index).trim())
      start = index + 1
    }
  }
  cells.push(inner.slice(start).trim())
  return cells
}

function parseRow(line: string): Row | null {
  const trimmed = line.trim()
  if (!trimmed || BLOCK_START.test(trimmed) || !trimmed.includes('|')) return null
  const leadingPipe = trimmed.startsWith('|')
  const trailingPipe = trimmed.endsWith('|') && !escapedAt(trimmed, trimmed.length - 1)
  const inner = trimmed.slice(leadingPipe ? 1 : 0, trailingPipe ? -1 : undefined)
  const cells = splitCells(inner)
  if (cells.length < 2) return null
  return {
    count: cells.length,
    delimiter: cells.every((cell) => /^:?-+:?$/.test(cell)),
    leadingPipe,
    trailingPipe,
  }
}

function hasBreak(node: MarkdownNode): boolean {
  if (node.type === 'break') return true
  return node.children?.some(hasBreak) ?? false
}

function splitInlineLines(children: MarkdownNode[]): MarkdownNode[][] {
  const lines: MarkdownNode[][] = []
  let current: MarkdownNode[] = []
  for (const child of children) {
    if (child.type !== 'text') {
      current.push(child)
      continue
    }
    const parts = (child.value ?? '').split(/\r?\n/)
    parts.forEach((part, index) => {
      if (index > 0) {
        lines.push(current)
        current = []
      }
      if (part.length > 0) current.push({ type: 'text', value: part })
    })
  }
  lines.push(current)
  return lines
}

function trimCell(nodes: MarkdownNode[]): MarkdownNode[] {
  const out = [...nodes]
  while (out.length > 0) {
    const first = out[0]
    if (first?.type !== 'text') break
    const value = (first.value ?? '').replace(/^\s+/, '')
    if (value.length > 0) {
      out[0] = { type: 'text', value }
      break
    }
    out.shift()
  }
  while (out.length > 0) {
    const last = out.at(-1)
    if (last?.type !== 'text') break
    const value = (last.value ?? '').replace(/\s+$/, '')
    if (value.length > 0) {
      out[out.length - 1] = { type: 'text', value }
      break
    }
    out.pop()
  }
  return out
}

function onlyWhitespace(nodes: MarkdownNode[]): boolean {
  return nodes.every((node) => node.type === 'text' && (node.value ?? '').trim().length === 0)
}

function lineCells(children: MarkdownNode[], row: Row): MarkdownNode[][] | null {
  const parts: MarkdownNode[][] = []
  let current: MarkdownNode[] = []
  for (const child of children) {
    if (child.type !== 'text') {
      current.push(child)
      continue
    }
    const segments = (child.value ?? '').split('|')
    segments.forEach((segment, index) => {
      if (index > 0) {
        parts.push(current)
        current = []
      }
      if (segment.length > 0) current.push({ type: 'text', value: segment })
    })
  }
  parts.push(current)
  if (row.leadingPipe) {
    const first = parts[0]
    if (!first || !onlyWhitespace(first)) return null
    parts.shift()
  }
  if (row.trailingPipe) {
    const last = parts.at(-1)
    if (!last || !onlyWhitespace(last)) return null
    parts.pop()
  }
  if (parts.length !== row.count) return null
  return parts.map(trimCell)
}

function segmentPosition(
  segment: Segment,
  lines: RawLine[],
  paragraph: MarkdownNode,
  baseOffset: number,
  baseLine: number,
): Position {
  const first = lines[segment.start]
  const last = lines[segment.end - 1]
  if (first === undefined || last === undefined) return paragraph.position as Position
  if (segment.start === 0 && segment.end === lines.length && paragraph.position) {
    return paragraph.position
  }
  const firstIndent = first.text.length - first.text.trimStart().length
  const lastIndent = last.text.length - last.text.trimStart().length
  return {
    start: {
      line: baseLine + segment.start,
      column: segment.start === 0 ? (paragraph.position?.start.column ?? 1) : firstIndent + 1,
      offset: baseOffset + first.start + firstIndent,
    },
    end: {
      line: baseLine + segment.end - 1,
      column: lastIndent + last.text.trimEnd().length + 1,
      offset: baseOffset + last.end,
    },
  }
}

function buildTable(
  segment: Segment,
  inlineLines: MarkdownNode[][],
  rows: (Row | null)[],
  lines: RawLine[],
  paragraph: MarkdownNode,
  baseOffset: number,
  baseLine: number,
): MarkdownNode | null {
  const tableRows: MarkdownNode[] = []
  let columns = 0
  for (let index = segment.start; index < segment.end; index += 1) {
    const row = rows[index]
    const inline = inlineLines[index]
    if (!row || !inline) return null
    const cells = lineCells(inline, row)
    if (cells === null) return null
    columns = row.count
    tableRows.push({
      type: 'tableRow',
      children: cells.map((children) => ({ type: 'tableCell', children })),
    })
  }
  return {
    type: 'table',
    align: Array.from({ length: columns }, () => null),
    children: tableRows,
    position: segmentPosition(segment, lines, paragraph, baseOffset, baseLine),
  }
}

function buildProse(
  segment: Segment,
  inlineLines: MarkdownNode[][],
  lines: RawLine[],
  paragraph: MarkdownNode,
  baseOffset: number,
  baseLine: number,
): MarkdownNode {
  if (segment.start === 0 && segment.end === lines.length) return paragraph
  const children: MarkdownNode[] = []
  for (let index = segment.start; index < segment.end; index += 1) {
    if (index > segment.start) children.push({ type: 'text', value: '\n' })
    const inline = inlineLines[index]
    if (inline) children.push(...inline)
  }
  return {
    type: 'paragraph',
    children,
    position: segmentPosition(segment, lines, paragraph, baseOffset, baseLine),
  }
}

function transformParagraph(node: MarkdownNode, source: string): MarkdownNode[] | null {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  const baseLine = node.position?.start.line
  if (start === undefined || end === undefined || baseLine === undefined) return null
  if (!node.children || hasBreak(node)) return null
  const raw = source.slice(start, end)
  const lines = rawLines(raw)
  const rows = lines.map((line) => parseRow(line.text))
  const segments: Segment[] = []
  let index = 0
  let proseStart = -1
  while (index < lines.length) {
    const row = rows[index]
    let tableEnd = 0
    if (row) {
      let next = index + 1
      while (next < lines.length && rows[next]?.count === row.count) next += 1
      if (next - index >= 2 && rows[index + 1]?.delimiter !== true) tableEnd = next
    }
    if (tableEnd > 0) {
      if (proseStart !== -1) {
        segments.push({ kind: 'prose', start: proseStart, end: index })
        proseStart = -1
      }
      segments.push({ kind: 'table', start: index, end: tableEnd })
      index = tableEnd
    } else {
      if (proseStart === -1) proseStart = index
      index += 1
    }
  }
  if (proseStart !== -1) segments.push({ kind: 'prose', start: proseStart, end: lines.length })
  if (!segments.some((segment) => segment.kind === 'table')) return null
  const inlineLines = splitInlineLines(node.children)
  if (inlineLines.length !== lines.length) return null

  const out: MarkdownNode[] = []
  for (const segment of segments) {
    if (segment.kind === 'table') {
      const table = buildTable(segment, inlineLines, rows, lines, node, start, baseLine)
      if (table === null) return null
      out.push(table)
    } else {
      out.push(buildProse(segment, inlineLines, lines, node, start, baseLine))
    }
  }
  return out
}

function visit(node: MarkdownNode, source: string): void {
  if (!node.children) return
  const next: MarkdownNode[] = []
  for (const child of node.children) {
    if (child.type === 'paragraph') {
      const replaced = transformParagraph(child, source)
      if (replaced !== null) {
        next.push(...replaced)
        continue
      }
    }
    visit(child, source)
    next.push(child)
  }
  node.children = next
}

export function remarkPipeTables() {
  return (tree: MarkdownNode, file: { toString(): string }) => visit(tree, file.toString())
}
