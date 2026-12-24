import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_HISTORY_MAX } from '../../shared/browser'
import { createBrowserHistoryStore } from './history'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'classify-browser-history-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('browser history store', () => {
  it('records http(s) visits, bumps counts, and ignores other schemes', async () => {
    const store = createBrowserHistoryStore(join(dir, 'browser-history.json'))
    expect(await store.list()).toEqual([])

    await store.record('https://example.com/', 'Example', 100)
    await store.record('https://example.com/', 'Example Home', 200)
    await store.record('http://localhost:5173/', 'Dev', 150)
    await store.record('file:///tmp/x', 'Nope', 300)

    expect(await store.list()).toEqual([
      { url: 'http://localhost:5173/', title: 'Dev', lastVisit: 150, visitCount: 1 },
      {
        url: 'https://example.com/',
        title: 'Example Home',
        lastVisit: 200,
        visitCount: 2,
      },
    ])
  })

  it('evicts the oldest entries first past the cap', async () => {
    const store = createBrowserHistoryStore(join(dir, 'browser-history.json'))
    for (let i = 0; i < BROWSER_HISTORY_MAX + 3; i++) {
      await store.record(`https://example.com/p${i}`, `P${i}`, i + 1)
    }
    const list = await store.list()
    expect(list).toHaveLength(BROWSER_HISTORY_MAX)
    expect(list[0]?.url).toBe('https://example.com/p3')
    expect(list.at(-1)?.url).toBe(`https://example.com/p${BROWSER_HISTORY_MAX + 2}`)
  })

  it('clears history and ignores a broken file', async () => {
    const file = join(dir, 'browser-history.json')
    const store = createBrowserHistoryStore(file)
    await store.record('https://a.test/', 'A', 1)
    expect(await store.clear()).toEqual([])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, entries: [] })

    await writeFile(file, '{ nope')
    expect(await createBrowserHistoryStore(file).list()).toEqual([])
  })
})
