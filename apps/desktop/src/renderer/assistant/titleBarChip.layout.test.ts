import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type Rect = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

type PointResult = {
  label: string
  x: number
  y: number
  hit: string | null
  inside: boolean
  opened: boolean
  dragRegion: 'drag' | 'no-drag' | null
  dragBy: string | null
}

type ChildBox = { cls: string; rect: Rect; inside: boolean }

type ScenarioResult = {
  viewport: { width: number; height: number }
  chip: Rect
  style: {
    paddingLeft: string
    paddingRight: string
    paddingTop: string
    paddingBottom: string
    height: string
    backgroundImage: string
    backgroundColor: string
    boxShadow: string
    backdropFilter: string
    borderRadius: string
    pointerEvents: string
    appRegion: string
  }
  children: ChildBox[]
  points: PointResult[]
  grid: PointResult[]
  label: Rect | null
  start: Rect
  name: Rect
  stack: Rect | null
  drag: {
    titlebar: string
    button: string
    child: string
    label: string
    workspaceBefore: string
    blankHit: string | null
    blankRegion: string | null
    blankEffective: 'drag' | 'no-drag' | null
    blankEffectiveBy: string | null
    gapEffective: 'drag' | 'no-drag' | null
    gapEffectiveBy: string | null
  }
  overflow: { scrollWidth: number; clientWidth: number }
}

type Scenario = {
  width: number
  height: number
  platform: 'linux' | 'darwin'
  sidebar: 'expanded' | 'collapsed'
  rail: 'closed' | 'open'
  kind: 'bot' | 'team'
  name: string
  members: number
  actions: number
}

const LONG_TEAM = 'Design review and accessibility audit team for the marketing site relaunch'

const SCENARIOS: Record<string, Scenario> = {
  'bot-desktop': {
    width: 1280,
    height: 800,
    platform: 'linux',
    sidebar: 'expanded',
    rail: 'closed',
    kind: 'bot',
    name: 'Chief of Staff',
    members: 1,
    actions: 4,
  },
  'team-desktop': {
    width: 1280,
    height: 800,
    platform: 'linux',
    sidebar: 'expanded',
    rail: 'closed',
    kind: 'team',
    name: 'Design review',
    members: 3,
    actions: 2,
  },
  'bot-long-rail': {
    width: 900,
    height: 700,
    platform: 'linux',
    sidebar: 'expanded',
    rail: 'open',
    kind: 'bot',
    name: LONG_TEAM,
    members: 1,
    actions: 4,
  },
  'team-long-rail': {
    width: 900,
    height: 700,
    platform: 'linux',
    sidebar: 'expanded',
    rail: 'open',
    kind: 'team',
    name: LONG_TEAM,
    members: 6,
    actions: 2,
  },
  'bot-mac-narrow': {
    width: 640,
    height: 400,
    platform: 'darwin',
    sidebar: 'collapsed',
    rail: 'closed',
    kind: 'bot',
    name: 'Chief of Staff',
    members: 1,
    actions: 4,
  },
  'team-mac-narrow': {
    width: 640,
    height: 400,
    platform: 'darwin',
    sidebar: 'collapsed',
    rail: 'closed',
    kind: 'team',
    name: 'Design review',
    members: 3,
    actions: 2,
  },
  'team-long-mac-narrow': {
    width: 640,
    height: 400,
    platform: 'darwin',
    sidebar: 'collapsed',
    rail: 'closed',
    kind: 'team',
    name: LONG_TEAM,
    members: 6,
    actions: 2,
  },
  'bot-mac-narrow-long': {
    width: 640,
    height: 400,
    platform: 'darwin',
    sidebar: 'collapsed',
    rail: 'closed',
    kind: 'bot',
    name: LONG_TEAM,
    members: 1,
    actions: 4,
  },
  'bot-mac-expanded': {
    width: 1280,
    height: 800,
    platform: 'darwin',
    sidebar: 'expanded',
    rail: 'closed',
    kind: 'bot',
    name: 'Chief of Staff',
    members: 1,
    actions: 4,
  },
  'team-mac-expanded': {
    width: 1280,
    height: 800,
    platform: 'darwin',
    sidebar: 'expanded',
    rail: 'closed',
    kind: 'team',
    name: LONG_TEAM,
    members: 6,
    actions: 2,
  },
  'team-long-mac-expanded-narrow': {
    width: 640,
    height: 400,
    platform: 'darwin',
    sidebar: 'expanded',
    rail: 'closed',
    kind: 'team',
    name: LONG_TEAM,
    members: 6,
    actions: 2,
  },
  'team-mac-collapsed-drag': {
    width: 1200,
    height: 800,
    platform: 'darwin',
    sidebar: 'collapsed',
    rail: 'closed',
    kind: 'team',
    name: 'Design review',
    members: 3,
    actions: 2,
  },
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

const FIXTURE_SCRIPT = `
const AVATAR = '<span class="avatar" data-size="xs" data-glyph="icon"></span>'
const escapes = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function iconButtons(count) {
  let out = ''
  for (let i = 0; i < count; i++) {
    const extra = i === count - 1 ? ' titlebar-new-bot' : ''
    out += '<button type="button" class="icon-button' + extra + '" aria-label="control ' + i + '"><span class="icon"></span></button>'
  }
  return out
}

function teamChip(name, members) {
  const shown = Math.min(members, 4)
  let inner = ''
  for (let i = 0; i < shown; i++) {
    inner += '<span class="avatar-stack-item" style="z-index:' + (shown - i) + '">' + AVATAR + '</span>'
  }
  if (members > shown) inner += '<span class="avatar-stack-more">+' + (members - shown) + '</span>'
  return '<button type="button" class="glass-chip context-chip" data-team="" aria-label="' + escapes(name) + ', team" aria-controls="team-info-rail" aria-pressed="false">' +
    '<span class="avatar-stack" data-size="xs" aria-hidden="true">' + inner + '</span>' +
    '<span class="context-chip-name">' + escapes(name) + '</span>' +
    '</button>'
}

function botChip(name) {
  return '<button type="button" class="glass-chip context-chip" aria-label="' + escapes(name) + '" aria-controls="bot-info-rail" aria-pressed="false">' +
    '<span class="bot-avatar-frame">' + AVATAR + '</span>' +
    '<span class="context-chip-name">' + escapes(name) + '</span>' +
    '</button>'
}

function render(spec) {
  const team = spec.kind === 'team'
  const chip = team ? teamChip(spec.name, spec.members) : botChip(spec.name)
  const label = team ? '<span class="titlebar-team-label">Team Chat</span>' : ''
  const gaze = team ? '' : ' data-avatar-gaze-agent="agent-1"'
  const root = document.getElementById('root')
  root.innerHTML =
    '<div class="assistant" data-platform="' + spec.platform + '" data-sidebar="' + spec.sidebar + '" data-rail="' + spec.rail + '" data-theme="light" style="--sidebar-width: 272px">' +
      '<header class="titlebar" ' + (team ? 'data-team-chat="" ' : '') + 'data-theme="light" data-material="solid" aria-label="Toolbar">' +
        '<div class="titlebar-section titlebar-start">' + iconButtons(3) + '</div>' +
        '<div class="titlebar-workspace"' + gaze + '>' +
          '<div class="titlebar-section titlebar-center">' + chip + '</div>' +
          label +
          '<div class="titlebar-section titlebar-end">' + iconButtons(spec.actions) + '</div>' +
        '</div>' +
      '</header>' +
      '<div class="assistant-body"><div class="workspace"></div></div>' +
    '</div>'
  const button = document.querySelector('.titlebar .context-chip')
  document.querySelector('.assistant').__initialRail = spec.rail
  button.addEventListener('click', () => {
    const assistant = document.querySelector('.assistant')
    assistant.dataset.rail = assistant.dataset.rail === 'open' ? 'closed' : 'open'
  })
}

function toRect(rect) {
  return {
    left: +rect.left.toFixed(2),
    top: +rect.top.toFixed(2),
    right: +rect.right.toFixed(2),
    bottom: +rect.bottom.toFixed(2),
    width: +rect.width.toFixed(2),
    height: +rect.height.toFixed(2),
  }
}

function insidePill(rect, x, y) {
  const radius = Math.min(rect.width, rect.height) / 2
  const dx = Math.max(0, Math.abs(x - (rect.left + rect.width / 2)) - (rect.width / 2 - radius))
  const dy = Math.max(0, Math.abs(y - (rect.top + rect.height / 2)) - (rect.height / 2 - radius))
  return dx * dx + dy * dy <= Math.max(0, radius - 1.5) ** 2
}

function elementLabel(el) {
  return el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class').trim().split(/\\s+/).slice(0, 2).join('.') : '')
}

function pseudoRegionBox(el, pseudo) {
  const style = getComputedStyle(el, pseudo)
  if (style.content === 'none' || style.display === 'none' || style.visibility !== 'visible') return null
  if (style.position !== 'absolute' && style.position !== 'fixed') return null
  const region = style.getPropertyValue('-webkit-app-region').trim()
  if (region !== 'drag' && region !== 'no-drag') return null
  let container = document.documentElement
  if (style.position === 'absolute') {
    let parent = el.parentElement
    while (parent && parent !== document.documentElement && getComputedStyle(parent).position === 'static') {
      parent = parent.parentElement
    }
    container = parent || document.documentElement
  }
  const frame = container.getBoundingClientRect()
  const left = parseFloat(style.left)
  const top = parseFloat(style.top)
  const right = parseFloat(style.right)
  const bottom = parseFloat(style.bottom)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  return {
    label: elementLabel(el) + pseudo,
    draggable: region === 'drag',
    rect: { left: frame.left + left, top: frame.top + top, right: frame.right - right, bottom: frame.bottom - bottom },
  }
}

function draggableRegionBoxes() {
  const boxes = []
  const visit = (el) => {
    const style = getComputedStyle(el)
    if (style.display === 'none') return
    const region = style.getPropertyValue('-webkit-app-region').trim()
    if (
      (region === 'drag' || region === 'no-drag') &&
      style.visibility === 'visible' &&
      style.display !== 'inline' &&
      style.display !== 'contents'
    ) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        boxes.push({
          label: elementLabel(el),
          draggable: region === 'drag',
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        })
      }
    }
    const before = pseudoRegionBox(el, '::before')
    if (before) boxes.push(before)
    for (const child of el.children) visit(child)
    const after = pseudoRegionBox(el, '::after')
    if (after) boxes.push(after)
  }
  visit(document.documentElement)
  return boxes
}

function effectiveRegionAt(boxes, x, y) {
  let last = null
  for (const box of boxes) {
    if (x >= box.rect.left && x < box.rect.right && y >= box.rect.top && y < box.rect.bottom) {
      last = box
    }
  }
  return {
    dragRegion: last ? (last.draggable ? 'drag' : 'no-drag') : null,
    dragBy: last ? last.label : null,
  }
}

function probePoint(button, boxes, label, x, y, inPill) {
  const assistant = document.querySelector('.assistant')
  const initialRail = assistant.__initialRail || 'closed'
  assistant.dataset.rail = initialRail
  const top = document.elementFromPoint(x, y)
  const inside = !!(top && (top === button || button.contains(top)))
  if (top) {
    top.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
  }
  const opened = assistant.dataset.rail !== initialRail
  assistant.dataset.rail = initialRail
  const region = effectiveRegionAt(boxes, x, y)
  return {
    label,
    x: +x.toFixed(2),
    y: +y.toFixed(2),
    hit: top ? top.tagName.toLowerCase() + (top.getAttribute('class') ? '.' + top.getAttribute('class').split(/\\s+/).slice(0, 2).join('.') : '') : null,
    inside,
    opened,
    dragRegion: region.dragRegion,
    dragBy: region.dragBy,
  }
}

window.run = async (spec) => {
  render(spec)
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const assistant = document.querySelector('.assistant')
  const titlebar = document.querySelector('.titlebar')
  const workspace = document.querySelector('.titlebar-workspace')
  const button = document.querySelector('.titlebar .context-chip')
  const nameEl = button.querySelector('.context-chip-name')
  const stackEl = button.querySelector('.avatar-stack')
  const labelEl = document.querySelector('.titlebar-team-label')
  const style = getComputedStyle(button)
  const rect = toRect(button.getBoundingClientRect())
  const children = [...button.children].map((el) => {
    const box = toRect(el.getBoundingClientRect())
    return {
      cls: el.getAttribute('class') || '',
      rect: box,
      inside:
        box.left >= rect.left - 0.5 &&
        box.right <= rect.right + 0.5 &&
        box.top >= rect.top - 0.5 &&
        box.bottom <= rect.bottom + 0.5,
    }
  })

  const boxes = draggableRegionBoxes()
  const points = []
  const add = (label, x, y, inPill) => {
    points.push(probePoint(button, boxes, label, x, y, inPill))
  }
  const cy = rect.top + rect.height / 2
  const cx = rect.left + rect.width / 2
  add('padding-left', rect.left + 2, cy, true)
  add('padding-right', rect.right - 2, cy, true)
  add('padding-top', cx, rect.top + 2, true)
  add('padding-bottom', cx, rect.bottom - 2, true)
  add('center', cx, cy, true)
  for (const child of children) {
    const childRect = child.rect
    const childCy = childRect.top + childRect.height / 2
    add(child.cls + '-center', childRect.left + childRect.width / 2, childCy, false)
    add(child.cls + '-left', childRect.left + 1, childCy, false)
    add(child.cls + '-right', childRect.right - 1, childCy, false)
  }
  for (const item of button.querySelectorAll('.avatar-stack-item, .avatar-stack-more')) {
    const box = toRect(item.getBoundingClientRect())
    add('avatar-' + item.className.split(' ')[0], box.left + box.width / 2, box.top + box.height / 2, false)
  }
  add('name-text-center', nameEl.getBoundingClientRect().left + nameEl.getBoundingClientRect().width / 2, cy, false)

  const grid = []
  const nx = Math.max(4, Math.min(18, Math.floor(rect.width / 8)))
  const ny = 5
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = rect.left + 2 + ((rect.width - 4) * (i + 0.5)) / nx
      const y = rect.top + 2 + ((rect.height - 4) * (j + 0.5)) / ny
      if (!insidePill(rect, x, y)) continue
      grid.push(probePoint(button, boxes, 'grid-' + i + '-' + j, x, y, true))
    }
  }

  const blankX = spec.platform === 'darwin' ? Math.min(titlebar.getBoundingClientRect().right - 4, (spec.sidebar === 'collapsed' ? 160 : 230)) : 230
  const blankY = titlebar.getBoundingClientRect().top + titlebar.getBoundingClientRect().height / 2
  const blank = document.elementFromPoint(blankX, blankY)
  const blankRegion = blank ? getComputedStyle(blank).getPropertyValue('-webkit-app-region') : null
  const blankEffective = effectiveRegionAt(boxes, blankX, blankY)
  const titlebarRect = titlebar.getBoundingClientRect()
  const gapX = (rect.right + titlebarRect.right) / 2
  const gapEffective = effectiveRegionAt(boxes, gapX, titlebarRect.top + titlebarRect.height / 2)
  const firstChild = button.querySelector('*')

  return {
    viewport: { width: innerWidth, height: innerHeight },
    chip: rect,
    style: {
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      paddingTop: style.paddingTop,
      paddingBottom: style.paddingBottom,
      height: style.height,
      backgroundImage: style.backgroundImage,
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow,
      backdropFilter: style.backdropFilter,
      borderRadius: style.borderRadius,
      pointerEvents: style.pointerEvents,
      appRegion: style.getPropertyValue('-webkit-app-region'),
    },
    children,
    points,
    grid,
    label: labelEl ? toRect(labelEl.getBoundingClientRect()) : null,
    start: toRect(document.querySelector('.titlebar-start').getBoundingClientRect()),
    name: toRect(nameEl.getBoundingClientRect()),
    stack: stackEl ? toRect(stackEl.getBoundingClientRect()) : null,
    drag: {
      titlebar: getComputedStyle(titlebar).getPropertyValue('-webkit-app-region'),
      button: style.getPropertyValue('-webkit-app-region'),
      child: firstChild ? getComputedStyle(firstChild).getPropertyValue('-webkit-app-region') : null,
      label: labelEl ? getComputedStyle(labelEl).getPropertyValue('-webkit-app-region') : '',
      workspaceBefore: getComputedStyle(workspace, '::before').getPropertyValue('-webkit-app-region'),
      blankHit: blank ? blank.tagName.toLowerCase() + (blank.getAttribute('class') ? '.' + blank.getAttribute('class').split(/\\s+/).slice(0, 2).join('.') : '') : null,
      blankRegion,
      blankEffective: blankEffective.dragRegion,
      blankEffectiveBy: blankEffective.dragBy,
      gapEffective: gapEffective.dragRegion,
      gapEffectiveBy: gapEffective.dragBy,
    },
    overflow: { scrollWidth: button.scrollWidth, clientWidth: button.clientWidth },
  }
}
`

const DRIVER = `
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    frame: false,
    useContentSize: true,
    webPreferences: { offscreen: true },
  })
  try {
    await win.loadFile(path.join(__dirname, 'index.html'))
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => document.fonts.ready)')
    const specs = JSON.parse(process.env.TITLEBAR_CHIP_SCENARIOS)
    const results = {}
    for (const [name, spec] of Object.entries(specs)) {
      win.setContentSize(spec.width, spec.height)
      await new Promise((resolve) => setTimeout(resolve, 120))
      results[name] = await win.webContents.executeJavaScript('window.run(' + JSON.stringify(spec) + ')')
    }
    process.stdout.write('TITLEBAR_CHIP_LAYOUT ' + JSON.stringify(results) + '\\n')
    win.destroy()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error && error.stack ? error.stack : error) + '\\n')
    app.exit(1)
  }
})
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<html data-theme="light">
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body, #root { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
</style>
<div id="root"></div>
<script>${FIXTURE_SCRIPT}</script>`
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

function measureScenarios(): Record<string, ScenarioResult> {
  const dir = mkdtempSync(join(desktopRoot, '.titlebar-chip-layout-'))
  try {
    writeFileSync(join(dir, 'index.html'), fixtureHtml())
    writeFileSync(join(dir, 'driver.cjs'), DRIVER)
    const result = spawnSync(
      electronBinary(),
      [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--ozone-platform=headless',
        `--user-data-dir=${join(dir, 'user-data')}`,
        join(dir, 'driver.cjs'),
      ],
      {
        env: { ...process.env, TITLEBAR_CHIP_SCENARIOS: JSON.stringify(SCENARIOS) },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`title bar chip layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout
      .split('\n')
      .find((entry) => entry.startsWith('TITLEBAR_CHIP_LAYOUT '))
    if (!line) {
      throw new Error(`title bar chip layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('TITLEBAR_CHIP_LAYOUT '.length)) as Record<string, ScenarioResult>
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let sharedProbe: Promise<Record<string, ScenarioResult>> | null = null

function probeOnce(): Promise<Record<string, ScenarioResult>> {
  sharedProbe ??= Promise.resolve().then(measureScenarios)
  return sharedProbe
}

function expectAllPointsOnChip(result: ScenarioResult, context: string) {
  for (const point of [...result.points, ...result.grid]) {
    expect(
      point.inside,
      `${context} ${point.label} at ${point.x},${point.y} hit ${String(point.hit)}`,
    ).toBe(true)
    expect(
      point.opened,
      `${context} ${point.label} at ${point.x},${point.y} did not open the rail`,
    ).toBe(true)
    expect(
      point.dragRegion,
      `${context} ${point.label} at ${point.x},${point.y} is in a draggable region from ${String(point.dragBy)}`,
    ).not.toBe('drag')
  }
}

function expectChildrenInside(buttonRect: Rect, children: ChildBox[], context: string) {
  for (const child of children) {
    expect(
      child.inside,
      `${context} ${child.cls} ${JSON.stringify(child.rect)} escapes chip ${JSON.stringify(buttonRect)}`,
    ).toBe(true)
  }
}

function overlapX(a: Rect, b: Rect): number {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left)
}

function expectClearOfStart(result: ScenarioResult, context: string) {
  expect(
    result.chip.left,
    `${context} chip left ${result.chip.left} clears leading controls ending at ${result.start.right}`,
  ).toBeGreaterThanOrEqual(result.start.right + 8 - 0.5)
}

describe('title bar context chip hit area', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the team chip the same click target size and glass surface as the bot chip',
    async () => {
      const probe = await probeOnce()
      const bot = probe['bot-desktop']
      const team = probe['team-desktop']
      if (!bot || !team) throw new Error('missing desktop chip scenarios')

      expect(team.chip.height).toBeCloseTo(bot.chip.height, 1)
      for (const side of [
        'paddingLeft',
        'paddingRight',
        'paddingTop',
        'paddingBottom',
        'height',
      ] as const) {
        expect(team.style[side], `team ${side} matches bot ${side}`).toBe(bot.style[side])
      }
      for (const look of [
        'backgroundImage',
        'backgroundColor',
        'boxShadow',
        'backdropFilter',
        'borderRadius',
      ] as const) {
        expect(team.style[look], `team ${look} matches bot ${look}`).toBe(bot.style[look])
      }
      expect(team.style.pointerEvents).toBe('auto')
      expect(team.chip.height).toBeCloseTo(32, 1)
      expect(team.style.paddingLeft).toBe('8px')
      expectClearOfStart(team, 'team-desktop')
      expectClearOfStart(bot, 'bot-desktop')
      expect(team.style.paddingRight).toBe('8px')

      expectChildrenInside(team.chip, team.children, 'team-desktop')
      expectAllPointsOnChip(team, 'team-desktop')
      expectAllPointsOnChip(bot, 'bot-desktop')
      expect(team.label).not.toBeNull()
      if (team.label) {
        expect(overlapX(team.chip, team.label)).toBeLessThanOrEqual(0.5)
      }
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps the team chip wide enough for its full click target when a long name or six members would be squeezed',
    async () => {
      const probe = await probeOnce()
      const teamNarrow = probe['team-long-mac-narrow']
      const botNarrow = probe['bot-mac-narrow-long']
      const teamRail = probe['team-long-rail']
      const botRail = probe['bot-long-rail']
      const shortTeam = probe['team-mac-narrow']
      const botNarrowShort = probe['bot-mac-narrow']
      if (!teamNarrow || !botNarrow || !teamRail || !botRail || !shortTeam || !botNarrowShort) {
        throw new Error('missing narrow or rail scenarios')
      }

      expect(teamNarrow.chip.width).toBeGreaterThanOrEqual(botNarrow.chip.width - 0.5)
      expect(teamNarrow.chip.width).toBeGreaterThan(200)
      expect(teamNarrow.chip.width).toBeLessThanOrEqual(42 * 6.4 + 0.5)
      expect(teamNarrow.name.width).toBeGreaterThan(40)
      expectClearOfStart(teamNarrow, 'team-long-mac-narrow')
      expectClearOfStart(botNarrow, 'bot-mac-narrow-long')
      expectChildrenInside(teamNarrow.chip, teamNarrow.children, 'team-long-mac-narrow')
      expectAllPointsOnChip(teamNarrow, 'team-long-mac-narrow')

      expect(teamRail.chip.width).toBeGreaterThanOrEqual(botRail.chip.width - 0.5)
      expect(teamRail.chip.width).toBeGreaterThan(200)
      expect(teamRail.name.width).toBeGreaterThan(40)
      expectClearOfStart(teamRail, 'team-long-rail')
      expectClearOfStart(botRail, 'bot-long-rail')
      expectClearOfStart(shortTeam, 'team-mac-narrow')
      expectClearOfStart(botNarrowShort, 'bot-mac-narrow')
      expectChildrenInside(teamRail.chip, teamRail.children, 'team-long-rail')
      expectAllPointsOnChip(teamRail, 'team-long-rail')

      expect(shortTeam.chip.width).toBeGreaterThanOrEqual(botNarrowShort.chip.width - 0.5)
      expectChildrenInside(shortTeam.chip, shortTeam.children, 'team-mac-narrow')
      expectAllPointsOnChip(shortTeam, 'team-mac-narrow')
      if (shortTeam.label) {
        expect(overlapX(shortTeam.chip, shortTeam.label)).toBeLessThanOrEqual(0.5)
      }
      if (teamNarrow.label) {
        expect(overlapX(teamNarrow.chip, teamNarrow.label)).toBeLessThanOrEqual(0.5)
      }
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps the macOS title bar draggable outside the chip while the chip and its descendants stay no-drag',
    async () => {
      const probe = await probeOnce()
      const expanded = probe['team-mac-expanded']
      const collapsed = probe['team-mac-collapsed-drag']
      const desktop = probe['team-desktop']
      if (!expanded || !collapsed || !desktop) throw new Error('missing drag scenarios')

      expect(expanded.drag.titlebar).toBe('drag')
      expect(expanded.drag.button).toBe('no-drag')
      expect(expanded.drag.child).toBe('no-drag')
      expect(expanded.drag.label).toBe('drag')
      expect(expanded.drag.blankRegion).toBe('drag')
      expect(expanded.drag.blankHit).not.toContain('context-chip')

      expect(collapsed.drag.titlebar).toBe('no-drag')
      expect(collapsed.drag.workspaceBefore).toBe('drag')
      expect(collapsed.drag.button).toBe('no-drag')
      expect(collapsed.drag.child).toBe('no-drag')

      expect(desktop.drag.button).toBe('none')
      expect(desktop.drag.child).toBe('none')
      expectAllPointsOnChip(expanded, 'team-mac-expanded')
      expectChildrenInside(expanded.chip, expanded.children, 'team-mac-expanded')
      expectClearOfStart(expanded, 'team-mac-expanded')
      if (expanded.label) {
        expect(overlapX(expanded.chip, expanded.label)).toBeLessThanOrEqual(0.5)
      }
    },
    120_000,
  )
})
