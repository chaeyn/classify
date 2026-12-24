import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))
const panelCss = readFileSync(join(here, 'panel.css'), 'utf8')

function blockBody(css: string, selector: string): string {
  const squashed = css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
  const pattern = new RegExp(
    `(?:^|[}])\\s*(${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*\\{`,
  )
  const match = pattern.exec(squashed)
  if (!match || match.index === undefined) throw new Error(`missing selector ${selector}`)
  const from = match.index + match[0].length
  const end = squashed.indexOf('}', from)
  if (end < 0) throw new Error(`unclosed block for ${selector}`)
  return squashed.slice(from, end)
}

type Row = {
  readonly top: number
  readonly left: number
  readonly right: number
}

type Metrics = {
  readonly viewport: { readonly width: number }
  readonly body: {
    readonly left: number
    readonly right: number
    readonly scrollWidth: number
    readonly clientWidth: number
  }
  readonly colors: { readonly left: number; readonly right: number; readonly width: number }
  readonly rows: readonly number[]
  readonly swatches: readonly Row[]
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

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const swatches = Array.from(
    { length: 9 },
    (_, index) =>
      `<button type="button" class="new-bot-color" aria-label="Color ${index + 1}"></button>`,
  ).join('')
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body { margin: 0; }
  body { background: var(--bg-pane); }
</style>
<div class="assistant">
  <div class="edit-agent new-bot-dialog" role="dialog" aria-label="New bot">
    <div class="new-bot-body">
      <fieldset class="new-bot-colors" role="radiogroup" aria-label="Color">${swatches}</fieldset>
    </div>
  </div>
</div>
<script>
  window.measure = () => {
    const rect = (element) => {
      const box = element.getBoundingClientRect()
      return { top: box.top, left: box.left, right: box.right, width: box.width }
    }
    const body = document.querySelector('.new-bot-body')
    const colors = document.querySelector('.new-bot-colors')
    const swatches = [...document.querySelectorAll('.new-bot-color')].map(rect)
    const tops = []
    const rows = []
    for (const swatch of swatches) {
      let index = tops.findIndex((top) => Math.abs(top - swatch.top) < 0.5)
      if (index < 0) {
        index = tops.length
        tops.push(swatch.top)
        rows.push(0)
      }
      rows[index] += 1
    }
    return {
      viewport: { width: innerWidth },
      body: {
        left: rect(body).left,
        right: rect(body).right,
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
      },
      colors: rect(colors),
      rows,
      swatches,
      documentOverflow: document.documentElement.scrollWidth - innerWidth,
    }
  }
</script>`
}

function measure(size: { width: number; height: number }): Metrics {
  const dir = mkdtempSync(join(tmpdir(), 'classify-new-bot-'))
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
    width: ${size.width},
    height: ${size.height},
    useContentSize: true,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.NEW_BOT_HTML)
    win.setContentSize(${size.width}, ${size.height})
    await new Promise((resolve) => setTimeout(resolve, 50))
    const metrics = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('NEW_BOT_LAYOUT ' + JSON.stringify(metrics) + '\\n')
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
        env: { ...process.env, NEW_BOT_HTML: htmlPath },
        encoding: 'utf8',
        timeout: 90_000,
      },
    )
  const result = run()
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) {
    throw new Error(`new bot layout render failed\n${result.stderr}`)
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('NEW_BOT_LAYOUT '))
  if (!line) throw new Error('new bot layout render returned no metrics')
  return JSON.parse(line.slice('NEW_BOT_LAYOUT '.length)) as Metrics
}

describe('New bot color picker CSS contract', () => {
  it('lays out five swatches per row and wraps without overflow', () => {
    const colors = blockBody(panelCss, '.new-bot-colors')
    expect(colors).toContain('display: flex')
    expect(colors).toContain('flex-wrap: wrap')
    expect(colors).toContain('width: calc(5 * var(--size-avatar-md) + 4 * var(--space-3))')
    expect(colors).toContain('max-inline-size: 100%')
  })
})

describe.skipIf(electronLibraries !== null)('New bot color picker layout', () => {
  it('fills two balanced rows at dialog width and does not overflow on narrow widths', () => {
    const dialog = measure({ width: 800, height: 600 })
    expect(dialog.rows).toEqual([5, 4])
    expect(dialog.colors.width).toBeCloseTo(5 * 32 + 4 * 12, 1)
    for (const swatch of dialog.swatches) {
      expect(swatch.left).toBeGreaterThanOrEqual(dialog.body.left - 0.5)
      expect(swatch.right).toBeLessThanOrEqual(dialog.body.right + 0.5)
    }
    expect(dialog.body.scrollWidth).toBeLessThanOrEqual(dialog.body.clientWidth + 0.5)
    expect(dialog.documentOverflow).toBeLessThanOrEqual(0.5)

    const narrow = measure({ width: 240, height: 600 })
    expect(narrow.colors.right).toBeLessThanOrEqual(narrow.body.right + 0.5)
    for (const swatch of narrow.swatches) {
      expect(swatch.left).toBeGreaterThanOrEqual(narrow.body.left - 0.5)
      expect(swatch.right).toBeLessThanOrEqual(narrow.body.right + 0.5)
    }
    expect(narrow.body.scrollWidth).toBeLessThanOrEqual(narrow.body.clientWidth + 0.5)
    expect(narrow.documentOverflow).toBeLessThanOrEqual(0.5)
  }, 120_000)
})
