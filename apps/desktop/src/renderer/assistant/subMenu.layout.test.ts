import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SUBMENU_GRACE_MS } from './SubMenu'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type Box = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}
type ItemState = { text: string; box: Box | null; highlighted: boolean }
type MenuState = {
  rootOpen: boolean
  submenuOpen: boolean
  side: string | null
  rootBox: Box | null
  subBox: Box | null
  triggerBox: Box | null
  items: ItemState[]
  subItems: ItemState[]
  activeText: string | null
  trigger: Box | null
  errors: string[]
}
type PathSample = {
  x: number
  y: number
  submenuOpen: boolean
  siblingHighlighted: string[]
  subHighlighted: string[]
}
type SideProbe = {
  side: string | null
  parentBox: Box
  subBox: Box
  triggerItemBox: Box
  firstItemBox: Box
  lastItemBox: Box
  siblingBoxes: Array<{ text: string; box: Box }>
  adjacency: number
  firstPath: { samples: PathSample[]; end: MenuState; crossedSiblings: string[] }
  lastPath: { samples: PathSample[]; end: MenuState; crossedSiblings: string[] }
}
type KeyboardProbe = {
  afterArrowDown: MenuState
  afterNavigateToTrigger: MenuState
  afterArrowRight: MenuState
  afterSubArrowDown: MenuState
  afterSubArrowDownAgain: MenuState
  afterSubArrowUp: MenuState
  afterArrowLeft: MenuState
  afterReopen: MenuState
  afterEscape: MenuState
}
type ExitProbe = {
  briefExitOpen: boolean
  afterReturnOpen: boolean
  longExitOpen: boolean
  rootStillOpen: boolean
  restEarly: { submenuOpen: boolean; siblingHighlighted: string[] }
  restLate: { submenuOpen: boolean; siblingHighlighted: string[]; activeText: string | null }
  closeCleanupErrors: string[]
  unmountCleanupErrors: string[]
  afterCloseWaitRootOpen: boolean
  afterUnmountWaitErrors: string[]
}
type SubMenuProbe = {
  right: SideProbe
  left: SideProbe
  keyboard: KeyboardProbe
  exit: ExitProbe
  graceMs: number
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

const HARNESS_ENTRY = `import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { SubMenu } from '../src/renderer/assistant/SubMenu'
import { UiProvider } from '../src/renderer/assistant/ui'

const boxOf = (el: Element | null) => {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
}
const textOf = (el: Element | null) => ((el && el.textContent) || '').trim()
const itemStates = (menu: Element | null) =>
  menu
    ? [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')].map((el) => ({
        text: textOf(el),
        box: boxOf(el),
        highlighted: el.hasAttribute('data-highlighted'),
      }))
    : []

let setAnchorGlobal: ((anchor: { x: number; y: number }) => void) | null = null

function Harness() {
  const [anchor, setAnchor] = useState({ x: 80, y: 530 })
  setAnchorGlobal = setAnchor
  const [rootOpen, setRootOpen] = useState(false)
  return (
    <UiProvider container={null}>
      <div className="assistant" data-platform="linux" data-theme="dark" style={{ height: '100%' }}>
        <DropdownMenu.Root open={rootOpen} onOpenChange={setRootOpen}>
          <DropdownMenu.Trigger asChild>
            <button
              id="root-trigger"
              type="button"
              style={{ position: 'fixed', left: anchor.x, top: anchor.y, width: 40, height: 28 }}
            >
              Menu
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="menu"
              side="bottom"
              align="start"
              sideOffset={4}
              collisionPadding={8}
              aria-label="Test menu"
            >
              <DropdownMenu.Item className="menu-item" onSelect={() => {}}>
                <span className="menu-item-title">Top sibling</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => {}}>
                <span className="menu-item-title">Second sibling</span>
              </DropdownMenu.Item>
              <SubMenu
                trigger={<span className="menu-item-title">Open submenu</span>}
              >
                {[...Array(10)].map((_, index) => (
                  <DropdownMenu.Item
                    key={index}
                    className="menu-item"
                    onSelect={() => {}}
                  >
                    <span className="menu-item-title">Sub item {index + 1}</span>
                  </DropdownMenu.Item>
                ))}
              </SubMenu>
              <DropdownMenu.Item className="menu-item" onSelect={() => {}}>
                <span className="menu-item-title">Third sibling</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => {}}>
                <span className="menu-item-title">Bottom sibling</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </UiProvider>
  )
}

const root = createRoot(document.getElementById('root')!)
root.render(<Harness />)

;(window as unknown as Record<string, unknown>).__setAnchor = (x: number, y: number) => {
  flushSync(() => setAnchorGlobal?.({ x, y }))
}
;(window as unknown as Record<string, unknown>).__unmount = () => {
  flushSync(() => root.unmount())
}
;(window as unknown as Record<string, unknown>).__errors = []
window.addEventListener('error', (event) => {
  ;(window as unknown as { __errors: string[] }).__errors.push(String(event.message))
})
window.addEventListener('unhandledrejection', (event) => {
  ;(window as unknown as { __errors: string[] }).__errors.push(String(event.reason))
})
;(window as unknown as Record<string, unknown>).__state = () => {
  const menus = [...document.querySelectorAll('[role="menu"]')]
  const rootMenu = menus.find((menu) => textOf(menu).includes('Open submenu')) || null
  const subMenu = menus.find((menu) => menu !== rootMenu) || null
  const items = itemStates(rootMenu)
  const triggerItem = items.find((item) => item.text === 'Open submenu') || null
  const active = document.activeElement as HTMLElement | null
  return {
    rootOpen: rootMenu !== null,
    submenuOpen: subMenu !== null,
    side: subMenu ? subMenu.getAttribute('data-side') : null,
    rootBox: boxOf(rootMenu),
    subBox: boxOf(subMenu),
    triggerBox: boxOf(document.getElementById('root-trigger')),
    items,
    subItems: itemStates(subMenu),
    activeText: active ? textOf(active) : null,
    trigger: triggerItem ? triggerItem.box : null,
    errors: (window as unknown as { __errors: string[] }).__errors,
  }
}
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'ui-motion.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  #root { width: 1000px; height: 760px; }
</style>
<div id="root"></div>
<script src="dist/harness.js"></script>`
}

const DRIVER = `const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run() {
  const win = new BrowserWindow({ show: false, width: 1040, height: 820, webPreferences: { offscreen: true } })
  await win.loadFile(path.join(__dirname, 'index.html'))
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1000, height: 760, deviceScaleFactor: 1, mobile: false })
  await sleep(400)
  const run = (code) => win.webContents.executeJavaScript(code)
  const mouse = (type, x, y, extra = {}) =>
    win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...extra })
  const frames = async (count = 4) => run('new Promise((resolve) => { let n = ' + String(count) + '; const step = () => { n -= 1; if (n <= 0) resolve(true); else requestAnimationFrame(step) }; requestAnimationFrame(step) })')
  const waitFor = async (expression, label, timeout = 8000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await run(expression)) return
      await frames(1)
    }
    throw new Error('timed out waiting for ' + label)
  }
  const state = () => run('JSON.stringify(window.__state())').then(JSON.parse)
  const moveTo = async (x, y) => {
    await mouse('mouseMoved', x, y)
  }
  const click = async (x, y, button = 'left') => {
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, { button, buttons: button === 'left' ? 1 : 2, clickCount: 1 })
    await mouse('mouseReleased', x, y, { button, buttons: 0, clickCount: 1 })
    await sleep(80)
  }
  const press = async (key, code, vk) => {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    await sleep(120)
  }
  const center = (box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 })
  const pointIn = (point, box) =>
    box && point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom
  const itemByText = (menuState, text) => menuState.items.find((item) => item.text === text) || null
  const openRoot = async (x, y) => {
    await run('window.__setAnchor(' + String(x) + ',' + String(y) + ')')
    await frames(3)
    await run('window.__errors.length = 0')
    const initial = await state()
    const trigger = initial.triggerBox
    if (!trigger) throw new Error('missing root trigger ' + JSON.stringify(initial))
    await click(center(trigger).x, center(trigger).y)
    await waitFor('window.__state().rootOpen', 'root menu')
    await frames(3)
    return state()
  }
  const closeRoot = async () => {
    await press('Escape', 'Escape', 27)
    await waitFor('!window.__state().rootOpen', 'root menu closed')
    await frames(2)
  }
  const hoverTrigger = async () => {
    const before = await state()
    const triggerItem = itemByText(before, 'Open submenu')
    if (!triggerItem || !triggerItem.box) throw new Error('missing submenu trigger item')
    const c = center(triggerItem.box)
    await moveTo(c.x, c.y)
    await waitFor('window.__state().submenuOpen', 'submenu open')
    await sleep(80)
    await frames(2)
    return state()
  }
  const pathTo = async (from, to) => {
    const steps = 16
    const samples = []
    const crossed = new Set()
    const siblings = (await state()).items.filter((item) => item.text !== 'Open submenu')
    for (let index = 1; index <= steps; index += 1) {
      const x = from.x + ((to.x - from.x) * index) / steps
      const y = from.y + ((to.y - from.y) * index) / steps
      await moveTo(x, y)
      await sleep(16)
      const current = await state()
      for (const sibling of siblings) {
        if (pointIn({ x, y }, sibling.box)) crossed.add(sibling.text)
      }
      samples.push({
        x,
        y,
        submenuOpen: current.submenuOpen,
        siblingHighlighted: current.items
          .filter((item) => item.text !== 'Open submenu' && item.highlighted)
          .map((item) => item.text),
        subHighlighted: current.subItems.filter((item) => item.highlighted).map((item) => item.text),
      })
    }
    await sleep(140)
    const end = await state()
    return { samples, end, crossedSiblings: [...crossed] }
  }
  const measureSide = async (x, y, expectedSide) => {
    await openRoot(x, y)
    const opened = await hoverTrigger()
    if (!opened.submenuOpen || opened.side !== expectedSide) {
      throw new Error('expected ' + expectedSide + ' submenu, got ' + JSON.stringify({ side: opened.side, open: opened.submenuOpen, root: opened.rootBox, sub: opened.subBox }))
    }
    const triggerItem = itemByText(opened, 'Open submenu')
    const triggerBox = triggerItem.box
    const firstItem = opened.subItems[0]
    const lastItem = opened.subItems[opened.subItems.length - 1]
    const parentBox = opened.rootBox
    const subBox = opened.subBox
    const adjacency = expectedSide === 'right' ? subBox.left - parentBox.right : parentBox.left - subBox.right
    const siblingBoxes = opened.items
      .filter((item) => item.text !== 'Open submenu')
      .map((item) => ({ text: item.text, box: item.box }))
    const triggerCenter = center(triggerBox)
    const firstPath = await pathTo(triggerCenter, center(firstItem.box))
    await closeRoot()
    await openRoot(x, y)
    const reopened = await hoverTrigger()
    const lastItemReopened = reopened.subItems[reopened.subItems.length - 1]
    const triggerCenterAgain = center(itemByText(reopened, 'Open submenu').box)
    const lastPath = await pathTo(triggerCenterAgain, center(lastItemReopened.box))
    await closeRoot()
    return { side: opened.side, parentBox, subBox, triggerItemBox: triggerBox, firstItemBox: firstItem.box, lastItemBox: lastItem.box, siblingBoxes, adjacency, firstPath, lastPath }
  }

  const right = await measureSide(80, 530, 'right')
  const left = await measureSide(920, 530, 'left')

  await openRoot(80, 530)
  await hoverTrigger()
  const subMenuState = await state()
  const firstSubItem = subMenuState.subItems[0]
  await moveTo(900, 80)
  await sleep(300)
  const briefExitOpen = (await state()).submenuOpen
  await moveTo(center(firstSubItem.box).x, center(firstSubItem.box).y)
  await sleep(SUBMENU_GRACE_MS_VALUE + 160)
  const afterReturnOpen = (await state()).submenuOpen
  await closeRoot()

  await openRoot(80, 530)
  await hoverTrigger()
  await moveTo(900, 80)
  await sleep(SUBMENU_GRACE_MS_VALUE + 240)
  const longExit = await state()
  await closeRoot()

  await openRoot(80, 530)
  await hoverTrigger()
  const restStartState = await state()
  const triggerCenterRest = center(itemByText(restStartState, 'Open submenu').box)
  const thirdSibling = itemByText(restStartState, 'Third sibling').box
  const thirdCenter = center(thirdSibling)
  await moveTo(triggerCenterRest.x + 70, triggerCenterRest.y)
  await moveTo(triggerCenterRest.x + 140, thirdCenter.y - 4)
  await moveTo(thirdCenter.x - 15, thirdCenter.y)
  await moveTo(thirdCenter.x, thirdCenter.y)
  await sleep(50)
  const restEarlyState = await state()
  await sleep(260)
  const restLateState = await state()
  await closeRoot()

  await openRoot(80, 530)
  await hoverTrigger()
  await moveTo(900, 80)
  await sleep(60)
  await press('Escape', 'Escape', 27)
  await sleep(SUBMENU_GRACE_MS_VALUE + 220)
  const afterCloseWait = await state()
  await closeRoot().catch(() => undefined)

  await openRoot(80, 530)
  await closeRoot()
  await run('document.getElementById("root-trigger").focus()')
  await press('ArrowDown', 'ArrowDown', 40)
  await waitFor('window.__state().rootOpen', 'keyboard root menu')
  await frames(2)
  const afterArrowDown = await state()
  await press('ArrowDown', 'ArrowDown', 40)
  await press('ArrowDown', 'ArrowDown', 40)
  const afterNavigateToTrigger = await state()
  await press('ArrowRight', 'ArrowRight', 39)
  await waitFor('window.__state().submenuOpen', 'keyboard submenu')
  await sleep(60)
  const afterArrowRight = await state()
  await press('ArrowDown', 'ArrowDown', 40)
  const afterSubArrowDown = await state()
  await press('ArrowDown', 'ArrowDown', 40)
  const afterSubArrowDownAgain = await state()
  await press('ArrowUp', 'ArrowUp', 38)
  const afterSubArrowUp = await state()
  await press('ArrowLeft', 'ArrowLeft', 37)
  await sleep(80)
  const afterArrowLeft = await state()
  await press('ArrowRight', 'ArrowRight', 39)
  await waitFor('window.__state().submenuOpen', 'keyboard submenu reopened')
  await sleep(60)
  const afterReopen = await state()
  await press('Escape', 'Escape', 27)
  await sleep(120)
  const afterEscape = await state()

  await openRoot(80, 530)
  await hoverTrigger()
  await moveTo(900, 80)
  await sleep(60)
  await run('window.__unmount()')
  await sleep(SUBMENU_GRACE_MS_VALUE + 220)
  const afterUnmount = await run('JSON.stringify({ errors: window.__errors })').then(JSON.parse)

  const probe = {
    right,
    left,
    keyboard: { afterArrowDown, afterNavigateToTrigger, afterArrowRight, afterSubArrowDown, afterSubArrowDownAgain, afterSubArrowUp, afterArrowLeft, afterReopen, afterEscape },
    exit: {
      briefExitOpen,
      afterReturnOpen,
      longExitOpen: longExit.submenuOpen,
      rootStillOpen: longExit.rootOpen,
      restEarly: { submenuOpen: restEarlyState.submenuOpen, siblingHighlighted: restEarlyState.items.filter((item) => item.text !== 'Open submenu' && item.highlighted).map((item) => item.text) },
      restLate: {
        submenuOpen: restLateState.submenuOpen,
        siblingHighlighted: restLateState.items.filter((item) => item.text !== 'Open submenu' && item.highlighted).map((item) => item.text),
        activeText: restLateState.activeText,
      },
      closeCleanupErrors: afterCloseWait.errors,
      afterCloseWaitRootOpen: afterCloseWait.rootOpen,
      unmountCleanupErrors: afterUnmount.errors,
    },
    graceMs: GRACE_MS,
  }
  fs.writeFileSync(path.join(__dirname, 'probe.json'), JSON.stringify(probe))
  process.stdout.write('SUBMENU ' + JSON.stringify(probe) + '\\n')
  win.destroy()
}

app.whenReady().then(async () => {
  try {
    await run()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error && error.stack ? error.stack : error) + '\\n')
    app.exit(1)
  }
})
`

function spawnDetail(result: SpawnSyncReturns<string>): string {
  return [
    `status: ${result.status === null ? 'null' : String(result.status)}`,
    `signal: ${result.signal ?? 'none'}`,
    `error: ${result.error ? result.error.message : 'none'}`,
    `stderr: ${result.stderr || '(empty)'}`,
    `stdout: ${result.stdout || '(empty)'}`,
  ].join('\n')
}

let cachedProbe: Promise<SubMenuProbe> | null = null

async function measureSubMenu(): Promise<SubMenuProbe> {
  if (cachedProbe) return cachedProbe
  cachedProbe = (async () => {
    const dir = mkdtempSync(join(desktopRoot, '.submenu-layout-'))
    try {
      const driver = DRIVER.replaceAll(
        'SUBMENU_GRACE_MS_VALUE',
        String(SUBMENU_GRACE_MS),
      ).replaceAll('GRACE_MS', String(SUBMENU_GRACE_MS))
      writeFileSync(join(dir, 'entry.tsx'), HARNESS_ENTRY)
      writeFileSync(join(dir, 'index.html'), fixtureHtml())
      writeFileSync(join(dir, 'driver.cjs'), driver)
      const { build } = await import('vite')
      await build({
        root: dir,
        configFile: false,
        define: { 'process.env.NODE_ENV': JSON.stringify('development'), 'process.env': '{}' },
        resolve: {
          alias: [
            {
              find: '@chaeyn/classify-jobs',
              replacement: join(desktopRoot, '../../packages/classify-jobs/src/index.ts'),
            },
            {
              find: '@chaeyn/classify-protocol/terminal-state',
              replacement: join(desktopRoot, '../../packages/protocol/src/terminal-state/index.ts'),
            },
            {
              find: '@chaeyn/classify-protocol/connect',
              replacement: join(desktopRoot, '../../packages/protocol/src/connect/index.ts'),
            },
            {
              find: '@chaeyn/classify-protocol',
              replacement: join(desktopRoot, '../../packages/protocol/src/index.ts'),
            },
            {
              find: '@chaeyn/classify-sign-in',
              replacement: join(desktopRoot, '../../packages/sign-in/src/index.ts'),
            },
            {
              find: '@chaeyn/classify-runner/model',
              replacement: join(desktopRoot, '../../packages/runner/src/model.ts'),
            },
            {
              find: '@chaeyn/classify-runner',
              replacement: join(desktopRoot, '../../packages/runner/src/index.ts'),
            },
          ],
        },
        build: {
          outDir: join(dir, 'dist'),
          emptyOutDir: true,
          minify: false,
          lib: {
            entry: join(dir, 'entry.tsx'),
            formats: ['iife'],
            name: 'SubMenuHarness',
            fileName: () => 'harness.js',
          },
          rollupOptions: { output: { inlineDynamicImports: true } },
        },
        logLevel: 'silent',
      })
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
          env: { ...process.env, TMPDIR: process.env.TMPDIR ?? tmpdir() },
          encoding: 'utf8',
          timeout: 120_000,
        },
      )
      if (result.status !== 0) {
        throw new Error(`submenu layout render failed\n${spawnDetail(result)}`)
      }
      const line = result.stdout.split('\n').find((entry) => entry.startsWith('SUBMENU '))
      if (!line) {
        throw new Error(`submenu layout render returned no probe\n${spawnDetail(result)}`)
      }
      return JSON.parse(line.slice('SUBMENU '.length)) as SubMenuProbe
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })()
  return cachedProbe
}

function expectPath(
  path: { samples: PathSample[]; end: MenuState; crossedSiblings: string[] },
  label: string,
) {
  const detail = JSON.stringify(path)
  expect(path.samples.length, detail).toBeGreaterThan(0)
  expect(
    path.samples.every((sample) => sample.submenuOpen),
    detail,
  ).toBe(true)
  expect(
    path.samples.every((sample) => sample.siblingHighlighted.length === 0),
    detail,
  ).toBe(true)
  expect(path.end.submenuOpen, detail).toBe(true)
  expect(path.crossedSiblings.length, detail).toBeGreaterThan(0)
}

describe('shared submenu pointer travel', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the submenu open through diagonal paths on both sides and handles grace, rest and keyboard',
    async () => {
      const probe = await measureSubMenu()
      expect(probe.graceMs).toBeGreaterThanOrEqual(400)
      expect(probe.graceMs).toBeLessThanOrEqual(600)
      for (const entry of [
        ['right', probe.right],
        ['left', probe.left],
      ] as const) {
        const [label, side] = entry
        const detail = JSON.stringify(side)
        expect(side.side, detail).toBe(label)
        expect(side.adjacency, detail).toBeLessThanOrEqual(1)
        expect(side.adjacency, detail).toBeGreaterThanOrEqual(-12)
        expectPath(side.firstPath, `${label} first path`)
        expectPath(side.lastPath, `${label} last path`)
        expect(side.firstPath.end.subItems[0].highlighted, detail).toBe(true)
        expect(side.lastPath.end.subItems.at(-1)?.highlighted, detail).toBe(true)
      }
      const exit = probe.exit
      const exitDetail = JSON.stringify(exit)
      expect(exit.briefExitOpen, exitDetail).toBe(true)
      expect(exit.afterReturnOpen, exitDetail).toBe(true)
      expect(exit.longExitOpen, exitDetail).toBe(false)
      expect(exit.rootStillOpen, exitDetail).toBe(true)
      expect(exit.restEarly.submenuOpen, exitDetail).toBe(true)
      expect(exit.restEarly.siblingHighlighted, exitDetail).toEqual([])
      expect(exit.restLate.submenuOpen, exitDetail).toBe(false)
      expect(exit.restLate.siblingHighlighted, exitDetail).toContain('Third sibling')
      expect(exit.restLate.activeText, exitDetail).toBe('Third sibling')
      expect(exit.closeCleanupErrors, exitDetail).toEqual([])
      expect(exit.unmountCleanupErrors, exitDetail).toEqual([])
      expect(exit.afterCloseWaitRootOpen, exitDetail).toBe(false)
      const keyboard = probe.keyboard
      const keyboardDetail = JSON.stringify(keyboard)
      expect(keyboard.afterArrowDown.activeText, keyboardDetail).toBe('Top sibling')
      expect(keyboard.afterNavigateToTrigger.activeText, keyboardDetail).toBe('Open submenu')
      expect(keyboard.afterArrowRight.submenuOpen, keyboardDetail).toBe(true)
      expect(keyboard.afterArrowRight.activeText, keyboardDetail).toBe('Sub item 1')
      expect(keyboard.afterSubArrowDown.activeText, keyboardDetail).toBe('Sub item 2')
      expect(keyboard.afterSubArrowDownAgain.activeText, keyboardDetail).toBe('Sub item 3')
      expect(keyboard.afterSubArrowUp.activeText, keyboardDetail).toBe('Sub item 2')
      expect(keyboard.afterArrowLeft.submenuOpen, keyboardDetail).toBe(false)
      expect(keyboard.afterArrowLeft.activeText, keyboardDetail).toBe('Open submenu')
      expect(keyboard.afterReopen.submenuOpen, keyboardDetail).toBe(true)
      expect(keyboard.afterEscape.rootOpen, keyboardDetail).toBe(false)
      expect(keyboard.afterEscape.submenuOpen, keyboardDetail).toBe(false)
    },
    120_000,
  )
})
