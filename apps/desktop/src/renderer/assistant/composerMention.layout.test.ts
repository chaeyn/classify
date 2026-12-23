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

const MENTION_TEXT = `${'@Alpha '.repeat(12)}${'x'.repeat(25)} end`

type Rect = { left: number; top: number; bottom?: number }

type Probe = {
  value: string
  overlayText: string | null
  selection: [number, number]
  overlayCaret: Rect | null
  overlayLines: { start: number; end: number }[]
  textareaHeight: number
  highlightHeight: number | null
  caret: { left: number; top: number; bottom: number } | null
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

const HARNESS_ENTRY = `import { createRoot } from 'react-dom/client'
import { Composer } from '../src/renderer/assistant/Composer'
import { UiProvider } from '../src/renderer/assistant/ui'

const MEMBERS = [{ id: 'alpha', name: 'Alpha', displayName: 'Alpha' }]
document.documentElement.lang = 'ko'

function Harness() {
  return (
    <UiProvider container={null}>
      <div className="assistant" style={{ height: '100%' }}>
        <div className="conversation" data-kind="agent" style={{ height: '100%' }}>
          <div className="conversation-main">
            <div className="thread-frame">
              <div className="thread-scroll">
                <div className="thread" />
              </div>
            </div>
            <div className="composer-dock">
              <Composer
                placeholder="Message team"
                running={false}
                disabled={false}
                mentionMembers={MEMBERS}
                onSend={() => undefined}
                onAbort={() => undefined}
              />
            </div>
          </div>
        </div>
      </div>
    </UiProvider>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)

;(window as any).__composerState = () => {
  const el = document.querySelector('.composer-input')
  const highlight = document.querySelector('.composer-highlight')
  if (!el || !highlight) return null
  const nodes = []
  const walker = document.createTreeWalker(highlight, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) nodes.push(walker.currentNode)
  const rectAt = (offset, end = offset) => {
    let remaining = offset
    for (const node of nodes) {
      const length = node.textContent.length
      if (remaining <= length && end - offset <= length - remaining) {
        const range = document.createRange()
        range.setStart(node, remaining)
        range.setEnd(node, remaining + (end - offset))
        const box = range.getBoundingClientRect()
        return { left: box.left, top: box.top, bottom: box.bottom }
      }
      remaining -= length
    }
    return null
  }
  const overlayLines = []
  let current = null
  const overlayText = highlight.textContent
  for (let offset = 0; offset < overlayText.length; offset += 1) {
    const rect = rectAt(offset, offset + 1)
    if (!rect) continue
    if (!current || Math.abs(rect.top - current.top) > 1) {
      current = { top: rect.top, start: offset, end: offset + 1 }
      overlayLines.push(current)
    } else {
      current.end = offset + 1
    }
  }
  const selection = [el.selectionStart ?? 0, el.selectionEnd ?? 0]
  return {
    value: el.value,
    overlayText,
    selection,
    overlayCaret: rectAt(selection[0]),
    overlayLines: overlayLines.map((line) => ({ start: line.start, end: line.end })),
    textareaHeight: el.getBoundingClientRect().height,
    highlightHeight: highlight.getBoundingClientRect().height,
  }
}

;(window as any).__analyzeCaret = async (base64) => {
  const img = new Image()
  img.src = 'data:image/png;base64,' + base64
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const context = canvas.getContext('2d')
  context.drawImage(img, 0, 0)
  const field = document.querySelector('.composer-field').getBoundingClientRect()
  const x0 = Math.max(0, Math.floor(field.left))
  const x1 = Math.min(canvas.width, Math.ceil(field.right))
  const y0 = Math.max(0, Math.floor(field.top))
  const y1 = Math.min(canvas.height, Math.ceil(field.bottom))
  const data = context.getImageData(x0, y0, x1 - x0, y1 - y0).data
  let minX = 1e9
  let maxX = -1
  let minY = 1e9
  let maxY = -1
  let count = 0
  for (let y = 0; y < y1 - y0; y += 1) {
    for (let x = 0; x < x1 - x0; x += 1) {
      const index = (y * (x1 - x0) + x) * 4
      if (data[index] > 170 && data[index + 1] < 90 && data[index + 2] < 90) {
        count += 1
        const gx = x + x0
        const gy = y + y0
        if (gx < minX) minX = gx
        if (gx > maxX) maxX = gx
        if (gy < minY) minY = gy
        if (gy > maxY) maxY = gy
      }
    }
  }
  return count ? { caret: { left: minX, top: minY, bottom: maxY } } : { caret: null }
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
<link rel="stylesheet" href="${href(join(here, 'workers.css'))}">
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1000, height: 760, webPreferences: { offscreen: true } })
    await win.loadFile(path.join(__dirname, 'index.html'))
    const dbg = win.webContents.debugger
    dbg.attach('1.3')
    await dbg.sendCommand('Page.enable')
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1000, height: 760, deviceScaleFactor: 1, mobile: false })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const ready = await win.webContents.executeJavaScript("Boolean(document.querySelector('.composer-input'))")
      if (ready) break
      await sleep(50)
    }
    await win.webContents.executeJavaScript("(() => { document.documentElement.lang = 'ko'; const el = document.querySelector('.composer-input'); el.style.caretColor = 'rgb(255,0,0)'; el.focus(); return true })()")
    const text = ${JSON.stringify(MENTION_TEXT)}
    await dbg.sendCommand('Input.insertText', { text })
    await sleep(100)
    let probe = null
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const { data } = await dbg.sendCommand('Page.captureScreenshot', { format: 'png' })
      const pixel = await win.webContents.executeJavaScript('window.__analyzeCaret(' + JSON.stringify(data) + ')')
      if (pixel.caret) {
        const state = await win.webContents.executeJavaScript('window.__composerState()')
        probe = { ...state, caret: pixel.caret }
        break
      }
      await sleep(90)
    }
    if (!probe) {
      const state = await win.webContents.executeJavaScript('window.__composerState()')
      probe = { ...state, caret: null }
    }
    process.stdout.write('COMPOSER_MENTION_LAYOUT ' + JSON.stringify(probe) + '\\n')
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
  const dir = mkdtempSync(join(desktopRoot, '.composer-mention-layout-'))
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
          name: 'ComposerMentionHarness',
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
      throw new Error(`composer mention layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('COMPOSER_MENTION_LAYOUT '))
    if (!line) {
      throw new Error(`composer mention layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('COMPOSER_MENTION_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let probePromise: Promise<Probe> | null = null
function probe(): Promise<Probe> {
  probePromise ??= measureProbe()
  return probePromise
}

describe.skipIf(electronLibraries !== null)('composer mention layout', () => {
  it('keeps the textarea caret on the rendered text with wrapped mentions', async () => {
    const result = await probe()
    expect(result.value).toBe(MENTION_TEXT)
    expect(result.overlayText).toBe(MENTION_TEXT)
    expect(result.caret, JSON.stringify(result)).not.toBeNull()
    expect(result.overlayCaret, JSON.stringify(result)).not.toBeNull()
    if (!result.caret || !result.overlayCaret) return
    expect(
      Math.abs(result.caret.left - result.overlayCaret.left),
      JSON.stringify(result),
    ).toBeLessThanOrEqual(1.5)
    expect(
      Math.abs(result.caret.top - result.overlayCaret.top),
      JSON.stringify(result),
    ).toBeLessThanOrEqual(1.5)
  }, 120_000)
})
