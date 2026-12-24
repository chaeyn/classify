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
  type MessageActions,
  type ThreadServices,
} from './thread-context'
import type { Delivery } from './timeline'
import { UiProvider } from './ui'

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
type RowProbe = { id: string; row: Box; actions: Box; bubble: Box; note: Box; buttons: Box[] }
type Probe = { rows: RowProbe[]; thread: Box; scrollWidth: number; clientWidth: number }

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

function failedMessage(id: string, text: string): Message {
  return {
    id,
    role: 'user',
    text,
    timestamp: Date.parse('2026-12-14T02:00:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
  }
}

function stubbedThreadHtml(): string {
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const resend = vi.fn()
  const discardFailed = vi.fn()
  const actions: MessageActions = {
    senderName: () => 'You',
    reply: vi.fn(),
    edit: vi.fn(),
    regenerate: vi.fn(),
    react: vi.fn(),
    targets: { editable: null, regenerable: null },
    reactions: {},
    resend,
    discardFailed,
  }
  const services: ThreadServices = {
    actions,
    compactDirectActions: false,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const deliveries: { id: string; text: string; delivery: Delivery }[] = [
    {
      id: 'failed-with-retry',
      text: 'Please look at the launch numbers before the review starts tomorrow morning.',
      delivery: { state: 'failed', error: 'Offline', retryable: true },
    },
    {
      id: 'failed-delete-only',
      text: 'This one cannot be retried and only offers Delete.',
      delivery: { state: 'failed', error: 'Refused' },
    },
  ]
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('message-actions') ? 120 : 560
  })
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(272)
  let html = ''
  try {
    const view = render(
      <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
        <UiProvider container={null}>
          <ThreadContext.Provider value={services}>
            <LoadedContext.Provider value={() => true}>
              {deliveries.map(({ id, text, delivery }) => (
                <Bubble
                  key={id}
                  message={failedMessage(id, text)}
                  delivery={delivery}
                  active
                  recent
                  onActivate={() => undefined}
                />
              ))}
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

function fixtureHtml(thread: string): string {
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
  .assistant { width: 320px; height: 640px; }
  .thread { width: 320px; box-sizing: border-box; }
</style>
<div class="assistant">
  <main class="conversation" data-kind="agent">
    <div class="conversation-main">
      <div class="thread-frame">
        <div class="thread-scroll">
          <div class="thread" role="log" aria-label="Conversation">${thread}</div>
        </div>
      </div>
    </div>
  </main>
</div>
<script>
  window.measureFailed = () => {
    const thread = document.querySelector('.thread')
    const scroller = document.querySelector('.thread-scroll')
    if (!thread || !scroller) return { error: 'missing thread' }
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    }
    const rows = [...document.querySelectorAll('.message[data-failed-send]')].map((article) => {
      const row = article.querySelector('.failed-send-row')
      const actions = article.querySelector('.failed-send-actions')
      const bubble = article.querySelector('.bubble')
      const note = article.querySelector('.message-note')
      if (!row || !actions || !bubble || !note) {
        return { id: article.getAttribute('data-message-id'), error: 'missing parts' }
      }
      return {
        id: article.getAttribute('data-message-id'),
        row: box(row),
        actions: box(actions),
        bubble: box(bubble),
        note: box(note),
        buttons: [...actions.querySelectorAll('button')].map(box),
      }
    })
    return {
      rows,
      thread: box(thread),
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
    }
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

function measureFailed(): Probe | { error: string } {
  const dir = mkdtempSync(join(tmpdir(), 'classify-failed-send-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(stubbedThreadHtml()))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 400, height: 700, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.FAILED_SEND_HTML)
    const probe = await win.webContents.executeJavaScript('measureFailed()')
    process.stdout.write('FAILED_SEND_LAYOUT ' + JSON.stringify(probe) + '\\n')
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
      env: { ...process.env, FAILED_SEND_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0)
    throw new Error(`failed send layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('FAILED_SEND_LAYOUT '))
  if (!line) throw new Error(`failed send layout render returned no probe\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('FAILED_SEND_LAYOUT '.length)) as Probe | { error: string }
}

afterEach(() => {
  cleanup()
})

describe('failed send action layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the action icons left of the bubble without overlap at a narrow width',
    () => {
      const probe = measureFailed()
      expect(probe).not.toHaveProperty('error')
      if ('error' in probe) return
      const detail = JSON.stringify(probe)
      expect(probe.rows).toHaveLength(2)
      expect(probe.rows.map((row) => row.buttons.length)).toEqual([2, 1])
      for (const item of probe.rows) {
        expect(item.bubble.width, detail).toBeGreaterThan(80)
        expect(item.actions.right <= item.bubble.left + 0.5, detail).toBe(true)
        expect(item.actions.left >= probe.thread.left - 0.5, detail).toBe(true)
        expect(item.bubble.right <= probe.thread.right + 0.5, detail).toBe(true)
        expect(item.row.left >= probe.thread.left - 0.5, detail).toBe(true)
        expect(item.row.right <= probe.thread.right + 0.5, detail).toBe(true)
        expect(item.note.top >= item.row.bottom - 0.5, detail).toBe(true)
        for (const button of item.buttons) {
          expect(button.width, detail).toBeGreaterThanOrEqual(30)
          expect(button.height, detail).toBeGreaterThanOrEqual(30)
        }
      }
      expect(probe.scrollWidth, detail).toBeLessThanOrEqual(probe.clientWidth + 1)
    },
    120_000,
  )
})
