import { describe, expect, it } from 'vitest'
import {
  CHUNK_BUDGET_MS,
  FIRST_ROWS,
  MAX_MOUNTED_ROWS,
  initialWindow,
  mountedRange,
  mountedStart,
  newerWindow,
  nextChunkRows,
  olderWindow,
  oldestWindow,
  tailWindow,
  windowForRow,
} from './progressiveRows'

function rows(count: number, dividerAt = -1) {
  return Array.from({ length: count }, (_, index) => ({
    key: `row-${index}`,
    kind: index === dividerAt ? 'new-divider' : 'bubble',
  }))
}

function range(rows: ReturnType<typeof rows>, window: Parameters<typeof mountedRange>[1]) {
  return mountedRange(rows, window)
}

function keys(rows: ReturnType<typeof rows>, window: Parameters<typeof mountedRange>[1]) {
  const { start, end } = mountedRange(rows, window)
  return rows.slice(start, end).map((row) => row.key)
}

describe('initialWindow', () => {
  it('mounts a short thread in one go', () => {
    expect(initialWindow(rows(0))).toEqual({ startKey: null, endKey: null })
    expect(initialWindow(rows(FIRST_ROWS))).toEqual({ startKey: null, endKey: null })
    expect(range(rows(0), initialWindow(rows(0)))).toEqual({ start: 0, end: 0 })
    expect(range(rows(FIRST_ROWS), initialWindow(rows(FIRST_ROWS)))).toEqual({
      start: 0,
      end: FIRST_ROWS,
    })
  })

  it('starts a long thread at its newest rows', () => {
    expect(initialWindow(rows(200))).toEqual({ startKey: 'row-140', endKey: null })
    expect(range(rows(200), initialWindow(rows(200)))).toEqual({ start: 140, end: 200 })
  })

  it('reaches back to a NEW divider that sits above the newest rows', () => {
    expect(initialWindow(rows(200, 50)).startKey).toBe('row-46')
    expect(initialWindow(rows(200, 190)).startKey).toBe('row-140')
  })

  it('caps how far a NEW divider can reach on a huge thread', () => {
    const list = rows(400, 2)
    const window = initialWindow(list)
    expect(window.startKey).toBe(`row-${400 - MAX_MOUNTED_ROWS}`)
    expect(range(list, window)).toEqual({ start: 400 - MAX_MOUNTED_ROWS, end: 400 })
  })
})

describe('mountedRange', () => {
  it('bounds a window that was never set, so a late transcript does not mount everything', () => {
    const list = rows(500)
    expect(range(list, null)).toEqual({ start: 500 - FIRST_ROWS, end: 500 })
    expect(range(list, initialWindow([]))).toEqual({ start: 500 - FIRST_ROWS, end: 500 })
  })

  it('falls back to a bounded newest window when the start key is stale', () => {
    const list = rows(500)
    expect(mountedStart(list, 'replaced')).toBe(500 - FIRST_ROWS)
    expect(range(list, { startKey: 'replaced', endKey: null })).toEqual({
      start: 500 - FIRST_ROWS,
      end: 500,
    })
  })

  it('uses the tail when the end key is stale, still within the cap', () => {
    const list = rows(500)
    const result = range(list, { startKey: 'row-480', endKey: 'gone' })
    expect(result).toEqual({ start: 480, end: 500 })
  })

  it('clamps any window larger than the cap', () => {
    const list = rows(1000)
    expect(range(list, { startKey: 'row-0', endKey: 'row-999' })).toEqual({
      start: 0,
      end: MAX_MOUNTED_ROWS,
    })
    expect(range(list, { startKey: 'row-100', endKey: null })).toEqual({
      start: 1000 - MAX_MOUNTED_ROWS,
      end: 1000,
    })
  })

  it('keeps its place when rows are added at either end', () => {
    const list = [{ key: 'older', kind: 'bubble' }, ...rows(200), { key: 'newer', kind: 'bubble' }]
    expect(mountedStart(list, 'row-140')).toBe(141)
  })
})

describe('olderWindow and newerWindow', () => {
  it('walks back to the top in chunks while the window fits', () => {
    const list = rows(200)
    let window = initialWindow(list)
    expect(keys(list, window).length).toBe(FIRST_ROWS)
    window = olderWindow(list, window, 50)
    expect(range(list, window)).toEqual({ start: 90, end: 200 })
    window = olderWindow(list, window, 50)
    expect(range(list, window)).toEqual({ start: 40, end: 200 })
    window = olderWindow(list, window, 50)
    expect(range(list, window)).toEqual({ start: 0, end: 200 })
    expect(olderWindow(list, window, 50)).toEqual(window)
  })

  it('trims the bottom of the window once it reaches the cap', () => {
    const list = rows(500)
    const full = { startKey: 'row-200', endKey: 'row-359' }
    expect(range(list, full)).toEqual({ start: 200, end: 360 })
    const older = olderWindow(list, full, 20)
    expect(range(list, older)).toEqual({ start: 180, end: 340 })
    expect(older.startKey).toBe('row-180')
    expect(older.endKey).toBe('row-339')
    const atStart = oldestWindow(list)
    expect(olderWindow(list, atStart, 20)).toEqual(atStart)
  })

  it('slides the window up and back down without exceeding the cap', () => {
    const list = rows(500)
    let window = tailWindow(list)
    expect(range(list, window)).toEqual({ start: 440, end: 500 })
    for (let step = 0; step < 20; step += 1) window = olderWindow(list, window, 40)
    const high = range(list, window)
    expect(high.start).toBe(0)
    expect(high.end - high.start).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)
    expect(window.startKey).toBeNull()
    expect(range(list, window)).toEqual({ start: 0, end: MAX_MOUNTED_ROWS })
    for (let step = 0; step < 20; step += 1) window = newerWindow(list, window, 40)
    expect(range(list, window)).toEqual({ start: 340, end: 500 })
    expect(window.endKey).toBeNull()
    expect(window.startKey).toBe(`row-${500 - MAX_MOUNTED_ROWS}`)
  })

  it('trims the top while mounting newer rows after the window was slid older', () => {
    const list = rows(500)
    const window = { startKey: 'row-100', endKey: 'row-259' }
    expect(range(list, window)).toEqual({ start: 100, end: 260 })
    const newer = newerWindow(list, window, 30)
    expect(range(list, newer)).toEqual({ start: 130, end: 290 })
    expect(newer.startKey).toBe('row-130')
    expect(newer.endKey).toBe('row-289')
  })
})

describe('tailWindow and oldestWindow', () => {
  it('opens the newest rows for jump-to-latest', () => {
    expect(tailWindow(rows(500))).toEqual({ startKey: 'row-440', endKey: null })
    expect(tailWindow(rows(50))).toEqual({ startKey: null, endKey: null })
    expect(range(rows(50), tailWindow(rows(50)))).toEqual({ start: 0, end: 50 })
  })

  it('shows the oldest capped window for Home', () => {
    const list = rows(500)
    expect(range(list, oldestWindow(list))).toEqual({ start: 0, end: MAX_MOUNTED_ROWS })
    expect(oldestWindow(rows(50))).toEqual({ startKey: null, endKey: null })
  })
})

describe('windowForRow', () => {
  it('mounts a bounded window around an older row', () => {
    const list = rows(1000)
    const deep = windowForRow(list, 'row-920')
    expect(deep).not.toBeNull()
    expect(range(list, deep).end).toBe(1000)
    expect(range(list, deep).end - range(list, deep).start).toBe(MAX_MOUNTED_ROWS)
    expect(keys(list, deep)).toContain('row-920')

    const middle = windowForRow(list, 'row-100')
    expect(middle).not.toBeNull()
    expect(keys(list, middle)).toContain('row-100')
    expect(range(list, middle).end - range(list, middle).start).toBe(MAX_MOUNTED_ROWS)
    expect(windowForRow(list, 'missing')).toBeNull()
  })
})

describe('nextChunkRows', () => {
  it('shrinks a chunk that ran over the budget and grows one that ran under', () => {
    expect(nextChunkRows(20, CHUNK_BUDGET_MS * 2)).toBe(10)
    expect(nextChunkRows(20, CHUNK_BUDGET_MS / 2)).toBe(40)
    expect(nextChunkRows(20, CHUNK_BUDGET_MS)).toBe(20)
  })

  it('stays within its limits', () => {
    expect(nextChunkRows(20, 10_000)).toBe(8)
    expect(nextChunkRows(60, 0.1)).toBe(80)
    expect(nextChunkRows(20, 0)).toBe(40)
  })
})
