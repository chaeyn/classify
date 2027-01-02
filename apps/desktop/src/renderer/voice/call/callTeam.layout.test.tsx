import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

type Box = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}
type Measure = {
  barInsideComposer: boolean
  barOverflowX: boolean
  composerOverflowX: boolean
  cardVisible: boolean
  cardOverflowX: boolean
  cardWithinMain: boolean
  cardAboveComposer: boolean
  pageOverflowX: boolean
  cardLabel: string
  teamContext: string
  teamChip: string
  botAvatar: boolean
  callControlVisible: boolean
  callControlInsideComposer: boolean
  callControlOverflowX: boolean
  mainBox: Box
  composeBox: Box
  cardBox: Box
  controlBox: Box
}
type Probe = {
  active: { narrow: Measure; wide: Measure }
  idle: { narrow: Measure; wide: Measure }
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
import { UiProvider } from '../src/renderer/assistant/ui'
import { Composer } from '../src/renderer/assistant/Composer'
import { CallBar, CallCard, CallStart } from '../src/renderer/voice/call/CallUi'
import { CALL_IDLE, type CallState } from '../src/renderer/voice/callMachine'
import type { SharedCall } from '../src/renderer/voice/callClient'

const TEAM_KEY = 'agent:chief:group-conv-launch-desk'
const ACTIVE: CallState = {
  ...CALL_IDLE,
  run: 1,
  phase: 'speaking',
  turn: 1,
  startedAt: Date.now() - 18_000,
  partial: 'What is on the launch checklist?',
  replyText: 'The launch note is drafted.',
}

function fakeCall(state: CallState, sessionKey: string | null): SharedCall {
  return {
    getState: () => state,
    subscribe: () => () => undefined,
    sessionKey: () => sessionKey,
    start: () => undefined,
    end: async () => undefined,
    mute: () => undefined,
    toggleMute: () => undefined,
    duplexStatus: async () => ({
      ok: true,
      value: { available: true, reason: null, message: null },
    }),
  }
}

const ACTIVE_CALL = fakeCall(ACTIVE, TEAM_KEY)
const IDLE_CALL = fakeCall(CALL_IDLE, null)
let setStateGlobal: ((mode: string, width: number) => void) | null = null

function Harness() {
  const [mode, setMode] = useState('active')
  const [width, setWidth] = useState(340)
  setStateGlobal = (nextMode, nextWidth) => {
    setMode(nextMode)
    setWidth(nextWidth)
  }
  return (
    <UiProvider container={null}>
      <div className="assistant" data-theme="light" data-sidebar="expanded" style={{ height: '100%' }}>
        <div className="conversation" data-kind="group" style={{ flex: 1, minHeight: 0 }}>
          <div
            className="conversation-main"
            data-call={mode === 'active' ? 'active' : undefined}
            style={{ width, background: 'var(--bg-pane)' }}
          >
            <div className="thread-frame">
              <div className="thread-scroll">
                <div className="thread">
                  <p className="system-line">Kickoff is Friday. What is still open?</p>
                </div>
              </div>
            </div>
            {mode === 'active' && (
              <CallCard
                sessionKey={TEAM_KEY}
                botName="Chief of Staff"
                botId="chief"
                teamName="Launch desk"
                call={ACTIVE_CALL}
              />
            )}
            <div className="composer-dock">
              <Composer
                placeholder="Message team"
                running={false}
                disabled={false}
                onSend={() => undefined}
                onAbort={() => undefined}
                leading={mode === 'idle' ? <CallStart sessionKey={TEAM_KEY} call={IDLE_CALL} /> : undefined}
                callBar={
                  mode === 'active' ? (
                    <CallBar
                      sessionKey={TEAM_KEY}
                      call={ACTIVE_CALL}
                      returnName="Chief of Staff"
                      teamName="Launch desk"
                    />
                  ) : undefined
                }
              />
            </div>
          </div>
        </div>
      </div>
    </UiProvider>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)

;(window as { __setState?: (mode: string, width: number) => void }).__setState = (mode, width) =>
  flushSync(() => setStateGlobal?.(mode, width))

;(window as { __measure?: () => unknown }).__measure = () => {
  const main = document.querySelector('.conversation-main') as HTMLElement
  const compose = document.querySelector('.composer') as HTMLElement
  const composerBar = compose.querySelector('.composer-bar') as HTMLElement
  const bar = compose.querySelector('.call-bar') as HTMLElement | null
  const card = document.querySelector('.call-card') as HTMLElement | null
  const dock = document.querySelector('.composer-dock') as HTMLElement
  const start = compose.querySelector('.call-start-button') as HTMLElement | null
  const trigger = compose.querySelector('.call-mode-menu-trigger') as HTMLElement | null
  const box = (el: HTMLElement): Box => {
    const rect = el.getBoundingClientRect()
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    }
  }
  const empty: Box = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  const overflowX = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1
  const mainBox = box(main)
  const composeBox = box(compose)
  const cardBox = card ? box(card) : empty
  const dockBox = box(dock)
  return {
    barInsideComposer: bar ? compose.contains(bar) : false,
    barOverflowX: bar ? overflowX(bar) : false,
    composerOverflowX: overflowX(compose),
    cardVisible: cardBox.width > 0 && cardBox.height > 0,
    cardOverflowX: card ? overflowX(card) : false,
    cardWithinMain:
      cardBox.left >= mainBox.left - 1 &&
      cardBox.right <= mainBox.right + 1 &&
      cardBox.top >= mainBox.top - 1 &&
      cardBox.bottom <= mainBox.bottom + 1,
    cardAboveComposer: cardBox.bottom <= dockBox.top + 1,
    pageOverflowX:
      document.documentElement.scrollWidth > (document.getElementById('root')?.clientWidth ?? 0) + 1,
    cardLabel: card?.getAttribute('aria-label') ?? '',
    teamContext: document.querySelector('.call-card-team')?.textContent ?? '',
    teamChip: document.querySelector('.call-bar-team')?.textContent ?? '',
    botAvatar: Boolean(document.querySelector('.call-card-bot .avatar')),
    callControlVisible: Boolean(start && trigger),
    callControlInsideComposer: Boolean(
      start &&
        trigger &&
        compose.contains(start) &&
        compose.contains(trigger) &&
        compose.contains(composerBar),
    ),
    callControlOverflowX: overflowX(compose),
    mainBox,
    composeBox,
    cardBox,
    controlBox: start && trigger ? box(start) : empty,
  }
}
`

function fixtureHtml(): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, '../../assistant/fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, '../../assistant/tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, '../../assistant/panel.css'))}">
<link rel="stylesheet" href="${href(join(here, './call.css'))}">
<style>
  html, body { margin: 0; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  #root { display: flex; width: 900px; height: 800px; }
</style>
<div id="root"></div>
<script src="dist/harness.js"></script>`
}

const DRIVER = `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 900,
      webPreferences: { offscreen: true },
    })
    await win.loadURL(process.env.CALL_TEAM_LAYOUT_URL)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const evaluate = (code) => win.webContents.executeJavaScript(code)
    const measureAt = async (mode, width) => {
      await evaluate('window.__setState(' + JSON.stringify(mode) + ', ' + width + ')')
      await new Promise((resolve) => setTimeout(resolve, 250))
      return evaluate('window.__measure()')
    }
    const active = {
      narrow: await measureAt('active', 340),
      wide: await measureAt('active', 720),
    }
    const idle = {
      narrow: await measureAt('idle', 340),
      wide: await measureAt('idle', 720),
    }
    process.stdout.write('CALL_TEAM_LAYOUT ' + JSON.stringify({ active, idle }) + '\\n')
    win.destroy()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error) + '\\n')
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

async function measureLayout(): Promise<Probe> {
  const dir = mkdtempSync(join(desktopRoot, '.call-team-layout-'))
  try {
    writeFileSync(join(dir, 'entry.tsx'), HARNESS_ENTRY)
    const html = join(dir, 'index.html')
    writeFileSync(html, fixtureHtml())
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
          name: 'CallTeamLayoutHarness',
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
        env: {
          ...process.env,
          TMPDIR: process.env.TMPDIR ?? tmpdir(),
          CALL_TEAM_LAYOUT_URL: `${pathToFileURL(html).href}?fake=1`,
        },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0) {
      throw new Error(`team call layout render failed\n${spawnDetail(result)}`)
    }
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('CALL_TEAM_LAYOUT '))
    if (!line) {
      throw new Error(`team call layout render returned no probe\n${spawnDetail(result)}`)
    }
    return JSON.parse(line.slice('CALL_TEAM_LAYOUT '.length)) as Probe
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('team call layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the team call card, bar, and composer call control inside the column at narrow and wide widths',
    async () => {
      const probe = await measureLayout()
      const detail = JSON.stringify(probe)
      for (const width of [probe.active.narrow, probe.active.wide]) {
        expect(width.barInsideComposer, detail).toBe(true)
        expect(width.barOverflowX, detail).toBe(false)
        expect(width.composerOverflowX, detail).toBe(false)
        expect(width.cardVisible, detail).toBe(true)
        expect(width.cardOverflowX, detail).toBe(false)
        expect(width.cardWithinMain, detail).toBe(true)
        expect(width.cardAboveComposer, detail).toBe(true)
        expect(width.pageOverflowX, detail).toBe(false)
        expect(width.cardLabel, detail).toBe('Voice call in Launch desk')
        expect(width.teamContext, detail).toBe('Call with Chief of Staff in Launch desk')
        expect(width.teamChip, detail).toBe('Team Launch desk')
        expect(width.botAvatar, detail).toBe(true)
      }
      for (const width of [probe.idle.narrow, probe.idle.wide]) {
        expect(width.pageOverflowX, detail).toBe(false)
        expect(width.composerOverflowX, detail).toBe(false)
        expect(width.callControlVisible, detail).toBe(true)
        expect(width.callControlInsideComposer, detail).toBe(true)
        expect(width.callControlOverflowX, detail).toBe(false)
        expect(width.controlBox.left, detail).toBeGreaterThanOrEqual(width.composeBox.left - 1)
        expect(width.controlBox.right, detail).toBeLessThanOrEqual(width.composeBox.right + 1)
      }
    },
  )
})
