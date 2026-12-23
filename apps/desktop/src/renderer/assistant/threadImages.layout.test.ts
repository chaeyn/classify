import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type TeamSnapshot = {
  cards: number
  images: number
  visibleHeights: number[]
  visibleLoaded: number
  scrollTop: number
  max: number
  scrollHeight: number
  calls: number
  callPaths: string[]
}

type Probe = {
  empty: { mount: TeamSnapshot; settled: TeamSnapshot }
  images: { mount: TeamSnapshot; settled: TeamSnapshot; settleMs: number }
  appended: {
    scrollTop: number
    max: number
    cards: number
    lastCardHeight: number
    lastImageLoaded: boolean
  }
  anchored: { before: number; after: number; lastCardHeight: number }
  entries: Record<'first' | 'other' | 'again' | 'short', EntryTrace>
}

type EntryTrace = {
  lastChangeMs: number
  heights: number[]
  gaps: number[]
  rowTops: number[]
  visibleCards: number
  visibleLoaded: number
}

function electronBinary(): string {
  const resolved: unknown = nodeRequire('electron')
  if (typeof resolved !== 'string' || resolved.length === 0) {
    throw new Error('electron did not resolve to a binary path')
  }
  return resolved
}

function missingElectronLibraries(binary: string): string | null {
  if (process.platform !== 'linux') return null
  const result = spawnSync('ldd', [binary], { encoding: 'utf8' })
  const missing = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('not found'))
  return missing.length === 0 ? null : missing.join('; ')
}

const electronLibraries = missingElectronLibraries(electronBinary())

const HARNESS_ENTRY = `import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { AssistantContext, type AssistantEnvironment } from '../src/renderer/assistant/context'
import type { AssistantState, AssistantStore } from '../src/renderer/assistant/store'
import { Thread, type ThreadItem } from '../src/renderer/assistant/Thread'
import { UiProvider } from '../src/renderer/assistant/ui'

const state = {
  index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  subagents: {},
} as unknown as AssistantState
const store = {
  getState: () => state,
  subscribe: () => () => undefined,
} as unknown as AssistantStore
const env = { store } as AssistantEnvironment

type Calls = { path: string; maxEdge: number | undefined }[]
const thumbnailApi = { calls: [] as Calls, chain: Promise.resolve(), delay: 60 }
const svgFor = (path: string) => {
  const index = Number(/(\\d+)/.exec(path)?.[1] ?? 1)
  const portrait = index % 2 === 0
  const width = portrait ? 200 : 300
  const height = portrait ? 300 : 200
  const fill = portrait ? '#7aa2ff' : '#4c8dff'
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '"><rect width="100%" height="100%" fill="' + fill + '"/></svg>'
  return { url: 'data:image/svg+xml,' + encodeURIComponent(svg), width, height }
}
const thumbnail = (path: string, maxEdge?: number) => {
  thumbnailApi.calls.push({ path, maxEdge })
  const run = thumbnailApi.chain.then(
    () =>
      new Promise<{ ok: true; url: string; width: number; height: number }>((resolve) => {
        setTimeout(() => resolve({ ok: true, ...svgFor(path) }), thumbnailApi.delay)
      }),
  )
  thumbnailApi.chain = run.then(() => undefined)
  return run
}
Object.defineProperty(window, 'classify', {
  configurable: true,
  value: {
    platform: 'linux',
    localFiles: {
      open: async () => ({ ok: true }),
      reveal: async () => true,
      save: async () => ({ ok: true }),
      thumbnail,
      pathForFile: () => null,
    },
    clipboard: { writeImage: async () => undefined, writeText: async () => undefined, readText: async () => '' },
  },
})

let setItemsGlobal: ((items: ThreadItem[]) => void) | null = null

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  setItemsGlobal = setItems
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="group" style={{ height: '100%' }}>
            <div className="conversation-main">
              <Thread items={items} label="Conversation" />
              <div className="composer-dock">
                <div className="composer" style={{ height: 96, border: '1px solid gray' }} />
              </div>
            </div>
          </div>
        </div>
      </UiProvider>
    </AssistantContext.Provider>
  )
}

const root = createRoot(document.getElementById('root')!)
root.render(<Harness />)

;(window as {
  __setItems?: (items: ThreadItem[]) => void
  __thumbCalls?: () => Calls
  __resetThumb?: () => void
  __setThumbDelay?: (delay: number) => void
}).__setItems = (items) => flushSync(() => setItemsGlobal?.(items))
;(window as unknown as { __thumbCalls: () => Calls }).__thumbCalls = () => thumbnailApi.calls
;(window as unknown as { __resetThumb: () => void }).__resetThumb = () => {
  thumbnailApi.calls = []
  thumbnailApi.chain = Promise.resolve()
}
;(window as unknown as { __setThumbDelay: (delay: number) => void }).__setThumbDelay = (delay) => {
  thumbnailApi.delay = delay
}
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'direct-message-actions.css'))}">
<link rel="stylesheet" href="${href(join(here, '../workspace/workspace.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { width: 1000px; height: 760px; }
</style>
<div id="root"></div>
<script src="dist/harness.js"></script>`
}

const DRIVER = `const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { offscreen: true } })
    await win.loadFile(path.join(__dirname, 'index.html'))
    await new Promise((resolve) => setTimeout(resolve, 400))
    const probe = await win.webContents.executeJavaScript(${JSON.stringify(`(async () => {
      const NOW = Date.UTC(2026, 11, 16, 12, 0, 0)
      const frames = async (count = 4) => {
        for (let index = 0; index < count; index += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      const attachment = (index) => ({
        name: 'shot-' + index + '.png',
        mimeType: 'image/png',
        size: 1000,
        localPath: '/tmp/shot-' + index + '.png',
        alt: 'Shot ' + index,
      })
      const message = (id, role, text, attachments = []) => ({
        id,
        role,
        text,
        timestamp: NOW,
        attachments,
        error: false,
        tool: null,
      })
      const bubble = (id, text, attachments = []) => ({
        kind: 'bubble',
        key: id,
        message: message(id, 'user', text, attachments),
        delivery: { state: 'delivered' },
      })
      const para = (n) =>
        'Message ' + n + '. ' +
        'The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(3)
      const teamItems = (images) => {
        const items = []
        for (let index = 1; index <= 4; index += 1) items.push(bubble('t' + index, para(index)))
        for (let index = 1; index <= 10; index += 1) {
          items.push(bubble('m' + index, para(index + 4), images ? [attachment(index)] : []))
        }
        return items
      }
      const scroller = () => document.querySelector('.thread-scroll')
      const cards = () => [...document.querySelectorAll('.message-images .attachment-thumb')]
      const visibleCards = () => {
        const bounds = scroller().getBoundingClientRect()
        return cards().filter((card) => {
          const rect = card.getBoundingClientRect()
          return rect.bottom > bounds.top && rect.top < bounds.bottom
        })
      }
      const snapshot = () => {
        const box = scroller()
        const visible = visibleCards()
        return {
          cards: cards().length,
          images: document.querySelectorAll('.message-images img').length,
          visibleHeights: visible.map((card) => Math.round(card.getBoundingClientRect().height)),
          visibleLoaded: visible.filter((card) => {
            const img = card.querySelector('img')
            return img && img.complete && img.naturalWidth > 0
          }).length,
          scrollTop: Math.round(box.scrollTop),
          max: Math.round(box.scrollHeight - box.clientHeight),
          scrollHeight: box.scrollHeight,
          calls: window.__thumbCalls().length,
          callPaths: window.__thumbCalls().map((call) => call.path),
        }
      }
      const waitVisibleImages = async (timeout = 2000) => {
        const started = performance.now()
        while (performance.now() - started < timeout) {
          const visible = visibleCards()
          if (visible.length > 0 && visible.every((card) => {
            const img = card.querySelector('img')
            return img && img.complete && img.naturalWidth > 0
          })) return performance.now() - started
          for (const card of visible) {
            const img = card.querySelector('img')
            if (img && !img.complete) {
              img.loading = 'eager'
              img.decode().catch(() => undefined)
            }
          }
          await frames(1)
        }
        return performance.now() - started
      }
      const mount = async (items) => {
        window.__setItems(items)
        await frames(3)
      }

      window.__resetThumb()
      await mount(teamItems(false))
      await frames(8)
      const emptyMount = snapshot()
      await frames(8)
      const emptySettled = snapshot()

      window.__resetThumb()
      window.__setItems([])
      await frames(4)
      const startImages = performance.now()
      await mount(teamItems(true))
      const imagesMount = snapshot()
      const settleMs = await waitVisibleImages()
      await frames(4)
      const imagesSettled = snapshot()

      const base = teamItems(true)
      await mount(base)
      await waitVisibleImages()
      await frames(4)
      const appendedItems = [
        ...base,
        bubble('new-1', 'Newest capture', [attachment(11)]),
      ]
      await mount(appendedItems)
      await waitVisibleImages()
      await frames(4)
      const appendedScroller = scroller()
      const lastCard = cards().at(-1)
      const lastImg = lastCard?.querySelector('img')
      const appended = {
        scrollTop: Math.round(appendedScroller.scrollTop),
        max: Math.round(appendedScroller.scrollHeight - appendedScroller.clientHeight),
        cards: cards().length,
        lastCardHeight: lastCard ? Math.round(lastCard.getBoundingClientRect().height) : 0,
        lastImageLoaded: Boolean(lastImg && lastImg.complete && lastImg.naturalWidth > 0),
      }

      window.__resetThumb()
      window.__setItems([])
      await frames(4)
      await mount(base)
      await waitVisibleImages()
      await frames(6)
      const anchor = document.querySelector('[data-message-id="m3"]')
      const anchorTop = () => Math.round(anchor.getBoundingClientRect().top - scroller().getBoundingClientRect().top)
      scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientY: 200, bubbles: true }))
      scroller().scrollTop = anchor.offsetTop - 150
      scroller().dispatchEvent(new Event('scroll'))
      await frames(8)
      const before = anchorTop()
      await mount([...base, bubble('new-2', 'Another capture', [attachment(12)])])
      await frames(10)
      const after = anchorTop()
      const anchoredLastCard = cards().at(-1)
      const anchored = {
        before,
        after,
        lastCardHeight: anchoredLastCard ? Math.round(anchoredLastCard.getBoundingClientRect().height) : 0,
      }

      const chip = (name) => ({
        name,
        mimeType: 'video/mp4',
        size: 27000000,
        localPath: '/tmp/' + name,
        alt: null,
      })
      const list = (n) =>
        Array.from({ length: n }, (_, index) => '- Point ' + index + ' with \x60a file name\x60').join('\\n')
      const reply = (id, text, attachments = []) => ({
        ...bubble(id, text, attachments),
        message: message(id, 'assistant', text, attachments),
      })
      const mediaTeam = [
        bubble('e1', 'Please cut two clips'),
        reply('e2', list(14), [chip('clip-a.mp4'), attachment(21), attachment(22), attachment(23)]),
        bubble('e3', 'Where are they?'),
        bubble('e4', 'Copy them over'),
        reply('e5', list(8), [attachment(21), attachment(22), attachment(23)]),
        reply('e6', list(9), [chip('clip-a.mp4'), attachment(21), chip('clip-b.mp4')]),
        reply('e7', list(7)),
      ]
      const enter = async (items) => {
        window.__setItems([])
        await frames(4)
        window.__resetThumb()
        window.__setItems(items)
        const started = performance.now()
        const heights = new Set()
        const gaps = new Set()
        const rowTops = new Set()
        let last = ''
        let lastChangeMs = 0
        let visible = []
        while (performance.now() - started < 1500) {
          await frames(1)
          const box = scroller()
          visible = visibleCards()
          const gap = Math.round(box.scrollHeight - box.scrollTop - box.clientHeight)
          const top = Math.round(document.querySelector('.thread').lastElementChild.getBoundingClientRect().top)
          heights.add(box.scrollHeight)
          gaps.add(gap)
          rowTops.add(top)
          const state = [box.scrollHeight, gap, top, visible.filter((card) => card.querySelector('img')).length].join()
          if (state !== last) {
            last = state
            lastChangeMs = performance.now() - started
          }
        }
        return {
          lastChangeMs: Math.round(lastChangeMs),
          heights: [...heights],
          gaps: [...gaps],
          rowTops: [...rowTops],
          visibleCards: visible.length,
          visibleLoaded: visible.filter((card) => card.querySelector('img')).length,
        }
      }
      await enter([reply('warm', list(1))])
      const entries = {
        first: await enter(mediaTeam),
        other: await enter(teamItems(false)),
        again: await enter(mediaTeam),
        short: await enter([bubble('s1', 'Hello'), reply('s2', 'Hi')]),
      }

      return {
        entries,
        empty: { mount: emptyMount, settled: emptySettled },
        images: { mount: imagesMount, settled: imagesSettled, settleMs: Math.round(settleMs) },
        appended,
        anchored,
        elapsed: Math.round(performance.now() - startImages),
      }
    })()`)})
    process.stdout.write('THREAD_IMAGES_LAYOUT ' + JSON.stringify(probe) + '\\n')
    win.destroy()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error) + '\\n')
    app.exit(1)
  }
})
`

function spawnDetail(result: SpawnSyncReturns<string>): string {
  return [
    `status: ${result.status === null ? 'null' : String(result.status)}`,
    `signal: ${result.signal ?? 'none'}`,
    `error: ${result.error ? result.error.message : 'none'}`,
    `stderr: ${result.stderr || '(empty)'}`,
    `stdout: ${result.stdout || '(empty)'}`,
  ].join('\\n')
}

async function measureProbe(): Promise<Probe> {
  const dir = mkdtempSync(join(desktopRoot, '.thread-images-layout-'))
  try {
    writeFileSync(join(dir, 'entry.tsx'), HARNESS_ENTRY)
    writeFileSync(join(dir, 'index.html'), fixtureHtml())
    writeFileSync(join(dir, 'driver.cjs'), DRIVER)
    const { build } = await import('vite')
    await build({
      root: dir,
      configFile: false,
      define: { 'process.env.NODE_ENV': JSON.stringify('development'), 'process.env': '{}' },
      resolve: {
        alias: [
          {
            find: '@chaeyn/classify-jobs',
            replacement: join(desktopRoot, '../../packages/classify-jobs/src/index.ts'),
          },
          {
            find: '@chaeyn/classify-protocol/terminal-state',
            replacement: join(desktopRoot, '../../packages/protocol/src/terminal-state/index.ts'),
          },
          {
            find: '@chaeyn/classify-protocol/connect',
            replacement: join(desktopRoot, '../../packages/protocol/src/connect/index.ts'),
          },
          {
            find: '@chaeyn/classify-protocol',
            replacement: join(desktopRoot, '../../packages/protocol/src/index.ts'),
          },
          {
            find: '@chaeyn/classify-sign-in',
            replacement: join(desktopRoot, '../../packages/sign-in/src/index.ts'),
          },
          {
            find: '@chaeyn/classify-runner/model',
            replacement: join(desktopRoot, '../../packages/runner/src/model.ts'),
          },
          {
            find: '@chaeyn/classify-runner',
            replacement: join(desktopRoot, '../../packages/runner/src/index.ts'),
          },
        ],
      },
      build: {
        outDir: join(dir, 'dist'),
        emptyOutDir: true,
        minify: false,
        lib: {
          entry: join(dir, 'entry.tsx'),
          formats: ['iife'],
          name: 'ThreadImagesHarness',
          fileName: () => 'harness.js',
        },
        rollupOptions: { output: { inlineDynamicImports: true } },
      },
      logLevel: 'silent',
    })
    const result = spawnSync(
      electronBinary(),
      [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--ozone-platform=headless',
        `--user-data-dir=${join(dir, 'user-data')}`,
        join(dir, 'driver.cjs'),
      ],
      {
        env: { ...process.env, TMPDIR: process.env.TMPDIR ?? tmpdir() },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`thread images layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('THREAD_IMAGES_LAYOUT '))
    if (!line) {
      throw new Error(`thread images layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('THREAD_IMAGES_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let sharedProbe: Promise<Probe> | null = null

function probeOnce(): Promise<Probe> {
  sharedProbe ??= measureProbe()
  return sharedProbe
}

describe('thread image cards', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps image cards square, settles within 500ms, and does not load offscreen thumbnails on entry',
    async () => {
      const probe = await probeOnce()
      expect(probe.empty.mount.cards).toBe(0)
      expect(probe.empty.mount.calls).toBe(0)
      expect(probe.empty.mount.scrollTop).toBe(probe.empty.mount.max)
      expect(probe.empty.settled.scrollTop).toBe(probe.empty.mount.scrollTop)
      expect(probe.empty.settled.scrollHeight).toBe(probe.empty.mount.scrollHeight)

      expect(probe.images.mount.cards).toBe(10)
      expect(probe.images.mount.visibleHeights.every((height) => height === 200)).toBe(true)
      expect(probe.images.mount.calls).toBeLessThan(probe.images.mount.cards)
      expect(probe.images.mount.scrollTop).toBe(probe.images.mount.max)
      expect(probe.images.settled.scrollTop).toBe(probe.images.mount.scrollTop)
      expect(probe.images.settled.scrollHeight).toBe(probe.images.mount.scrollHeight)
      expect(probe.images.settled.visibleHeights).toEqual(probe.images.mount.visibleHeights)
      expect(probe.images.settled.visibleHeights.every((height) => height === 200)).toBe(true)
      expect(probe.images.settled.visibleLoaded).toBeGreaterThan(0)
      expect(probe.images.settleMs).toBeLessThan(500)
      expect(probe.images.mount.calls).toBeGreaterThan(0)
      const edge = probe.images.mount
      expect(edge.callPaths.every((path) => path.startsWith('/tmp/shot-'))).toBe(true)
      expect(
        Math.max(...probe.images.settled.visibleHeights.map((height) => height)) -
          Math.min(...probe.images.settled.visibleHeights.map((height) => height)),
      ).toBe(0)
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'follows a new image card at the bottom and holds a scrolled-up anchor',
    async () => {
      const probe = await probeOnce()
      expect(probe.appended.cards).toBe(11)
      expect(probe.appended.scrollTop).toBe(probe.appended.max)
      expect(probe.appended.lastCardHeight).toBe(200)
      expect(probe.appended.lastImageLoaded).toBe(true)
      expect(probe.anchored.lastCardHeight).toBe(200)
      expect(Math.abs(probe.anchored.after - probe.anchored.before)).toBeLessThanOrEqual(1)
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'stays still at the bottom on entry, and the same on a return visit',
    async () => {
      const { entries } = await probeOnce()
      for (const entry of Object.values(entries)) {
        expect(entry.heights).toHaveLength(1)
        expect(entry.gaps).toEqual([0])
        expect(entry.rowTops).toHaveLength(1)
        expect(entry.visibleLoaded).toBe(entry.visibleCards)
        expect(entry.lastChangeMs).toBeLessThan(1000)
      }
      expect(entries.first.visibleCards).toBeGreaterThan(0)
      expect(entries.again.heights).toEqual(entries.first.heights)
      expect(entries.again.rowTops).toEqual(entries.first.rowTops)
      expect(entries.again.visibleCards).toBe(entries.first.visibleCards)
    },
    120_000,
  )
})
