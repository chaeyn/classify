// @vitest-environment jsdom
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkerView } from '../../shared/jobs'
import { AssistantContext, type AssistantEnvironment } from './context'
import { initialState, type AssistantStore } from './store'
import { languageStore } from '../i18n'
import { WorkerDock } from './WorkerRows'

const here = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(join(here, '../../..', 'package.json'))
const NOW = Date.parse('2026-01-02T12:00:00.000Z')
const WIDTHS = [320, 480, 720]
const ELAPSED = [9, 370, 748, 3_599, 45_240]
const MODELS = ['short', 'vendor/long-model-name-v4.1-flash-ultrafast-preview']

type Row = {
  text: string
  lines: number
  right: number
  clipped: boolean
  inner: number
  height: number
  engineTitle: string | null
}

type Dock = { locale: string; width: number; rows: Row[] }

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

const workers = MODELS.flatMap((model) =>
  ELAPSED.map(
    (seconds) =>
      ({
        id: `${model}-${String(seconds)}`,
        agentId: 'writer',
        kind: 'local-agent',
        engine: 'claude-code',
        model,
        status: 'running',
        stale: false,
        title: 'Draft the weekly report',
        startedAt: new Date(NOW - seconds * 1000).toISOString(),
        updatedAt: new Date(NOW).toISOString(),
        capabilities: [],
        where: { kind: 'node', label: 'test-box' },
      }) as unknown as WorkerView,
  ),
)

function dockHtml(): string {
  const state = initialState
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const { container, unmount } = render(
    <AssistantContext.Provider value={{ store } as unknown as AssistantEnvironment}>
      <WorkerDock
        agentId="writer"
        showOwner
        memberNames={{ writer: 'Writing' }}
        dock={{ kind: 'live', running: workers, finished: [] }}
        onSeen={vi.fn()}
      />
    </AssistantContext.Provider>,
  )
  const html = container.innerHTML
  unmount()
  return html
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const docks = (['en', 'ko'] as const).flatMap((locale) => {
    languageStore.set(locale)
    const html = dockHtml()
    return WIDTHS.map(
      (width) =>
        `<div class="fixture" data-locale="${locale}" data-width="${String(width)}" style="width:${String(width)}px">${html}</div>`,
    )
  })
  const sheets = ['fonts.css', 'tokens.css', 'panel.css', 'workers.css', '../src/styles.css']
  return `<!doctype html>
<meta charset="utf-8">
${sheets.map((sheet) => `<link rel="stylesheet" href="${href(join(here, sheet))}">`).join('\n')}
<div class="assistant" style="display:block">${docks.join('\n')}</div>
<script>
  window.measure = () => [...document.querySelectorAll('.fixture')].map((dock) => ({
    locale: dock.dataset.locale,
    width: Number(dock.dataset.width),
    rows: [...dock.querySelectorAll('.worker-row')].map((row) => {
      const meta = row.querySelector('.worker-row-meta')
      const walker = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT)
      let node = null
      while (walker.nextNode()) node = walker.currentNode
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = [...range.getClientRects()]
      const box = row.getBoundingClientRect()
      const owner = node.parentElement
      return {
        text: node.textContent,
        lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
        right: Math.max(...rects.map((rect) => rect.right)) - box.left,
        clipped: owner !== meta && owner.scrollWidth > owner.clientWidth,
        inner: box.width - parseFloat(getComputedStyle(row).paddingRight),
        height: box.height,
        engineTitle: meta.querySelector('span')?.getAttribute('title') ?? null,
      }
    }),
  }))
</script>`
}

function measure(): Dock[] {
  const dir = mkdtempSync(join(tmpdir(), 'classify-worker-rows-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml())
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 800,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.WORKER_ROWS_HTML)
    const docks = await win.webContents.executeJavaScript('document.fonts.ready.then(() => measure())')
    process.stdout.write('WORKER_ROWS ' + JSON.stringify(docks) + '\\n')
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error) + '\\n')
    app.exit(1)
  }
})
`,
  )
  const run = () =>
    spawnSync(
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
        env: { ...process.env, WORKER_ROWS_HTML: htmlPath },
        encoding: 'utf8',
        timeout: 90_000,
      },
    )
  let result = run()
  for (const delay of [2_000, 5_000, 10_000]) {
    const code = result.error && 'code' in result.error ? result.error.code : undefined
    if (code !== 'ETXTBSY' && code !== 'EBUSY' && code !== 'EAGAIN') break
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
    result = run()
  }
  rmSync(dir, { recursive: true, force: true })
  const line = result.stdout?.split('\n').find((entry) => entry.startsWith('WORKER_ROWS '))
  if (!line) throw new Error(`no measurement: ${result.stderr ?? ''} ${String(result.error ?? '')}`)
  return JSON.parse(line.slice('WORKER_ROWS '.length)) as Dock[]
}

describe('worker row time layout', () => {
  afterEach(() => {
    cleanup()
    languageStore.set('en')
    vi.useRealTimers()
  })

  it.skipIf(electronLibraries !== null)(
    'keeps the full elapsed time on one line at the same right edge in every row',
    () => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
      const docks = measure()
      expect(docks).toHaveLength(WIDTHS.length * 2)
      for (const dock of docks) {
        expect(dock.rows).toHaveLength(workers.length)
        const height = dock.rows[0]?.height ?? 0
        for (const [index, row] of dock.rows.entries()) {
          const name = `${dock.locale} ${String(dock.width)}px "${row.text}"`
          expect(row.lines, `${name} lines`).toBe(1)
          expect(row.clipped, `${name} clipped`).toBe(false)
          expect(Math.abs(row.right - row.inner), `${name} right edge`).toBeLessThanOrEqual(1)
          expect(Math.abs(row.height - height), `${name} height`).toBeLessThanOrEqual(0.5)
          expect(row.engineTitle, `${name} tooltip`).toBe(
            `Claude Code · ${String(workers[index]?.model)}`,
          )
        }
      }
    },
    120_000,
  )
})
