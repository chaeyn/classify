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
  sidebar: Box
  titlebar: Box
  conversationMain: Box
  containerType: string
  anchorPosition: string
  menuOpen: boolean
}
type ScrollSample = {
  before: MenuSample
  after: MenuSample
  scrollTop: number
  menuOpenAfterScroll: boolean
}
type AnimationSnapshot = {
  at: number
  menu: Box | null
  anchor: Box | null
  anchorInline: { left: string; top: string } | null
  messageBox: Box | null
  messageTransform: string
  animationName: string
  wrapperTransform: string
  animations: Array<{ name: string; currentTime: number | null; playState: string }>
}
type AnimationSample = {
  start: {
    pointer: Point
    messageBox: Box
    transform: string
    animations: Array<{ name: string; currentTime: number | null; playState: string }>
  }
  samples: AnimationSnapshot[]
  pointer: Point
  menuAfterAnimation: Box | null
}
type FollowSample = {
  message: Box | null
  toolbar: Box | null
  menu: Box | null
  scrollTop: number
  max: number
  dock: number
  menuOpen: boolean
}
type FollowCase = {
  name: string
  before: FollowSample
  rightAway: FollowSample
  settled: FollowSample
}
type FollowProbe = {
  cases: FollowCase[]
}
type PlacementProbe = {
  expanded: MenuSample
  collapsed: MenuSample
  scroll: ScrollSample
  animation: AnimationSample
  menuItemLabels: string[]
  follow: FollowProbe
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
import type { AssistantState, AssistantStore } from '../src/renderer/assistant/store'
import { Thread, type ThreadItem } from '../src/renderer/assistant/Thread'
import { WorkerDock } from '../src/renderer/assistant/WorkerRows'
import type { MessageActions } from '../src/renderer/assistant/thread-context'
import { UiProvider } from '../src/renderer/assistant/ui'
import type { Message } from '../src/shared/assistant'
import type { WorkerDock as WorkerDockState } from '../src/renderer/assistant/workerView'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const state = {
  index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  subagents: {},
  runs: {},
} as unknown as AssistantState
const store = {
  getState: () => state,
  subscribe: () => () => undefined,
} as unknown as AssistantStore
const env = { store } as AssistantEnvironment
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

const worker = (id: string, title: string, status = 'running') =>
  ({
    version: 1,
    id,
    title,
    kind: 'local-agent',
    where: { kind: 'node', label: 'test-box' },
    status,
    startedAt: new Date(Date.now() - 60000).toISOString(),
    updatedAt: new Date().toISOString(),
    source: 'record',
    stale: false,
    capabilities: [],
    instruction: 'Fix login test',
    agentId: 'research',
  }) as any
const liveDock: WorkerDockState = {
  kind: 'live',
  running: [worker('w1', 'Fix login test'), worker('w2', 'Read notes'), worker('w3', 'Check build')],
  finished: [],
}
const finishedDock: WorkerDockState = {
  kind: 'finished',
  finished: [worker('w1', 'Fix login test', 'done')],
}

let setItemsGlobal: ((items: ThreadItem[]) => void) | null = null
let setComposerHeightGlobal: ((height: number) => void) | null = null
let setDockGlobal: ((dock: WorkerDockState) => void) | null = null

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  const [composerHeight, setComposerHeight] = useState(72)
  const [dock, setDock] = useState<WorkerDockState>({ kind: 'hidden' })
  setItemsGlobal = setItems
  setComposerHeightGlobal = setComposerHeight
  setDockGlobal = setDock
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
            <aside className="sidebar" aria-label="Sidebar">
              <nav className="sidebar-scroll" aria-label="Bots" />
            </aside>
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
                    <WorkerDock
                      agentId="research"
                      showOwner
                      memberNames={{ research: 'Research' }}
                      dock={dock}
                      onSeen={() => undefined}
                    />
                    <div className="composer" style={{ height: composerHeight }} />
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
;(window as unknown as Record<string, unknown>).__setComposerHeight = (height: number) => {
  flushSync(() => setComposerHeightGlobal?.(height))
}
;(window as unknown as Record<string, unknown>).__setDock = (kind: 'live' | 'finished' | 'hidden') => {
  flushSync(() =>
    setDockGlobal?.(kind === 'live' ? liveDock : kind === 'finished' ? finishedDock : { kind: 'hidden' }),
  )
}
;(window as unknown as Record<string, unknown>).__followSample = (sentId: string) => {
  const pick = (el: Element | null) => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }
  const scroller = document.querySelector<HTMLElement>('.thread-scroll')
  const message = document.querySelector<HTMLElement>('.message[data-message-id="' + sentId + '"]')
  const toolbar = message ? message.querySelector<HTMLElement>('.message-actions') : null
  const dock = document.querySelector<HTMLElement>('.composer-dock')
  return {
    message: pick(message),
    toolbar: pick(toolbar),
    menu: pick(document.querySelector('[role=menu]')),
    scrollTop: scroller?.scrollTop ?? -1,
    max: scroller ? scroller.scrollHeight - scroller.clientHeight : -1,
    dock: dock?.getBoundingClientRect().height ?? -1,
    menuOpen: document.querySelector('[role=menu]') !== null,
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
<link rel="stylesheet" href="${href(join(here, 'direct-message-actions.css'))}">
<link rel="stylesheet" href="${href(join(here, '../workspace/workspace.css'))}">
<link rel="stylesheet" href="${href(join(here, 'workers.css'))}">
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
    await sleep(120)
    if (!(await run('document.querySelector("[role=menu]") !== null'))) {
      throw new Error('no menu after right click at ' + JSON.stringify({ x, y }))
    }
  }
  const press = async (key, code, vk) => {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    await sleep(120)
  }
  const sample = async (pointer) => {
    const data = await run('JSON.stringify((() => { const pick = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }; const main = document.querySelector(".conversation-main"); const anchor = document.querySelector(".message-menu-anchor"); const menu = document.querySelector("[role=menu]"); return { menu: pick("[role=menu]"), anchor: pick(".message-menu-anchor"), sidebar: pick(".sidebar"), titlebar: pick(".titlebar"), conversationMain: pick(".conversation-main"), containerType: main ? getComputedStyle(main).containerType : "", anchorPosition: anchor ? getComputedStyle(anchor).position : "", menuOpen: menu !== null }; })())').then(JSON.parse)
    return { pointer, ...data }
  }
  const messageItems = () => {
    const items = []
    for (let index = 1; index <= 18; index += 1) {
      items.push({
        kind: 'bubble',
        key: 'a' + index,
        message: {
          id: 'a' + index,
          role: index === 1 ? 'assistant' : index % 2 === 0 ? 'user' : 'assistant',
          text: 'Message ' + index + '. The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(3),
          timestamp: Date.now(),
          attachments: [],
          error: false,
          tool: null,
        },
        delivery: { state: 'delivered' },
      })
    }
    return items
  }

  await run('window.__setItems(' + JSON.stringify(messageItems()) + ')')
  await waitFor('document.querySelectorAll(".message").length >= 18', 'messages')
  await sleep(350)
  await frames(4)
  await run('document.querySelector(".thread-scroll").scrollTop = 0')
  await frames(4)

  const bubble = await boxOf('.message[data-message-id="a1"] .bubble p')
  if (!bubble) throw new Error('missing first message bubble')
  const pointer = { x: bubble.left + 48, y: bubble.top + 12 }
  await rightClick(pointer.x, pointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'message menu')
  await frames(3)
  const expanded = await sample(pointer)
  const menuItemLabels = await run('JSON.stringify([...document.querySelectorAll("[role=menu] [role=menuitem]")].map((el) => (el.textContent || "").trim()))').then(JSON.parse)
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'menu closed')

  await run('document.querySelector(".assistant").dataset.sidebar = "collapsed"')
  await frames(6)
  await sleep(120)
  const bubbleCollapsed = await boxOf('.message[data-message-id="a1"] .bubble p')
  const collapsedPointer = { x: bubbleCollapsed.left + 48, y: bubbleCollapsed.top + 12 }
  await rightClick(collapsedPointer.x, collapsedPointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'collapsed menu')
  await frames(3)
  const collapsed = await sample(collapsedPointer)
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'collapsed menu closed')
  await run('document.querySelector(".assistant").dataset.sidebar = "expanded"')
  await frames(6)
  await sleep(120)

  const scrollPointer = { x: bubble.left + 60, y: bubble.top + 12 }
  await rightClick(scrollPointer.x, scrollPointer.y)
  await waitFor('document.querySelector("[role=menu]") !== null', 'scroll menu')
  await frames(3)
  const scrollBefore = await sample(scrollPointer)
  const scrollTop = await run('JSON.stringify((() => { const scroller = document.querySelector(".thread-scroll"); scroller.scrollTop = 180; return Math.round(scroller.scrollTop); })())').then(JSON.parse)
  await frames(6)
  await sleep(120)
  const scrollAfter = await sample(scrollPointer)
  const menuOpenAfterScroll = await run('document.querySelector("[role=menu]") !== null')
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'scroll menu closed')

  await run('const scroller = document.querySelector(".thread-scroll"); scroller.scrollTop = 0')
  await frames(3)
  const animItems = messageItems().slice(0, 2)
  animItems.push({
    kind: 'bubble',
    key: 'a-anim',
    message: {
      id: 'a-anim',
      role: 'assistant',
      text: 'A newly arrived message whose entry animation is still running when the pointer opens its menu.',
      timestamp: Date.now(),
      attachments: [],
      error: false,
      tool: null,
    },
    delivery: { state: 'delivered' },
  })
  await run('window.__setItems(' + JSON.stringify(animItems) + ')')
  const animStart = await run('JSON.stringify((() => { const message = document.querySelector(".message[data-message-id=a-anim]"); const bubble = message.querySelector(".bubble p"); const r = bubble.getBoundingClientRect(); const style = getComputedStyle(message); const rect = message.getBoundingClientRect(); return { pointer: { x: r.left + 40, y: r.top + 8 }, messageBox: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, transform: style.transform, animations: message.getAnimations().map((animation) => ({ name: animation.animationName, currentTime: animation.currentTime, playState: animation.playState })) }; })())').then(JSON.parse)
  const animPointer = animStart.pointer
  await mouse('mouseMoved', animPointer.x, animPointer.y)
  await mouse('mousePressed', animPointer.x, animPointer.y, { button: 'right', buttons: 2, clickCount: 1 })
  await mouse('mouseReleased', animPointer.x, animPointer.y, { button: 'right', buttons: 0, clickCount: 1 })
  const animSample = () => run('JSON.stringify((() => { const pick = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }; const message = document.querySelector(".message[data-message-id=a-anim]"); const style = message ? getComputedStyle(message) : null; const anchor = document.querySelector(".message-menu-anchor"); const wrapper = document.querySelector("[data-radix-popper-content-wrapper]"); return { at: performance.now(), menu: pick("[role=menu]"), anchor: pick(".message-menu-anchor"), anchorInline: anchor ? { left: anchor.style.left, top: anchor.style.top } : null, messageBox: pick(".message[data-message-id=a-anim]"), messageTransform: style ? style.transform : "", animationName: style ? style.animationName : "", wrapperTransform: wrapper ? getComputedStyle(wrapper).transform : "", animations: message ? message.getAnimations().map((animation) => ({ name: animation.animationName, currentTime: animation.currentTime, playState: animation.playState })) : [] }; })())').then(JSON.parse)
  const animation = { samples: [] }
  animation.samples.push(await animSample())
  await sleep(25)
  animation.samples.push(await animSample())
  await sleep(60)
  animation.samples.push(await animSample())
  await sleep(90)
  animation.samples.push(await animSample())
  await sleep(120)
  animation.samples.push(await animSample())
  await sleep(220)
  animation.samples.push(await animSample())
  const menuAfterAnimation = await boxOf('[role=menu]')
  await press('Escape', 'Escape', 27)
  await waitFor('document.querySelector("[role=menu]") === null', 'animation menu closed')

  const followMsg = (id, role, text) => ({
    id,
    role,
    text,
    timestamp: Date.now(),
    attachments: [],
    error: false,
    tool: null,
  })
  const followBubble = (id, role, text, delivery) => ({
    kind: 'bubble',
    key: id,
    message: followMsg(id, role, text),
    delivery: delivery || { state: 'delivered' },
  })
  const longParagraph = (n) =>
    'Paragraph ' + n + '. The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(3)
  const fullFollowThread = (prefix, sentId) => {
    const items = []
    for (let index = 1; index <= 18; index += 1) {
      items.push(followBubble(prefix + index, index % 2 === 0 ? 'user' : 'assistant', longParagraph(prefix + index)))
    }
    items.push(followBubble(sentId, 'user', 'Just sent message', { state: 'sending' }))
    return items
  }
  const shortFollowThread = (prefix, sentId) => [
    followBubble(prefix + '1', 'assistant', 'Short reply one'),
    followBubble(prefix + '2', 'user', 'Short message two'),
    followBubble(sentId, 'user', 'Just sent message', { state: 'sending' }),
  ]
  const ackSent = (items, sentId) =>
    items.map((item) =>
      item.kind === 'bubble' && item.message.id === sentId
        ? { ...item, delivery: { state: 'delivered' } }
        : item,
    )
  const followSample = (sentId) =>
    run('JSON.stringify(window.__followSample(' + JSON.stringify(sentId) + '))').then(JSON.parse)
  const followCase = async (name, items, sentId, trigger, prepare) => {
    await run('window.__setComposerHeight(72)')
    await run('window.__setDock("hidden")')
    if (prepare) await run(prepare)
    await run('window.__setItems(' + JSON.stringify(items) + ')')
    const selector = JSON.stringify('.message[data-message-id="' + sentId + '"]')
    await waitFor('document.querySelector(' + selector + ') !== null', name + ' sent message')
    await waitFor('(() => { const s = document.querySelector(".thread-scroll"); return s !== null && Math.abs(s.scrollHeight - s.scrollTop - s.clientHeight) <= 1 })()', name + ' followed bottom')
    await sleep(250)
    await run('window.__setItems(' + JSON.stringify(ackSent(items, sentId)) + ')')
    await frames(4)
    await sleep(150)
    const geometry = await run('JSON.stringify((() => { const el = document.querySelector(' + JSON.stringify('.message[data-message-id="' + sentId + '"] .bubble') + '); if (!el) return null; const r = el.getBoundingClientRect(); return { pointer: { x: r.left + 24, y: r.top + 10 } }; })())').then(JSON.parse)
    if (!geometry) throw new Error(name + ': missing sent bubble')
    await rightClick(geometry.pointer.x, geometry.pointer.y)
    await waitFor('document.querySelector("[role=menu]") !== null', name + ' menu')
    await frames(2)
    const before = await followSample(sentId)
    const rightAway = await run('(() => { ' + trigger + '; return JSON.stringify(window.__followSample(' + JSON.stringify(sentId) + ')) })()').then(JSON.parse)
    await sleep(800)
    await frames(4)
    const settled = await followSample(sentId)
    await press('Escape', 'Escape', 27)
    await waitFor('document.querySelector("[role=menu]") === null', name + ' menu closed')
    await frames(2)
    return { name, before, rightAway, settled }
  }

  const followCases = []
  const workingBase = fullFollowThread('f1-', 'sent-working')
  followCases.push(await followCase(
    'working-row-arrives',
    workingBase,
    'sent-working',
    'window.__setItems(' + JSON.stringify([...ackSent(workingBase, 'sent-working'), { kind: 'typing', key: 'typing-1', agentId: 'research' }]) + ')',
  ))
  const replyBase = fullFollowThread('f2-', 'sent-reply')
  followCases.push(await followCase(
    'reply-arrives',
    replyBase,
    'sent-reply',
    'window.__setItems(' + JSON.stringify([...ackSent(replyBase, 'sent-reply'), followBubble('reply-1', 'assistant', longParagraph('reply'))]) + ')',
  ))
  const streamRun = (draft) => ({
    kind: 'streaming-run',
    key: 'stream-1',
    run: {
      runId: 'run-follow',
      sessionKey: 'agent:test:main',
      agentId: 'test',
      state: 'running',
      startedAt: Date.now(),
      endedAt: null,
      progress: 'Writing...',
      draft,
      error: null,
      steps: [],
    },
  })
  const streamBase = [...fullFollowThread('f3-', 'sent-stream'), streamRun('Working')]
  const streamGrown = [...ackSent(fullFollowThread('f3-', 'sent-stream'), 'sent-stream'), streamRun('Working ' + 'Streaming paragraph. '.repeat(30))]
  followCases.push(await followCase(
    'streaming-growth',
    streamBase,
    'sent-stream',
    'window.__setItems(' + JSON.stringify(streamGrown) + ')',
  ))
  const composerBase = fullFollowThread('f4-', 'sent-composer')
  followCases.push(await followCase(
    'composer-dock-grows',
    composerBase,
    'sent-composer',
    'window.__setComposerHeight(180)',
  ))
  const workerBase = fullFollowThread('f5-', 'sent-worker')
  followCases.push(await followCase(
    'worker-card-changes',
    workerBase,
    'sent-worker',
    'window.__setDock("finished")',
    'window.__setDock("live")',
  ))
  const shortBase = shortFollowThread('f6-', 'sent-short')
  followCases.push(await followCase(
    'short-thread-grows',
    shortBase,
    'sent-short',
    'window.__setItems(' + JSON.stringify([...ackSent(shortBase, 'sent-short'), { kind: 'typing', key: 'typing-short', agentId: 'research' }]) + ')',
  ))

  const probe = {
    expanded,
    collapsed,
    scroll: { before: scrollBefore, after: scrollAfter, scrollTop, menuOpenAfterScroll },
    animation: {
      start: animStart,
      samples: animation.samples.map((sample) => ({ ...sample, at: Math.round(sample.at) })),
      pointer: animPointer,
      menuAfterAnimation,
    },
    menuItemLabels,
    follow: { cases: followCases },
  }
  fs.writeFileSync(path.join(__dirname, 'probe.json'), JSON.stringify(probe))
  process.stdout.write('PLACEMENT ' + JSON.stringify(probe) + '\\n')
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

async function measurePlacement(): Promise<PlacementProbe> {
  const dir = mkdtempSync(join(desktopRoot, '.message-context-menu-layout-'))
  try {
    writeFileSync(join(dir, 'entry.tsx'), HARNESS_ENTRY)
    writeFileSync(join(dir, 'index.html'), fixtureHtml())
    writeFileSync(join(dir, 'driver.cjs'), DRIVER)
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
          name: 'MessageContextMenuHarness',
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
      throw new Error(`message context menu layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('PLACEMENT '))
    if (!line) {
      throw new Error(
        `message context menu layout render returned no probe\n${spawnDetail(result)}`,
      )
    }
    return JSON.parse(line.slice('PLACEMENT '.length)) as PlacementProbe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let placementPromise: Promise<PlacementProbe> | null = null
function placement(): Promise<PlacementProbe> {
  placementPromise ??= measurePlacement()
  return placementPromise
}

function menuMessageGap(sample: FollowSample): number {
  if (!sample.menu || !sample.message) return Number.POSITIVE_INFINITY
  return Math.round((sample.menu.top - sample.message.top) * 10) / 10
}

describe('pointer anchored message menu placement', () => {
  it.skipIf(electronLibraries !== null)(
    'opens at the pointer with the sidebar open, collapsed and while the thread scrolls',
    async () => {
      const probe = await placement()
      const expandedDistance = distanceToMenu(probe.expanded.pointer, probe.expanded.menu)
      const collapsedDistance = distanceToMenu(probe.collapsed.pointer, probe.collapsed.menu)
      const detail = JSON.stringify({
        expandedDistance,
        collapsedDistance,
        expanded: probe.expanded,
        collapsed: probe.collapsed,
        scroll: probe.scroll,
        animation: probe.animation,
      })
      expect(probe.menuItemLabels.length, detail).toBeGreaterThan(0)
      expect(expandedDistance, detail).toBeLessThanOrEqual(8)
      expect(collapsedDistance, detail).toBeLessThanOrEqual(8)
      expect(
        distanceToMenu(probe.scroll.before.pointer, probe.scroll.before.menu),
        detail,
      ).toBeLessThanOrEqual(8)
      expect(probe.scroll.menuOpenAfterScroll, detail).toBe(true)
      expect(
        distanceToMenu(probe.scroll.after.pointer, probe.scroll.after.menu),
        detail,
      ).toBeLessThanOrEqual(8)
      expect(probe.animation.start.transform, detail).not.toBe('none')
      expect(
        probe.animation.start.animations.some((animation) => animation.playState === 'running'),
        detail,
      ).toBe(true)
      expect(probe.animation.samples.length, detail).toBeGreaterThan(0)
      for (const sample of probe.animation.samples) {
        expect(distanceToMenu(probe.animation.pointer, sample.menu), detail).toBeLessThanOrEqual(10)
      }
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps an open message menu attached to a just-sent message while the thread follows',
    async () => {
      const probe = await placement()
      const rows = probe.follow.cases.map((entry) => ({
        name: entry.name,
        menuOpen: [entry.before.menuOpen, entry.rightAway.menuOpen, entry.settled.menuOpen],
        gapBefore: menuMessageGap(entry.before),
        gapRightAway: menuMessageGap(entry.rightAway),
        gapSettled: menuMessageGap(entry.settled),
        rightAwayDelta:
          Math.round((menuMessageGap(entry.rightAway) - menuMessageGap(entry.before)) * 10) / 10,
        settledDelta:
          Math.round((menuMessageGap(entry.settled) - menuMessageGap(entry.before)) * 10) / 10,
        messageTop: [
          entry.before.message?.top,
          entry.rightAway.message?.top,
          entry.settled.message?.top,
        ],
        menuTop: [entry.before.menu?.top, entry.rightAway.menu?.top, entry.settled.menu?.top],
        scrollTop: [entry.before.scrollTop, entry.rightAway.scrollTop, entry.settled.scrollTop],
        dock: [entry.before.dock, entry.rightAway.dock, entry.settled.dock],
      }))
      const detail = JSON.stringify(rows, null, 2)
      expect(probe.follow.cases.length, detail).toBeGreaterThanOrEqual(6)
      for (const entry of probe.follow.cases) {
        expect(entry.before.message, detail).not.toBeNull()
        expect(entry.before.menu, detail).not.toBeNull()
        expect(entry.before.menuOpen, detail).toBe(true)
        expect(entry.rightAway.menuOpen, detail).toBe(true)
        expect(entry.settled.menuOpen, detail).toBe(true)
        expect(
          Math.abs(menuMessageGap(entry.rightAway) - menuMessageGap(entry.before)),
          detail,
        ).toBeLessThanOrEqual(2)
        expect(
          Math.abs(menuMessageGap(entry.settled) - menuMessageGap(entry.before)),
          detail,
        ).toBeLessThanOrEqual(2)
      }
    },
    120_000,
  )
})
