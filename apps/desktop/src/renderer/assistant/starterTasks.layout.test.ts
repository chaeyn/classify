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

const WIDTHS = [1440, 2380] as const
const HEIGHTS = 900
const THEMES = ['light', 'dark'] as const

type Box = { left: number; top: number; right: number; bottom: number }
type Probe = {
  width: number
  height: number
  mode: string
  theme: string
  starter: boolean
  starterInThread: boolean
  lastRowAboveStarter: boolean
  lastRowFullyVisible: boolean
  starterFullyVisible: boolean
  scroller: Box
  lastRow: Box | null
  starterBox: Box | null
  gap: number | null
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

const HARNESS_ENTRY = `import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Conversation } from '../src/renderer/assistant/Conversation'
import { AssistantContext, type AssistantEnvironment } from '../src/renderer/assistant/context'
import { createAssistantStore, type AssistantStore } from '../src/renderer/assistant/store'
import { UiProvider } from '../src/renderer/assistant/ui'
import type { AssistantApi, AssistantIndex, Message } from '../src/shared/assistant'
import { closedGetStarted, GET_STARTED_OPEN } from '../src/shared/get-started'
import { buildSubscriptionsSnapshot, type SubscriptionsApi } from '../src/shared/subscriptions'

const index: AssistantIndex = {
  server: { kind: 'connected' },
  serverPaired: true,
  agents: [
    {
      id: 'bot-1',
      name: 'Test Bot',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [],
  routines: [],
}

const setup = {
  getStarted: async () => closedGetStarted('dismissed', 3),
  closeGetStarted: async () => closedGetStarted('dismissed', 3),
  reopenGetStarted: async () => GET_STARTED_OPEN,
}
const runs = {
  list: async () => {
    throw new Error('no runs in this layout test')
  },
  onChanged: () => () => undefined,
}
;(window as unknown as { classify?: unknown }).classify = { setup, runs }

let root = null as ReturnType<typeof createRoot> | null
let current = null as AssistantStore | null
let stop = null as (() => void) | null

window.__mount = (messages: Message[]) => {
  if (root) {
    flushSync(() => root?.unmount())
    root = null
  }
  if (stop) {
    stop()
    stop = null
  }
  if (current) {
    current = null
  }
  const api: AssistantApi = {
    snapshot: async () => ({ index, runs: [], subagents: [] }),
    openSession: async () => messages,
    readSession: async () => messages,
    send: async () => ({ ok: true, runId: 'r' }),
    abort: async () => undefined,
    controls: async () => {
      throw new Error('unused')
    },
    patchSession: async () => ({ ok: false, error: 'unused' }),
    react: async () => ({ ok: true, reactions: [] }),
    listReactions: async () => ({}),
    setRoutineEnabled: async () => ({ ok: true }),
    updateRoutineSchedule: async () => ({ ok: true }),
    runRoutine: async () => ({ ok: true }),
    openRoutineSession: async () => ({ ok: false, error: 'none' }),
    deleteAgent: async () => ({ ok: true }),
    subscribe: () => () => undefined,
  }
  const store = createAssistantStore(api)
  stop = store.start()
  current = store
  const subscriptions = {
    snapshot: async () => buildSubscriptionsSnapshot([], []),
    onChange: () => () => undefined,
  } as unknown as SubscriptionsApi
  const env: AssistantEnvironment = {
    store,
    platform: 'darwin',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: null,
    workspaceLayout: null,
    subscriptions,
  }
  root = createRoot(document.getElementById('root'))
  root.render(
    <AssistantContext.Provider value={env}>
      <UiProvider container={document.body}>
        <Conversation onOpenConnection={() => undefined} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return true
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
<link rel="stylesheet" href="${href(join(here, 'motion.css'))}">
<link rel="stylesheet" href="${href(join(here, 'direct-message-actions.css'))}">
<link rel="stylesheet" href="${href(join(here, 'work-trace.css'))}">
<style>
  html, body, #root { width: 100%; height: 100%; margin: 0; }
  body { overflow: hidden; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
</style>
<div class="assistant" id="root"></div>
<script src="dist/harness.js"></script>`
}

const DRIVER = `const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0)
const msg = (id, role, text, timestamp, extra) => ({
  id,
  role,
  text,
  timestamp,
  attachments: [],
  error: false,
  tool: null,
  ...(extra || {}),
})
const greeting = [
  msg(
    'greeting-1',
    'assistant',
    'Hi, Test Person. I am Test Bot. I can draft notes, track open tasks, and help you plan the week. What would you like to start with?',
    NOW,
    { seq: 1, serverTurnId: 'turn-1' },
  ),
]
const long = Array.from({ length: 14 }, (_, index) =>
  msg(
    'long-' + index,
    'assistant',
    '**Morning briefing.** Here is what changed since yesterday. ' +
      'Two meetings need a reply, one task moved to tomorrow, and the weekly report is ready for a final look. '.repeat(3),
    NOW - (14 - index) * 60 * 60 * 1000,
    { routineLabel: 'Morning briefing', seq: index + 1, serverTurnId: 'turn-' + index },
  ),
)
const modes = { greeting, long }
const pageReady = async (mode) => {
  const wanted =
    mode === 'greeting' ? '[data-message-id="greeting-1"]' : '[data-message-id="long-13"]'
  const frames = async (count) => {
    for (let index = 0; index < count; index += 1)
      await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (document.querySelector(wanted)) break
    await frames(2)
  }
  const scroller = document.querySelector('.thread-scroll')
  for (let attempt = 0; attempt < 100 && scroller; attempt += 1) {
    if (Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) <= 1) break
    await frames(2)
  }
  await frames(20)
  return true
}
const pageMeasure = async (mode) => {
  const boxOf = (element) => {
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
  }
  const scroller = document.querySelector('.thread-scroll')
  const thread = document.querySelector('.thread')
  const starter = document.querySelector('.starter-tasks')
  const rows = [...document.querySelectorAll('.thread [data-message-id]')]
  const lastRow = rows.at(-1) || null
  const rowBox = boxOf(lastRow)
  const starterBox = boxOf(starter)
  const scrollerBox = boxOf(scroller)
  if (!scrollerBox || !rowBox) {
    return { mode, starter: Boolean(starter), missing: true }
  }
  const eps = 0.5
  const lastRowAboveStarter = !starterBox || rowBox.bottom <= starterBox.top + eps
  const lastRowFullyVisible =
    rowBox.top >= scrollerBox.top - eps && rowBox.bottom <= scrollerBox.bottom + eps
  const starterFullyVisible =
    !starterBox ||
    (starterBox.top >= scrollerBox.top - eps && starterBox.bottom <= scrollerBox.bottom + eps)
  return {
    mode,
    starter: Boolean(starter),
    starterInThread: Boolean(starter && thread && thread.contains(starter)),
    lastRowAboveStarter,
    lastRowFullyVisible,
    starterFullyVisible,
    scroller: scrollerBox,
    lastRow: rowBox,
    starterBox,
    gap: starterBox ? starterBox.top - rowBox.bottom : null,
  }
}
app.whenReady().then(async () => {
  try {
    const probes = []
    for (const width of ${JSON.stringify(WIDTHS)}) {
      const view = { width, height: ${HEIGHTS} }
      const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
      const run = async (code) => {
        try {
          return await win.webContents.executeJavaScript(code)
        } catch (error) {
          throw new Error('script failed: ' + code.slice(0, 160) + ' :: ' + String(error))
        }
      }
      await win.loadFile(process.env.STARTER_HTML)
      win.webContents.enableDeviceEmulation({
        screenPosition: 'desktop',
        screenSize: view,
        viewPosition: { x: 0, y: 0 },
        viewSize: view,
        deviceScaleFactor: 1,
        scale: 1,
      })
      await run('document.fonts.ready.then(() => true)')
      for (const theme of ${JSON.stringify(THEMES)}) {
        for (const mode of ['greeting', 'long']) {
          await run('document.documentElement.dataset.theme = ' + JSON.stringify(theme))
          await run('window.__mount(' + JSON.stringify(modes[mode]) + ')')
          await run('(' + pageReady.toString() + ')(' + JSON.stringify(mode) + ')')
          const probe = await run(
            '(' + pageMeasure.toString() + ')(' + JSON.stringify(mode) + ')',
          )
          probes.push({ width, height: ${HEIGHTS}, theme, ...probe })
        }
      }
      win.destroy()
    }
    process.stdout.write('STARTER_LAYOUT ' + JSON.stringify(probes) + '\\n')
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

async function measureProbe(): Promise<Probe[]> {
  const dir = mkdtempSync(join(desktopRoot, '.starter-tasks-layout-'))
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
          {
            find: '@chaeyn/classify-memory-import',
            replacement: join(desktopRoot, '../../packages/memory-import/src/index.ts'),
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
          name: 'StarterTasksHarness',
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
        env: {
          ...process.env,
          TMPDIR: process.env.TMPDIR ?? tmpdir(),
          STARTER_HTML: join(dir, 'index.html'),
        },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`starter tasks layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('STARTER_LAYOUT '))
    if (!line) {
      throw new Error(`starter tasks layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('STARTER_LAYOUT '.length)) as Probe[]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe.skipIf(electronLibraries !== null)('starter tasks layout', () => {
  it('keeps the last thread row fully visible above the starter tasks, and hides them with history', async () => {
    const probes = await measureProbe()
    expect(probes).toHaveLength(WIDTHS.length * THEMES.length * 2)
    for (const probe of probes) {
      const where = JSON.stringify(probe)
      if (probe.mode === 'greeting') {
        expect(probe.starter, where).toBe(true)
        expect(probe.starterInThread, where).toBe(true)
        expect(probe.lastRowAboveStarter, where).toBe(true)
        expect(probe.lastRowFullyVisible, where).toBe(true)
        expect(probe.starterFullyVisible, where).toBe(true)
        expect(probe.gap ?? -1, where).toBeGreaterThanOrEqual(0)
      } else {
        expect(probe.starter, where).toBe(false)
        expect(probe.lastRowFullyVisible, where).toBe(true)
      }
    }
  }, 180_000)
})
