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

type SelectionProbe = {
  short: { selection: string; reply: string; offsets: number[] }
  long: { selection: string; reply: string; scrollTops: number[] }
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
import type { Message } from '../src/shared/assistant'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const baseRun = (draft = '') => ({
  runId: 'run-1',
  sessionKey: 'agent:test:main',
  agentId: 'test',
  state: 'running' as const,
  startedAt: NOW,
  endedAt: null,
  progress: 'Working',
  draft,
  error: null,
  steps: [],
})

let state = {
  index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  subagents: {},
  runs: { 'run-1': baseRun() },
} as unknown as AssistantState
const listeners = new Set<() => void>()
const store = {
  getState: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
} as unknown as AssistantStore
const env = { store } as AssistantEnvironment

let setItemsGlobal: ((items: ThreadItem[]) => void) | null = null
let currentItems: ThreadItem[] = []

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  setItemsGlobal = setItems
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="agent" style={{ height: '100%' }}>
            <div className="conversation-main">
              <Thread items={items} label="Conversation" compactDirectActions compactWorkTrace />
              <div className="composer-dock">
                <div className="composer" style={{ height: 72, borderTop: '1px solid gray' }} />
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

const setItems = (items: ThreadItem[]) => {
  currentItems = items
  flushSync(() => setItemsGlobal?.(items))
}

const message = (id: string, role: Message['role'], text: string, extra: Partial<Message> = {}): Message => ({
  id,
  role,
  text,
  timestamp: NOW,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

const bubble = (id: string, role: Message['role'], text: string, extra: Partial<Message> = {}): ThreadItem => ({
  kind: 'bubble',
  key: id,
  message: message(id, role, text, extra),
  delivery: { state: 'delivered' },
})

const streaming = (): ThreadItem => ({
  kind: 'streaming-run',
  key: 'run-run-1',
  run: baseRun(),
})

const REPLY = 'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima.'
const LONG_REPLY = 'The original reply stays still while the next turn is still arriving on screen.'

const showShort = () => {
  setItems([
    bubble('u1', 'user', 'First question'),
    bubble('a1', 'assistant', REPLY),
    bubble('u2', 'user', 'Keep going'),
    streaming(),
  ])
}

const showLong = () => {
  const items: ThreadItem[] = [bubble('u0', 'user', 'Start')]
  for (let index = 1; index <= 28; index += 1) {
    items.push(
      bubble(
        'a' + String(index),
        'assistant',
        'Paragraph ' +
          String(index) +
          '. ' +
          'The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(3),
      ),
    )
  }
  items.push(bubble('u-last', 'user', 'Keep going'), streaming())
  setItems(items)
}

let progressCount = 0
const addProgress = () => {
  progressCount += 1
  const note = bubble('p' + String(progressCount), 'assistant', 'Progress note ' + String(progressCount) + '.', {
    progressNote: true,
  })
  const withoutStream = currentItems.filter((item) => item.kind !== 'streaming-run')
  setItems([...withoutStream, note, streaming()])
}

const setDraft = (draft: string) => {
  state = { ...state, runs: { 'run-1': baseRun(draft) } }
  for (const listener of listeners) listener()
}

;(window as unknown as Record<string, unknown>).__showShort = showShort
;(window as unknown as Record<string, unknown>).__showLong = showLong
;(window as unknown as Record<string, unknown>).__addProgress = addProgress
;(window as unknown as Record<string, unknown>).__setDraft = setDraft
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
const fs = require('node:fs')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run() {
  const win = new BrowserWindow({ show: false, width: 1040, height: 820, webPreferences: { offscreen: true } })
  await win.loadFile(path.join(__dirname, 'index.html'))
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1000, height: 760, deviceScaleFactor: 1, mobile: false })
  await sleep(500)
  const run = (code) => win.webContents.executeJavaScript(code)
  const mouse = (type, x, y, extra = {}) =>
    win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...extra })
  const frames = async (count = 4) => run('new Promise((resolve) => { let n = ' + String(count) + '; const step = () => { n -= 1; if (n <= 0) resolve(true); else requestAnimationFrame(step) }; requestAnimationFrame(step) })')

  const waitFor = async (expression, label, timeout = 15000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await run(expression)) return
      await frames(1)
    }
    throw new Error('timed out waiting for ' + label)
  }

  const drag = async (from, to, steps, between) => {
    await mouse('mouseMoved', from.x, from.y)
    await mouse('mousePressed', from.x, from.y, { button: 'left', buttons: 1, clickCount: 1 })
    for (let index = 1; index <= steps; index += 1) {
      const x = from.x + ((to.x - from.x) * index) / steps
      await mouse('mouseMoved', x, from.y, { button: 'left', buttons: 1 })
      await sleep(25)
      if (between) await between(index)
    }
    await mouse('mouseReleased', to.x, from.y, { button: 'left', buttons: 0, clickCount: 1 })
    await sleep(80)
    const selection = await run('window.getSelection() ? window.getSelection().toString() : ""')
    await run('window.getSelection() && window.getSelection().removeAllRanges()')
    return selection
  }

  const bubbleBox = (id) => run('JSON.stringify((() => { const el = document.querySelector(\\'.message[data-message-id="' + id + '"] .bubble\\'); if (!el) return null; const r = el.getBoundingClientRect(); const node = el.querySelector("p"); const nr = node ? node.getBoundingClientRect() : r; return { left: nr.left, top: nr.top, width: nr.width, height: nr.height, text: el.textContent || "" }; })())').then(JSON.parse)

  await run('window.__showShort()')
  await waitFor('document.querySelector(\\'.message[data-message-id="a1"] .markdown p\\') !== null', 'short reply')
  await frames(6)
  const shortBox = await bubbleBox('a1')
  if (!shortBox) throw new Error('short reply is missing')
  const shortY = shortBox.top + 10
  const shortLeft = shortBox.left + 8
  const shortRight = shortBox.left + Math.min(shortBox.width - 8, 150)
  const shortOffsets = []
  const readShortTop = async () => {
    const top = JSON.parse(await run('JSON.stringify(document.querySelector(\\'.message[data-message-id="a1"] .bubble\\').getBoundingClientRect().top)'))
    shortOffsets.push(Math.round(top))
  }
  const shortSelection = await drag(
    { x: shortLeft, y: shortY },
    { x: shortRight, y: shortY },
    8,
    async (step) => {
      if (step === 2 || step === 4 || step === 6) {
        await run('window.__addProgress()')
        await sleep(90)
        await readShortTop()
      }
    },
  )
  await sleep(200)

  await run('window.__showLong()')
  await waitFor('document.querySelectorAll(\\'.thread .message[data-role="assistant"] .markdown p\\').length >= 28', 'long thread')
  await frames(8)
  const longScroller = await run('JSON.stringify((() => { const s = document.querySelector(\\'.thread-scroll\\'); s.scrollTop = s.scrollHeight; return { scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight }; })())').then(JSON.parse)
  await frames(3)
  const longTarget = await run('JSON.stringify((() => { const s = document.querySelector(\\'.thread-scroll\\'); const box = s.getBoundingClientRect(); const messages = Array.from(document.querySelectorAll(\\'.thread .message[data-role="assistant"]\\')); const target = messages.find((m) => { const r = m.querySelector(".bubble")?.getBoundingClientRect(); return r && r.top >= box.top + 24 && r.bottom <= box.bottom - 40 }); if (!target) return null; const el = target.querySelector(".bubble p") || target.querySelector(".bubble"); const r = el.getBoundingClientRect(); return { id: target.getAttribute("data-message-id"), left: r.left, top: r.top, width: r.width, height: r.height, text: target.querySelector(".bubble").textContent || "", scrollTop: s.scrollTop }; })())').then(JSON.parse)
  if (!longTarget) throw new Error('no visible long-thread target')
  const longY = longTarget.top + 10
  const longScrolls = [longTarget.scrollTop]
  const longSelection = await drag(
    { x: longTarget.left + 8, y: longY },
    { x: longTarget.left + Math.min(longTarget.width - 8, 160), y: longY },
    8,
    async (step) => {
      if (step === 2 || step === 4 || step === 6) {
        await run('window.__addProgress()')
        await sleep(90)
        longScrolls.push(JSON.parse(await run('JSON.stringify(Math.round(document.querySelector(\\'.thread-scroll\\').scrollTop))')))
      }
    },
  )
  await sleep(200)

  const probe = {
    short: { selection: shortSelection, reply: shortBox.text, offsets: shortOffsets },
    long: { selection: longSelection, reply: longTarget.text, scrollTops: longScrolls },
  }
  fs.writeFileSync(path.join(__dirname, 'probe.json'), JSON.stringify({ longTarget, longScroller, probe }))
  process.stdout.write('THREAD_SELECTION ' + JSON.stringify(probe) + '\\n')
  win.destroy()
}

app.whenReady().then(async () => {
  try {
    await run()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error && error.stack ? error.stack : error) + '\\n')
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

async function measureSelection(): Promise<SelectionProbe> {
  const dir = mkdtempSync(join(desktopRoot, '.thread-selection-layout-'))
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
          name: 'ThreadSelectionHarness',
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
      throw new Error(`thread selection layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('THREAD_SELECTION '))
    if (!line) {
      throw new Error(`thread selection layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('THREAD_SELECTION '.length)) as SelectionProbe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function expectInside(probe: { selection: string; reply: string }, detail: string) {
  expect(probe.selection.length, detail).toBeGreaterThan(8)
  expect(probe.reply.includes(probe.selection), detail).toBe(true)
}

describe('thread text selection while the conversation updates', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps a drag selection inside the dragged message while rows arrive below it',
    async () => {
      const probe = await measureSelection()
      const shortDetail = JSON.stringify(probe.short)
      expectInside(probe.short, shortDetail)
      expect(probe.short.offsets.length, shortDetail).toBeGreaterThan(0)
      const longDetail = JSON.stringify(probe.long)
      expectInside(probe.long, longDetail)
    },
    120_000,
  )
})
