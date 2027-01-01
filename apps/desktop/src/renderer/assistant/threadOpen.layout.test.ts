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

type Snapshot = {
  scrollTop: number
  max: number
  gap: number
  markdown: number
  rows: number
  firstId: string | null
  lastId: string | null
  buttonVisible: boolean
}

type SettleSnapshot = Snapshot & { writes: number }

type Probe = {
  initialA: Snapshot
  switchB: Snapshot
  returnA: Snapshot
  earlyGrowth: Snapshot
  settledGrowth: Snapshot
  hiddenReturn: Snapshot
  tallOpen: Snapshot
  tallResized: Snapshot
  tallResizedTwice: Snapshot
  dragBefore: Snapshot
  dragAfter: Snapshot
  dragResumed: Snapshot
  midBefore: Snapshot
  midInserted: Snapshot
  divBefore: Snapshot
  divCleared: Snapshot
  divRegrown: Snapshot
  longInitial: Snapshot
  longFarUp: Snapshot
  longReturned: Snapshot
  manyTail: Snapshot
  clampedIdle: SettleSnapshot
  clampedHidden: SettleSnapshot
  clampedRecovered: Snapshot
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

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)

function makeItems(prefix: string, count: number): ThreadItem[] {
  const items: ThreadItem[] = []
  for (let index = 0; index < count; index += 1) {
    const role = index % 3 === 0 ? 'user' : 'assistant'
    const text =
      role === 'user'
        ? 'Update ' + String(index) + '?'
        : '## Update ' + String(index) + '\\n\\n' +
          '- First point for the release check with enough words to wrap onto a second line.\\n' +
          '- Second point with details for the desktop build.\\n\\n' +
          'Paragraph ' + String(index) + '. ' +
          'The quick brown fox jumps over the lazy dog and reads the thread carefully. '.repeat(5)
    items.push({
      kind: 'bubble',
      key: prefix + '-' + String(index),
      message: {
        id: prefix + '-' + String(index),
        role,
        text,
        timestamp: NOW + index * 1_000,
        attachments: [],
        error: false,
        tool: null,
      },
      delivery: { state: 'delivered' },
    })
  }
  return items
}

function makeShortItems(prefix: string, count: number): ThreadItem[] {
  const items: ThreadItem[] = []
  for (let index = 0; index < count; index += 1) {
    const role = index % 2 === 0 ? 'user' : 'assistant'
    items.push({
      kind: 'bubble',
      key: prefix + '-' + String(index),
      message: {
        id: prefix + '-' + String(index),
        role,
        text: 'Note ' + String(index),
        timestamp: NOW + index * 1_000,
        attachments: [],
        error: false,
        tool: null,
      },
      delivery: { state: 'delivered' },
    })
  }
  return items
}

const divItems = makeItems('div', 30)
divItems.splice(divItems.length - 5, 0, { kind: 'new-divider', key: 'new' })

const sets: Record<string, ThreadItem[]> = {
  a: makeItems('a', 80),
  a2: makeItems('a2', 80),
  b: makeItems('b', 70),
  b2: makeItems('b2', 70),
  tall: makeItems('tall', 30),
  drag: makeItems('drag', 40),
  mid: makeItems('mid', 40),
  div: divItems,
  long: makeItems('long', 220),
  many: makeShortItems('many', 220),
}

const patches: Record<string, ThreadItem[]> = {}
let setSessionGlobal: ((key: string) => void) | null = null
let bumpVersion: (() => void) | null = null

function memberItem(id: string): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: {
      id,
      role: 'assistant',
      text: 'Member reply ' + id,
      timestamp: NOW,
      attachments: [],
      error: false,
      tool: null,
    },
    delivery: { state: 'delivered' },
  }
}

function Harness() {
  const [key, setKey] = useState('a')
  const [, setVersion] = useState(0)
  setSessionGlobal = setKey
  bumpVersion = () => setVersion((version) => version + 1)
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="agent" style={{ height: '100%' }}>
            <div className="conversation-main">
              <div id="pane-slot" className="workspace-slot">
                <Thread
                  key={key}
                  items={patches[key] ?? sets[key] ?? sets.a}
                  label="Conversation"
                  compactDirectActions
                  compactWorkTrace
                />
              </div>
            </div>
          </div>
        </div>
      </UiProvider>
    </AssistantContext.Provider>
  )
}

const globals = window as {
  __switch?: (key: string) => void
  __insertBeforeTail?: (key: string, id: string) => void
  __removeDivider?: (key: string) => void
}
createRoot(document.getElementById('root')!).render(<Harness />)
globals.__switch = (key) => flushSync(() => setSessionGlobal?.(key))
globals.__insertBeforeTail = (key, id) => {
  const base = patches[key] ?? sets[key] ?? sets.a
  patches[key] = [...base.slice(0, -1), memberItem(id), ...base.slice(-1)]
  bumpVersion?.()
}
globals.__removeDivider = (key) => {
  const base = patches[key] ?? sets[key] ?? sets.a
  patches[key] = base.filter((item) => item.kind !== 'new-divider')
  bumpVersion?.()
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
    const probe = await win.webContents.executeJavaScript(${JSON.stringify(`(async () => {
      const settleStats = { writes: 0 }
      const resetSettleStats = () => {
        settleStats.writes = 0
      }
      const scrollTopProperty = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      if (scrollTopProperty?.get && scrollTopProperty?.set) {
        Object.defineProperty(Element.prototype, 'scrollTop', {
          configurable: true,
          get() {
            return scrollTopProperty.get.call(this)
          },
          set(value) {
            if (this.classList?.contains('thread-scroll')) settleStats.writes += 1
            scrollTopProperty.set.call(this, value)
          },
        })
      }
      const frames = async (count = 1) => {
        for (let index = 0; index < count; index += 1) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
        }
      }
      const scroller = () => document.querySelector('.thread-scroll')
      const snapshot = () => {
        const box = scroller()
        const max = box.scrollHeight - box.clientHeight
        const rows = [...document.querySelectorAll('.thread [data-message-id]')]
        const button = document.querySelector('button.scroll-to-bottom')
        return {
          scrollTop: box.scrollTop,
          max,
          gap: max - box.scrollTop,
          markdown: document.querySelectorAll('.thread .markdown').length,
          rows: rows.length,
          firstId: rows[0]?.dataset.messageId ?? null,
          lastId: rows.at(-1)?.dataset.messageId ?? null,
          buttonVisible: button ? button.hasAttribute('data-visible') : false,
        }
      }
      const settle = async () => {
        await frames(8)
        for (let attempt = 0; attempt < 160; attempt += 1) {
          const expected = Math.min(60, document.querySelectorAll('.thread [data-message-id]').length)
          const assistants = [...document.querySelectorAll('.thread [data-role="assistant"]')].length
          const ready = document.querySelectorAll('.thread .markdown').length >= assistants
          if (ready && expected > 0) break
          await frames(2)
        }
        await frames(8)
      }
      const growLast = () => {
        const rows = [...document.querySelectorAll('.thread [data-message-id]')]
        const bubble = rows.at(-1)?.querySelector('.bubble')
        if (bubble) bubble.style.minHeight = '640px'
      }
      await settle()
      const initialA = snapshot()

      window.__switch('b')
      await settle()
      const switchB = snapshot()

      window.__switch('a2')
      await settle()
      const returnA = snapshot()

      window.__switch('b2')
      await frames(2)
      growLast()
      await frames(16)
      const earlyGrowth = snapshot()

      window.__switch('b')
      await new Promise((resolve) => setTimeout(resolve, 180))
      await frames(6)
      growLast()
      await frames(10)
      const settledGrowth = snapshot()

      const pane = document.getElementById('pane-slot')
      pane.setAttribute('data-tab-hidden', '')
      await frames(4)
      scroller().scrollTop = 0
      pane.removeAttribute('data-tab-hidden')
      await frames(12)
      const hiddenReturn = snapshot()

      window.__switch('tall')
      await frames(1)
      growLast()
      const tallScroller = scroller()
      tallScroller.style.flex = 'none'
      tallScroller.style.height = String(Math.max(260, tallScroller.clientHeight - 220)) + 'px'
      await settle()
      await frames(12)
      const tallOpen = snapshot()
      tallScroller.style.height = String(Math.max(180, tallScroller.clientHeight - 120)) + 'px'
      await frames(16)
      const tallResized = snapshot()
      tallScroller.style.height = String(Math.max(140, tallScroller.clientHeight - 100)) + 'px'
      await frames(16)
      const tallResizedTwice = snapshot()

      window.__switch('drag')
      await settle()
      await frames(8)
      const dragScroller = scroller()
      const dragBefore = snapshot()
      const dragMax = dragScroller.scrollHeight - dragScroller.clientHeight
      const dragTarget = Math.max(
        0,
        dragMax - Math.max(420, Math.round(dragScroller.clientHeight * 0.75)),
      )
      dragScroller.scrollTop = dragTarget
      await frames(8)
      const dragAfter = snapshot()
      const dragButton = document.querySelector('button.scroll-to-bottom')
      if (dragButton) dragButton.click()
      await frames(60)
      const dragResumed = snapshot()

      window.__switch('mid')
      await settle()
      await frames(8)
      const midBefore = snapshot()
      window.__insertBeforeTail('mid', 'mid-member')
      await frames(16)
      const midInserted = snapshot()

      window.__switch('div')
      await settle()
      await frames(8)
      const divBefore = snapshot()
      window.__removeDivider('div')
      await frames(16)
      const divCleared = snapshot()
      window.__insertBeforeTail('div', 'div-added')
      await frames(16)
      const divRegrown = snapshot()

      window.__switch('long')
      await settle()
      await frames(8)
      const longInitial = snapshot()
      const longScroller = scroller()
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (document.querySelector('[data-message-id="long-219"]') === null) break
        longScroller.scrollTop = 0
        await frames(2)
      }
      await frames(6)
      const longFarUp = snapshot()
      pane.setAttribute('data-tab-hidden', '')
      await frames(4)
      pane.removeAttribute('data-tab-hidden')
      await frames(4)
      await settle()
      await frames(16)
      const longReturned = snapshot()

      window.__switch('many')
      await frames(8)
      const manyScroller = scroller()
      manyScroller.style.flex = 'none'
      manyScroller.style.height = '20000px'
      manyScroller.scrollTop = 0
      manyScroller.dispatchEvent(new Event('scroll'))
      await frames(8)
      let previousCount = -1
      let stable = 0
      for (let attempt = 0; attempt < 220 && stable < 4; attempt += 1) {
        await frames(2)
        const count = document.querySelectorAll('.thread [data-message-id]').length
        if (count === previousCount) stable += 1
        else {
          previousCount = count
          stable = 0
        }
      }
      const manyTail = snapshot()

      const clip = document.createElement('style')
      clip.id = 'clamp-thread-scroll'
      clip.textContent = '.thread-scroll { overflow-y: clip !important; }'
      document.head.appendChild(clip)
      window.__switch('b')
      await frames(8)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const assistants = [...document.querySelectorAll('.thread [data-role="assistant"]')].length
        if (document.querySelectorAll('.thread .markdown').length >= assistants) break
        await frames(2)
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
      resetSettleStats()
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const clampedIdle = { ...snapshot(), writes: settleStats.writes }

      const clampedPane = document.getElementById('pane-slot')
      clampedPane.setAttribute('data-tab-hidden', '')
      await frames(4)
      resetSettleStats()
      await new Promise((resolve) => setTimeout(resolve, 600))
      const clampedHidden = { ...snapshot(), writes: settleStats.writes }
      clampedPane.removeAttribute('data-tab-hidden')
      await frames(4)

      clip.remove()
      await frames(2)
      growLast()
      await frames(16)
      const clampedRecovered = snapshot()

      return {
        clampedIdle,
        clampedHidden,
        clampedRecovered,
        initialA,
        switchB,
        returnA,
        earlyGrowth,
        settledGrowth,
        hiddenReturn,
        tallOpen,
        tallResized,
        tallResizedTwice,
        dragBefore,
        dragAfter,
        dragResumed,
        midBefore,
        midInserted,
        divBefore,
        divCleared,
        divRegrown,
        longInitial,
        longFarUp,
        longReturned,
        manyTail,
      }
    })()`)})
    process.stdout.write('THREAD_OPEN_LAYOUT ' + JSON.stringify(probe) + '\\n')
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
  ].join('\n')
}

async function measureProbe(): Promise<Probe> {
  const dir = mkdtempSync(join(desktopRoot, '.thread-open-layout-'))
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
          name: 'ThreadOpenHarness',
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
      throw new Error(`thread open layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('THREAD_OPEN_LAYOUT '))
    if (!line) {
      throw new Error(`thread open layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('THREAD_OPEN_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function expectAtBottom(probe: Snapshot, label: string): void {
  const detail = `${label} ${JSON.stringify(probe)}`
  expect(probe.rows, detail).toBeGreaterThan(0)
  expect(probe.gap, detail).toBeLessThanOrEqual(4)
  expect(probe.buttonVisible, detail).toBe(false)
}

let probePromise: Promise<Probe> | null = null
function probe(): Promise<Probe> {
  probePromise ??= measureProbe()
  return probePromise
}

describe.skipIf(electronLibraries !== null)('thread open layout', () => {
  it('lands at the newest message when opening and switching cached conversations', async () => {
    const result = await probe()
    expectAtBottom(result.initialA, 'initialA')
    expect(result.initialA.lastId, JSON.stringify(result.initialA)).toBe('a-79')
    expectAtBottom(result.switchB, 'switchB')
    expect(result.switchB.lastId, JSON.stringify(result.switchB)).toBe('b-69')
    expectAtBottom(result.returnA, 'returnA')
    expect(result.returnA.lastId, JSON.stringify(result.returnA)).toBe('a2-79')
  }, 120_000)

  it('keeps following the latest message when content grows right after opening', async () => {
    const result = await probe()
    expectAtBottom(result.earlyGrowth, 'earlyGrowth')
    expectAtBottom(result.settledGrowth, 'settledGrowth')
  }, 120_000)

  it('returns to the newest message when a hidden pane tab is shown again', async () => {
    const result = await probe()
    expectAtBottom(result.hiddenReturn, 'hiddenReturn')
  }, 120_000)

  it('stays at the true bottom when a dock or suggestion resize shrinks the thread around a tall newest message', async () => {
    const result = await probe()
    expectAtBottom(result.tallOpen, 'tallOpen')
    expect(result.tallOpen.lastId, JSON.stringify(result.tallOpen)).toBe('tall-29')
    expectAtBottom(result.tallResized, 'tallResized')
    expect(result.tallResized.lastId, JSON.stringify(result.tallResized)).toBe('tall-29')
    expectAtBottom(result.tallResizedTwice, 'tallResizedTwice')
    expect(result.tallResizedTwice.lastId, JSON.stringify(result.tallResizedTwice)).toBe('tall-29')
  }, 120_000)

  it('pauses on an upward scroll without wheel input, then resumes from the bottom button', async () => {
    const result = await probe()
    expectAtBottom(result.dragBefore, 'dragBefore')
    expect(result.dragAfter.gap, JSON.stringify(result.dragAfter)).toBeGreaterThan(4)
    expect(result.dragAfter.scrollTop, JSON.stringify(result.dragAfter)).toBeLessThan(
      result.dragBefore.scrollTop - 4,
    )
    expect(result.dragAfter.buttonVisible, JSON.stringify(result.dragAfter)).toBe(true)
    expectAtBottom(result.dragResumed, 'dragResumed')
  }, 120_000)

  it('re-pins when mid-thread rows change while following without changing the newest message', async () => {
    const result = await probe()
    expectAtBottom(result.midBefore, 'midBefore')
    expect(result.midBefore.lastId, JSON.stringify(result.midBefore)).toBe('mid-39')
    expectAtBottom(result.midInserted, 'midInserted')
    expect(result.midInserted.lastId, JSON.stringify(result.midInserted)).toBe('mid-39')
    expect(result.midInserted.rows, JSON.stringify(result.midInserted)).toBe(
      result.midBefore.rows + 1,
    )

    expectAtBottom(result.divBefore, 'divBefore')
    expect(result.divBefore.lastId, JSON.stringify(result.divBefore)).toBe('div-29')
    expectAtBottom(result.divCleared, 'divCleared')
    expect(result.divCleared.lastId, JSON.stringify(result.divCleared)).toBe('div-29')
    expectAtBottom(result.divRegrown, 'divRegrown')
    expect(result.divRegrown.lastId, JSON.stringify(result.divRegrown)).toBe('div-29')
    expect(result.divRegrown.rows, JSON.stringify(result.divRegrown)).toBe(
      result.divCleared.rows + 1,
    )
  }, 120_000)

  it('returns to the newest rows when a hidden pane shows again after scrolling far up in a long thread', async () => {
    const result = await probe()
    expectAtBottom(result.longInitial, 'longInitial')
    expect(result.longInitial.lastId, JSON.stringify(result.longInitial)).toBe('long-219')
    expect(result.longFarUp.lastId, JSON.stringify(result.longFarUp)).not.toBe('long-219')
    expectAtBottom(result.longReturned, 'longReturned')
    expect(result.longReturned.lastId, JSON.stringify(result.longReturned)).toBe('long-219')
    expect(result.longReturned.rows, JSON.stringify(result.longReturned)).toBe(60)
  }, 120_000)

  it('keeps the newest rows mounted while mountAtEdge extends older rows following', async () => {
    const result = await probe()
    expect(result.manyTail.rows, JSON.stringify(result.manyTail)).toBe(160)
    expect(result.manyTail.lastId, JSON.stringify(result.manyTail)).toBe('many-219')
    expect(result.manyTail.firstId, JSON.stringify(result.manyTail)).toBe('many-60')
    expect(result.manyTail.gap, JSON.stringify(result.manyTail)).toBeLessThanOrEqual(4)
  }, 120_000)

  it('bounds scroll settling when the scroller cannot reach its target, cancels on hide, and re-pins after a fresh layout change', async () => {
    const result = await probe()
    expect(result.clampedIdle.scrollTop, JSON.stringify(result.clampedIdle)).toBeLessThan(4)
    expect(result.clampedIdle.gap, JSON.stringify(result.clampedIdle)).toBeGreaterThan(4)
    expect(result.clampedIdle.writes, JSON.stringify(result.clampedIdle)).toBe(0)
    expect(result.clampedHidden.writes, JSON.stringify(result.clampedHidden)).toBe(0)
    expectAtBottom(result.clampedRecovered, 'clampedRecovered')
    expect(result.clampedRecovered.lastId, JSON.stringify(result.clampedRecovered)).toBe('b-69')
  }, 120_000)
})
