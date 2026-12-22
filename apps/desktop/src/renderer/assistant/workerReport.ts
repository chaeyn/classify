const FENCE = /^\s*([`~]{3,})/
const BLOCK_START = /^(#{1,6}\s|>\s?|[-+*]\s|\d+[.)]\s)/

export function isWorkerProgressReport(progress: string | undefined): progress is string {
  return progress !== undefined && progress.trim().includes('\n')
}

function fenceMarker(line: string): string | null {
  const match = line.match(FENCE)
  const marker = match?.[1]
  return marker ?? null
}

function tableCells(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed || BLOCK_START.test(trimmed) || !trimmed.includes('|')) return null
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cells = inner.split(/(?<!\\)\|/).map((cell) => cell.trim())
  return cells.length >= 2 ? cells : null
}

function isDelimiterRow(line: string): boolean {
  const cells = tableCells(line)
  return cells !== null && cells.every((cell) => /^:?-+:?$/.test(cell))
}

export function formatWorkerReport(text: string): string {
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  let fence: string | null = null
  for (let at = 0; at < lines.length;) {
    const line = lines[at]
    if (line === undefined) break
    if (fence) {
      out.push(line)
      const close = fenceMarker(line)
      if (close && close.charAt(0) === fence.charAt(0) && close.length >= fence.length) fence = null
      at += 1
      continue
    }
    const open = fenceMarker(line)
    if (open) {
      fence = open
      out.push(line)
      at += 1
      continue
    }
    const cells = tableCells(line)
    if (!cells) {
      out.push(line)
      at += 1
      continue
    }
    let end = at + 1
    while (end < lines.length) {
      const next = tableCells(lines[end] ?? '')
      if (!next || next.length !== cells.length) break
      end += 1
    }
    if (end - at >= 2 && !isDelimiterRow(lines[at + 1] ?? '')) {
      const previous = out.at(-1)
      if (previous !== undefined && previous.trim() !== '') out.push('')
      const indent = line.match(/^\s*/)?.[0] ?? ''
      out.push(line)
      out.push(`${indent}${cells.map(() => '---').join(' | ')}`)
      out.push(...lines.slice(at + 1, end))
      const following = lines[end]
      if (following !== undefined && following.trim() !== '') out.push('')
    } else {
      out.push(...lines.slice(at, end))
    }
    at = end
  }
  return out.join('\n')
}
