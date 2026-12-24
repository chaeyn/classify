import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type Metrics = {
  readonly labelLefts: readonly number[]
  readonly valueLefts: readonly number[]
  readonly toolVisible: boolean
  readonly bodyClientHeight: number
  readonly bodyScrollHeight: number
  readonly bodyMinHeight: number
  readonly fieldSizing: string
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

const LONG_BODY = Array.from(
  { length: 12 },
  (_, index) =>
    `Line ${String(index + 1)} of the draft message that must be fully visible in the editor.`,
).join('\n')

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'draft-card.css'))}">
<style>
  html, body { margin: 0; }
  body { background: var(--bg-pane); }
  .conversation { width: 560px; padding: 16px; box-sizing: border-box; }
</style>
<main class="conversation">
  <article class="draft-card" data-state="pending">
    <dl class="draft-card-fields">
      <dt>From</dt>
      <dd class="draft-card-from">
        <code>mail/school</code>
        <span class="draft-card-tool">send_message</span>
      </dd>
      <dt>To</dt>
      <dd>staff@example.com</dd>
      <dt>Subject</dt>
      <dd>
        <input type="text" class="draft-card-edit-input" aria-label="Subject" value="Release checklist" />
      </dd>
    </dl>
    <textarea class="draft-card-body draft-card-edit-area" aria-label="Message"></textarea>
  </article>
</main>
<script>
  const body = document.querySelector('.draft-card-edit-area')
  body.value = ${JSON.stringify(LONG_BODY)}
  window.measure = () => {
    const lefts = (selector) =>
      Array.from(document.querySelectorAll(selector)).map((el) => el.getBoundingClientRect().left)
    const tool = document.querySelector('.draft-card-tool')
    const style = getComputedStyle(body)
    return {
      labelLefts: lefts('.draft-card-fields dt'),
      valueLefts: [
        document.querySelector('.draft-card-from code').getBoundingClientRect().left,
        document.querySelectorAll('.draft-card-fields dd')[1].getBoundingClientRect().left,
        document.querySelector('.draft-card-edit-input').getBoundingClientRect().left,
      ],
      toolVisible: tool.getBoundingClientRect().width > 0 && tool.getBoundingClientRect().height > 0,
      bodyClientHeight: body.clientHeight,
      bodyScrollHeight: body.scrollHeight,
      bodyMinHeight: parseFloat(style.minHeight),
      fieldSizing: style.fieldSizing,
    }
  }
</script>`
}

function measureLayout(): Metrics {
  const dir = mkdtempSync(join(tmpdir(), 'classify-draft-card-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml())
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 700, height: 800, useContentSize: true, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.DRAFT_CARD_HTML)
    const metrics = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('DRAFT_CARD_LAYOUT ' + JSON.stringify(metrics) + '\\n')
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
      env: { ...process.env, DRAFT_CARD_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`draft card layout render failed\n${result.stderr}\n${result.stdout}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('DRAFT_CARD_LAYOUT '))
  if (!line) throw new Error('draft card layout returned no metrics')
  return JSON.parse(line.slice('DRAFT_CARD_LAYOUT '.length)) as Metrics
}

describe('draft card layout', () => {
  it.skipIf(electronLibraries !== null)(
    'aligns From, To and Subject in one grid and shows the full body in the editor',
    () => {
      const metrics = measureLayout()
      const detail = JSON.stringify(metrics)
      expect(metrics.labelLefts).toHaveLength(3)
      expect(
        Math.max(...metrics.labelLefts) - Math.min(...metrics.labelLefts),
        detail,
      ).toBeLessThanOrEqual(0.5)
      expect(
        Math.max(...metrics.valueLefts) - Math.min(...metrics.valueLefts),
        detail,
      ).toBeLessThanOrEqual(0.5)
      expect(metrics.toolVisible, detail).toBe(true)
      expect(metrics.fieldSizing, detail).toBe('content')
      expect(metrics.bodyClientHeight, detail).toBeGreaterThanOrEqual(metrics.bodyScrollHeight - 1)
      expect(metrics.bodyClientHeight, detail).toBeGreaterThan(metrics.bodyMinHeight)
    },
    120_000,
  )
})
