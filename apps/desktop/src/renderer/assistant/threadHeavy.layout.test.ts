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

type Box = {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

type Probe = {
  rows: number
  scroller: Box
  threadFrame: Box
  composerDock: Box
  workerDock: Box | null
  composer: Box
  lastRow: Box
  offscreenVisibility: string
  offscreenHeight: number
  visibleHeight: number
  scrollHeight: number
  scrollTop: number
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

function row(index: number): string {
  const role = index % 5 === 0 ? 'user' : 'assistant'
  const text =
    'Fake team update ' +
    String(index) +
    '. ' +
    'The team reviewed the release checklist and agreed on the next steps for the desktop build. '.repeat(
      10,
    )
  return `<article class="message" data-role="${role}" data-message-id="m${String(index)}">
    <div class="bubble"><p class="plain-text">${text}</p></div>
  </article>`
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const rows = Array.from({ length: 540 }, (_, index) => row(index)).join('')
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'workers.css'))}">
<link rel="stylesheet" href="${href(join(here, '../workspace/workspace.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { width: 1280px; height: 860px; }
  .assistant { display: flex; flex-direction: column; height: 100%; }
  .assistant-body { display: flex; flex: 1; min-height: 0; }
  .assistant-body > .sidebar { display: flex; flex-direction: column; flex-shrink: 0; width: 240px; min-height: 0; }
  .assistant-body > .workspace { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
  .assistant-body .conversation { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
</style>
<div id="root">
  <div class="assistant">
    <div class="assistant-body">
      <aside class="sidebar"></aside>
      <div class="workspace">
        <main class="conversation" data-kind="group">
          <div class="conversation-main">
            <div class="thread-frame">
              <div class="thread-scroll">
                <div class="thread" role="log" aria-label="Team conversation">${rows}</div>
              </div>
              <div class="scroll-to-bottom-bar"></div>
            </div>
            <div class="composer-dock">
              <div class="worker-dock">
                <div class="worker-dock-toggle">Workers</div>
              </div>
              <div class="composer"><div class="composer-bar"></div></div>
            </div>
          </div>
        </main>
      </div>
    </div>
  </div>
</div>
<script>
  window.measureHeavyThread = async () => {
    const scroller = document.querySelector('.thread-scroll')
    const rows = [...document.querySelectorAll('.thread > .message')]
    const offscreen = rows[100]
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return {
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        height: Math.round(r.height),
      }
    }
    scroller.scrollTop = scroller.scrollHeight
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const offscreenVisibility = getComputedStyle(offscreen).contentVisibility
    const offscreenHeight = Math.round(offscreen.getBoundingClientRect().height)
    scroller.scrollTop = offscreen.offsetTop - 40
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const visibleHeight = Math.round(offscreen.getBoundingClientRect().height)
    scroller.scrollTop = scroller.scrollHeight
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const workerDock = document.querySelector('.worker-dock')
    return {
      rows: rows.length,
      scroller: box(scroller),
      threadFrame: box(document.querySelector('.thread-frame')),
      composerDock: box(document.querySelector('.composer-dock')),
      workerDock: workerDock ? box(workerDock) : null,
      composer: box(document.querySelector('.composer')),
      lastRow: box(rows[rows.length - 1]),
      offscreenVisibility,
      offscreenHeight,
      visibleHeight,
      scrollHeight: scroller.scrollHeight,
      scrollTop: scroller.scrollTop,
    }
  }
</script>`
}

function spawnDetail(result: SpawnSyncReturns<string>): string {
  return [
    `status: ${result.status === null ? 'null' : String(result.status)}`,
    `signal: ${result.signal ?? 'none'}`,
    `error: ${result.error ? result.error.message : 'none'}`,
    `stderr: ${result.stderr || '(empty)'}`,
    `stdout: ${result.stdout || '(empty)'}`,
  ].join('\n')
}

function measureHeavyThread(): Probe {
  const dir = mkdtempSync(join(tmpdir(), 'classify-thread-heavy-'))
  try {
    const htmlPath = join(dir, 'fixture.html')
    const scriptPath = join(dir, 'measure.cjs')
    writeFileSync(htmlPath, fixtureHtml())
    writeFileSync(
      scriptPath,
      `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1280, height: 860, useContentSize: true, webPreferences: { offscreen: true } })
    win.setContentSize(1280, 860)
    await win.loadFile(process.env.THREAD_HTML)
    const probe = await win.webContents.executeJavaScript('measureHeavyThread()')
    process.stdout.write('THREAD_HEAVY ' + JSON.stringify(probe) + '\\n')
    win.destroy()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error) + '\\n')
    app.exit(1)
  }
})
`,
    )
    const result = spawnSync(
      electronBinary(),
      [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--ozone-platform=headless',
        `--user-data-dir=${join(dir, 'user-data')}`,
        scriptPath,
      ],
      {
        env: { ...process.env, THREAD_HTML: htmlPath },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`thread heavy layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('THREAD_HEAVY '))
    if (!line)
      throw new Error(`thread heavy layout render returned no probe\n${spawnDetail(result)}`)
    return JSON.parse(line.slice('THREAD_HEAVY '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe.skipIf(electronLibraries !== null)('thread heavy layout', () => {
  it('keeps the thread frame, composer dock, and worker dock pinned with huge content', () => {
    const probe = measureHeavyThread()
    const detail = JSON.stringify(probe)
    expect(probe.rows).toBe(540)
    expect(probe.scroller.height, detail).toBeGreaterThan(0)
    expect(probe.scroller.height, detail).toBe(probe.threadFrame.height)
    expect(probe.threadFrame.bottom, detail).toBe(probe.composerDock.top)
    expect(probe.composerDock.bottom, detail).toBe(860)
    expect(probe.composerDock.left, detail).toBe(240)
    expect(probe.workerDock, detail).not.toBeNull()
    if (probe.workerDock) {
      expect(probe.workerDock.top, detail).toBeGreaterThanOrEqual(probe.threadFrame.bottom - 1)
      expect(probe.workerDock.height, detail).toBeGreaterThan(0)
      expect(probe.workerDock.bottom, detail).toBeLessThanOrEqual(probe.composer.top + 1)
    }
    expect(probe.composer.bottom, detail).toBeLessThanOrEqual(probe.composerDock.bottom)
    expect(probe.scrollHeight, detail).toBeGreaterThan(probe.scroller.height * 2)
    expect(probe.lastRow.bottom, detail).toBeLessThanOrEqual(probe.scroller.bottom + 1)
  }, 120_000)

  it('does not skip paint or change height for off-screen rows', () => {
    const probe = measureHeavyThread()
    const detail = JSON.stringify(probe)
    expect(probe.offscreenVisibility, detail).toBe('visible')
    expect(probe.offscreenHeight, detail).toBeGreaterThan(96)
    expect(probe.visibleHeight, detail).toBe(probe.offscreenHeight)
  }, 120_000)
})
