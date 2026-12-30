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

type Rect = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly width: number
  readonly height: number
}

type CardMetrics = {
  readonly name: string
  readonly card: Rect
  readonly nameBox: Rect
  readonly model: Rect
}

type RailWidthMetrics = {
  readonly railWidth: number
  readonly listWidth: number
  readonly cards: readonly CardMetrics[]
}

type Metrics = Record<string, RailWidthMetrics>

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

const MEMBERS = [
  ['Classify PM', 'GPT-5.5', 'high'],
  ['Maru UI', 'GPT-5.5', 'low'],
  ['Architect', 'Claude Opus 5.5', 'xhigh'],
  ['Growth', 'Claude Opus 5.5', 'high'],
  ['Release', 'Claude Opus 5.5', 'xhigh'],
  ['Literature review and long-form synthesis assistant', 'GPT-5.5', 'high'],
] as const

function cardHtml(name: string, model: string, effort: string): string {
  return `<div class="team-info-member-model" role="group" aria-label="Model for ${name}">
    <div class="team-info-member-head">
      <span class="team-info-member-name">
        <span class="avatar" data-size="sm"></span>
        <span class="team-info-member-name-text">${name}</span>
      </span>
      <span class="team-info-member-role">Member</span>
    </div>
    <div class="team-info-member-model-row">
      <button type="button" class="control-chip team-info-member-model-trigger" aria-label="Model and effort: ${model} ${effort}">
        <span class="control-chip-text">${model}</span>
        <span class="composer-model-effort">${effort}</span>
      </button>
      <span class="team-info-member-badge" data-source="bot">Follows bot</span>
    </div>
  </div>`
}

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  const cards = MEMBERS.map(([name, model, effort]) => cardHtml(name, model, effort)).join('')
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'bot-computer.css'))}">
<link rel="stylesheet" href="${href(join(here, 'team-models.css'))}">
<link rel="stylesheet" href="${href(join(here, 'composer-override.css'))}">
<style>
  html, body, #root, .assistant { height: 100%; margin: 0; }
  body { background: var(--bg-pane); }
</style>
<div id="root">
  <div class="assistant" data-rail="open" style="--right-rail-width: 320px">
    <aside id="team-info-rail" class="right-rail bot-info-rail team-info-rail">
      <div class="rail-tabs">
        <div class="rail-scroll bot-info-rail-content">
          <section class="team-info-models" aria-label="Member models">
            <h3 class="bot-info-heading">Member models</h3>
            <div class="team-info-member-models">${cards}</div>
          </section>
        </div>
      </div>
    </aside>
  </div>
</div>
<script>
  window.measure = () => {
    const rect = (el) => {
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }
    }
    const assistant = document.querySelector('.assistant')
    const rail = document.querySelector('#team-info-rail')
    const list = document.querySelector('.team-info-member-models')
    const result = {}
    for (const width of [240, 320, 420]) {
      assistant.style.setProperty('--right-rail-width', width + 'px')
      const cards = [...document.querySelectorAll('.team-info-member-model')].map((card) => ({
        name: card.querySelector('.team-info-member-name-text').textContent,
        card: rect(card),
        nameBox: rect(card.querySelector('.team-info-member-name')),
        model: rect(card.querySelector('.team-info-member-model-trigger')),
      }))
      result[String(width)] = {
        railWidth: rail.getBoundingClientRect().width,
        listWidth: list.getBoundingClientRect().width,
        cards,
      }
    }
    return result
  }
</script>`
}

function measureRail(): Metrics {
  const dir = mkdtempSync(join(tmpdir(), 'classify-team-rail-'))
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
    width: 1100,
    height: 800,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(process.env.TEAM_RAIL_HTML)
    win.setContentSize(1100, 800)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const metrics = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('TEAM_RAIL_LAYOUT ' + JSON.stringify(metrics) + '\\n')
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
        env: { ...process.env, TEAM_RAIL_HTML: htmlPath },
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
      `team rail layout render failed (status ${String(result.status)}, signal ${String(result.signal)}, error ${String(result.error)})\n${result.stderr}`,
    )
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('TEAM_RAIL_LAYOUT '))
  if (!line) throw new Error('team rail layout render returned no metrics')
  return JSON.parse(line.slice('TEAM_RAIL_LAYOUT '.length)) as Metrics
}

describe('team info rail member model cards layout', () => {
  it.skipIf(electronLibraries !== null)(
    'stacks every card the same way at the same width across rail widths',
    () => {
      const metrics = measureRail()
      for (const [width, sample] of Object.entries(metrics)) {
        expect(sample.cards.length, width).toBe(MEMBERS.length)
        const widths = sample.cards.map((entry) => entry.card.width)
        const heights = sample.cards.map((entry) => entry.card.height)
        expect(Math.max(...widths) - Math.min(...widths), `card widths at ${width}px`).toBeLessThan(
          1,
        )
        const firstWidth = widths[0] ?? 0
        expect(
          Math.abs(firstWidth - sample.listWidth),
          `card width fills list at ${width}px`,
        ).toBeLessThan(1)
        expect(
          Math.max(...heights) - Math.min(...heights),
          `card heights at ${width}px`,
        ).toBeLessThan(1)

        const nameOffsets = sample.cards.map((entry) => entry.nameBox.top - entry.card.top)
        const modelOffsets = sample.cards.map((entry) => entry.model.top - entry.card.top)
        expect(
          Math.max(...nameOffsets) - Math.min(...nameOffsets),
          `name rows at ${width}px`,
        ).toBeLessThan(1)
        expect(
          Math.max(...modelOffsets) - Math.min(...modelOffsets),
          `model rows at ${width}px`,
        ).toBeLessThan(1)

        for (const entry of sample.cards) {
          expect(
            entry.model.top,
            `${entry.name} model below name at ${width}px`,
          ).toBeGreaterThanOrEqual(entry.nameBox.bottom - 0.5)
          expect(entry.model.right, `${entry.name} model fits at ${width}px`).toBeLessThanOrEqual(
            entry.card.right + 0.5,
          )
          expect(entry.nameBox.right, `${entry.name} name fits at ${width}px`).toBeLessThanOrEqual(
            entry.card.right + 0.5,
          )
        }
      }
    },
    120_000,
  )
})
