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

type RecordProbe = {
  scroll: Box
  record: Box
  worked: Box | null
  bubble: Box | null
  output: Box | null
  note: Box | null
  meta: Box
  gap: number
  scrollHeight: number
  clientHeight: number
  scrollTop: number
}

type ThreadProbe = {
  scroll: Box
  frame: Box
  scroller: Box
  thread: Box
  firstMessage: Box
  lastMessage: Box
  paddingTop: number
  initialThreadTop: number
  initialThreadHeight: number
  scrollHeight: number
  clientHeight: number
  scrollTop: number
}

type Probe = {
  shortRecord: RecordProbe
  longRecord: RecordProbe
  noteRecord: RecordProbe
  shortThread: ThreadProbe
  longThread: ThreadProbe
  normalChat: ThreadProbe
  conversationMain: Box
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

function recordMarkup(options: { output?: number; note?: string }): string {
  const body =
    options.output === undefined
      ? `<p class="worker-transcript-note">${options.note ?? 'Working'}</p>`
      : `<div class="worker-transcript-output"><div class="markdown">${Array.from(
          { length: options.output },
          (_, index) => `<p>Progress line ${String(index + 1)}</p>`,
        ).join('')}</div></div>`
  return `<section class="worker-record" role="region" aria-label="Worker record">
    <p class="worker-transcript-worked">Working for 12s</p>
    ${body}
    <p class="worker-transcript-meta">Home server · command</p>
  </section>`
}

function threadMarkup(count: number): string {
  return `<div class="thread-frame">
    <div class="thread-scroll">
      <div class="thread" role="log" aria-label="Worker conversation">
        ${Array.from(
          { length: count },
          (_, index) =>
            `<article class="message" data-role="${index % 2 === 0 ? 'user' : 'assistant'}" data-message-id="m${String(index)}"><div class="bubble"><p class="plain-text">Worker update ${String(index + 1)}. The command finished and produced a short report.</p></div></article>`,
        ).join('')}
      </div>
      <p class="sr-only" role="status">Done</p>
    </div>
    <div class="scroll-to-bottom-bar"></div>
  </div>`
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const pane = (label: string, body: string) =>
    `<aside class="worker-pane" data-case="${label}">
      <header class="worker-pane-bar"><h2 class="worker-pane-name">${label}</h2></header>
      <div class="worker-pane-scroll">${body}</div>
    </aside>`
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
  #root { display: grid; grid-template-columns: repeat(3, 340px); width: 1020px; }
  .worker-pane { width: 340px; height: 620px; flex: none; }
  #normal { width: 340px; height: 620px; display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .conversation-main { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
</style>
<div id="root">
  ${pane('shortRecord', recordMarkup({ output: 1 }))}
  ${pane('longRecord', recordMarkup({ output: 40 }))}
  ${pane('noteRecord', recordMarkup({ note: 'Starting the command' }))}
  ${pane('shortThread', threadMarkup(2))}
  <aside class="worker-pane" data-case="longThread">
    <header class="worker-pane-bar"><h2 class="worker-pane-name">longThread</h2></header>
    <div class="worker-pane-scroll">${threadMarkup(40)}</div>
  </aside>
  <div id="normal"><div class="conversation-main">${threadMarkup(2)}</div></div>
</div>
<script>
  window.measureWorkerPane = async () => {
    const frames = async (count = 4) => {
      for (let index = 0; index < count; index += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    await frames()
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {
        top: Math.round(r.top * 100) / 100,
        bottom: Math.round(r.bottom * 100) / 100,
        left: Math.round(r.left * 100) / 100,
        right: Math.round(r.right * 100) / 100,
        width: Math.round(r.width * 100) / 100,
        height: Math.round(r.height * 100) / 100,
      }
    }
    const caseEl = (name) => document.querySelector('[data-case="' + name + '"]')
    const measureRecord = (name) => {
      const pane = caseEl(name)
      const scroll = pane.querySelector('.worker-pane-scroll')
      const record = scroll.querySelector('.worker-record')
      const output = record.querySelector('.worker-transcript-output')
      const meta = record.querySelector('.worker-transcript-meta')
      const result = {
        scroll: box(scroll),
        record: box(record),
        worked: box(record.querySelector('.worker-transcript-worked')),
        bubble: box(record.querySelector('.message')),
        output: box(output),
        note: box(record.querySelector('.worker-transcript-note')),
        meta: box(meta),
        gap: parseFloat(getComputedStyle(record).rowGap) || 0,
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
        scrollTop: 0,
      }
      scroll.scrollTop = scroll.scrollHeight
      result.meta = box(meta)
      result.scrollTop = scroll.scrollTop
      scroll.scrollTop = 0
      return result
    }
    const measureThread = (container) => {
      const scroll = container.querySelector('.thread-scroll')
      const frame = container.querySelector('.thread-frame')
      const thread = scroll.querySelector('.thread')
      const messages = [...thread.querySelectorAll('.message')]
      const initial = box(thread)
      const initialTop = initial.top
      const initialHeight = initial.height
      scroll.scrollTop = scroll.scrollHeight
      const result = {
        scroll: box(container),
        frame: box(frame),
        scroller: box(scroll),
        thread: initial,
        firstMessage: box(messages[0]),
        lastMessage: box(messages[messages.length - 1]),
        paddingTop: parseFloat(getComputedStyle(thread).paddingTop) || 0,
        initialThreadTop: initialTop,
        initialThreadHeight: initialHeight,
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
        scrollTop: scroll.scrollTop,
      }
      scroll.scrollTop = 0
      return result
    }
    const shortThread = measureThread(caseEl('shortThread').querySelector('.worker-pane-scroll'))
    const longThread = measureThread(caseEl('longThread').querySelector('.worker-pane-scroll'))
    const normalChat = measureThread(document.querySelector('#normal .conversation-main'))
    return {
      shortRecord: measureRecord('shortRecord'),
      longRecord: measureRecord('longRecord'),
      noteRecord: measureRecord('noteRecord'),
      shortThread,
      longThread,
      normalChat,
      conversationMain: box(document.querySelector('#normal .conversation-main')),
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

function measureWorkerPane(): Probe {
  const dir = mkdtempSync(join(tmpdir(), 'classify-worker-pane-'))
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
    const win = new BrowserWindow({ show: false, width: 1040, height: 640, useContentSize: true, webPreferences: { offscreen: true } })
    win.setContentSize(1040, 640)
    await win.loadFile(process.env.WORKER_PANE_HTML)
    const probe = await win.webContents.executeJavaScript('measureWorkerPane()')
    process.stdout.write('WORKER_PANE ' + JSON.stringify(probe) + '\\n')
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
        env: { ...process.env, WORKER_PANE_HTML: htmlPath },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`worker pane layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('WORKER_PANE '))
    if (!line)
      throw new Error(`worker pane layout render returned no probe\n${spawnDetail(result)}`)
    return JSON.parse(line.slice('WORKER_PANE '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe.skipIf(electronLibraries !== null)('worker pane layout', () => {
  it('starts a short record panel at the top and grows its output card', () => {
    const probe = measureWorkerPane()
    const detail = JSON.stringify(probe.shortRecord)
    expect(probe.shortRecord.record.top, detail).toBe(probe.shortRecord.scroll.top)
    expect(probe.shortRecord.worked, detail).not.toBeNull()
    if (probe.shortRecord.worked) {
      expect(probe.shortRecord.worked.top, detail).toBeGreaterThan(probe.shortRecord.scroll.top)
      expect(probe.shortRecord.worked.top, detail).toBeLessThan(probe.shortRecord.scroll.top + 60)
    }
    expect(probe.shortRecord.bubble, detail).toBeNull()
    expect(probe.shortRecord.record.height, detail).toBe(probe.shortRecord.scroll.height)
    expect(probe.shortRecord.record.bottom, detail).toBe(probe.shortRecord.scroll.bottom)
    expect(probe.shortRecord.output, detail).not.toBeNull()
    if (probe.shortRecord.output) {
      expect(probe.shortRecord.output.height, detail).toBeGreaterThan(200)
      expect(probe.shortRecord.output.bottom, detail).toBeCloseTo(
        probe.shortRecord.meta.top - probe.shortRecord.gap,
        1,
      )
    }
    expect(probe.shortRecord.scrollHeight, detail).toBeLessThanOrEqual(
      probe.shortRecord.clientHeight + 1,
    )
  })

  it('top-aligns a record panel without formatted output and fills the pane', () => {
    const probe = measureWorkerPane()
    const detail = JSON.stringify(probe.noteRecord)
    expect(probe.noteRecord.record.top, detail).toBe(probe.noteRecord.scroll.top)
    expect(probe.noteRecord.record.height, detail).toBe(probe.noteRecord.scroll.height)
    expect(probe.noteRecord.record.bottom, detail).toBe(probe.noteRecord.scroll.bottom)
    expect(probe.noteRecord.bubble, detail).toBeNull()
    expect(probe.noteRecord.note, detail).not.toBeNull()
    expect(probe.noteRecord.output, detail).toBeNull()
    if (probe.noteRecord.note) {
      expect(probe.noteRecord.note.top, detail).toBeGreaterThan(probe.noteRecord.scroll.top)
      expect(probe.noteRecord.note.bottom, detail).toBeLessThan(
        probe.noteRecord.scroll.bottom - 200,
      )
    }
  })

  it('grows a long record panel naturally and scrolls the pane', () => {
    const probe = measureWorkerPane()
    const detail = JSON.stringify(probe.longRecord)
    expect(probe.longRecord.record.top, detail).toBe(probe.longRecord.scroll.top)
    expect(probe.longRecord.bubble, detail).toBeNull()
    expect(probe.longRecord.scrollHeight, detail).toBeGreaterThan(
      probe.longRecord.clientHeight + 100,
    )
    expect(probe.longRecord.output, detail).not.toBeNull()
    if (probe.longRecord.output) {
      expect(probe.longRecord.output.height, detail).toBeGreaterThan(300)
    }
    expect(probe.longRecord.meta.bottom, detail).toBeLessThanOrEqual(
      probe.longRecord.scroll.bottom + 1,
    )
  })

  it('top-aligns a short thread transcript and fills the pane height', () => {
    const probe = measureWorkerPane()
    const detail = JSON.stringify(probe.shortThread)
    expect(probe.shortThread.frame.top, detail).toBe(probe.shortThread.scroll.top)
    expect(probe.shortThread.frame.height, detail).toBe(probe.shortThread.scroll.height)
    expect(probe.shortThread.initialThreadTop, detail).toBe(probe.shortThread.scroller.top)
    expect(probe.shortThread.firstMessage.top, detail).toBeGreaterThanOrEqual(
      probe.shortThread.initialThreadTop + probe.shortThread.paddingTop - 1,
    )
    expect(probe.shortThread.firstMessage.top, detail).toBeLessThan(
      probe.shortThread.scroller.top + 60,
    )
    expect(probe.shortThread.initialThreadHeight, detail).toBe(probe.shortThread.scroller.height)
    expect(probe.shortThread.firstMessage.bottom, detail).toBeLessThan(
      probe.shortThread.scroll.bottom - 200,
    )
  })

  it('keeps a long thread transcript scrollable to the latest row', () => {
    const probe = measureWorkerPane()
    const detail = JSON.stringify(probe.longThread)
    expect(probe.longThread.initialThreadTop, detail).toBe(probe.longThread.scroller.top)
    expect(probe.longThread.scroller.height, detail).toBe(probe.longThread.frame.height)
    expect(probe.longThread.scrollHeight, detail).toBeGreaterThan(
      probe.longThread.clientHeight + 100,
    )
    expect(probe.longThread.scrollTop, detail).toBeGreaterThan(0)
    expect(probe.longThread.lastMessage.bottom, detail).toBeLessThanOrEqual(
      probe.longThread.scroller.bottom + 1,
    )
  })

  it('keeps normal chat threads bottom-anchored', () => {
    const probe = measureWorkerPane()
    const detail = JSON.stringify(probe.normalChat)
    expect(probe.normalChat.scroller.height, detail).toBe(probe.conversationMain.height)
    expect(probe.normalChat.thread.bottom, detail).toBeCloseTo(probe.normalChat.scroller.bottom, 1)
    expect(probe.normalChat.thread.top, detail).toBeGreaterThan(probe.normalChat.scroller.top + 100)
  })
})
