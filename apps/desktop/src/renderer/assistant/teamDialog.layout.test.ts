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

function runFixture(
  html: string,
  call: string,
  size: { width: number; height: number } = { width: 800, height: 600 },
): unknown {
  const dir = mkdtempSync(join(tmpdir(), 'classify-team-dialog-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, html)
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
    await win.loadFile(process.env.TEAM_DIALOG_HTML)
    win.setContentSize(${size.width}, ${size.height})
    await new Promise((resolve) => setTimeout(resolve, 50))
    const metrics = await win.webContents.executeJavaScript(${JSON.stringify(call)})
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
  return JSON.parse(line.slice('TEAM_DIALOG_LAYOUT '.length))
}

function measureLayout(): Metrics {
  return runFixture(fixtureHtml(), 'measure()') as Metrics
}

type Rect = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly width: number
  readonly height: number
}

type DialogScrollMetrics = {
  readonly viewport: { readonly width: number; readonly height: number }
  readonly dialog: Rect
  readonly members: Rect & {
    readonly scrollHeight: number
    readonly clientHeight: number
    readonly scrollTop: number
    readonly maxHeight: string
    readonly overflowY: string
  }
  readonly actions: Rect
  readonly nameField: Rect
  readonly lastRow: Rect
  readonly titleStable: boolean
  readonly nameFieldStable: boolean
  readonly actionsStable: boolean
  readonly membersStable: boolean
}

function dialogScrollFixture(): string {
  const href = (path: string) => pathToFileURL(path).href
  const rows = Array.from({ length: 40 }, (_, index) => {
    const name = `Bot ${String(index + 1)}`
    return `<label class="team-member-row">
      <input type="checkbox"${index === 0 ? ' checked disabled' : ''}>
      <span class="avatar" data-size="sm"></span>
      <span class="team-member-meta">
        <span class="team-member-name">${name}</span>
        <span class="team-member-title">Research assistant for the ${name} workstream and the weekly planning notes</span>
      </span>
    </label>`
  }).join('')
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body, #root, .assistant { height: 100%; margin: 0; }
  body { background: var(--bg-pane); }
</style>
<div id="root">
  <div class="assistant">
    <div class="scrim" data-align="center">
      <div class="memory-dialog team-dialog" role="dialog" aria-label="Edit team">
        <h2 class="memory-dialog-title">Edit team</h2>
        <p class="memory-dialog-description">Choose the bots in this team. The leader stays in the team.</p>
        <label class="team-field">
          <span class="team-field-label">Name</span>
          <input class="text-input" value="Research desk">
        </label>
        <span class="team-field-label team-members-label">Members (2/8)</span>
        <div class="team-members" role="group" aria-label="Members (2/8)">${rows}</div>
        <div class="memory-dialog-actions">
          <button type="button" class="text-button memory-dialog-delete" data-variant="danger">Delete team</button>
          <button type="button" class="text-button">Cancel</button>
          <button type="button" class="text-button">Save</button>
        </div>
      </div>
    </div>
  </div>
</div>
<script>
  window.measure = () => {
    const rect = (el) => {
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }
    }
    const dialog = document.querySelector('.team-dialog')
    const members = dialog.querySelector('.team-members')
    const actions = dialog.querySelector('.memory-dialog-actions')
    const nameField = dialog.querySelector('.team-field')
    const title = dialog.querySelector('.memory-dialog-title')
    const rows = [...members.querySelectorAll('.team-member-row')]
    const lastRow = rows[rows.length - 1]
    const before = {
      title: rect(title),
      nameField: rect(nameField),
      actions: rect(actions),
      members: rect(members),
    }
    members.scrollTop = members.scrollHeight
    const after = {
      title: rect(title),
      nameField: rect(nameField),
      actions: rect(actions),
      members: rect(members),
    }
    const same = (a, b) =>
      Math.abs(a.top - b.top) < 0.5 && Math.abs(a.height - b.height) < 0.5 && Math.abs(a.bottom - b.bottom) < 0.5
    const style = getComputedStyle(members)
    return {
      viewport: { width: innerWidth, height: innerHeight },
      dialog: rect(dialog),
      members: {
        ...rect(members),
        scrollHeight: members.scrollHeight,
        clientHeight: members.clientHeight,
        scrollTop: members.scrollTop,
        maxHeight: style.maxHeight,
        overflowY: style.overflowY,
      },
      actions: rect(actions),
      nameField: rect(nameField),
      lastRow: rect(lastRow),
      titleStable: same(before.title, after.title),
      nameFieldStable: same(before.nameField, after.nameField),
      actionsStable: same(before.actions, after.actions),
      membersStable: same(before.members, after.members),
    }
  }
</script>`
}

function measureDialogScroll(size: { width: number; height: number }): DialogScrollMetrics {
  return runFixture(dialogScrollFixture(), 'measure()', size) as DialogScrollMetrics
}

describe('team dialog and team row typography layout', () => {
  it.skipIf(electronLibraries !== null)(
    'renders sidebar team rows at bot row sizes and dialog rows at 14px, wrapping a long team title to two lines',
    () => {
      const metrics = measureLayout()
      expect(metrics.rowName).toBeCloseTo(12, 1)
      expect(metrics.rowCount).toBeCloseTo(11, 1)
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

describe('edit team dialog scrolling layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the dialog inside the window with fixed chrome and a scrolling member list capped to the window',
    () => {
      for (const size of [
        { width: 640, height: 400 },
        { width: 1280, height: 800 },
      ]) {
        const metrics = measureDialogScroll(size)
        expect(metrics.viewport.width).toBe(size.width)
        expect(metrics.viewport.height).toBe(size.height)
        expect(metrics.dialog.left).toBeGreaterThanOrEqual(0)
        expect(metrics.dialog.top).toBeGreaterThanOrEqual(0)
        expect(metrics.dialog.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5)
        expect(metrics.dialog.bottom).toBeLessThanOrEqual(metrics.viewport.height + 0.5)

        expect(metrics.members.maxHeight).not.toBe('none')
        expect(parseFloat(metrics.members.maxHeight)).toBeLessThanOrEqual(metrics.viewport.height)
        expect(metrics.members.overflowY).toBe('auto')
        expect(metrics.members.scrollHeight).toBeGreaterThan(metrics.members.clientHeight)
        expect(metrics.members.scrollTop).toBeGreaterThan(0)

        expect(metrics.actions.top).toBeGreaterThanOrEqual(metrics.members.bottom - 0.5)
        expect(metrics.actions.bottom).toBeLessThanOrEqual(metrics.dialog.bottom + 0.5)
        expect(metrics.nameField.bottom).toBeLessThanOrEqual(metrics.members.top + 0.5)
        expect(metrics.titleStable).toBe(true)
        expect(metrics.nameFieldStable).toBe(true)
        expect(metrics.actionsStable).toBe(true)
        expect(metrics.membersStable).toBe(true)

        expect(metrics.lastRow.top).toBeGreaterThanOrEqual(metrics.members.top - 0.5)
        expect(metrics.lastRow.bottom).toBeLessThanOrEqual(metrics.members.bottom + 0.5)
      }
    },
    120_000,
  )
})
