// @vitest-environment jsdom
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

type Box = { left: number; top: number; right: number; bottom: number }
type Probe = {
  scroller: Box
  thread: Box
  first: Box
  last: Box
  second: Box | null
  clientHeight: number
  scrollHeight: number
  scrollTop: number
  paddingTop: number
  paddingBottom: number
  afterScroll: Box | null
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

function row(index: number, role: 'user' | 'assistant'): string {
  return `<article class="message" data-role="${role}" data-message-id="m${String(index)}">
    <div class="bubble"><p class="plain-text">Message ${String(index)}</p></div>
  </article>`
}

function rows(count: number): string {
  return Array.from({ length: count }, (_, index) =>
    row(index, index % 2 === 0 ? 'user' : 'assistant'),
  ).join('')
}

function fixtureHtml(kind: 'group' | 'agent', count: number): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'direct-message-actions.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .assistant { display: flex; flex-direction: column; width: 900px; height: 800px; }
  .conversation { flex: 1; min-height: 0; }
  .composer-dock { flex-shrink: 0; }
  .composer { height: 72px; }
</style>
<div class="assistant">
  <main class="conversation" data-kind="${kind}">
    <div class="conversation-main">
      <div class="thread-frame">
        <div class="thread-scroll">
          <div class="thread" role="log" aria-label="Thread">${rows(count)}</div>
          <p class="sr-only" role="status"></p>
        </div>
        <div class="scroll-to-bottom-bar"></div>
      </div>
      <div class="composer-dock">
        <div class="composer"><div class="composer-bar"></div></div>
      </div>
    </div>
  </main>
</div>
<script>
  window.measureThread = () => {
    const scroller = document.querySelector('.thread-scroll')
    const thread = document.querySelector('.thread')
    const items = [...document.querySelectorAll('.thread > .message')]
    if (!scroller || !thread || items.length === 0) return { error: 'missing thread rows' }
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
    const style = getComputedStyle(thread)
    const before = {
      scroller: box(scroller),
      thread: box(thread),
      first: box(items[0]),
      last: box(items[items.length - 1]),
      second: items.length > 1 ? box(items[1]) : null,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      scrollTop: scroller.scrollTop,
      paddingTop: parseFloat(style.paddingTop),
      paddingBottom: parseFloat(style.paddingBottom),
      afterScroll: null,
    }
    scroller.scrollTop = scroller.scrollHeight
    return {
      ...before,
      scrollTop: before.scrollTop,
      afterScroll: box(items[items.length - 1]),
    }
  }
  window.growThread = () => {
    const scroller = document.querySelector('.thread-scroll')
    const thread = document.querySelector('.thread')
    const items = [...document.querySelectorAll('.thread > .message')]
    if (!scroller || !thread || items.length === 0) return { error: 'missing thread rows' }
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
    const before = {
      first: box(items[0]),
      last: box(items[items.length - 1]),
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
    }
    const added = document.createElement('article')
    added.className = 'message'
    added.dataset.role = 'assistant'
    added.dataset.messageId = 'm-added'
    added.innerHTML = '<div class="bubble"><p class="plain-text">Added row</p></div>'
    thread.appendChild(added)
    const next = document.querySelectorAll('.thread > .message')
    return {
      scroller: box(scroller),
      before,
      first: box(items[0]),
      previousLast: box(items[items.length - 1]),
      afterLast: box(next[next.length - 1]),
      paddingBottom: parseFloat(getComputedStyle(thread).paddingBottom),
      afterScrollTop: scroller.scrollTop,
      afterScrollHeight: scroller.scrollHeight,
      afterClientHeight: scroller.clientHeight,
    }
  }
</script>`
}

type GrowProbe = {
  scroller: Box
  before: { first: Box; last: Box; scrollTop: number; scrollHeight: number; clientHeight: number }
  first: Box
  previousLast: Box
  afterLast: Box
  paddingBottom: number
  afterScrollTop: number
  afterScrollHeight: number
  afterClientHeight: number
}

function runProbe<T>(
  kind: 'group' | 'agent',
  count: number,
  expression: string,
): T | { error: string } {
  const dir = mkdtempSync(join(tmpdir(), 'classify-thread-placement-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(kind, count))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.THREAD_HTML)
    const probe = await win.webContents.executeJavaScript(process.env.THREAD_PROBE)
    process.stdout.write('THREAD_PLACEMENT ' + JSON.stringify(probe) + '\\n')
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
      env: { ...process.env, THREAD_HTML: htmlPath, THREAD_PROBE: expression },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) throw new Error(`thread placement render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('THREAD_PLACEMENT '))
  if (!line) throw new Error(`thread placement render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('THREAD_PLACEMENT '.length)) as T | { error: string }
}

function measureThread(kind: 'group' | 'agent', count: number): Probe | { error: string } {
  return runProbe<Probe>(kind, count, 'measureThread()')
}

function growThread(kind: 'group' | 'agent', count: number): GrowProbe | { error: string } {
  return runProbe<GrowProbe>(kind, count, 'growThread()')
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

describe('thread placement', () => {
  it.skipIf(electronLibraries !== null)(
    'rests a short team thread on the bottom of the scroller with the gap above',
    () => {
      const probe = measureThread('group', 2)
      const detail = JSON.stringify(probe)
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      expect(probe.scrollHeight).toBe(probe.clientHeight)
      expect(probe.scrollTop).toBe(0)
      expect(probe.scroller.bottom - probe.last.bottom, detail).toBeCloseTo(probe.paddingBottom, 0)
      const gapAbove = probe.first.top - probe.scroller.top - probe.paddingTop
      expect(gapAbove, detail).toBeGreaterThan(200)
      expect(probe.second, detail).not.toBeNull()
      if (probe.second) {
        expect(probe.second.top - probe.first.bottom, detail).toBeLessThan(24)
      }
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'rests a short direct thread on the bottom of the scroller with the gap above',
    () => {
      const probe = measureThread('agent', 1)
      const detail = JSON.stringify(probe)
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      expect(probe.scrollHeight).toBe(probe.clientHeight)
      expect(probe.scroller.bottom - probe.last.bottom, detail).toBeCloseTo(probe.paddingBottom, 0)
      const gapAbove = probe.first.top - probe.scroller.top - probe.paddingTop
      expect(gapAbove, detail).toBeGreaterThan(200)
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps a long thread scrolling from the top and ends at the bottom',
    () => {
      const probe = measureThread('group', 40)
      const detail = JSON.stringify(probe)
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      expect(probe.scrollHeight, detail).toBeGreaterThan(probe.clientHeight + 200)
      expect(probe.thread.top - probe.scroller.top, detail).toBeLessThan(2)
      expect(probe.first.top - probe.scroller.top, detail).toBeLessThanOrEqual(
        probe.paddingTop + 16,
      )
      expect(probe.afterScroll, detail).not.toBeNull()
      if (probe.afterScroll) {
        expect(probe.scroller.bottom - probe.afterScroll.bottom, detail).toBeCloseTo(
          probe.paddingBottom,
          0,
        )
      }
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps a short thread pinned to the bottom when a row is added',
    () => {
      const probe = growThread('group', 2)
      const detail = JSON.stringify(probe)
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      expect(probe.afterScrollHeight).toBe(probe.before.clientHeight)
      expect(probe.afterClientHeight).toBe(probe.before.clientHeight)
      expect(probe.previousLast.bottom, detail).toBeLessThan(probe.before.last.bottom)
      expect(probe.afterScrollTop).toBe(0)
      expect(probe.scroller.bottom - probe.afterLast.bottom, detail).toBeCloseTo(
        probe.paddingBottom,
        0,
      )
      expect(probe.previousLast.bottom - probe.afterLast.top, detail).toBeLessThan(24)
      expect(probe.first.top, detail).toBeLessThan(probe.before.first.top)
    },
    120_000,
  )
})
