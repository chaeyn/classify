// @vitest-environment jsdom
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

const WIDTHS = [
  { id: 'narrow', width: 360 },
  { id: 'wide', width: 1280 },
] as const

const CASES = {
  single: 'Run the check:\n\n```sh\nnpm run check\n```',
  multiline:
    'Then commit:\n\n```sh\ngit add apps/desktop/src/renderer/assistant/Markdown.tsx\ngit commit -m "feat(desktop): copy code blocks in messages"\n```',
  long: `\`\`\`text\n${'npm run check -- --filter '.padEnd(150, 'x')}\n\`\`\``,
} as const

type CaseId = keyof typeof CASES

type Box = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}
type CaseProbe = {
  block: Box
  pre: Box
  code: Box
  visibleCode: Box
  button: Box | null
  overflowX: string
  scrollable: boolean
  scrolled: number
  root: Box
  article: Box
  viewport: number
}
type FocusProbe = {
  active: boolean
  focusVisible: boolean
  outlineStyle: string
  outlineWidth: string
  backgroundBefore: string
  backgroundAfter: string
  colorBefore: string
  colorAfter: string
}
type Probe = {
  cases: Record<CaseId, CaseProbe | { error: string }>
  tab: { from: string | null; to: string | null; label: string | null; role: string | null }
  focus: FocusProbe | { error: string }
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

function caseMarkup(): string {
  return Object.entries(CASES)
    .map(
      ([id, text]) =>
        `<article class="message" data-role="assistant" data-case="${id}"><div class="bubble">${renderToStaticMarkup(
          createElement(Markdown, { text, breaks: true }),
        )}</div></article>`,
    )
    .join('')
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body { height: 100%; margin: 0; }
  body { overflow: hidden; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .assistant { height: 100%; }
  .thread { margin-top: 0; }
  .thread-scroll { overflow: visible; }
</style>
<div class="assistant" id="root">
  <main class="conversation" data-kind="agent">
    <div class="conversation-main">
      <div class="thread-frame">
        <div class="thread-scroll">
          <div class="thread" role="log">${caseMarkup()}</div>
        </div>
      </div>
    </div>
  </main>
</div>
<script>
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }
  window.measure = (width) => {
    const root = document.getElementById('root')
    root.style.width = width + 'px'
    const rootBox = box(root)
    const cases = {}
    for (const article of document.querySelectorAll('article[data-case]')) {
      const id = article.dataset.case
      const block = article.querySelector('.md-code-block')
      const pre = block && block.querySelector('pre')
      const code = pre && pre.querySelector('code')
      if (!block || !pre || !code) {
        cases[id] = { error: 'missing code block' }
        continue
      }
      const button = block.querySelector('button')
      const blockBox = box(block)
      const preBox = box(pre)
      const codeBox = box(code)
      const visibleCode = {
        left: Math.max(codeBox.left, preBox.left),
        top: Math.max(codeBox.top, preBox.top),
        right: Math.min(codeBox.right, preBox.right),
        bottom: Math.min(codeBox.bottom, preBox.bottom),
        width: 0,
        height: 0,
      }
      visibleCode.width = Math.max(0, visibleCode.right - visibleCode.left)
      visibleCode.height = Math.max(0, visibleCode.bottom - visibleCode.top)
      const scrollable = pre.scrollWidth > pre.clientWidth
      let scrolled = 0
      if (scrollable) {
        pre.scrollLeft = 48
        scrolled = pre.scrollLeft
        pre.scrollLeft = 0
      }
      cases[id] = {
        block: blockBox,
        pre: preBox,
        code: codeBox,
        visibleCode,
        button: button ? box(button) : null,
        overflowX: getComputedStyle(pre).overflowX,
        scrollable,
        scrolled,
        root: rootBox,
        article: box(article),
        viewport: innerWidth,
      }
    }
    return { cases }
  }
  window.buttonBefore = () => {
    const button = document.querySelector('.md-code-copy')
    if (!button) return { error: 'missing copy button' }
    const style = getComputedStyle(button)
    return { background: style.backgroundColor, color: style.color }
  }
  window.readFocus = () => {
    const el = document.activeElement
    const button = document.querySelector('.md-code-copy')
    if (!el || !button) return { error: 'missing focus state' }
    const style = getComputedStyle(button)
    return {
      active: el === button,
      tag: el.tagName,
      label: el.getAttribute('aria-label'),
      role: el.getAttribute('role'),
      focusVisible: button.matches(':focus-visible'),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      backgroundAfter: style.backgroundColor,
      colorAfter: style.color,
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

function measureLayouts(): Record<string, Probe> {
  const dir = mkdtempSync(join(tmpdir(), 'classify-code-copy-layout-'))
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
    const win = new BrowserWindow({ show: false, width: 1400, height: 1000, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.COPY_HTML)
    win.webContents.debugger.attach('1.3')
    const probes = {}
    for (const size of ${JSON.stringify(WIDTHS)}) {
      const measured = await win.webContents.executeJavaScript('measure(' + size.width + ')')
      await win.webContents.executeJavaScript('(() => { document.activeElement instanceof HTMLElement && document.activeElement.blur(); return true })()')
      const beforeFocus = await win.webContents.executeJavaScript('buttonBefore()')
      const beforeTab = await win.webContents.executeJavaScript('(() => { const pre = document.querySelector(".md-code-block pre"); if (!pre) return null; pre.focus(); return document.activeElement === pre ? "pre" : document.activeElement && document.activeElement.tagName })()')
      const tabKey = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 }
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...tabKey })
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...tabKey })
      await new Promise((resolve) => setTimeout(resolve, 60))
      const afterTab = await win.webContents.executeJavaScript('readFocus()')
      const focus = afterTab.error ? afterTab : { ...afterTab, backgroundBefore: beforeFocus.background, colorBefore: beforeFocus.color }
      probes[size.id] = { cases: measured.cases, focus, tab: { from: beforeTab, to: afterTab.tag ?? null, label: afterTab.label ?? null, role: afterTab.role ?? null } }
    }
    process.stdout.write('COPY_LAYOUT ' + JSON.stringify(probes) + '\\n')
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
      env: { ...process.env, COPY_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) throw new Error(`code copy layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('COPY_LAYOUT '))
  if (!line) throw new Error(`code copy layout render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('COPY_LAYOUT '.length)) as Record<string, Probe>
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5
  )
}

describe('code block copy button layout', () => {
  it.skipIf(electronLibraries !== null)(
    'places the copy button beside one-line blocks and above multi-line blocks without covering code',
    () => {
      const probes = measureLayouts()
      for (const size of WIDTHS) {
        const probe = probes[size.id]
        expect(probe).toBeDefined()
        if (!probe) continue
        for (const id of ['single', 'multiline', 'long'] as const) {
          const item = probe.cases[id]
          expect(item).not.toHaveProperty('error')
          if ('error' in item) continue
          const detail = JSON.stringify({ size: size.id, id, item })
          expect(item.button, detail).not.toBeNull()
          if (!item.button) continue
          const button = item.button
          expect(button.width, detail).toBeGreaterThanOrEqual(24)
          expect(button.height, detail).toBeGreaterThanOrEqual(24)
          expect(button.left, detail).toBeGreaterThanOrEqual(item.block.left - 0.5)
          expect(button.right, detail).toBeLessThanOrEqual(item.block.right + 0.5)
          expect(button.top, detail).toBeGreaterThanOrEqual(item.block.top - 0.5)
          expect(button.bottom, detail).toBeLessThanOrEqual(item.block.bottom + 0.5)
          expect(item.block.right, detail).toBeLessThanOrEqual(item.root.right + 0.5)
          expect(item.block.right, detail).toBeLessThanOrEqual(item.article.right + 0.5)
          expect(overlaps(button, item.pre), detail).toBe(false)
          expect(overlaps(button, item.visibleCode), detail).toBe(false)
        }

        const single = probe.cases.single
        const long = probe.cases.long
        const multiline = probe.cases.multiline
        if ('error' in single || 'error' in long || 'error' in multiline) continue
        for (const item of [single, long]) {
          const detail = JSON.stringify({ size: size.id, item })
          expect(item.button, detail).not.toBeNull()
          if (!item.button) continue
          const center = (box: Box) => (box.top + box.bottom) / 2
          expect(item.button.left, detail).toBeGreaterThanOrEqual(item.pre.right - 0.5)
          expect(Math.abs(center(item.button) - center(item.pre)), detail).toBeLessThanOrEqual(1)
        }

        const multiDetail = JSON.stringify({ size: size.id, item: multiline })
        expect(multiline.button, multiDetail).not.toBeNull()
        if (multiline.button) {
          expect(multiline.button.bottom, multiDetail).toBeLessThanOrEqual(multiline.pre.top + 0.5)
          expect(multiline.button.left, multiDetail).toBeGreaterThan(
            multiline.block.left + multiline.block.width / 2,
          )
          expect(
            multiline.block.right - multiline.button.right,
            multiDetail,
          ).toBeGreaterThanOrEqual(0)
          expect(multiline.block.right - multiline.button.right, multiDetail).toBeLessThanOrEqual(
            16,
          )
        }

        const longDetail = JSON.stringify({ size: size.id, item: long })
        expect(long.overflowX, longDetail).toBe('auto')
        expect(long.scrollable, longDetail).toBe(true)
        expect(long.scrolled, longDetail).toBeGreaterThan(0)

        const focus = probe.focus
        const focusDetail = JSON.stringify({ size: size.id, focus })
        expect(focus).not.toHaveProperty('error')
        if ('error' in focus) continue
        expect(focus.active, focusDetail).toBe(true)
        expect(focus.focusVisible, focusDetail).toBe(true)
        expect(focus.outlineStyle, focusDetail).not.toBe('none')
        expect(parseFloat(focus.outlineWidth), focusDetail).toBeGreaterThan(0)
        expect(focus.backgroundAfter, focusDetail).not.toBe(focus.backgroundBefore)
        expect(probe.tab, focusDetail).toEqual({
          from: 'pre',
          to: 'BUTTON',
          label: 'Copy code',
          role: null,
        })
      }
    },
    120_000,
  )
})
