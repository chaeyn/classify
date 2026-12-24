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

type Metrics = { readonly titleLeft: number; readonly nameLeft: number }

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
  body { background: var(--bg-elevated); }
  .conversation { width: 420px; }
</style>
<main class="conversation" data-kind="group">
  <section class="team-plan">
    <div class="team-plan-title">Plan</div>
    <ol class="team-plan-steps">
      <li class="team-plan-step is-done">
        <button type="button" class="team-plan-step-button">
          <span class="team-plan-step-name">Research</span>
          <span class="team-plan-step-state">Done</span>
        </button>
      </li>
      <li class="team-plan-step is-running">
        <button type="button" class="team-plan-step-button">
          <span class="team-plan-step-name">Writing</span>
          <span class="team-plan-step-state">Running</span>
        </button>
      </li>
    </ol>
  </section>
</main>
<script>
  window.measure = () => {
    const title = document.querySelector('.team-plan-title')
    const range = document.createRange()
    range.selectNodeContents(title)
    return {
      titleLeft: range.getBoundingClientRect().left,
      nameLeft: document.querySelector('.team-plan-step-name').getBoundingClientRect().left,
    }
  }
</script>`
}

function measureLayout(): Metrics {
  const dir = mkdtempSync(join(tmpdir(), 'classify-team-plan-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml())
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 600, height: 400, useContentSize: true, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.TEAM_PLAN_HTML)
    const metrics = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('TEAM_PLAN_LAYOUT ' + JSON.stringify(metrics) + '\\n')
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
      env: { ...process.env, TEAM_PLAN_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`team plan layout render failed\n${result.stderr}\n${result.stdout}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('TEAM_PLAN_LAYOUT '))
  if (!line) throw new Error('team plan layout returned no metrics')
  return JSON.parse(line.slice('TEAM_PLAN_LAYOUT '.length)) as Metrics
}

describe('team plan card alignment', () => {
  it.skipIf(electronLibraries !== null)(
    'aligns the Plan label with the member names',
    () => {
      const metrics = measureLayout()
      expect(Math.abs(metrics.titleLeft - metrics.nameLeft)).toBeLessThanOrEqual(0.5)
    },
    120_000,
  )
})
