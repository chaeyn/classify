import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WIDE_CODE_LINE, WIDE_LINK, WIDE_REPLY, WIDE_TABLE } from './fakeText'
import { Markdown } from './Markdown'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

const PANES = [
  { id: 'min', width: 640 },
  { id: 'laptop', width: 1280 },
  { id: 'wide', width: 1920 },
] as const

const QUOTED_TABLE = WIDE_TABLE.split('\n')
  .map((line) => `> ${line}`)
  .join('\n')

const VARIANTS = {
  reply: WIDE_REPLY,
  list: `- notes\n\n  \`\`\`text\n  ${WIDE_CODE_LINE}\n  \`\`\`\n\n${WIDE_TABLE}`,
  quote: `> ${WIDE_LINK}\n>\n> \`\`\`text\n> ${WIDE_CODE_LINE}\n> \`\`\`\n>\n${QUOTED_TABLE}`,
  inline: `Use \`${WIDE_CODE_LINE}\` and ${WIDE_LINK}.`,
} as const

type VariantId = 'reply' | 'list' | 'quote' | 'inline'

type Probe = {
  pane: number
  scroll: number
  blown: number
  doc: number
  overflowX: string
  pre: number | null
  codeDisplay: string
  table: number | null
  wrap: number | null
  tableOwner: string
  linkPast: boolean
  selectedScroll: number
  fontSize: number
  lineHeight: number
  top: string[]
}

type Row = { id: string } & Record<VariantId, Probe>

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

function markdownHtml(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(VARIANTS).map(([id, text]) => [
      id,
      renderToStaticMarkup(createElement(Markdown, { text })),
    ]),
  )
}

function fixtureHtml(bodies: Record<string, string>): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, '../workspace/workspace.css'))}">
<style>
  html, body { height: 100%; margin: 0; }
  body { overflow: hidden; }
</style>
<div class="assistant" id="root"></div>
<script>
  const replies = ${JSON.stringify(bodies)}
  const boxOf = (el) => {
    const style = getComputedStyle(el)
    return {
      client: el.clientWidth,
      scroll: el.scrollWidth,
      minWidth: style.minWidth,
      maxWidth: style.maxWidth,
      overflowX: style.overflowX,
      whiteSpace: style.whiteSpace,
      display: style.display,
    }
  }
  const shell = (reply) =>
    '<div class="assistant-body" style="height:100%">' +
    '<aside class="sidebar"></aside>' +
    '<div class="workspace"><div class="workspace-split" data-direction="row" style="--split-template: 1fr">' +
    '<div class="workspace-split-child"><div class="workspace-slot">' +
    '<section class="workspace-pane" data-kind="chat"><div class="workspace-pane-body">' +
    '<main class="conversation"><div class="conversation-main">' +
    '<div class="thread-frame"><div class="thread-scroll"><div class="thread" role="log">' +
    '<article class="message" data-role="assistant"><div class="bubble">' +
    reply +
    '</div></article></div></div></div></div></main></div></section></div></div></div></div></div>'
  const labelOf = (el) =>
    el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).trim().split(/\\s+/).join('.') : '')
  window.measure = (width) => {
    const root = document.getElementById('root')
    root.style.width = width + 'px'
    root.style.height = '420px'
    const out = {}
    for (const [id, reply] of Object.entries(replies)) {
      root.innerHTML = shell(reply)
      const pane = root.querySelector('.workspace-pane')
      const scroller = root.querySelector('.thread-scroll')
      const bubble = root.querySelector('.bubble')
      const bubbleStyle = getComputedStyle(bubble)
      const pre = root.querySelector('.markdown pre')
      const code = pre && pre.querySelector('code')
      const table = root.querySelector('.markdown table')
      const wrap = table && table.closest('.markdown-table')
      const link = root.querySelector('.markdown a')
      const paneRight = pane.getBoundingClientRect().right
      const bubbleRight = bubble.getBoundingClientRect().right
      const offenders = []
      for (const el of scroller.querySelectorAll('*')) {
        const extra = Math.round(el.getBoundingClientRect().right - paneRight)
        if (extra <= 1) continue
        const style = getComputedStyle(el)
        offenders.push({
          label: labelOf(el),
          extra,
          minWidth: style.minWidth,
          overflowX: style.overflowX,
          whiteSpace: style.whiteSpace,
          display: style.display,
        })
      }
      offenders.sort((a, b) => b.extra - a.extra)
      let owner = table
      let tableOwner = 'none'
      while (owner && owner !== scroller) {
        if (owner.scrollWidth > owner.clientWidth + 1) {
          tableOwner = labelOf(owner)
          break
        }
        owner = owner.parentElement
      }
      const target = pre || root.querySelector('.markdown code')
      let selectedScroll = -1
      let selectedLeft = -1
      if (target) {
        target.tabIndex = 0
        target.focus()
        const range = document.createRange()
        range.selectNodeContents(target)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        selectedScroll = scroller.scrollWidth - scroller.clientWidth
        selectedLeft = scroller.scrollLeft
        selection.removeAllRanges()
      }
      out[id] = {
        pane: pane.clientWidth,
        scroll: scroller.scrollWidth - scroller.clientWidth,
        blown: scroller.clientWidth - pane.clientWidth,
        doc: document.documentElement.scrollWidth - width,
        overflowX: getComputedStyle(scroller).overflowX,
        pre: pre ? pre.scrollWidth - pre.clientWidth : null,
        codeDisplay: code ? getComputedStyle(code).display : 'none',
        table: table ? table.scrollWidth - table.clientWidth : null,
        wrap: wrap ? wrap.scrollWidth - wrap.clientWidth : null,
        tableOwner,
        linkPast: link ? link.getBoundingClientRect().right > bubbleRight + 1 : false,
        selectedScroll,
        fontSize: parseFloat(bubbleStyle.fontSize),
        lineHeight: parseFloat(bubbleStyle.lineHeight),
        top: offenders.slice(0, 3).map((item) => item.label + ' +' + item.extra + ' ' + item.display + ' ' + item.whiteSpace),
      }
    }
    return out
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
  const dir = mkdtempSync(join(tmpdir(), 'classify-thread-overflow-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(markdownHtml()))
  const widths = PANES.map((pane) => pane.width).join(', ')
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 2000,
    height: 800,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.THREAD_HTML)
    const rows = []
    for (const width of [${widths}]) {
      rows.push(await win.webContents.executeJavaScript('measure(' + width + ')'))
    }
    process.stdout.write('THREAD_LAYOUT ' + JSON.stringify(rows) + '\\n')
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
      env: { ...process.env, THREAD_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) throw new Error(`thread layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('THREAD_LAYOUT '))
  if (!line) throw new Error(`thread layout render returned no rows\n${spawnDetail(result)}`)
  const parsed: unknown = JSON.parse(line.slice('THREAD_LAYOUT '.length))
  if (!Array.isArray(parsed)) throw new Error('thread layout rows were not a list')
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error('thread layout row was not an object')
    return { id: PANES[index]?.id ?? String(index), ...(entry as Record<VariantId, Probe>) }
  })
}

function explain(row: Row): string {
  return (['reply', 'list', 'quote', 'inline'] as const)
    .map((id) => {
      const probe = row[id]
      return [
        `${row.id} ${id}: pane ${probe.pane} scroll ${probe.scroll} blown ${probe.blown} doc ${probe.doc} overflow-x ${probe.overflowX}`,
        `  pre ${probe.pre} code ${probe.codeDisplay} table ${probe.table} wrap ${probe.wrap} owner ${probe.tableOwner} linkPast ${String(probe.linkPast)}`,
        `  selected scroll ${probe.selectedScroll}`,
        `  text ${probe.fontSize}px/${probe.lineHeight}px`,
        `  ${probe.top.join(' | ')}`,
      ].join('\n')
    })
    .join('\n')
}

describe('wide reply layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps a long code line, a wide table, and a long link inside the thread',
    () => {
      const rows = measureLayouts()
      expect(rows.map((row) => row.id)).toEqual(['min', 'laptop', 'wide'])
      for (const row of rows) {
        for (const id of ['reply', 'list', 'quote', 'inline'] as const) {
          const probe = row[id]
          expect(probe.scroll, explain(row)).toBeLessThanOrEqual(1)
          expect(probe.blown, explain(row)).toBeLessThanOrEqual(1)
          expect(probe.doc, explain(row)).toBeLessThanOrEqual(1)
          expect(probe.linkPast, explain(row)).toBe(false)
          expect(probe.selectedScroll, explain(row)).toBeLessThanOrEqual(1)
          expect(probe.fontSize, explain(row)).toBeCloseTo(14.5, 1)
          expect(probe.lineHeight, explain(row)).toBeCloseTo(20, 1)
        }
        for (const id of ['reply', 'list', 'quote'] as const) {
          const probe = row[id]
          expect(probe.pre ?? 0, explain(row)).toBeGreaterThan(8)
          expect(probe.codeDisplay, explain(row)).toBe('block')
          expect(probe.wrap ?? 0, explain(row)).toBeGreaterThan(8)
          expect(probe.table ?? 99, explain(row)).toBeLessThanOrEqual(1)
          expect(probe.tableOwner, explain(row)).toBe('div.markdown-table')
        }
      }
    },
    120_000,
  )
})
