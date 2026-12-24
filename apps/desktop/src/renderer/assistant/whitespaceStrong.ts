type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

const TRAILING_SPACE_STRONG = /(?<![\\*])\*\*(?=\S)([^*\r\n]*?[^\s*])[^\S\r\n]*\*\*(?!\*)/gu

function countMatches(matches: Iterable<RegExpMatchArray>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const [match] of matches) {
    if (match !== undefined) counts.set(match, (counts.get(match) ?? 0) + 1)
  }
  return counts
}

function textPart(node: MarkdownNode, raw: string, value: string, at: number): MarkdownNode {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start === undefined || end === undefined || raw.length !== (node.value ?? '').length) {
    return { type: 'text', value }
  }
  return {
    type: 'text',
    value,
    position: { start: { offset: start + at }, end: { offset: start + at + value.length } },
  }
}

function renderStrong(node: MarkdownNode, source: string): MarkdownNode[] {
  const { value, position } = node
  const start = position?.start.offset
  const end = position?.end.offset
  if (value === undefined || start === undefined || end === undefined) return [node]
  const matches = Array.from(value.matchAll(TRAILING_SPACE_STRONG))
  if (matches.length === 0) return [node]
  const raw = source.slice(start, end)
  const rawCounts = countMatches(raw.matchAll(TRAILING_SPACE_STRONG))
  const valueCounts = countMatches(matches)

  const parts: MarkdownNode[] = []
  let cursor = 0
  for (const match of matches) {
    const body = match[1]
    if (!body || rawCounts.get(match[0]) !== valueCounts.get(match[0])) continue
    if (match.index > cursor) {
      parts.push(textPart(node, raw, value.slice(cursor, match.index), cursor))
    }
    parts.push({ type: 'strong', children: [{ type: 'text', value: body }] })
    cursor = match.index + match[0].length
  }
  if (parts.length === 0) return [node]
  if (cursor < value.length) {
    parts.push(textPart(node, raw, value.slice(cursor), cursor))
  }
  return parts
}

function visit(node: MarkdownNode, source: string): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') return renderStrong(child, source)
    visit(child, source)
    return [child]
  })
}

export function remarkWhitespaceStrong() {
  return (tree: MarkdownNode, file: { toString(): string }) => visit(tree, file.toString())
}
