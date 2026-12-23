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
  top: number
  scrollTop: number
  max: number
  dock: number
  workerDock: number | null
}

type Probe = {
  initial: Snapshot
  newMessage: Snapshot
  insertedAbove: Snapshot
  queueShown: Snapshot
  queueDelivered: Snapshot
  workerFinished: Snapshot
  workerHidden: Snapshot
  streamingBefore: Snapshot
  streamingAfter: Snapshot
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
import { MessageQueue } from '../src/renderer/assistant/MessageQueue'
import { WorkerDock } from '../src/renderer/assistant/WorkerRows'
import { UiProvider } from '../src/renderer/assistant/ui'
import type { QueuedMessage } from '../src/shared/assistant'
import type { WorkerDock as WorkerDockState } from '../src/renderer/assistant/workerView'

const state = {
  index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  subagents: {},
} as unknown as AssistantState
const store = {
  getState: () => state,
  subscribe: () => () => undefined,
} as unknown as AssistantStore
const env = { store } as AssistantEnvironment

const worker = (id: string, title: string, status = 'running') =>
  ({
    version: 1,
    id,
    title,
    kind: 'local-agent',
    where: { kind: 'node', label: 'test-box' },
    status,
    startedAt: new Date(Date.now() - 60000).toISOString(),
    updatedAt: new Date().toISOString(),
    source: 'record',
    stale: false,
    capabilities: [],
    instruction: 'Fix login test',
    agentId: 'research',
  }) as any
const liveDock: WorkerDockState = {
  kind: 'live',
  running: [worker('w1', 'Fix login test'), worker('w2', 'Read notes'), worker('w3', 'Check build')],
  finished: [],
}
const finishedDock: WorkerDockState = {
  kind: 'finished',
  finished: [worker('w1', 'Fix login test', 'done')],
}

let setItemsGlobal: ((items: ThreadItem[]) => void) | null = null
let setQueueGlobal: ((items: QueuedMessage[]) => void) | null = null
let setDockGlobal: ((dock: WorkerDockState) => void) | null = null

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  const [queue, setQueue] = useState<QueuedMessage[]>([])
  const [dock, setDock] = useState<WorkerDockState>(liveDock)
  setItemsGlobal = setItems
  setQueueGlobal = setQueue
  setDockGlobal = setDock
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="agent" style={{ height: '100%' }}>
            <div className="conversation-main">
              <Thread items={items} label="Conversation" compactDirectActions compactWorkTrace />
              <div className="composer-dock">
                <WorkerDock
                  agentId="research"
                  showOwner
                  memberNames={{ research: 'Research' }}
                  dock={dock}
                  onSeen={() => undefined}
                />
                <MessageQueue items={queue} onAction={() => undefined} />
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

;(window as { __setItems?: (items: ThreadItem[]) => void }).__setItems = (items) =>
  flushSync(() => setItemsGlobal?.(items))
;(window as { __setQueue?: (items: QueuedMessage[]) => void }).__setQueue = (items) =>
  flushSync(() => setQueueGlobal?.(items))
;(window as { __setDock?: (kind: 'live' | 'finished' | 'hidden') => void }).__setDock = (kind) =>
  flushSync(() =>
    setDockGlobal?.(kind === 'live' ? liveDock : kind === 'finished' ? finishedDock : { kind: 'hidden' }),
  )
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
<link rel="stylesheet" href="${href(join(here, 'workers.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { width: 1000px; height: 760px; }
</style>
<div id="root"></div>
<script>
  document.elementsFromPoint = (x, y) => {
    const rows = [...document.querySelectorAll('.thread > *')]
    return rows
      .filter((el) => {
        const rect = el.getBoundingClientRect()
        return y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right
      })
      .reverse()
  }
</script>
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
      const msg = (id, role, text, ts = NOW) => ({
        id,
        role,
        text,
        timestamp: ts,
        attachments: [],
        error: false,
        tool: null,
      })
      const bubble = (id, role, text, delivery = { state: 'delivered' }) => ({
        kind: 'bubble',
        key: id,
        message: msg(id, role, text),
        delivery,
      })
      const para = (n) =>
        'Paragraph ' + n + '. ' +
        'The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(4)
      const streaming = (draft) => ({
        kind: 'streaming-run',
        key: 'stream',
        run: {
          runId: 'run-1',
          sessionKey: 'agent:test:main',
          agentId: 'test',
          state: 'running',
          startedAt: NOW,
          endedAt: null,
          progress: 'Writing…',
          draft,
          error: null,
          steps: [],
        },
      })
      const base = [bubble('u0', 'user', 'Start here')]
      for (let index = 1; index <= 30; index += 1) base.push(bubble('a' + index, 'assistant', para(index)))
      const scroller = () => document.querySelector('.thread-scroll')
      const anchor = () => document.querySelector('[data-message-id="a10"]')
      const top = () => anchor().getBoundingClientRect().top - scroller().getBoundingClientRect().top
      const snapshot = () => ({
        top: top(),
        scrollTop: scroller().scrollTop,
        max: scroller().scrollHeight - scroller().clientHeight,
        dock: document.querySelector('.composer-dock').getBoundingClientRect().height,
        workerDock: (() => {
          const dock = document.querySelector('.worker-dock')
          return dock ? dock.getBoundingClientRect().height : null
        })(),
      })
      const setup = async (items) => {
        window.__setQueue([])
        window.__setDock('live')
        window.__setItems(items)
        await frames(10)
        for (let attempt = 0; attempt < 100 && document.querySelectorAll('.thread .markdown').length < 30; attempt += 1)
          await frames(2)
        await frames(4)
        scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientY: 200, bubbles: true }))
        scroller().scrollTop = anchor().offsetTop - 150
        scroller().dispatchEvent(new Event('scroll'))
        await frames(8)
      }
      await setup(base)
      const initial = snapshot()

      window.__setItems([...base, bubble('a31', 'assistant', para(31))])
      await frames(10)
      const newMessage = snapshot()

      await setup(base)
      const inserted = [
        ...base.slice(0, 6),
        bubble('team-reply', 'assistant', para(100)),
        ...base.slice(6),
      ]
      window.__setItems(inserted)
      await frames(10)
      const insertedAbove = snapshot()

      await setup(base)
      window.__setQueue([{ turnId: 't1', messageId: 'q1', text: 'Queued follow-up' }])
      await frames(8)
      const queueShown = snapshot()
      window.__setQueue([])
      window.__setItems([...base, bubble('q1', 'user', 'Queued follow-up')])
      await frames(10)
      const queueDelivered = snapshot()

      await setup(base)
      window.__setDock('finished')
      await frames(8)
      const workerFinished = snapshot()
      window.__setDock('live')
      await frames(8)
      window.__setDock('hidden')
      await frames(8)
      const workerHidden = snapshot()

      await setup([...base, streaming('Working on the answer')])
      await frames(6)
      const streamingBefore = snapshot()
      window.__setItems([...base, bubble('a31', 'assistant', para(31)), streaming('Working on the answer')])
      await frames(10)
      const streamingAfter = snapshot()

      return {
        initial,
        newMessage,
        insertedAbove,
        queueShown,
        queueDelivered,
        workerFinished,
        workerHidden,
        streamingBefore,
        streamingAfter,
      }
    })()`)})
    process.stdout.write('THREAD_SCROLL_LAYOUT ' + JSON.stringify(probe) + '\\n')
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
  const dir = mkdtempSync(join(desktopRoot, '.thread-scroll-layout-'))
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
          name: 'ThreadScrollHarness',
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
      throw new Error(`thread scroll anchor layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('THREAD_SCROLL_LAYOUT '))
    if (!line) {
      throw new Error(
        `thread scroll anchor layout render returned no probe\n${spawnDetail(result)}`,
      )
    }
    return JSON.parse(line.slice('THREAD_SCROLL_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let probePromise: Promise<Probe> | null = null
function probe(): Promise<Probe> {
  probePromise ??= measureProbe()
  return probePromise
}

function held(before: Snapshot, after: Snapshot): void {
  expect(Math.abs(after.top - before.top), JSON.stringify({ before, after })).toBeLessThanOrEqual(1)
}

describe.skipIf(electronLibraries !== null)('thread scroll anchor layout', () => {
  it('keeps a scrolled-up message fixed when a message arrives or is inserted above it', async () => {
    const result = await probe()
    held(result.initial, result.newMessage)
    held(result.initial, result.insertedAbove)
  }, 120_000)

  it('keeps a scrolled-up message fixed when the worker card or queue strip changes', async () => {
    const result = await probe()
    expect(result.workerHidden.workerDock).toBeNull()
    expect(result.workerFinished.workerDock).not.toBeNull()
    expect(
      (result.initial.workerDock ?? 0) - (result.workerFinished.workerDock ?? 0),
    ).toBeGreaterThan(20)
    expect(result.queueShown.dock - result.initial.dock).toBeGreaterThan(30)
    held(result.initial, result.workerFinished)
    held(result.initial, result.workerHidden)
    held(result.initial, result.queueShown)
    held(result.initial, result.queueDelivered)
  }, 120_000)

  it('keeps a scrolled-up message fixed while a reply streams', async () => {
    const result = await probe()
    held(result.streamingBefore, result.streamingAfter)
  }, 120_000)
})
