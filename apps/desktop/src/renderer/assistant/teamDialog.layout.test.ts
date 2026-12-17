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
  readonly rowName: number
  readonly rowCount: number
  readonly memberName: number
  readonly memberTitle: number
  readonly memberNote: number
  readonly titleHeight: number
  readonly titleLineHeight: number
  readonly titleLines: number
  readonly titleClamped: boolean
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
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body { margin: 0; }
  body { background: var(--bg-sidebar); }
  .sidebar { width: 272px; padding: 8px; }
  .team-dialog { width: 360px; }
</style>
<div class="assistant">
  <aside class="sidebar">
    <button type="button" class="team-row">
      <span class="team-row-meta">
        <span class="team-row-name">Maru Team</span>
        <span class="team-row-count">3 bots</span>
      </span>
    </button>
  </aside>
  <div class="memory-dialog team-dialog">
    <div class="team-member-row">
      <span class="team-member-meta">
        <span class="team-member-name">Test Person</span>
        <span class="team-member-title">Senior researcher for the north campus library renovation, the annex reading room schedule, the archive move, and the weekend volunteer orientation programme</span>
        <span class="team-member-note">Coordinator</span>
      </span>
    </div>
  </div>
</div>
<script>
  window.measure = () => {
    const size = (selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)
    const title = document.querySelector('.team-member-title')
    const titleStyle = getComputedStyle(title)
    const lineHeight = parseFloat(titleStyle.lineHeight)
    const height = title.getBoundingClientRect().height
    return {
      rowName: size('.team-row-name'),
      rowCount: size('.team-row-count'),
      memberName: size('.team-member-name'),
      memberTitle: size('.team-member-title'),
      memberNote: size('.team-member-note'),
      titleHeight: height,
      titleLineHeight: lineHeight,
      titleLines: Math.round(height / lineHeight),
      titleClamped: title.scrollHeight > title.clientHeight + 1,
    }
  }
</script>`
}

function measureLayout(): Metrics {
  const dir = mkdtempSync(join(tmpdir(), 'maru-team-dialog-'))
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
    width: 800,
    height: 600,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.TEAM_DIALOG_HTML)
    const metrics = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('TEAM_DIALOG_LAYOUT ' + JSON.stringify(metrics) + '\\n')
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error) + '\\n')
    app.exit(1)
  }
})
`,
  )
  const electron = electronBinary()
  const run = () =>
    spawnSync(
      electron,
      [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--ozone-platform=headless',
        `--user-data-dir=${join(dir, 'user-data')}`,
        scriptPath,
      ],
      {
        env: { ...process.env, TEAM_DIALOG_HTML: htmlPath },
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
      `team dialog layout render failed (status ${String(result.status)}, signal ${String(result.signal)}, error ${String(result.error)})\n${result.stderr}`,
    )
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('TEAM_DIALOG_LAYOUT '))
  if (!line) throw new Error('team dialog layout render returned no metrics')
  return JSON.parse(line.slice('TEAM_DIALOG_LAYOUT '.length)) as Metrics
}

describe('team dialog and team row typography layout', () => {
  it.skipIf(electronLibraries !== null)(
    'renders team rows and dialog rows at 14px and wraps a long team title to two lines',
    () => {
      const metrics = measureLayout()
      expect(metrics.rowName).toBeCloseTo(14, 1)
      expect(metrics.rowCount).toBeCloseTo(14, 1)
      expect(metrics.memberName).toBeCloseTo(14, 1)
      expect(metrics.memberTitle).toBeCloseTo(14, 1)
      expect(metrics.memberNote).toBeCloseTo(14, 1)
      expect(metrics.titleLines).toBe(2)
      expect(metrics.titleHeight).toBeGreaterThan(metrics.titleLineHeight * 1.5)
      expect(metrics.titleHeight).toBeLessThanOrEqual(metrics.titleLineHeight * 2.2)
      expect(metrics.titleClamped).toBe(true)
    },
    120_000,
  )
})
