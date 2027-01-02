import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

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
type Point = { x: number; y: number }
type MenuSample = {
  pointer: Point
  menu: Box | null
  anchor: Box | null
  anchorInBody: boolean
  transform: string
  animationName: string
  menuOpen: boolean
  start: { pointer: Point; transform: string; name: string }
}
type OtherMenusProbe = {
  link: MenuSample
  image: MenuSample
  sidebarBot: MenuSample
  sidebarTeam: MenuSample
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
import { AssistantContext, type AssistantEnvironment } from '../src/renderer/assistant/context'
import { SIDEBAR_WIDTH } from '../src/renderer/assistant/panelWidths'
import { Sidebar } from '../src/renderer/assistant/Sidebar'
import { createAssistantStore } from '../src/renderer/assistant/store'
import { resetBotTeamsCache } from '../src/renderer/assistant/teams'
import { seedGroup } from '../src/renderer/assistant/teamFixture.test-util'
import { Thread, type ThreadItem } from '../src/renderer/assistant/Thread'
import type { MessageActions } from '../src/renderer/assistant/thread-context'
import { UiProvider } from '../src/renderer/assistant/ui'
import type { AssistantApi, AssistantIndex } from '../src/shared/assistant'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="100%" height="100%" fill="#7aa2ff"/></svg>'
Object.defineProperty(window, 'classify', {
  configurable: true,
  value: {
    platform: 'linux',
    localFiles: {
      open: async () => ({ ok: true }),
      reveal: async () => true,
      save: async () => ({ ok: true }),
      thumbnail: async () => ({
        ok: true,
        url: 'data:image/svg+xml,' + encodeURIComponent(svg),
        width: 160,
        height: 120,
      }),
      pathForFile: () => null,
    },
    clipboard: {
      writeImage: async () => undefined,
      writeText: async () => undefined,
      readText: async () => '',
    },
  },
})

const agent = (id: string, name: string, isDefault = false) => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})
const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('chief', 'Chief', true), agent('research', 'Research'), agent('scout', 'Scout')],
  sessions: ['chief', 'research', 'scout'].map((id, position) => ({
    key: 'agent:' + id + ':main',
    agentId: id,
    title: 'Main',
    preview: '',
    updatedAt: position + 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  })),
  routines: [],
}
const api = {
  snapshot: async () => ({ index, runs: [], subagents: [] }),
  subscribe: () => () => undefined,
} as unknown as AssistantApi
resetBotTeamsCache()
seedGroup({ name: 'Desk', coordinatorId: 'chief', memberIds: ['research'] })
const store = createAssistantStore(api)
store.start()

const env = {
  store,
  platform: 'linux',
  versions: null,
  hasApprovals: false,
  connection: null,
  memory: null,
  workers: null,
  workspaceLayout: null,
} as unknown as AssistantEnvironment
const actions = {
  senderName: () => 'Test Person',
  reply: () => {},
  edit: () => {},
  regenerate: () => {},
  react: () => {},
  retryFailed: () => {},
  targets: { editable: null, regenerable: null },
  reactions: {},
} as unknown as MessageActions

let setItemsGlobal: ((items: ThreadItem[]) => void) | null = null

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  setItemsGlobal = setItems
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div
          className="assistant"
          data-platform="linux"
          data-theme="dark"
          data-sidebar="expanded"
          style={{ height: '100%' }}
        >
          <div className="titlebar" />
          <div className="assistant-body">
            <Sidebar
              collapsed={false}
              onOpenSettings={() => {}}
              onNewBot={() => {}}
              onOpenQuickChat={() => {}}
              width={272}
              widthMin={SIDEBAR_WIDTH.min}
              widthMax={SIDEBAR_WIDTH.max}
              onWidthChange={() => {}}
              onWidthReset={() => {}}
              onCollapseToRail={() => {}}
              onResizeDragChange={() => {}}
            />
            <div className="workspace">
              <div className="conversation" data-kind="agent">
                <div className="conversation-main">
                  <Thread
                    items={items}
                    actions={actions}
                    label="Conversation"
                    compactDirectActions
                    compactWorkTrace
                  />
                  <div className="composer-dock">
                    <div className="composer" style={{ height: 72 }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </UiProvider>
    </AssistantContext.Provider>
  )
}

const root = createRoot(document.getElementById('root')!)
root.render(<Harness />)

const setItems = (items: ThreadItem[]) => {
  flushSync(() => setItemsGlobal?.(items))
}
;(window as unknown as Record<string, unknown>).__setItems = setItems
;(window as unknown as Record<string, unknown>).__storeState = () => store.getState().index.agents.length
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'direct-message-actions.css'))}">
<link rel="stylesheet" href="${href(join(here, '../workspace/workspace.css'))}">
<link rel="stylesheet" href="${href(join(here, 'motion.css'))}">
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
  const waitFor = async (expression, label, timeout = 15000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await run(expression)) return
      await frames(1)
    }
    throw new Error('timed out waiting for ' + label)
  }
  const boxOf = (selector) => run('JSON.stringify((() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })())').then(JSON.parse)
  const rightClick = async (x, y) => {
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, { button: 'right', buttons: 2, clickCount: 1 })
    await mouse('mouseReleased', x, y, { button: 'right', buttons: 0, clickCount: 1 })
    await sleep(40)
  }
  const press = async (key, code, vk) => {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    await sleep(120)
  }
  const sample = async (pointer, transformExpression) => {
    const data = await run('JSON.stringify((() => { const pick = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }; const anchor = document.querySelector(".pointer-menu-anchor"); const menu = document.querySelector("[role=menu]"); const target = ' + transformExpression + '; return { menu: pick("[role=menu]"), anchor: pick(".pointer-menu-anchor"), anchorInBody: anchor ? anchor.parentElement === document.body : false, transform: target ? getComputedStyle(target).transform : "", animationName: target ? getComputedStyle(target).animationName : "", menuOpen: menu !== null }; })())').then(JSON.parse)
    return { pointer, ...data }
  }
  const message = (id, role, text, extra = {}) => ({
    id,
    role,
    text,
    timestamp: NOW_VALUE,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  })
  const bubble = (id, role, text, extra = {}) => ({
    kind: 'bubble',
    key: id,
    message: message(id, role, text, extra),
    delivery: { state: 'delivered' },
  })
  const para = (n) =>
    'Message ' + n + '. The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(3)

  await waitFor('document.querySelectorAll(".bot-row").length >= 2', 'sidebar bots')
  await frames(4)

  await run('window.__setItems(' + JSON.stringify([
    { kind: 'bubble', key: 'pad', message: { id: 'pad', role: 'assistant', text: 'Earlier message. '.repeat(12), timestamp: 1, attachments: [], error: false, tool: null }, delivery: { state: 'delivered' } },
  ]) + ')')
  await frames(4)
  await run('window.__setItems(' + JSON.stringify([
    { kind: 'bubble', key: 'pad', message: { id: 'pad', role: 'assistant', text: 'Earlier message. '.repeat(12), timestamp: 1, attachments: [], error: false, tool: null }, delivery: { state: 'delivered' } },
    { kind: 'bubble', key: 'link-1', message: { id: 'link-1', role: 'assistant', text: 'Read [the example document](https://example.com/doc) for details.', timestamp: 2, attachments: [], error: false, tool: null }, delivery: { state: 'delivered' } },
  ]) + ')')
  await waitFor('document.querySelector(".message[data-message-id=link-1] .md-link") !== null', 'link message')
  await frames(2)
  const linkStart = await run('JSON.stringify((() => { const message = document.querySelector(".message[data-message-id=link-1]"); message.style.animation = "none"; void message.offsetWidth; message.style.animation = ""; const link = message.querySelector(".md-link"); const r = link.getBoundingClientRect(); const m = document.querySelector(".message[data-message-id=link-1]"); return { pointer: { x: r.left + 18, y: r.top + r.height / 2 }, transform: getComputedStyle(m).transform, name: getComputedStyle(m).animationName }; })())').then(JSON.parse)
  await rightClick(linkStart.pointer.x, linkStart.pointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'link menu')
  const link = await sample(linkStart.pointer, 'document.querySelector(".message[data-message-id=link-1]")')
  const linkStartState = linkStart
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'link menu closed')

  const imageItems = [
    { kind: 'bubble', key: 'pad', message: { id: 'pad', role: 'assistant', text: 'Earlier message. '.repeat(12), timestamp: 1, attachments: [], error: false, tool: null }, delivery: { state: 'delivered' } },
    {
      kind: 'bubble',
      key: 'image-1',
      message: {
        id: 'image-1',
        role: 'assistant',
        text: 'Here is the picture.',
        timestamp: 2,
        attachments: [{ name: 'shot-1.png', mimeType: 'image/png', size: 1000, localPath: '/tmp/shot-1.png', alt: 'Shot 1' }],
        error: false,
        tool: null,
      },
      delivery: { state: 'delivered' },
    },
  ]
  await run('window.__setItems(' + JSON.stringify(imageItems) + ')')
  await waitFor('document.querySelector(".message[data-message-id=image-1] .attachment-thumb-button:not([disabled])") !== null', 'image thumbnail')
  await frames(3)
  const imageStart = await run('JSON.stringify((() => { const message = document.querySelector(".message[data-message-id=image-1]"); message.style.animation = "none"; void message.offsetWidth; message.style.animation = ""; const button = message.querySelector(".attachment-thumb-button"); const r = button.getBoundingClientRect(); return { pointer: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, transform: getComputedStyle(message).transform, name: getComputedStyle(message).animationName, box: { left: r.left, top: r.top, width: r.width, height: r.height } }; })())').then(JSON.parse)
  await rightClick(imageStart.pointer.x, imageStart.pointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'image menu')
  const image = await sample(imageStart.pointer, 'document.querySelector(".message[data-message-id=image-1]")')
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'image menu closed')

  const botStart = await run('JSON.stringify((() => { const scroll = document.querySelector(".sidebar-scroll"); scroll.style.animation = "none"; void scroll.offsetWidth; scroll.style.animation = ""; const row = document.querySelector(".bot-row"); const r = row.getBoundingClientRect(); return { pointer: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, transform: getComputedStyle(scroll).transform, name: getComputedStyle(scroll).animationName }; })())').then(JSON.parse)
  await rightClick(botStart.pointer.x, botStart.pointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'sidebar bot menu')
  const sidebarBot = await sample(botStart.pointer, 'document.querySelector(".sidebar-scroll")')
  const botStartState = botStart
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'sidebar bot menu closed')

  await run('const toggle = document.querySelector(".teams-section .sidebar-section-toggle"); if (toggle && !document.querySelector(".team-list .team-row")) toggle.click()')
  await waitFor('document.querySelector(".team-list .team-row") !== null', 'sidebar team row')
  await frames(3)
  await run('document.querySelector(".team-list .team-row").scrollIntoView({ block: "center" })')
  await frames(3)
  const teamStart = await run('JSON.stringify((() => { const scroll = document.querySelector(".sidebar-scroll"); scroll.style.animation = "none"; void scroll.offsetWidth; scroll.style.animation = ""; const row = document.querySelector(".team-list .team-row"); const r = row.getBoundingClientRect(); return { pointer: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, transform: getComputedStyle(scroll).transform, name: getComputedStyle(scroll).animationName, box: { left: r.left, top: r.top, width: r.width, height: r.height } }; })())').then(JSON.parse)
  await rightClick(teamStart.pointer.x, teamStart.pointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'sidebar team menu')
  const sidebarTeam = await sample(teamStart.pointer, 'document.querySelector(".sidebar-scroll")')
  const teamStartState = teamStart

  const probe = {
    link: { ...link, start: linkStartState },
    image: { ...image, start: imageStart },
    sidebarBot: { ...sidebarBot, start: botStartState },
    sidebarTeam: { ...sidebarTeam, start: teamStartState },
  }
  fs.writeFileSync(path.join(__dirname, 'probe.json'), JSON.stringify(probe))
  process.stdout.write('OTHER_PLACEMENT ' + JSON.stringify(probe) + '\\n')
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

function distanceToMenu(pointer: Point, menu: Box | null): number {
  if (!menu) return Number.POSITIVE_INFINITY
  const dx = Math.max(menu.left - pointer.x, pointer.x - menu.right, 0)
  const dy = Math.max(menu.top - pointer.y, pointer.y - menu.bottom, 0)
  return Math.round(Math.hypot(dx, dy))
}

async function measureOtherMenus(): Promise<OtherMenusProbe> {
  const dir = mkdtempSync(join(desktopRoot, '.pointer-menu-placement-'))
  try {
    const driver = DRIVER.replaceAll('NOW_VALUE', String(Date.UTC(2026, 11, 17, 12, 0, 0)))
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
          name: 'PointerMenuPlacementHarness',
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
      throw new Error(`pointer menu placement render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('OTHER_PLACEMENT '))
    if (!line) {
      throw new Error(`pointer menu placement render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('OTHER_PLACEMENT '.length)) as OtherMenusProbe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('pointer anchored image, link and sidebar menus', () => {
  it.skipIf(electronLibraries !== null)(
    'open at the pointer while their owners animate',
    async () => {
      const probe = await measureOtherMenus()
      for (const [label, sample] of [
        ['link', probe.link],
        ['image', probe.image],
        ['sidebar bot', probe.sidebarBot],
        ['sidebar team', probe.sidebarTeam],
      ] as const) {
        const detail = JSON.stringify(sample)
        expect(sample.menuOpen, detail).toBe(true)
        expect(distanceToMenu(sample.pointer, sample.menu), detail).toBeLessThanOrEqual(10)
        expect(sample.anchorInBody, detail).toBe(true)
        expect(sample.start.transform, detail).not.toBe('none')
        expect(sample.start.name, detail).not.toBe('none')
      }
    },
    120_000,
  )
})
