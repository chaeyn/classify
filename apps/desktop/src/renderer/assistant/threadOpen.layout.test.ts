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
  lastId: string | null
  buttonVisible: boolean
}

type Probe = {
  initialA: Snapshot
  switchB: Snapshot
  returnA: Snapshot
  earlyGrowth: Snapshot
  settledGrowth: Snapshot
  hiddenReturn: Snapshot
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

const sets: Record<string, ThreadItem[]> = {
  a: makeItems('a', 80),
  a2: makeItems('a2', 80),
  b: makeItems('b', 70),
  b2: makeItems('b2', 70),
}

let setSessionGlobal: ((key: string) => void) | null = null

function Harness() {
  const [key, setKey] = useState('a')
  setSessionGlobal = setKey
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="agent" style={{ height: '100%' }}>
            <div className="conversation-main">
              <div id="pane-slot" className="workspace-slot">
                <Thread
                  key={key}
                  items={sets[key] ?? sets.a}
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

createRoot(document.getElementById('root')!).render(<Harness />)
;(window as { __switch?: (key: string) => void }).__switch = (key) =>
  flushSync(() => setSessionGlobal?.(key))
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

      return {
        initialA,
        switchB,
        returnA,
        earlyGrowth,
        settledGrowth,
        hiddenReturn,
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
})
