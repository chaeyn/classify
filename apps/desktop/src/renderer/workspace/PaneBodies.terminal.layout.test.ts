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

const SIZES = [
  { id: 'narrow', width: 423, height: 718 },
  { id: 'tight', width: 240, height: 360 },
  { id: 'wide', width: 1008, height: 718 },
] as const

const LONG_OUTPUT = Array.from({ length: 220 }, (_, index) => {
  const number = String(index + 1).padStart(4, '0')
  return index === 209 ? `long ${'x'.repeat(500)}` : number
}).join('\n')

const VARIANTS = [
  { id: 'long', output: LONG_OUTPUT, failure: null, scrolls: true },
  { id: 'short', output: 'bye now', failure: null, scrolls: false },
  { id: 'none', output: null, failure: null, scrolls: null },
  {
    id: 'failure',
    output: LONG_OUTPUT,
    failure: 'Could not start a shell on this computer.',
    scrolls: true,
  },
] as const

type VariantId = (typeof VARIANTS)[number]['id']

type Box = {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

type Scroll = {
  clientHeight: number
  scrollHeight: number
  scrollTop: number
  maxScrollTop: number
  clientWidth: number
  scrollWidth: number
}

type Probe = {
  pane: Box
  body: Box
  ended: Box
  title: Box
  label: Box | null
  pre: Box | null
  failure: Box | null
  lastLine: Box | null
  scroll: Scroll | null
  docScrollWidth: number
  docClientWidth: number
}

type Row = { size: string; variant: VariantId } & Probe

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

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function endedBody(output: string | null, failure: string | null): string {
  const outputHtml =
    output === null
      ? ''
      : `<p class="pane-restore-detail">Last output</p><pre class="pane-terminal-output">${escapeHtml(output)}</pre>`
  const failureHtml =
    failure === null
      ? ''
      : `<p class="runs-terminal-failure" role="alert">${escapeHtml(failure)}</p>`
  return (
    '<div class="pane-empty pane-unavailable pane-ended" role="status">' +
    '<p class="rail-empty">The shell exited with code 0.</p>' +
    outputHtml +
    failureHtml +
    '</div>'
  )
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const bodies = Object.fromEntries(
    VARIANTS.map((variant) => [variant.id, endedBody(variant.output, variant.failure)]),
  )
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, '../assistant/fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, '../assistant/tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, '../assistant/panel.css'))}">
<link rel="stylesheet" href="${href(join(here, '../runs/runs.css'))}">
<link rel="stylesheet" href="${href(join(here, 'workspace.css'))}">
<style>
  html, body { height: 100%; margin: 0; }
  body { overflow: hidden; }
</style>
<div class="assistant" id="root"></div>
<script>
  const bodies = ${JSON.stringify(bodies)}
  const shell = (body) =>
    '<div class="workspace" style="height:100%">' +
    '<div class="workspace-slot" style="min-height:0">' +
    '<section class="workspace-pane" data-kind="terminal" data-focused style="height:100%">' +
    '<header class="pane-header"><div class="pane-header-main">' +
    '<span class="pane-header-title">term-abc</span>' +
    '<span class="pane-header-secondary"><span class="pane-header-state">Shell ended</span></span>' +
    '</div><div class="pane-header-actions"><button class="runs-button">Restart shell</button></div></header>' +
    '<div class="workspace-pane-body">' + body + '</div></section></div></div>'
  const box = (rect) => ({
    top: Math.round(rect.top * 100) / 100,
    bottom: Math.round(rect.bottom * 100) / 100,
    left: Math.round(rect.left * 100) / 100,
    right: Math.round(rect.right * 100) / 100,
    width: Math.round(rect.width * 100) / 100,
    height: Math.round(rect.height * 100) / 100,
  })
  window.measure = (width, height, variant) => {
    const root = document.getElementById('root')
    root.style.width = width + 'px'
    root.style.height = height + 'px'
    root.innerHTML = shell(bodies[variant])
    const pane = root.querySelector('.workspace-pane')
    const body = root.querySelector('.workspace-pane-body')
    const ended = root.querySelector('.pane-ended')
    const pre = root.querySelector('.pane-terminal-output')
    const title = root.querySelector('.pane-ended > .rail-empty')
    const label = root.querySelector('.pane-ended > .pane-restore-detail')
    const failure = root.querySelector('.pane-ended > .runs-terminal-failure')
    let lastLine = null
    if (pre) {
      pre.scrollTop = pre.scrollHeight
      const node = pre.firstChild
      const end = pre.textContent.length
      const range = document.createRange()
      range.setStart(node, Math.max(0, end - 4))
      range.setEnd(node, end)
      lastLine = box(range.getBoundingClientRect())
    }
    return {
      pane: box(pane.getBoundingClientRect()),
      body: box(body.getBoundingClientRect()),
      ended: box(ended.getBoundingClientRect()),
      title: box(title.getBoundingClientRect()),
      label: label ? box(label.getBoundingClientRect()) : null,
      pre: pre ? box(pre.getBoundingClientRect()) : null,
      failure: failure ? box(failure.getBoundingClientRect()) : null,
      lastLine,
      scroll: pre
        ? {
            clientHeight: pre.clientHeight,
            scrollHeight: pre.scrollHeight,
            scrollTop: pre.scrollTop,
            maxScrollTop: pre.scrollHeight - pre.clientHeight,
            clientWidth: pre.clientWidth,
            scrollWidth: pre.scrollWidth,
          }
        : null,
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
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

function measureLayouts(): readonly Row[] {
  const dir = mkdtempSync(join(tmpdir(), 'maru-ended-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml())
  const requests = SIZES.flatMap((size) =>
    VARIANTS.map((variant) => ({ ...size, variant: variant.id })),
  )
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1400,
    height: 1000,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.ENDED_HTML)
    const rows = []
    for (const request of ${JSON.stringify(requests)}) {
      rows.push({
        size: request.id,
        variant: request.variant,
        ...(await win.webContents.executeJavaScript(
          'measure(' + request.width + ',' + request.height + ',' + JSON.stringify(request.variant) + ')',
        )),
      })
    }
    process.stdout.write('ENDED_LAYOUT ' + JSON.stringify(rows) + '\\n')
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
      scriptPath,
    ],
    {
      env: { ...process.env, ENDED_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) throw new Error(`ended layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('ENDED_LAYOUT '))
  if (!line) throw new Error(`ended layout render returned no rows\n${spawnDetail(result)}`)
  const parsed: unknown = JSON.parse(line.slice('ENDED_LAYOUT '.length))
  if (!Array.isArray(parsed)) throw new Error('ended layout rows were not a list')
  return parsed as Row[]
}

function inside(inner: Box, outer: Box, tolerance = 1): boolean {
  return (
    inner.top >= outer.top - tolerance &&
    inner.bottom <= outer.bottom + tolerance &&
    inner.left >= outer.left - tolerance &&
    inner.right <= outer.right + tolerance
  )
}

function describeRow(row: Row): string {
  return JSON.stringify(row)
}

describe('ended terminal layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps every ended state inside the pane and scrolls long output in the remaining height',
    () => {
      const rows = measureLayouts()
      expect(rows).toHaveLength(SIZES.length * VARIANTS.length)
      for (const row of rows) {
        const detail = describeRow(row)
        const variant = VARIANTS.find((entry) => entry.id === row.variant)
        if (!variant) throw new Error(`unknown variant ${row.variant}`)
        expect(inside(row.ended, row.pane), detail).toBe(true)
        expect(inside(row.body, row.pane), detail).toBe(true)
        expect(inside(row.title, row.pane), detail).toBe(true)
        expect(row.title.top - row.pane.top, detail).toBeLessThanOrEqual(80)
        expect(row.docScrollWidth - row.docClientWidth, detail).toBeLessThanOrEqual(1)

        if (variant.output === null) {
          expect(row.pre, detail).toBeNull()
          expect(row.label, detail).toBeNull()
          expect(row.scroll, detail).toBeNull()
          continue
        }

        expect(row.pre, detail).not.toBeNull()
        expect(row.label, detail).not.toBeNull()
        expect(row.scroll, detail).not.toBeNull()
        const pre = row.pre as Box
        const label = row.label as Box
        const scroll = row.scroll as Scroll
        expect(inside(pre, row.pane), detail).toBe(true)
        expect(inside(label, row.pane), detail).toBe(true)
        expect(pre.top - label.bottom, detail).toBeGreaterThanOrEqual(0)
        expect(pre.top - label.bottom, detail).toBeLessThanOrEqual(32)
        expect(scroll.scrollWidth - scroll.clientWidth, detail).toBeLessThanOrEqual(1)
        expect(row.lastLine, detail).not.toBeNull()
        const lastLine = row.lastLine as Box
        expect(inside(lastLine, pre), detail).toBe(true)
        expect(inside(lastLine, row.pane), detail).toBe(true)

        if (variant.scrolls) {
          expect(scroll.maxScrollTop, detail).toBeGreaterThan(1)
          expect(scroll.scrollHeight, detail).toBeGreaterThan(scroll.clientHeight + 1)
          expect(Math.abs(scroll.scrollTop - scroll.maxScrollTop), detail).toBeLessThanOrEqual(1)
        } else {
          expect(scroll.scrollHeight - scroll.clientHeight, detail).toBeLessThanOrEqual(1)
        }

        if (variant.failure === null) {
          expect(row.failure, detail).toBeNull()
        } else {
          expect(row.failure, detail).not.toBeNull()
          expect(inside(row.failure as Box, row.pane), detail).toBe(true)
          expect(inside(row.failure as Box, row.ended), detail).toBe(true)
        }
      }
    },
    120_000,
  )
})
