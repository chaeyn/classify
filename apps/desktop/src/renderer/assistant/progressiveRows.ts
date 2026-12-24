export const FIRST_ROWS = 60
export const MAX_MOUNTED_ROWS = 160

const ROWS_ABOVE_DIVIDER = 4

const MIN_CHUNK_ROWS = 8
const MAX_CHUNK_ROWS = 80

export const CHUNK_BUDGET_MS = 24

type Row = { key: string; kind: string }

export type MountWindow = {
  startKey: string | null
  endKey: string | null
}

export type MountRange = {
  start: number
  end: number
}

function boundedInitialStart(rows: readonly Row[]): number {
  if (rows.length <= FIRST_ROWS) return 0
  let start = rows.length - FIRST_ROWS
  const divider = rows.findIndex((row) => row.kind === 'new-divider')
  if (divider >= 0) start = Math.min(start, divider - ROWS_ABOVE_DIVIDER)
  start = Math.max(start, rows.length - MAX_MOUNTED_ROWS)
  return Math.max(0, start)
}

function windowOfRange(rows: readonly Row[], start: number, end: number): MountWindow {
  const from = Math.max(0, Math.min(start, rows.length))
  const to = Math.max(from, Math.min(end, rows.length))
  return {
    startKey: from > 0 ? (rows[from]?.key ?? null) : null,
    endKey: to < rows.length ? (rows[to - 1]?.key ?? null) : null,
  }
}

export function initialWindow(rows: readonly Row[]): MountWindow {
  if (rows.length === 0) return { startKey: null, endKey: null }
  return windowOfRange(rows, boundedInitialStart(rows), rows.length)
}

export function tailWindow(rows: readonly Row[]): MountWindow {
  if (rows.length === 0) return { startKey: null, endKey: null }
  return windowOfRange(rows, Math.max(0, rows.length - FIRST_ROWS), rows.length)
}

export function mountedStart(rows: readonly Row[], startKey: string | null): number {
  if (rows.length === 0) return 0
  if (startKey === null) return 0
  const index = rows.findIndex((row) => row.key === startKey)
  return index >= 0 ? index : boundedInitialStart(rows)
}

export function mountedEnd(rows: readonly Row[], endKey: string | null): number {
  if (rows.length === 0) return 0
  if (endKey === null) return rows.length
  const index = rows.findIndex((row) => row.key === endKey)
  return index >= 0 ? index + 1 : rows.length
}

export function mountedRange(rows: readonly Row[], window: MountWindow | null): MountRange {
  if (rows.length === 0) return { start: 0, end: 0 }
  const resolved = window ?? initialWindow(rows)
  const start = mountedStart(rows, resolved.startKey)
  let end = mountedEnd(rows, resolved.endKey)
  if (end <= start) end = Math.min(rows.length, start + MAX_MOUNTED_ROWS)
  if (end - start > MAX_MOUNTED_ROWS) {
    if (resolved.endKey === null) return { start: end - MAX_MOUNTED_ROWS, end }
    return { start, end: start + MAX_MOUNTED_ROWS }
  }
  return { start, end }
}

export function olderWindow(
  rows: readonly Row[],
  window: MountWindow | null,
  count: number,
): MountWindow {
  const { start, end } = mountedRange(rows, window)
  if (start <= 0) return windowOfRange(rows, 0, end)
  const nextStart = Math.max(0, start - Math.max(1, count))
  return windowOfRange(rows, nextStart, Math.min(end, nextStart + MAX_MOUNTED_ROWS))
}

export function newerWindow(
  rows: readonly Row[],
  window: MountWindow | null,
  count: number,
): MountWindow {
  const { start, end } = mountedRange(rows, window)
  if (end >= rows.length) return windowOfRange(rows, start, rows.length)
  const nextEnd = Math.min(rows.length, end + Math.max(1, count))
  return windowOfRange(rows, Math.max(start, nextEnd - MAX_MOUNTED_ROWS), nextEnd)
}

export function oldestWindow(rows: readonly Row[]): MountWindow {
  return windowOfRange(rows, 0, Math.min(rows.length, MAX_MOUNTED_ROWS))
}

export function windowForRow(rows: readonly Row[], key: string): MountWindow | null {
  const index = rows.findIndex((row) => row.key === key)
  if (index < 0) return null
  const maxStart = Math.max(0, rows.length - MAX_MOUNTED_ROWS)
  const start = Math.min(maxStart, Math.max(0, index - Math.floor(MAX_MOUNTED_ROWS / 2)))
  return windowOfRange(rows, start, Math.min(rows.length, start + MAX_MOUNTED_ROWS))
}

export function nextChunkRows(rows: number, elapsedMs: number): number {
  const scaled = elapsedMs > 0 ? Math.round((rows * CHUNK_BUDGET_MS) / elapsedMs) : rows * 2
  return Math.min(MAX_CHUNK_ROWS, Math.max(MIN_CHUNK_ROWS, scaled))
}
