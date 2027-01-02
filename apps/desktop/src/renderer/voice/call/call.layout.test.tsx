import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }
type Measure = {
  barInsideComposer: boolean
  barInsideComposerBar: boolean
  barOverflowX: boolean
  barWidth: number
  composerOverflowX: boolean
  cardVisible: boolean
  cardOverflowX: boolean
  cardWithinMain: boolean
  cardAboveComposer: boolean
  pageOverflowX: boolean
  bubbleCount: number
  bubblesVisible: boolean
  timerText: string
  timerColor: string
  hangupBackground: string
  threadBlurred: boolean
  threadOpacity: number
  waveCount: number
  cardBox: Box
  mainBox: Box
}
type Probe = {
  narrow: Measure
  wide: Measure
  focused: boolean
  afterKey: {
    pressed: string | null
    label: string | null
    bubbles: number
    focused: boolean
  }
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
import { UiProvider } from '../src/renderer/assistant/ui'
import { Composer } from '../src/renderer/assistant/Composer'
import { CallBar, CallCard } from '../src/renderer/voice/call/CallUi'

let setWidthGlobal: ((width: number) => void) | null = null

function Harness() {
  const [width, setWidth] = useState(340)
  setWidthGlobal = setWidth
  return (
    <UiProvider container={null}>
      <div className="assistant" data-theme="light" data-sidebar="expanded" style={{ height: '100%' }}>
        <div className="conversation" data-kind="agent" style={{ flex: 1, minHeight: 0 }}>
          <div
            className="conversation-main"
            data-call="active"
            style={{ width, background: 'var(--bg-pane)' }}
          >
            <div className="thread-frame">
              <div className="thread-scroll">
                <div className="thread">
                  <p className="system-line">Earlier message in the blurred thread.</p>
                </div>
              </div>
            </div>
            <CallCard sessionKey="agent:chief:main" botName="Chief of Staff" botId="chief" />
            <div className="composer-dock">
              <Composer
                placeholder="Message Chief of Staff"
                running={false}
                disabled={false}
                onSend={() => undefined}
                onAbort={() => undefined}
                callBar={<CallBar sessionKey="agent:chief:main" />}
              />
            </div>
          </div>
        </div>
      </div>
    </UiProvider>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)

;(window as { __setWidth?: (width: number) => void }).__setWidth = (width) =>
  flushSync(() => setWidthGlobal?.(width))

;(window as { __measure?: () => unknown }).__measure = () => {
  const main = document.querySelector('.conversation-main') as HTMLElement
  const compose = document.querySelector('.composer') as HTMLElement
  const composerBar = compose.querySelector('.composer-bar') as HTMLElement
  const bar = compose.querySelector('.call-bar') as HTMLElement
  const card = document.querySelector('.call-card') as HTMLElement
  const dock = document.querySelector('.composer-dock') as HTMLElement
  const thread = document.querySelector('.thread-frame') as HTMLElement
  const bubbles = document.querySelector('.call-card-bubbles') as HTMLElement | null
  const timer = bar.querySelector('.call-bar-timer') as HTMLElement
  const hangup = bar.querySelector('.call-bar-hangup') as HTMLElement
  const box = (el: HTMLElement): Box => {
    const rect = el.getBoundingClientRect()
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    }
  }
  const overflowX = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1
  const mainBox = box(main)
  const cardBox = box(card)
  const dockBox = box(dock)
  return {
    barInsideComposer: compose.contains(bar),
    barInsideComposerBar: composerBar.contains(bar),
    barOverflowX: overflowX(bar),
    barWidth: box(bar).width,
    composerOverflowX: overflowX(compose),
    cardVisible: cardBox.width > 0 && cardBox.height > 0,
    cardOverflowX: overflowX(card),
    cardWithinMain:
      cardBox.left >= mainBox.left - 1 &&
      cardBox.right <= mainBox.right + 1 &&
      cardBox.top >= mainBox.top - 1 &&
      cardBox.bottom <= mainBox.bottom + 1,
    cardAboveComposer: cardBox.bottom <= dockBox.top + 1,
    pageOverflowX:
      document.documentElement.scrollWidth > (document.getElementById('root')?.clientWidth ?? 0) + 1,
    bubbleCount: document.querySelectorAll('.call-card-bubble').length,
    bubblesVisible: bubbles ? bubbles.getBoundingClientRect().height > 0 : false,
    timerText: timer.textContent ?? '',
    timerColor: getComputedStyle(timer).color,
    hangupBackground: getComputedStyle(hangup).backgroundColor,
    threadBlurred: getComputedStyle(thread).filter.includes('blur'),
    threadOpacity: Number(getComputedStyle(thread).opacity),
    waveCount: document.querySelectorAll('.call-wave').length,
    cardBox,
    mainBox,
  }
}

;(window as { __focusTranscript?: () => boolean }).__focusTranscript = () => {
  const trigger = document.querySelector('.call-bar-transcript') as HTMLElement | null
  trigger?.focus()
  return document.activeElement === trigger
}
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, '../../assistant/fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, '../../assistant/tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, '../../assistant/panel.css'))}">
<link rel="stylesheet" href="${href(join(here, './call.css'))}">
<style>
  html, body { margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { display: flex; width: 900px; height: 800px; }
</style>
<div id="root"></div>
<script src="dist/harness.js"></script>`
}

const DRIVER = `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 900,
      webPreferences: { offscreen: true },
    })
    await win.loadURL(process.env.CALL_LAYOUT_URL)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const evaluate = (code) => win.webContents.executeJavaScript(code)
    const measureAt = async (width) => {
      await evaluate('window.__setWidth(' + width + ')')
      await new Promise((resolve) => setTimeout(resolve, 250))
      return evaluate('window.__measure()')
    }
    const narrow = await measureAt(340)
    const wide = await measureAt(720)
    win.webContents.focus()
    await evaluate('window.__focusTranscript()')
    const focused = await evaluate("document.activeElement === document.querySelector('.call-bar-transcript')")
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: ' ',
      code: 'Space',
      text: ' ',
      windowsVirtualKeyCode: 32,
      nativeVirtualKeyCode: 32,
    })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: ' ',
      code: 'Space',
      windowsVirtualKeyCode: 32,
      nativeVirtualKeyCode: 32,
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const afterKey = await evaluate(\`({
      pressed: document.querySelector('.call-bar-transcript')?.getAttribute('aria-pressed') ?? null,
      label: document.querySelector('.call-bar-transcript')?.getAttribute('aria-label') ?? null,
      bubbles: document.querySelectorAll('.call-card-bubble').length,
      focused: document.activeElement === document.querySelector('.call-bar-transcript'),
    })\`)
    process.stdout.write('CALL_LAYOUT ' + JSON.stringify({ narrow, wide, focused, afterKey }) + '\\n')
    win.webContents.debugger.detach()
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

async function measureLayout(): Promise<Probe> {
  const dir = mkdtempSync(join(desktopRoot, '.call-layout-'))
  try {
    writeFileSync(join(dir, 'entry.tsx'), HARNESS_ENTRY)
    const html = join(dir, 'index.html')
    writeFileSync(html, fixtureHtml())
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
          name: 'CallLayoutHarness',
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
          CALL_LAYOUT_URL: `${pathToFileURL(html).href}?fake=1&fakeCall=speaking`,
        },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`call layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('CALL_LAYOUT '))
    if (!line) {
      throw new Error(`call layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('CALL_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('call layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the composer call bar and floating card inside the column at narrow and wide widths',
    async () => {
      const probe = await measureLayout()
      const detail = JSON.stringify(probe)
      for (const width of [probe.narrow, probe.wide]) {
        expect(width.barInsideComposer, detail).toBe(true)
        expect(width.barInsideComposerBar, detail).toBe(true)
        expect(width.barOverflowX, detail).toBe(false)
        expect(width.composerOverflowX, detail).toBe(false)
        expect(width.cardVisible, detail).toBe(true)
        expect(width.cardOverflowX, detail).toBe(false)
        expect(width.cardWithinMain, detail).toBe(true)
        expect(width.cardAboveComposer, detail).toBe(true)
        expect(width.pageOverflowX, detail).toBe(false)
        expect(width.bubbleCount, detail).toBe(2)
        expect(width.bubblesVisible, detail).toBe(true)
        expect(width.timerText, detail).toMatch(/^\d+:\d{2}$/)
        expect(width.timerColor, detail).not.toBe(width.hangupBackground)
        expect(width.hangupBackground, detail).not.toBe('rgba(0, 0, 0, 0)')
        expect(width.threadBlurred, detail).toBe(true)
        expect(width.threadOpacity, detail).toBeLessThan(1)
        expect(width.waveCount, detail).toBe(2)
      }
      expect(probe.wide.cardBox.width, detail).toBeLessThanOrEqual(720)
      expect(probe.focused, detail).toBe(true)
      expect(probe.afterKey.focused, detail).toBe(true)
      expect(probe.afterKey.pressed, detail).toBe('false')
      expect(probe.afterKey.label, detail).toBe('Show transcript')
      expect(probe.afterKey.bubbles, detail).toBe(0)
    },
  )
})
