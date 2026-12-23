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
  lastBottom: number
  composerTop: number
  gap: number
  anchorTop: number
  scrollTop: number
}

type Probe = {
  initial: Snapshot
  grown: Snapshot
  shrunk: Snapshot
  readInitial: Snapshot
  readGrown: Snapshot
  readShrunk: Snapshot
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

let setItemsGlobal: ((items: ThreadItem[]) => void) | null = null
let setComposerGlobal: ((height: number) => void) | null = null

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  const [composerHeight, setComposerHeight] = useState(72)
  setItemsGlobal = setItems
  setComposerGlobal = setComposerHeight
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="agent" style={{ height: '100%' }}>
            <div className="conversation-main">
              <Thread items={items} label="Conversation" />
              <div className="composer-dock">
                <div className="composer" style={{ height: composerHeight, border: '1px solid gray' }} />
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
;(window as { __setComposer?: (height: number) => void }).__setComposer = (height) =>
  flushSync(() => setComposerGlobal?.(height))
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
      const bubble = (id, role, text) => ({
        kind: 'bubble',
        key: id,
        message: msg(id, role, text),
        delivery: { state: 'delivered' },
      })
      const para = (n) =>
        'Paragraph ' + n + '. ' +
        'The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(4)
      const base = [bubble('u0', 'user', 'Start here')]
      for (let index = 1; index <= 20; index += 1) base.push(bubble('a' + index, 'assistant', para(index)))
      const scroller = () => document.querySelector('.thread-scroll')
      const composer = () => document.querySelector('.composer')
      const lastRow = () => {
        const rows = [...document.querySelectorAll('.thread > *')]
        return rows[rows.length - 1]
      }
      const snapshot = (anchor) => {
        const last = lastRow().getBoundingClientRect()
        const composerTop = composer().getBoundingClientRect().top
        return {
          lastBottom: last.bottom,
          composerTop,
          gap: composerTop - last.bottom,
          anchorTop: anchor ? anchor.getBoundingClientRect().top : 0,
          scrollTop: scroller().scrollTop,
        }
      }
      const setup = async () => {
        window.__setComposer(72)
        window.__setItems(base)
        await frames(10)
        for (let attempt = 0; attempt < 100 && document.querySelectorAll('.thread .markdown').length < 20; attempt += 1)
          await frames(2)
        await frames(8)
      }
      await setup()
      const initial = snapshot(null)
      window.__setComposer(220)
      await frames(10)
      const grown = snapshot(null)
      window.__setComposer(72)
      await frames(10)
      const shrunk = snapshot(null)

      await setup()
      scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientY: 200, bubbles: true }))
      scroller().scrollTop = 240
      scroller().dispatchEvent(new Event('scroll'))
      await frames(10)
      const anchor = document.querySelector('[data-message-id="a5"]')
      const readInitial = snapshot(anchor)
      window.__setComposer(220)
      await frames(10)
      const readGrown = snapshot(anchor)
      window.__setComposer(72)
      await frames(10)
      const readShrunk = snapshot(anchor)

      return { initial, grown, shrunk, readInitial, readGrown, readShrunk }
    })()`)})
    process.stdout.write('THREAD_COMPOSER_LAYOUT ' + JSON.stringify(probe) + '\\n')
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
  const dir = mkdtempSync(join(desktopRoot, '.thread-composer-layout-'))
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
          name: 'ThreadComposerHarness',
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
      throw new Error(`thread composer layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('THREAD_COMPOSER_LAYOUT '))
    if (!line) {
      throw new Error(`thread composer layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('THREAD_COMPOSER_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let probePromise: Promise<Probe> | null = null
function probe(): Promise<Probe> {
  probePromise ??= measureProbe()
  return probePromise
}

describe.skipIf(electronLibraries !== null)('thread composer layout', () => {
  it('moves the last message up when the composer grows at the bottom and back when it shrinks', async () => {
    const result = await probe()
    expect(result.grown.composerTop - result.initial.composerTop).toBeLessThan(-100)
    expect(result.grown.scrollTop, JSON.stringify(result)).toBeGreaterThan(result.initial.scrollTop)
    expect(result.grown.gap, JSON.stringify(result)).toBeCloseTo(result.initial.gap, 0)
    expect(result.shrunk.gap, JSON.stringify(result)).toBeCloseTo(result.initial.gap, 0)
    expect(result.shrunk.lastBottom, JSON.stringify(result)).toBeCloseTo(
      result.initial.lastBottom,
      0,
    )
  }, 120_000)

  it('holds the reading position when the composer grows and shrinks above the bottom', async () => {
    const result = await probe()
    expect(result.readGrown.anchorTop, JSON.stringify(result)).toBeCloseTo(
      result.readInitial.anchorTop,
      0,
    )
    expect(result.readShrunk.anchorTop, JSON.stringify(result)).toBeCloseTo(
      result.readInitial.anchorTop,
      0,
    )
  }, 120_000)
})
