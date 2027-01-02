import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TeamAvatarTile } from './AvatarStack'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

const people = [
  { id: 'chief', name: 'Chief' },
  { id: 'research', name: 'Research' },
  { id: 'writing', name: 'Writing' },
  { id: 'study', name: 'Study' },
  { id: 'design', name: 'Design' },
  { id: 'office', name: 'Office' },
]

const COUNTS = [1, 2, 3, 4, 5, 6]

type Cell = {
  cell: string
  x: number
  y: number
  width: number
  height: number
  z: number
  filter: string
}

type Box = { left: number; top: number; right: number; bottom: number }

type Row = {
  count: number
  tile: { width: number; height: number }
  cells: Cell[]
  more: Box | null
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
  const rows = COUNTS.map(
    (count) => `<button type="button" class="team-row" data-count="${count}">
      ${renderToStaticMarkup(createElement(TeamAvatarTile, { members: people.slice(0, count) }))}
    </button>`,
  ).join('\n')
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body { margin: 0; }
  body { background: var(--bg-sidebar); }
  .sidebar { display: flex; flex-direction: column; gap: 2px; width: 272px; padding: 8px; }
</style>
<div class="sidebar">${rows}</div>
<script>
  window.measure = () => [...document.querySelectorAll('.team-row')].map((row) => {
    const tile = row.querySelector('.team-avatar-tile')
    const box = tile.getBoundingClientRect()
    const cells = [...tile.querySelectorAll('.team-avatar-cell')].map((cell) => {
      const avatar = cell.querySelector('.avatar, .team-avatar-more')
      const rect = avatar.getBoundingClientRect()
      const style = getComputedStyle(cell)
      return {
        cell: cell.dataset.cell,
        x: rect.left - box.left,
        y: rect.top - box.top,
        width: rect.width,
        height: rect.height,
        z: Number(style.zIndex),
        filter: style.filter,
      }
    })
    const label = tile.querySelector('.team-avatar-more')
    let more = null
    if (label) {
      const range = document.createRange()
      range.selectNodeContents(label)
      const text = range.getBoundingClientRect()
      more = {
        left: text.left - box.left,
        top: text.top - box.top,
        right: text.right - box.left,
        bottom: text.bottom - box.top,
      }
    }
    return {
      count: Number(row.dataset.count),
      tile: { width: box.width, height: box.height },
      cells,
      more,
    }
  })
</script>`
}

function measureLayouts(): Row[] {
  const dir = mkdtempSync(join(tmpdir(), 'classify-team-avatar-'))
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
    await win.loadFile(process.env.TEAM_TILE_HTML)
    const rows = await win.webContents.executeJavaScript('measure()')
    process.stdout.write('TEAM_TILE_LAYOUT ' + JSON.stringify(rows) + '\\n')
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
        env: { ...process.env, TEAM_TILE_HTML: htmlPath },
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
      `team tile render failed (status ${String(result.status)}, signal ${String(result.signal)}, error ${String(result.error)})\n${result.stderr}`,
    )
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('TEAM_TILE_LAYOUT '))
  if (!line) throw new Error('team tile render returned no rows')
  const parsed: unknown = JSON.parse(line.slice('TEAM_TILE_LAYOUT '.length))
  if (!Array.isArray(parsed)) throw new Error('team tile layout rows were not a list')
  return parsed as Row[]
}

const overlap = (a: Cell, b: Cell) => ({
  x: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  y: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
})

describe('team avatar tile layout', () => {
  it.skipIf(electronLibraries !== null)(
    'overlaps the members into one cluster inside the tile, with the leader on top',
    () => {
      const rows = measureLayouts()
      expect(rows.map((row) => row.count)).toEqual(COUNTS)
      for (const row of rows) {
        expect(row.tile.width, `count ${row.count}`).toBeCloseTo(40, 1)
        expect(row.tile.height, `count ${row.count}`).toBeCloseTo(40, 1)
        for (const cell of row.cells) {
          expect(cell.x, `count ${row.count} ${cell.cell} left`).toBeGreaterThanOrEqual(-0.5)
          expect(cell.y, `count ${row.count} ${cell.cell} top`).toBeGreaterThanOrEqual(-0.5)
          expect(cell.x + cell.width, `count ${row.count} ${cell.cell} right`).toBeLessThanOrEqual(
            40.5,
          )
          expect(
            cell.y + cell.height,
            `count ${row.count} ${cell.cell} bottom`,
          ).toBeLessThanOrEqual(40.5)
          if (row.count > 1) {
            expect(cell.filter, `count ${row.count} ${cell.cell} ring`).toContain('drop-shadow')
          }
        }
        if (row.count === 1) {
          expect(row.cells).toHaveLength(1)
          expect(row.cells[0]?.width).toBeCloseTo(32, 1)
          continue
        }
        const left = Math.min(...row.cells.map((cell) => cell.x))
        const top = Math.min(...row.cells.map((cell) => cell.y))
        const right = Math.max(...row.cells.map((cell) => cell.x + cell.width))
        const bottom = Math.max(...row.cells.map((cell) => cell.y + cell.height))
        expect(left, `count ${row.count} cluster left`).toBeGreaterThanOrEqual(-0.5)
        expect(top, `count ${row.count} cluster top`).toBeGreaterThanOrEqual(-0.5)
        expect(right, `count ${row.count} cluster right`).toBeCloseTo(40, 1)
        expect(right, `count ${row.count} cluster right`).toBeLessThanOrEqual(40.5)
        expect(bottom, `count ${row.count} cluster bottom`).toBeLessThanOrEqual(40.5)
        for (const cell of row.cells) {
          expect(cell.width, `count ${row.count} ${cell.cell} width`).toBeCloseTo(24, 1)
          expect(cell.height, `count ${row.count} ${cell.cell} height`).toBeCloseTo(24, 1)
        }
        for (let a = 0; a < row.cells.length; a += 1) {
          for (let b = a + 1; b < row.cells.length; b += 1) {
            const first = row.cells[a]
            const second = row.cells[b]
            if (!first || !second) continue
            const pair = overlap(first, second)
            const name = `count ${row.count} ${first.cell}/${second.cell}`
            expect(pair.x, `${name} x`).toBeGreaterThanOrEqual(4)
            expect(pair.y, `${name} y`).toBeGreaterThanOrEqual(4)
          }
        }
      }
      for (const row of rows) {
        expect(row.more !== null, `count ${row.count} overflow label`).toBe(row.count >= 5)
        if (!row.more) continue
        expect(row.more.left, `count ${row.count} label left`).toBeGreaterThanOrEqual(24)
        expect(row.more.top, `count ${row.count} label top`).toBeGreaterThanOrEqual(24)
        expect(row.more.right, `count ${row.count} label right`).toBeLessThanOrEqual(40)
        expect(row.more.bottom, `count ${row.count} label bottom`).toBeLessThanOrEqual(40)
      }
      const three = rows.find((row) => row.count === 3)
      expect(three?.cells[0]?.cell).toBe('top-center')
      expect(three?.cells[0]?.z).toBeGreaterThan(three?.cells[1]?.z ?? 0)
      expect(three?.cells[0]?.z).toBeGreaterThan(three?.cells[2]?.z ?? 0)
      const four = rows.find((row) => row.count === 4)
      const topRow = four?.cells.slice(0, 2) ?? []
      const bottomRow = four?.cells.slice(2) ?? []
      expect(Math.min(...topRow.map((cell) => cell.z))).toBeGreaterThan(
        Math.max(...bottomRow.map((cell) => cell.z)),
      )
    },
    120_000,
  )
})
