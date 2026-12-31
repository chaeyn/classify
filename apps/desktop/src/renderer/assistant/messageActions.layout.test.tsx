// @vitest-environment jsdom
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../shared/assistant'
import { AssistantContext, type AssistantEnvironment } from './context'
import { Bubble } from './MessageBubble'
import type { AssistantStore } from './store'
import {
  EMPTY_ARTIFACT_VERSIONS,
  LoadedContext,
  ThreadContext,
  type ThreadServices,
} from './thread-context'
import { UiProvider } from './ui'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type Box = { left: number; top: number; right: number; bottom: number }
type PlanBox = Box & { width: number; height: number }
type PlanOwnerSample = {
  aside: string | null
  thread: PlanBox
  row: PlanBox
  bubble: PlanBox
  plan: PlanBox
  actions: PlanBox
  answer: PlanBox
  prev: PlanBox
  next: PlanBox
}
type PlanControlSample = { aside: string | null; bubble: PlanBox }
type PlanProbe = {
  team: PlanOwnerSample | { error: string }
  control: PlanControlSample | { error: string }
}
type MountSample = {
  row: Box
  bubble: Box
  next: Box
  toolbar: boolean
  actionOpacity: number
  aside: string | null
  actions: Box
  gapBefore: number
  gapAfter: number
}
type PinnedTeamRow = {
  aside: string | null
  persistent: boolean
  opacity: number
  actions: Box
  content: Box
  below: boolean
  rightDelta: number
  withinThread: boolean
  order: string | null
}
type PinnedTeamProbe = { rows: Record<string, PinnedTeamRow> } | { error: string }

type Probe = {
  row: Box
  bubble: Box
  next: Box
  thread: Box
  reveal: Box
  unplaced: Box
  pinned: { row: Box; bubble: Box; message: Box }
  mount: { before: MountSample; after: MountSample; reveal: MountSample }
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

const MEMBER_TEXT =
  'The launch numbers are in and the weekly report is ready for the owner to review before ' +
  'the team sends the summary to the wider group later this afternoon.'

function memberMessage(id = 'member-1'): Message {
  return {
    id,
    role: 'assistant',
    text: MEMBER_TEXT,
    timestamp: Date.parse('2026-12-14T02:00:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
  }
}

function ownerMessage(): Message {
  return {
    id: 'owner-2',
    role: 'user',
    text: 'Thanks. I will read the summary and reply with the numbers for the next post.',
    timestamp: Date.parse('2026-12-14T02:01:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
    replyTo: {
      id: 'quoted-1',
      text: 'How should we publish the project site?',
      sender: 'Classify PM',
    },
  }
}

function stubbedThreadHtml(ownerActive = false, direct = false): string {
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: direct,
    teamThread: !direct,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains('message-actions')) return 120
    if (this.classList.contains('bubble') && this.closest('.message[data-role="user"]')) return 200
    if (this.dataset.role === 'user') return 200
    return 560
  })
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
  let html = ''
  try {
    const view = render(
      <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
        <UiProvider container={null}>
          <ThreadContext.Provider value={services}>
            <LoadedContext.Provider value={() => true}>
              <Bubble
                message={memberMessage()}
                delivery={{ state: 'delivered' }}
                active
                speakerAgentId={direct ? undefined : 'research'}
                onActivate={() => undefined}
              />
              <Bubble
                message={ownerMessage()}
                delivery={{ state: 'delivered' }}
                active={ownerActive}
                recent={ownerActive}
                onActivate={() => undefined}
              />
              <Bubble
                message={memberMessage('member-3')}
                delivery={{ state: 'delivered' }}
                active={false}
                persistentActions
                speakerAgentId={direct ? undefined : 'research'}
                onActivate={() => undefined}
              />
            </LoadedContext.Provider>
          </ThreadContext.Provider>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    html = view.container.innerHTML
  } finally {
    offset.mockRestore()
    client.mockRestore()
  }
  return html
}

function pinnedTeamThreadHtml(): string {
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: false,
    teamThread: true,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const owner = (id: string, extra: Partial<Message> = {}): Message => ({
    id,
    role: 'user',
    text: '',
    timestamp: Date.parse('2026-12-14T02:01:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  })
  const view = render(
    <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
      <UiProvider container={null}>
        <ThreadContext.Provider value={services}>
          <LoadedContext.Provider value={() => true}>
            <Bubble
              message={owner('owner-text', { text: 'Thanks. The launch numbers are ready.' })}
              delivery={{ state: 'delivered' }}
              active={false}
              recent={false}
              persistentActions
              onActivate={() => undefined}
            />
            <Bubble
              message={owner('owner-file', {
                attachments: [
                  {
                    name: 'report.pdf',
                    mimeType: 'application/pdf',
                    size: 2048,
                    ref: 'media://inbound/report---fake.pdf',
                  },
                ],
              })}
              delivery={{ state: 'delivered' }}
              active={false}
              recent={false}
              persistentActions
              onActivate={() => undefined}
            />
            <Bubble
              message={owner('owner-image', {
                attachments: [
                  {
                    name: 'shot.png',
                    mimeType: 'image/png',
                    size: 12,
                    url: 'data:image/png;base64,iVBORw0KGgo=',
                    alt: 'Desk screenshot',
                  },
                ],
              })}
              delivery={{ state: 'delivered' }}
              active={false}
              recent={false}
              persistentActions
              onActivate={() => undefined}
            />
            <Bubble
              message={owner('owner-comments', {
                comments: [
                  {
                    source: 'reply-1',
                    quote: 'weekly plan',
                    comment: 'Clarify this',
                    occurrence: 0,
                    sender: 'Research',
                  },
                ],
              })}
              delivery={{ state: 'delivered' }}
              active={false}
              recent={false}
              persistentActions
              onActivate={() => undefined}
            />
          </LoadedContext.Provider>
        </ThreadContext.Provider>
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return view.container.innerHTML
}

const OWNER_PLAN_TEXT = 'Thanks. I will read the summary and reply with the next post numbers.'

function ownerPlanMessage(): Message {
  return {
    id: 'owner-plan',
    role: 'user',
    text: OWNER_PLAN_TEXT,
    timestamp: Date.parse('2026-12-14T02:01:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
    team: { conversation: 'team-1', post: 'owner-plan', turn: null },
    teamPlan: {
      answerer: 'research',
      state: 'running',
      source: 'jev',
      steps: [
        { id: 's0', bot: 'research', task: 'Check the launch numbers', after: [], state: 'done' },
        {
          id: 's1',
          bot: 'writing',
          task: 'Write the weekly report',
          after: ['s0'],
          state: 'running',
        },
      ],
    },
  }
}

function stubbedPlanThreadHtml(aside: boolean): string {
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: false,
    teamThread: aside,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains('message-actions')) return 120
    if (this.classList.contains('bubble') && this.closest('.message[data-role="user"]')) return 200
    if (this.dataset.role === 'user') return 200
    return 560
  })
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
  let html = ''
  try {
    const view = render(
      <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
        <UiProvider container={null}>
          <ThreadContext.Provider value={services}>
            <LoadedContext.Provider value={() => true}>
              <Bubble
                message={memberMessage('answer-before')}
                delivery={{ state: 'delivered' }}
                active={false}
                speakerAgentId="research"
                onActivate={() => undefined}
              />
              <Bubble
                message={ownerPlanMessage()}
                delivery={{ state: 'delivered' }}
                active={false}
                onActivate={() => undefined}
              />
              <Bubble
                message={memberMessage('answer-after')}
                delivery={{ state: 'delivered' }}
                active={false}
                speakerAgentId="research"
                onActivate={() => undefined}
              />
            </LoadedContext.Provider>
          </ThreadContext.Provider>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    html = view.container.innerHTML
  } finally {
    offset.mockRestore()
    client.mockRestore()
  }
  return html
}

function fixtureHtml(thread: string, kind = 'group'): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'direct-message-actions.css'))}">
<style>
  html, body { width: 100%; height: 100%; margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .conversation { height: 100%; }
  .thread-scroll { overflow: hidden; }
  .assistant { width: 768px; height: 800px; }
  .thread { width: 768px; box-sizing: border-box; }
</style>
<div class="assistant">
  <main class="conversation" data-kind="${kind}">
    <div class="conversation-main">
      <div class="thread-frame">
        <div class="thread-scroll">
          <div class="thread" role="log" aria-label="Team">${thread}</div>
        </div>
      </div>
    </div>
  </main>
</div>
<script>
  window.measureOwner = () => {
    const owner = document.querySelector('.thread > .message[data-message-id="owner-2"]')
    if (!owner) return { error: 'missing owner row' }
    const r = owner.getBoundingClientRect()
    const b = owner.querySelector(':scope > .bubble').getBoundingClientRect()
    const n = owner.nextElementSibling.getBoundingClientRect()
    const prev = owner.previousElementSibling
    const prevBubble = prev.querySelector(':scope > .bubble').getBoundingClientRect()
    const boxOf = (rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
    const actions = owner.querySelector(':scope > .message-actions')
    const actionBox = actions.getBoundingClientRect()
    return {
      row: boxOf(r),
      bubble: boxOf(b),
      next: boxOf(n),
      toolbar: Boolean(owner.querySelector('.message-toolbar')),
      actionOpacity: parseFloat(getComputedStyle(actions).opacity),
      aside: owner.getAttribute('data-actions-aside'),
      actions: boxOf(actionBox),
      gapBefore: r.top - prevBubble.bottom,
      gapAfter: n.top - b.bottom,
    }
  }
  window.measureActions = () => {
    const row = document.querySelector('.thread > .message[data-actions-aside="corner"] > .message-actions')
    const message = row && row.closest('.message')
    const bubble = message && message.querySelector(':scope > .bubble')
    const next = message && message.nextElementSibling
    const thread = document.querySelector('.thread')
    if (!row || !message || !bubble || !next || !thread) {
      return { error: 'missing rows', aside: document.querySelector('.thread > .message')?.getAttribute('data-actions-aside') }
    }
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
    const pinnedRow = document.querySelector('.thread > .message > .message-actions[data-persistent]')
    const pinnedMessage = pinnedRow && pinnedRow.closest('.message')
    const pinnedBubble = pinnedMessage && pinnedMessage.querySelector(':scope > .bubble')
    if (!pinnedRow || !pinnedBubble) return { error: 'missing pinned row' }
    const pinned = { row: box(pinnedRow), bubble: box(pinnedBubble), message: box(pinnedMessage) }
    const before = { row: box(row), bubble: box(bubble), next: box(next), thread: box(thread), pinned }
    message.setAttribute('data-toolbar-keyboard', '')
    const reveal = box(next)
    message.removeAttribute('data-toolbar-keyboard')
    message.setAttribute('data-actions-aside', '')
    const unplaced = box(next)
    message.setAttribute('data-actions-aside', 'corner')
    return { ...before, reveal, unplaced, mount: { before: window.measureOwner() } }
  }
  window.measurePlanOwner = () => {
    const thread = document.querySelector('.thread')
    const owner = document.querySelector('.thread > .message[data-message-id="owner-plan"]')
    if (!thread || !owner) return { error: 'missing plan rows' }
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    }
    const bubble = owner.querySelector(':scope > .bubble')
    const plan = owner.querySelector(':scope > .team-plan')
    const actions = owner.querySelector(':scope > .message-actions')
    const answer = document.querySelector('.thread > .message[data-role="assistant"] > .bubble')
    const prev = owner.previousElementSibling
    const next = owner.nextElementSibling
    if (!bubble || !plan || !actions || !answer || !prev || !next) return { error: 'missing plan parts' }
    return {
      aside: owner.getAttribute('data-actions-aside'),
      thread: box(thread),
      row: box(owner),
      bubble: box(bubble),
      plan: box(plan),
      actions: box(actions),
      answer: box(answer),
      prev: box(prev),
      next: box(next),
    }
  }
  window.measurePlanControl = () => {
    const owner = document.querySelector('.thread > .message[data-message-id="owner-plan"]')
    const bubble = owner && owner.querySelector(':scope > .bubble')
    if (!owner || !bubble) return { error: 'missing control owner' }
    const r = bubble.getBoundingClientRect()
    return {
      aside: owner.getAttribute('data-actions-aside'),
      bubble: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    }
  }
  window.measurePinnedTeamUsers = () => {
    const thread = document.querySelector('.thread')
    if (!thread) return { error: 'missing thread' }
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
    const rows = {}
    for (const id of ['owner-text', 'owner-file', 'owner-image', 'owner-comments']) {
      const message = document.querySelector('.thread > .message[data-message-id="' + id + '"]')
      const actions = message && message.querySelector(':scope > .message-actions')
      const content = message && message.querySelector(':scope > .bubble, :scope > .attachment-list, :scope > .message-images, :scope > .sent-comment-chips')
      if (!message || !actions || !content) return { error: 'missing ' + id }
      const a = box(actions)
      const c = box(content)
      const t = box(thread)
      const toolbar = actions.querySelector(':scope > .message-toolbar')
      const time = actions.querySelector(':scope > .message-time')
      const order = toolbar && time
        ? (toolbar.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING ? 'toolbar-time' : 'time-toolbar')
        : null
      rows[id] = {
        aside: message.getAttribute('data-actions-aside'),
        persistent: actions.hasAttribute('data-persistent'),
        opacity: parseFloat(getComputedStyle(actions).opacity),
        actions: a,
        content: c,
        below: a.top >= c.bottom - 0.5,
        rightDelta: a.right - c.right,
        withinThread: a.left >= t.left - 0.5 && a.right <= t.right + 0.5,
        order,
      }
    }
    return { rows }
  }
</script>`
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

const REVEAL_SCRIPT = `(() => {
  const owner = document.querySelector('.thread > .message[data-message-id="owner-2"]')
  owner.setAttribute('data-toolbar-keyboard', '')
  return window.measureOwner()
})()`

function measureActions(): Probe | { error: string } {
  const dir = mkdtempSync(join(tmpdir(), 'classify-message-actions-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const afterPath = join(dir, 'fixture-mounted.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(stubbedThreadHtml()))
  writeFileSync(afterPath, fixtureHtml(stubbedThreadHtml(true)))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.ACTIONS_HTML)
    const probe = await win.webContents.executeJavaScript('measureActions()')
    await win.loadFile(process.env.ACTIONS_AFTER_HTML)
    probe.mount.after = await win.webContents.executeJavaScript('measureOwner()')
    probe.mount.reveal = await win.webContents.executeJavaScript(process.env.ACTIONS_REVEAL)
    process.stdout.write('ACTIONS_LAYOUT ' + JSON.stringify(probe) + '\\n')
    win.destroy()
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
      env: {
        ...process.env,
        ACTIONS_HTML: htmlPath,
        ACTIONS_AFTER_HTML: afterPath,
        ACTIONS_REVEAL: REVEAL_SCRIPT,
      },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`message actions layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('ACTIONS_LAYOUT '))
  if (!line)
    throw new Error(`message actions layout render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('ACTIONS_LAYOUT '.length)) as Probe | { error: string }
}

function measureDirect(): { before: MountSample; after: MountSample; reveal: MountSample } {
  const dir = mkdtempSync(join(tmpdir(), 'classify-direct-spacing-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const afterPath = join(dir, 'fixture-mounted.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(stubbedThreadHtml(false, true), 'agent'))
  writeFileSync(afterPath, fixtureHtml(stubbedThreadHtml(true, true), 'agent'))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.DIRECT_HTML)
    const before = await win.webContents.executeJavaScript('measureOwner()')
    await win.loadFile(process.env.DIRECT_AFTER_HTML)
    const after = await win.webContents.executeJavaScript('measureOwner()')
    const reveal = await win.webContents.executeJavaScript(process.env.DIRECT_REVEAL)
    process.stdout.write('DIRECT_LAYOUT ' + JSON.stringify({ before, after, reveal }) + '\\n')
    win.destroy()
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
      env: {
        ...process.env,
        DIRECT_HTML: htmlPath,
        DIRECT_AFTER_HTML: afterPath,
        DIRECT_REVEAL: REVEAL_SCRIPT,
      },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`direct spacing layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('DIRECT_LAYOUT '))
  if (!line)
    throw new Error(`direct spacing layout render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('DIRECT_LAYOUT '.length)) as {
    before: MountSample
    after: MountSample
    reveal: MountSample
  }
}

function measurePinnedTeam(): PinnedTeamProbe {
  const dir = mkdtempSync(join(tmpdir(), 'classify-pinned-team-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(pinnedTeamThreadHtml()))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.PINNED_HTML)
    const probe = await win.webContents.executeJavaScript('measurePinnedTeamUsers()')
    process.stdout.write('PINNED_LAYOUT ' + JSON.stringify(probe) + '\\n')
    win.destroy()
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
      env: {
        ...process.env,
        PINNED_HTML: htmlPath,
      },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`pinned team layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('PINNED_LAYOUT '))
  if (!line) throw new Error(`pinned team layout render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('PINNED_LAYOUT '.length)) as PinnedTeamProbe
}

function measurePlan(): PlanProbe {
  const dir = mkdtempSync(join(tmpdir(), 'classify-plan-owner-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const controlPath = join(dir, 'fixture-control.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(stubbedPlanThreadHtml(true)))
  writeFileSync(controlPath, fixtureHtml(stubbedPlanThreadHtml(false)))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.PLAN_HTML)
    const team = await win.webContents.executeJavaScript('measurePlanOwner()')
    await win.loadFile(process.env.PLAN_CONTROL_HTML)
    const control = await win.webContents.executeJavaScript('measurePlanControl()')
    process.stdout.write('PLAN_LAYOUT ' + JSON.stringify({ team, control }) + '\\n')
    win.destroy()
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
      env: {
        ...process.env,
        PLAN_HTML: htmlPath,
        PLAN_CONTROL_HTML: controlPath,
      },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`plan owner layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('PLAN_LAYOUT '))
  if (!line) throw new Error(`plan owner layout render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('PLAN_LAYOUT '.length)) as PlanProbe
}

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

afterEach(() => {
  cleanup()
})

describe('team message action row layout', () => {
  it.skipIf(electronLibraries !== null)(
    "floats a wide bubble's actions over its top-right corner without reserving a row",
    () => {
      const probe = measureActions()
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      const detail = JSON.stringify(probe)
      expect(probe.row.bottom - probe.row.top).toBeGreaterThan(0)
      expect(probe.row.top < probe.bubble.top && probe.bubble.top < probe.row.bottom, detail).toBe(
        true,
      )
      expect(probe.row.right <= probe.bubble.right, detail).toBe(true)
      expect(probe.row.right > (probe.bubble.left + probe.bubble.right) / 2, detail).toBe(true)
      expect(probe.next, detail).toEqual(probe.unplaced)
      expect(overlaps(probe.row, probe.next), detail).toBe(false)
      expect(probe.row.left >= probe.thread.left, detail).toBe(true)
      expect(probe.row.right <= probe.thread.right, detail).toBe(true)
      expect(probe.reveal, detail).toEqual(probe.next)
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    "keeps the last answer's pinned actions in a row under the bubble at its bottom-left",
    () => {
      const probe = measureActions()
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      const { row, bubble, message } = probe.pinned
      const detail = JSON.stringify(probe.pinned)
      expect(row.bottom - row.top).toBeGreaterThan(0)
      expect(row.top >= bubble.bottom, detail).toBe(true)
      expect(overlaps(row, bubble), detail).toBe(false)
      expect(Math.abs(row.left - bubble.left) <= 1, detail).toBe(true)
      expect(row.right < bubble.right, detail).toBe(true)
      expect(row.bottom <= message.bottom, detail).toBe(true)
    },
    120_000,
  )
})

describe('team pinned owner message layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps a pinned team user message action row below its content and right-aligned',
    () => {
      const probe = measurePinnedTeam()
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      const detail = JSON.stringify(probe)
      for (const id of ['owner-text', 'owner-file', 'owner-image', 'owner-comments']) {
        const row = probe.rows[id]
        expect(row, detail).toBeDefined()
        if (!row) continue
        expect(row.aside, detail).toBeNull()
        expect(row.persistent, detail).toBe(true)
        expect(row.opacity, detail).toBeGreaterThan(0.9)
        expect(row.below, detail).toBe(true)
        expect(Math.abs(row.rightDelta), detail).toBeLessThanOrEqual(0.5)
        expect(row.withinThread, detail).toBe(true)
        expect(row.order, detail).toBe('toolbar-time')
      }
    },
    120_000,
  )
})

describe('team owner plan post layout', () => {
  it.skipIf(electronLibraries !== null)(
    'aligns the plan card with bot answers and keeps the owner bubble width and spacing',
    () => {
      const probe = measurePlan()
      expect(probe.team).not.toHaveProperty('error')
      expect(probe.control).not.toHaveProperty('error')
      if ('error' in probe.team || 'error' in probe.control) return
      const { team, control } = probe
      const detail = JSON.stringify(probe)
      expect(team.aside, detail).toBe('')
      expect(control.aside, detail).toBeNull()
      expect(Math.abs(team.plan.left - team.answer.left), detail).toBeLessThanOrEqual(0.5)
      expect(Math.abs(team.bubble.width - control.bubble.width), detail).toBeLessThanOrEqual(0.5)
      const gapBefore = team.row.top - team.prev.bottom
      const gapAfter = team.next.top - team.row.bottom
      expect(gapBefore, detail).toBeGreaterThan(0)
      expect(Math.abs(gapAfter - gapBefore), detail).toBeLessThanOrEqual(0.5)
      expect(team.actions.right, detail).toBeLessThanOrEqual(team.bubble.left + 0.5)
      expect(Math.abs(team.actions.bottom - team.bubble.bottom), detail).toBeLessThanOrEqual(1)
      expect(team.actions.left >= team.thread.left, detail).toBe(true)
      expect(team.actions.right <= team.thread.right, detail).toBe(true)
      expect(overlaps(team.actions, team.plan), detail).toBe(false)
      expect(overlaps(team.actions, team.bubble), detail).toBe(false)
    },
    120_000,
  )
})

describe('message action mounting', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps direct message spacing even and reveals its action bar without shifting',
    () => {
      const { before, after, reveal } = measureDirect()
      const detail = JSON.stringify({ before, after, reveal })
      expect(before.aside, detail).toBeNull()
      expect(before.gapBefore, detail).toBeGreaterThan(0)
      expect(Math.abs(before.gapAfter - before.gapBefore), detail).toBeLessThanOrEqual(0.5)
      expect(before.toolbar, detail).toBe(false)
      expect(after.toolbar, detail).toBe(true)
      expect(after.row, detail).toEqual(before.row)
      expect(after.next, detail).toEqual(before.next)
      expect(reveal.actionOpacity, detail).toBeGreaterThan(0.9)
      expect(reveal.row, detail).toEqual(after.row)
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps team message spacing even and reveals a user action bar without shifting',
    () => {
      const probe = measureActions()
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      const { before, after, reveal } = probe.mount
      const detail = JSON.stringify(probe.mount)
      expect(before.gapBefore, detail).toBeGreaterThan(0)
      expect(Math.abs(before.gapAfter - before.gapBefore), detail).toBeLessThanOrEqual(0.5)
      expect(after.toolbar, detail).toBe(true)
      expect(before.aside, detail).toBe('')
      expect(after.actions.right, detail).toBeLessThanOrEqual(after.bubble.left + 0.5)
      expect(Math.abs(after.actions.bottom - after.bubble.bottom), detail).toBeLessThanOrEqual(1)
      expect(after.actions.top, detail).toBeGreaterThanOrEqual(after.row.top)
      expect(after.row, detail).toEqual(before.row)
      expect(after.bubble, detail).toEqual(before.bubble)
      expect(after.next, detail).toEqual(before.next)
      expect(reveal.actionOpacity, detail).toBeGreaterThan(0.9)
      expect(reveal.row, detail).toEqual(after.row)
      expect(reveal.next, detail).toEqual(after.next)
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps the row height and spacing when an old row mounts its actions',
    () => {
      const probe = measureActions()
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      const { before, after } = probe.mount
      const detail = JSON.stringify(probe.mount)
      expect(before.toolbar).toBe(false)
      expect(after.toolbar).toBe(true)
      const height = (box: Box) => box.bottom - box.top
      expect(height(after.row), detail).toBe(height(before.row))
      expect(height(after.bubble), detail).toBe(height(before.bubble))
      expect(after.bubble).toEqual(before.bubble)
      expect(after.next.top, detail).toBe(before.next.top)
      expect(overlaps(after.row, after.next), detail).toBe(false)
    },
    120_000,
  )
})
