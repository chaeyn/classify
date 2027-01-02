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

type Box = { left: number; top: number; width: number; height: number }
type Hit = {
  tag: string
  cls: string
  row: string | null
  button: string | null
  messageId: string | null
  card: boolean
} | null
type EventRecord = {
  type: string
  target: Hit
}
type CardState = {
  sent: Array<{ text: string; replyToId: string | null }>
  actions: string[]
  state: string | null
  chosen: string[]
  events: EventRecord[]
}
type ReplyProbe = {
  located: boolean
  hitAtPoint: Hit
  before: CardState
  after: CardState
  positions: { card: Box | null; reply: Box | null }
}
type MovingProbe = {
  located: boolean
  elementAtDown: Hit
  elementAtUp: Hit
  grewBeforePress: boolean
  before: CardState
  after: CardState
  positions: { cardBefore: Box | null; cardAfter: Box | null; replyBefore: Box | null }
}
type CardLayout = {
  state: string | null
  card: Box
  rows: Box[]
  action: { text: string | null; rect: Box } | null
  chosen: string[]
}
type PendingProbe = {
  before: CardLayout
  after: CardLayout
  sentBeforeTimer: number
}
type Probe = {
  normalAbove: ReplyProbe
  normalBelow: ReplyProbe
  movingAbove: MovingProbe
  movingBelow: MovingProbe
  shiftedBeforePressAbove: MovingProbe
  shiftedBeforePressBelow: MovingProbe
  pending: PendingProbe
  error?: string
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

const HARNESS_ENTRY = `import { useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { AssistantContext, type AssistantEnvironment } from '../src/renderer/assistant/context'
import type { AssistantState, AssistantStore } from '../src/renderer/assistant/store'
import { Thread, type ThreadItem } from '../src/renderer/assistant/Thread'
import type { MessageActions } from '../src/renderer/assistant/thread-context'
import { UiProvider } from '../src/renderer/assistant/ui'
import type { ChoiceCard, Message } from '../src/shared/assistant'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const sent: Array<{ text: string; replyToId: string | null }> = []
const actionsLog: string[] = []
const events: Array<{ type: string; target: unknown }> = []

const describeNode = (node: EventTarget | null) => {
  const el = node && node.nodeType === 1 ? (node as Element) : node && (node as Node).parentElement
  if (!el) return null
  const row = el.closest('.choice-card-option')
  const button = el.closest('button')
  const message = el.closest('[data-message-id]')
  return {
    tag: el.tagName,
    cls: typeof el.className === 'string' ? el.className : '',
    row: row ? row.textContent : null,
    button: button ? button.getAttribute('aria-label') || button.textContent : null,
    messageId: message ? message.getAttribute('data-message-id') : null,
    card: el.closest('.choice-card') !== null,
  }
}
for (const type of ['pointerover', 'pointermove', 'pointerdown', 'mousedown', 'mouseup', 'click']) {
  document.addEventListener(type, (event) => events.push({ type, target: describeNode(event.target) }), true)
}

const state = {
  index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  subagents: {},
} as unknown as AssistantState
const store = {
  getState: () => state,
  subscribe: () => () => undefined,
  send: (text: string, _attachments: unknown, _value: unknown, options?: { replyTo?: { id: string } }) => {
    sent.push({ text, replyToId: options?.replyTo?.id ?? null })
    return Promise.resolve({ ok: true })
  },
} as unknown as AssistantStore
const env = { store } as AssistantEnvironment

const message = (id: string, role: Message['role'], text: string, extra: Partial<Message> = {}): Message => ({
  id,
  role,
  text,
  timestamp: NOW,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

const card: ChoiceCard = {
  question: 'Pick one',
  options: [
    { key: 'A', label: 'Merge' },
    { key: 'B', label: 'Wait', description: 'until CI is green' },
    { key: 'C', label: 'Close' },
  ],
  answer: null,
}

const bubble = (id: string, role: Message['role'], text: string): ThreadItem => ({
  kind: 'bubble',
  key: id,
  message: message(id, role, text),
  delivery: { state: 'delivered' },
})

const baseItems = (): ThreadItem[] => {
  const items: ThreadItem[] = []
  for (let index = 0; index < 18; index += 1) {
    items.push(
      bubble(
        'filler-' + String(index),
        index % 2 === 0 ? 'user' : 'assistant',
        'Filler message ' + String(index) + '. The quick brown fox jumps over the lazy dog and keeps reading the thread carefully.',
      ),
    )
  }
  items.push(bubble('above', 'user', 'Message above the card'))
  items.push({
    kind: 'choice-card',
    key: 'card',
    message: message('card', 'assistant', 'Pick one', { choice: card }),
    card,
    keys: true,
  })
  items.push(bubble('below', 'user', 'Message below the card'))
  return items
}

let growCount = 0
let setItemsGlobal: ((updater: (items: ThreadItem[]) => ThreadItem[]) => void) | null = null
let remountGlobal: (() => void) | null = null

function Harness() {
  const [items, setItems] = useState<ThreadItem[]>([])
  const [intent, setIntent] = useState<{ id: string; sender: string } | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  setItemsGlobal = setItems
  const actions = useMemo<MessageActions>(
    () => ({
      senderName: () => 'Test Bot',
      reply(target) {
        actionsLog.push('reply:' + target.id)
        setIntent({ id: target.id, sender: 'Test Bot' })
        composer.current?.focus()
      },
      edit: () => undefined,
      regenerate: () => undefined,
      react: () => undefined,
      targets: { editable: null, regenerable: null },
      reactions: {},
    }),
    [],
  )
  return (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <div className="assistant" style={{ height: '100%' }}>
          <div className="conversation" data-kind="group" style={{ height: '100%' }}>
            <div className="conversation-main">
              <Thread
                items={items}
                actions={actions}
                label="Conversation"
                teamThread
                pinLatestReplyActions
              />
              <div className="composer-dock">
                <div className="composer">
                  {intent && (
                    <div className="composer-context" data-kind="reply" role="status">
                      <span className="composer-context-text">
                        <span className="composer-context-label">Replying to {intent.sender}</span>
                      </span>
                    </div>
                  )}
                  <textarea ref={composer} className="composer-input" aria-label="Message" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </UiProvider>
    </AssistantContext.Provider>
  )
}

function Root() {
  const [generation, setGeneration] = useState(0)
  remountGlobal = () => setGeneration((value) => value + 1)
  return <Harness key={generation} />
}

const root = createRoot(document.getElementById('root')!)
root.render(<Root />)

;(window as unknown as Record<string, unknown>).__showBase = () => {
  flushSync(() => setItemsGlobal?.(() => baseItems()))
}
;(window as unknown as Record<string, unknown>).__grow = (count = 8) => {
  flushSync(() =>
    setItemsGlobal?.((current) => {
      const next = [...current]
      for (let index = 0; index < count; index += 1) {
        growCount += 1
        next.push(
          bubble(
            'grow-' + String(growCount),
            growCount % 2 === 0 ? 'user' : 'assistant',
            'Arrived message ' +
              String(growCount) +
              '. ' +
              'The quick brown fox jumps over the lazy dog and keeps reading the thread carefully. '.repeat(3),
          ),
        )
      }
      return next
    }),
  )
}
;(window as unknown as Record<string, unknown>).__reset = () => {
  sent.length = 0
  actionsLog.length = 0
  events.length = 0
  flushSync(() => remountGlobal?.())
}
;(window as unknown as Record<string, unknown>).__readState = () => {
  const element = document.querySelector('.choice-card')
  return {
    sent: [...sent],
    actions: [...actionsLog],
    state: element ? element.getAttribute('data-state') : null,
    chosen: [...document.querySelectorAll('.choice-card-option[data-chosen]')].map(
      (row) => row.textContent || '',
    ),
    events: events.map((entry) => ({ type: entry.type, target: entry.target })),
  }
}
;(window as unknown as Record<string, unknown>).__hitAt = (x: number, y: number) =>
  describeNode(document.elementFromPoint(x, y))
;(window as unknown as Record<string, unknown>).__boxOf = (selector: string) => {
  const element = document.querySelector(selector)
  if (!element) return null
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}
;(window as unknown as Record<string, unknown>).__cardLayout = () => {
  const card = document.querySelector('.choice-card')
  if (!card) return null
  const rect = (element: Element) => {
    const box = element.getBoundingClientRect()
    return { left: box.left, top: box.top, width: box.width, height: box.height }
  }
  const actions = [...card.querySelectorAll('.choice-card-action')].filter((element) =>
    element.hasAttribute('data-active'),
  )
  const action = actions[0]
  return {
    state: card.getAttribute('data-state'),
    card: rect(card),
    rows: [...card.querySelectorAll('.choice-card-option')].map(rect),
    action: action ? { text: action.textContent, rect: rect(action) } : null,
    chosen: [...card.querySelectorAll('.choice-card-option[data-chosen]')].map(
      (element) => element.textContent || '',
    ),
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
<link rel="stylesheet" href="${href(join(here, 'choice-card.css'))}">
<link rel="stylesheet" href="${href(join(here, '../workspace/workspace.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { width: 1000px; height: 760px; }
  .composer-dock { flex-shrink: 0; }
  .composer { min-height: 72px; border-top: 1px solid gray; padding: 8px; box-sizing: border-box; }
  .composer-input { width: 100%; height: 40px; box-sizing: border-box; }
</style>
<div id="root"></div>
<script src="dist/harness.js"></script>`
}

const DRIVER = `const { app, BrowserWindow } = require('electron')
const path = require('node:path')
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
  const frames = async (count = 4) =>
    run('new Promise((resolve) => { let n = ' + String(count) + '; const step = () => { n -= 1; if (n <= 0) resolve(true); else requestAnimationFrame(step) }; requestAnimationFrame(step) })')
  const waitFor = async (expression, label, timeout = 15000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await run(expression)) return
      await frames(1)
    }
    throw new Error('timed out waiting for ' + label)
  }
  const readState = () => run('window.__readState()')
  const hitAt = (x, y) => run('JSON.stringify(window.__hitAt(' + String(x) + ', ' + String(y) + '))').then(JSON.parse)
  const boxOf = (selector) => run('JSON.stringify(window.__boxOf(' + JSON.stringify(selector) + '))').then(JSON.parse)
  const cardState = () => boxOf('.choice-card')
  const click = async (x, y) => {
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 })
    await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 })
    await sleep(250)
  }
  const replySelector = (id) =>
    '.message[data-message-id="' + id + '"] .message-actions button[aria-label="Reply (R)"]'
  const locateReply = async (id) => {
    const bubbleBox = await boxOf('.message[data-message-id="' + id + '"] .bubble')
    if (!bubbleBox) throw new Error('missing bubble for ' + id)
    await mouse('mouseMoved', bubbleBox.left + bubbleBox.width / 2, bubbleBox.top + bubbleBox.height / 2)
    await sleep(120)
    await frames(3)
    await waitFor('document.querySelector(' + JSON.stringify(replySelector(id)) + ') !== null', 'reply button for ' + id)
    let replyBox = await boxOf(replySelector(id))
    for (let attempt = 0; attempt < 10 && replyBox && (replyBox.width === 0 || replyBox.height === 0); attempt += 1) {
      await sleep(60)
      await frames(2)
      replyBox = await boxOf(replySelector(id))
    }
    if (!replyBox) throw new Error('missing reply button for ' + id)
    const x = replyBox.left + replyBox.width / 2
    const y = replyBox.top + replyBox.height / 2
    await mouse('mouseMoved', x, y)
    await sleep(60)
    await frames(2)
    return { x, y, replyBox }
  }
  const reset = async () => {
    await run('window.__reset()')
    await sleep(120)
    await run('window.__showBase()')
    await waitFor('document.querySelector(".choice-card") !== null && document.querySelector(".choice-card").dataset.state === "open"', 'open card')
    await frames(8)
    await sleep(120)
    await frames(4)
  }

  const normal = async (id) => {
    await reset()
    const location = await locateReply(id)
    const hit = await hitAt(location.x, location.y)
    const before = await readState()
    const positions = { card: await cardState(), reply: location.replyBox }
    await click(location.x, location.y)
    const after = await readState()
    return {
      located: true,
      hitAtPoint: hit,
      before,
      after,
      positions: { card: positions.card, reply: positions.reply },
    }
  }

  const moving = async (id, growBeforePress, growCount = 8) => {
    await reset()
    const location = await locateReply(id)
    const before = await readState()
    const cardBefore = await cardState()
    await mouse('mouseMoved', location.x, location.y)
    if (growBeforePress) {
      await run('window.__grow(' + String(growCount) + ')')
      await frames(8)
      await sleep(100)
      await frames(4)
    }
    const elementAtDown = await hitAt(location.x, location.y)
    await mouse('mousePressed', location.x, location.y, { button: 'left', buttons: 1, clickCount: 1 })
    await sleep(60)
    if (!growBeforePress) {
      await run('window.__grow(' + String(growCount) + ')')
      await frames(8)
      await sleep(100)
      await frames(4)
    }
    const elementAtUp = await hitAt(location.x, location.y)
    const cardAfter = await cardState()
    await mouse('mouseReleased', location.x, location.y, { button: 'left', buttons: 0, clickCount: 1 })
    await sleep(300)
    const after = await readState()
    return {
      located: true,
      elementAtDown,
      elementAtUp,
      grewBeforePress: growBeforePress,
      before,
      after,
      positions: { cardBefore, cardAfter, replyBefore: location.replyBox },
    }
  }

  const pending = async () => {
    await reset()
    const rowBox = await boxOf('.choice-card-option[data-choice-key="B"]')
    const before = await run('window.__cardLayout()')
    const x = rowBox.left + rowBox.width / 2
    const y = rowBox.top + rowBox.height / 2
    await click(x, y)
    await frames(3)
    const after = await run('window.__cardLayout()')
    const sentBeforeTimer = (await readState()).sent.length
    return { before, after, sentBeforeTimer }
  }

  const probe = {}
  probe.normalAbove = await normal('above')
  probe.normalBelow = await normal('below')
  probe.movingAbove = await moving('above', false)
  probe.movingBelow = await moving('below', false)
  probe.shiftedBeforePressAbove = await moving('above', true, 1)
  probe.shiftedBeforePressBelow = await moving('below', true, 1)
  probe.pending = await pending()
  probe.error = null
  process.stdout.write('CHOICE_REPLY ' + JSON.stringify(probe) + '\\n')
  win.destroy()
}

app.whenReady().then(async () => {
  try {
    await run()
    app.exit(0)
  } catch (error) {
    process.stdout.write('CHOICE_REPLY ' + JSON.stringify({ error: String(error && error.stack ? error.stack : error) }) + '\\n')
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

async function measureChoiceReply(): Promise<Probe> {
  const dir = mkdtempSync(join(desktopRoot, '.choice-reply-layout-'))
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
          name: 'ChoiceReplyHarness',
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
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('CHOICE_REPLY '))
    if (!line) {
      throw new Error(`choice reply layout render returned no probe\n${spawnDetail(result)}`)
    }
    const probe = JSON.parse(line.slice('CHOICE_REPLY '.length)) as Probe
    if (probe.error) {
      throw new Error(`choice reply layout render failed\n${probe.error}\n${spawnDetail(result)}`)
    }
    return probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('choice card reply beside an open card', () => {
  let pendingProbe: Promise<Probe> | null = null
  const loadProbe = () => {
    pendingProbe ??= measureChoiceReply()
    return pendingProbe
  }

  it.skipIf(electronLibraries !== null)(
    'never picks a card option when Reply is pressed next to an open card',
    async () => {
      const probe = await loadProbe()
      expect(probe.normalAbove.after.sent).toEqual([])
      expect(probe.normalAbove.after.actions).toEqual(['reply:above'])
      expect(probe.normalAbove.after.state).toBe('open')
      expect(probe.normalBelow.after.sent).toEqual([])
      expect(probe.normalBelow.after.actions).toEqual(['reply:below'])
      expect(probe.normalBelow.after.state).toBe('open')
      expect(probe.movingAbove.after.sent).toEqual([])
      expect(probe.movingAbove.after.actions).toEqual(['reply:above'])
      expect(probe.movingBelow.after.sent).toEqual([])
      expect(probe.movingBelow.after.actions).toEqual(['reply:below'])
      expect(probe.shiftedBeforePressAbove.elementAtDown?.row).not.toBeNull()
      expect(probe.shiftedBeforePressAbove.after.sent).toEqual([])
      expect(probe.shiftedBeforePressAbove.after.state).toBe('open')
      expect(probe.shiftedBeforePressBelow.after.sent).toEqual([])
      expect(probe.shiftedBeforePressBelow.after.state).toBe('open')
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps the card layout stable when Undo replaces Reply',
    async () => {
      const probe = await loadProbe()
      const { before, after, sentBeforeTimer } = probe.pending
      expect(before.state).toBe('open')
      expect(before.action?.text).toBe('Reply')
      expect(before.chosen).toEqual([])
      expect(after.state).toBe('picked')
      expect(after.action?.text).toBe('Undo')
      expect(after.chosen).toEqual(['Waituntil CI is green'])
      expect(sentBeforeTimer).toBe(0)
      expect(after.card).toEqual(before.card)
      expect(after.rows).toEqual(before.rows)
    },
    120_000,
  )
})
