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

type Rect = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly width: number
  readonly height: number
}

type RowMetrics = {
  readonly rect: Rect
  readonly clientWidth: number
  readonly scrollWidth: number
  readonly text: Rect
  readonly chip: (Rect & { readonly text: string }) | null
}

type ListMetrics = {
  readonly rect: Rect
  readonly clientHeight: number
  readonly scrollHeight: number
  readonly clientWidth: number
  readonly scrollWidth: number
  readonly offsetWidth: number
  readonly maxHeight: string
  readonly overflowY: string
  readonly scrollbarWidth: string
  readonly scrollbarButton: string
  readonly rows: readonly RowMetrics[]
}

type Probe = {
  readonly three: ListMetrics
  readonly many: ListMetrics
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
import { WorkerDock } from '../src/renderer/assistant/WorkerRows'
import { UiProvider } from '../src/renderer/assistant/ui'
import type { WorkerView } from '../src/shared/jobs'
import type { WorkerDock as WorkerDockState } from '../src/renderer/assistant/workerView'

const NOW = Date.now()

const worker = (index: number): WorkerView =>
  ({
    version: 1,
    id: 'w' + index,
    title: 'Prepare the release notes for milestone ' + index,
    kind: 'local-agent',
    where: { kind: 'node', label: 'Home server' },
    status: 'running',
    startedAt: new Date(NOW - 65_000).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    source: 'record',
    stale: false,
    capabilities: [],
    instruction: 'Prepare release notes',
    progress: 'Editing release-notes-' + index + '.md',
    agentId: 'research',
    engine: 'claude',
    deviceId: 'dev-primary',
    deviceName: 'Home server',
    placement: 'the main device',
    devicePrimary: true,
  }) as unknown as WorkerView

const state = {
  index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  subagents: {},
} as unknown as AssistantState
const store = {
  getState: () => state,
  subscribe: () => () => undefined,
} as unknown as AssistantStore
const env = { store } as AssistantEnvironment

let setCountGlobal: ((count: number) => void) | null = null

function Harness() {
  const [count, setCount] = useState(3)
  setCountGlobal = setCount
  const dock: WorkerDockState = {
    kind: 'live',
    running: Array.from({ length: count }, (_, index) => worker(index + 1)),
    finished: [],
  }
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ width: 760, height: 600 }}>
          <WorkerDock agentId="research" dock={dock} onSeen={() => undefined} />
        </div>
      </UiProvider>
    </AssistantContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)
;(window as { __setCount?: (count: number) => void }).__setCount = (count) =>
  flushSync(() => setCountGlobal?.(count))
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'workers.css'))}">
<style>
  html, body { margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { width: 760px; }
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
    const win = new BrowserWindow({ show: false, width: 800, height: 700, webPreferences: { offscreen: true } })
    await win.loadFile(path.join(__dirname, 'index.html'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    const probe = await win.webContents.executeJavaScript(${JSON.stringify(`(async () => {
      const frames = async (count = 4) => {
        for (let index = 0; index < count; index += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      const rect = (element) => {
        const box = element.getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height }
      }
      const measure = () => {
        const list = document.querySelector('.worker-dock .worker-list')
        const style = getComputedStyle(list)
        return {
          rect: rect(list),
          clientHeight: list.clientHeight,
          scrollHeight: list.scrollHeight,
          clientWidth: list.clientWidth,
          scrollWidth: list.scrollWidth,
          offsetWidth: list.offsetWidth,
          maxHeight: style.maxHeight,
          overflowY: style.overflowY,
          scrollbarWidth: getComputedStyle(list, '::-webkit-scrollbar').width,
          scrollbarButton: getComputedStyle(list, '::-webkit-scrollbar-button').display,
          rows: [...list.querySelectorAll('.worker-row')].map((row) => {
            const chip = row.querySelector('.worker-device-chip')
            const text = row.querySelector('.worker-row-text')
            return {
              rect: rect(row),
              clientWidth: row.clientWidth,
              scrollWidth: row.scrollWidth,
              text: rect(text),
              chip: chip ? { ...rect(chip), text: chip.textContent || '' } : null,
            }
          }),
        }
      }
      await frames(8)
      window.__setCount(3)
      await frames(8)
      const three = measure()
      window.__setCount(8)
      await frames(8)
      const many = measure()
      return { three, many }
    })()`)})
    process.stdout.write('WORKER_DOCK_LAYOUT ' + JSON.stringify(probe) + '\\n')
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
  const dir = mkdtempSync(join(desktopRoot, '.worker-dock-layout-'))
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
            find: '@chaeyn/maru-jobs',
            replacement: join(desktopRoot, '../../packages/maru-jobs/src/index.ts'),
          },
          {
            find: '@chaeyn/maru-protocol/terminal-state',
            replacement: join(desktopRoot, '../../packages/protocol/src/terminal-state/index.ts'),
          },
          {
            find: '@chaeyn/maru-protocol/connect',
            replacement: join(desktopRoot, '../../packages/protocol/src/connect/index.ts'),
          },
          {
            find: '@chaeyn/maru-protocol',
            replacement: join(desktopRoot, '../../packages/protocol/src/index.ts'),
          },
          {
            find: '@chaeyn/maru-sign-in',
            replacement: join(desktopRoot, '../../packages/sign-in/src/index.ts'),
          },
          {
            find: '@chaeyn/maru-runner/model',
            replacement: join(desktopRoot, '../../packages/runner/src/model.ts'),
          },
          {
            find: '@chaeyn/maru-runner',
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
          name: 'WorkerDockHarness',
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
      throw new Error(`worker dock layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('WORKER_DOCK_LAYOUT '))
    if (!line) {
      throw new Error(`worker dock layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('WORKER_DOCK_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let probePromise: Promise<Probe> | null = null
function probe(): Promise<Probe> {
  probePromise ??= measureProbe()
  return probePromise
}

describe.skipIf(electronLibraries !== null)('Worker dock layout', () => {
  it('names the device on every row and keeps each chip and row inside its width', async () => {
    const { three } = await probe()
    expect(three.rows).toHaveLength(3)
    for (const row of three.rows) {
      expect(row.chip?.text).toBe('Home server')
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 0.5)
      expect(row.chip?.left ?? 0).toBeGreaterThanOrEqual(row.rect.left - 0.5)
      expect(row.chip?.right ?? Infinity).toBeLessThanOrEqual(row.rect.right + 0.5)
      expect(row.chip?.width ?? Infinity).toBeLessThanOrEqual(row.text.width + 0.5)
      expect(row.chip?.height ?? 0).toBeGreaterThan(0)
    }
    expect(three.scrollWidth).toBeLessThanOrEqual(three.clientWidth + 0.5)
  })

  it('fits three Workers without scrolling and caps lists with more', async () => {
    const { three, many } = await probe()
    expect(three.overflowY).toBe('auto')
    expect(parseFloat(three.maxHeight)).toBeGreaterThanOrEqual(three.scrollHeight)
    expect(three.scrollHeight).toBeLessThanOrEqual(three.clientHeight + 0.5)
    expect(three.scrollHeight).toBeGreaterThan(three.rows[0]?.rect.height ?? 0)

    expect(many.rows).toHaveLength(8)
    expect(many.scrollHeight).toBeGreaterThan(many.clientHeight + 0.5)
    expect(many.clientHeight).toBeLessThanOrEqual(parseFloat(many.maxHeight) + 0.5)
    expect(many.scrollWidth).toBeLessThanOrEqual(many.clientWidth + 0.5)
  })

  it('styles the overflow scrollbar thin without arrow buttons', async () => {
    const { many } = await probe()
    expect(many.scrollbarWidth).toBe('8px')
    expect(many.scrollbarButton).toBe('none')
  })
})
