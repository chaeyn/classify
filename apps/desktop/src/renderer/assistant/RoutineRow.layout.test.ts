import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Routine } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { RoutineRow } from './RoutineRow'

const store = vi.hoisted(() => ({
  deleteRoutine: vi.fn(),
  setRoutineEnabled: vi.fn(),
  runRoutine: vi.fn(),
  openRoutineSession: vi.fn(),
  dispatch: vi.fn(),
}))

vi.mock('./context', async () => {
  const actual = await vi.importActual<typeof import('./context')>('./context')
  return {
    ...actual,
    useAssistant: () => ({ store }),
    useAssistantState: () => ({ optimistic: null }),
    usePortalContainer: () => null,
  }
})

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

const routine: Routine = {
  id: 'r1',
  name: 'Morning digest',
  agentId: 'test-bot',
  enabled: true,
  schedule: 'Weekdays at 8:15 AM',
  cronExpr: null,
  tz: null,
  nextRunAt: null,
  lastStatus: null,
  sessionKey: null,
}

type Rect = {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

type RowMetrics = {
  readonly key: string
  readonly edit: Rect & { readonly offsetTop: number }
  readonly run: Rect & { readonly offsetTop: number }
  readonly remove: Rect & { readonly offsetTop: number }
  readonly toggle: Rect & { readonly offsetTop: number }
  readonly actions: Rect & {
    readonly offsetTop: number
    readonly clientWidth: number
    readonly scrollWidth: number
  }
  readonly documentOverflow: number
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

function rowMarkup(language: 'en' | 'ko'): string {
  setCurrentLanguage(language, [])
  return renderToStaticMarkup(createElement(RoutineRow, { routine, now: 0 }))
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const rail = (key: string, language: 'en' | 'ko', style = '') => `
    <aside class="right-rail bot-info-rail" data-key="${key}"${style ? ` style="${style}"` : ''}>
      <div class="rail-scroll bot-info-rail-content">
        <section class="bot-info-section">
          <ul class="rail-list">${rowMarkup(language)}</ul>
        </section>
      </div>
    </aside>`
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'bot-computer.css'))}">
<style>
  html, body { margin: 0; }
  body { background: var(--bg-pane); }
  .assistant { display: flex; justify-content: flex-end; gap: 16px; }
</style>
<div class="assistant">
  ${rail('english', 'en')}
  ${rail('korean', 'ko')}
  ${rail('narrow', 'en', 'width: 200px')}
</div>
<script>
  window.measure = () => [...document.querySelectorAll('.right-rail')].map((rail) => {
    const row = rail.querySelector('.routine-row')
    const actions = row.querySelector('.routine-row-actions')
    const edit = actions.querySelector('[data-action="edit"]')
    const run = actions.querySelector('[data-action="run"]')
    const remove = row.querySelector('.routine-delete-button')
    const toggle = row.querySelector('.switch')
    const rect = (el) => {
      const r = el.getBoundingClientRect()
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      }
    }
    const item = (el) => ({ ...rect(el), offsetTop: el.offsetTop })
    return {
      key: rail.dataset.key,
      edit: item(edit),
      run: item(run),
      remove: item(remove),
      toggle: item(toggle),
      actions: {
        ...rect(actions),
        offsetTop: actions.offsetTop,
        clientWidth: actions.clientWidth,
        scrollWidth: actions.scrollWidth,
      },
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
</script>`
}

function measureLayout(): RowMetrics[] {
  const dir = mkdtempSync(join(tmpdir(), 'classify-routine-row-'))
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
    width: 1200,
    height: 600,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.ROUTINE_ROW_HTML)
    win.setContentSize(1200, 600)
    const metrics = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('ROUTINE_ROW_LAYOUT ' + JSON.stringify(metrics) + '\\n')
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
        env: { ...process.env, ROUTINE_ROW_HTML: htmlPath },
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
  if (result.status !== 0) {
    throw new Error(
      `routine row layout render failed (status ${String(result.status)}, signal ${String(result.signal)}, error ${String(result.error)})\n${result.stderr}`,
    )
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('ROUTINE_ROW_LAYOUT '))
  if (!line) throw new Error('routine row layout render returned no metrics')
  return JSON.parse(line.slice('ROUTINE_ROW_LAYOUT '.length)) as RowMetrics[]
}

afterEach(() => {
  setCurrentLanguage('en', [])
})

describe('routine row rail layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps Edit, Run now, Delete, and the switch on one line and fits the rail',
    () => {
      const rows = measureLayout()
      expect(rows.map((row) => row.key)).toEqual(['english', 'korean', 'narrow'])
      for (const row of rows.slice(0, 2)) {
        expect(Math.abs(row.edit.top - row.remove.top), `${row.key} edit/delete top`).toBeLessThan(
          1,
        )
        expect(Math.abs(row.run.top - row.remove.top), `${row.key} run/delete top`).toBeLessThan(1)
        expect(
          Math.abs(
            row.toggle.top + row.toggle.height / 2 - (row.remove.top + row.remove.height / 2),
          ),
          `${row.key} switch/delete center`,
        ).toBeLessThan(1)
        expect(row.edit.left, `${row.key} edit before run`).toBeLessThan(row.run.left)
        expect(row.run.left, `${row.key} run before delete`).toBeLessThan(row.remove.left)
        expect(row.remove.left, `${row.key} delete before switch`).toBeLessThan(row.toggle.left)
        expect(row.toggle.right, `${row.key} switch at right edge`).toBeCloseTo(
          row.actions.right,
          0,
        )
        expect(row.actions.scrollWidth, `${row.key} actions overflow`).toBeLessThanOrEqual(
          row.actions.clientWidth + 1,
        )
        for (const [label, item] of [
          ['edit', row.edit],
          ['run', row.run],
          ['remove', row.remove],
        ] as const) {
          expect(item.width, `${row.key} ${label} width`).toBeGreaterThanOrEqual(24)
          expect(item.height, `${row.key} ${label} height`).toBeGreaterThanOrEqual(24)
        }
      }
      const narrow = rows[2]
      if (!narrow) throw new Error('narrow rail metrics missing')
      expect(narrow.actions.scrollWidth, 'narrow actions overflow').toBeLessThanOrEqual(
        narrow.actions.clientWidth + 1,
      )
      for (const item of [narrow.edit, narrow.run, narrow.remove, narrow.toggle]) {
        expect(item.left, 'narrow item left').toBeGreaterThanOrEqual(narrow.actions.left - 1)
        expect(item.right, 'narrow item right').toBeLessThanOrEqual(narrow.actions.right + 1)
      }
      expect(narrow.documentOverflow, 'narrow document overflow').toBeLessThanOrEqual(1)
    },
    120_000,
  )
})
