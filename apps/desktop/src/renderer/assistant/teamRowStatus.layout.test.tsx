// @vitest-environment jsdom
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Run,
} from '../../shared/assistant'
import { buildTeamSessionKey, type BotTeam } from '../../shared/teamModel'
import { languageStore } from '../i18n'
import { AssistantContext } from './context'
import { resetBotOrderCache } from './botOrder'
import { botComputerStore } from './botComputerModel'
import { resetHiddenBotsCache } from './hiddenBots'
import { SIDEBAR_WIDTH } from './panelWidths'
import { resetPinnedBotsCache } from './pinnedBots'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { resetTeamOrderCache } from './teamOrder'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

const MEMBER_IDS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']
const COUNTS = [1, 2, 3, 4, 6]
const LONG_NAME = 'A very long team name that should truncate before the mark and badge'

type Box = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

type NameBox = Box & {
  scrollWidth: number
  clientWidth: number
  ellipsis: boolean
}

type RowProbe = {
  layout: 'expanded' | 'rail'
  state: 'working' | 'waiting'
  id: string
  status: string
  row: Box
  tile: Box | null
  name: NameBox | null
  mark: (Box & { status: string }) | null
  faces: Box[]
  badge: Box | null
  more: boolean
}

type Section = {
  layout: 'expanded' | 'rail'
  state: 'working' | 'waiting'
  html: string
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

const agent = (id: string): Agent => ({
  id,
  name: `Member ${id.slice(1)}`,
  emoji: null,
  title: null,
  isDefault: id === 'm1',
  status: 'idle',
  unread: 0,
  activity: null,
})

function makeTeams(): BotTeam[] {
  return COUNTS.flatMap((count) =>
    [false, true].map((unread) => {
      const id = `team-${count}${unread ? '-unread' : ''}`
      const long = count === 6
      const name = long
        ? unread
          ? LONG_NAME
          : 'A very long team name that should truncate before the mark'
        : `Team ${count}${unread ? ' unread' : ''}`
      return {
        id,
        name,
        coordinatorId: 'm1',
        memberIds: MEMBER_IDS.slice(0, count),
        sessionKey: buildTeamSessionKey('m1', id),
        createdAt: 1_000,
        updatedAt: 1_000,
      }
    }),
  )
}

function makeIndex(teams: readonly BotTeam[]): AssistantIndex {
  return {
    server: { kind: 'connected' },
    agents: MEMBER_IDS.map(agent),
    sessions: [
      ...MEMBER_IDS.map((id) => ({
        key: `agent:${id}:main`,
        agentId: id,
        title: 'Main',
        preview: '',
        updatedAt: 1,
        unread: false,
        unreadCount: 0,
        readThrough: null,
        running: false,
        briefing: false,
      })),
      ...teams
        .filter((team) => team.id.endsWith('-unread'))
        .map((team) => ({
          key: team.sessionKey,
          agentId: 'm1',
          title: team.name,
          preview: '',
          updatedAt: 2,
          unread: true,
          unreadCount: 3,
          readThrough: null,
          running: false,
          briefing: false,
        })),
    ],
    routines: [],
  }
}

function stubApi(
  index: AssistantIndex,
  onPush: (listener: (event: AssistantPush) => void) => void,
): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
      onPush(listener)
      return () => undefined
    }),
  } satisfies AssistantApi
}

const workingRun: Run = {
  runId: 'run-working',
  sessionKey: 'agent:m1:main',
  agentId: 'm1',
  state: 'running',
  startedAt: 1_000,
  endedAt: null,
  progress: null,
  draft: '',
  error: null,
  steps: [],
}

const waitingMessage: Message = {
  id: 'message-waiting',
  role: 'assistant',
  text: '',
  timestamp: 2_000,
  attachments: [],
  error: false,
  tool: null,
  choice: { question: 'Which?', options: [], answer: null },
}

function resetState() {
  window.localStorage.clear()
  languageStore.set('en')
  resetBotTeamsCache()
  resetPinnedBotsCache()
  resetHiddenBotsCache()
  resetBotOrderCache()
  resetTeamOrderCache()
  resetToasts()
  botComputerStore.reset()
}

async function captureSidebar(collapsed: boolean, state: 'working' | 'waiting'): Promise<string> {
  cleanup()
  resetState()
  const teams = makeTeams()
  seedBotTeams(teams)
  let push: (event: AssistantPush) => void = () => {
    throw new Error('store has not subscribed')
  }
  const store = createAssistantStore(
    stubApi(makeIndex(teams), (listener) => {
      push = listener
    }),
  )
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:m1:main'))
  const view = render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <Sidebar
          collapsed={collapsed}
          onOpenSettings={() => {}}
          width={collapsed ? SIDEBAR_WIDTH.min : 272}
          widthMin={SIDEBAR_WIDTH.min}
          widthMax={SIDEBAR_WIDTH.max}
          onWidthChange={() => {}}
          onWidthReset={() => {}}
          onCollapseToRail={() => {}}
          onResizeDragChange={() => {}}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  if (state === 'working') {
    act(() => push({ type: 'run', run: workingRun }))
  } else {
    act(() =>
      store.dispatch({
        type: 'transcript',
        sessionKey: 'agent:m1:main',
        transcript: { status: 'ready', messages: [waitingMessage] },
      }),
    )
  }
  await vi.waitFor(() => {
    const rows = [...view.container.querySelectorAll('[data-team-id]')]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => row.getAttribute('data-status') === state)).toBe(true)
  })
  return view.container.innerHTML
}

async function captureSections(): Promise<Section[]> {
  const sections: Section[] = []
  for (const layout of ['expanded', 'rail'] as const) {
    for (const state of ['working', 'waiting'] as const) {
      sections.push({
        layout,
        state,
        html: await captureSidebar(layout === 'rail', state),
      })
    }
  }
  cleanup()
  resetState()
  return sections
}

function fixtureHtml(sections: readonly Section[]): string {
  const href = (path: string) => pathToFileURL(path).href
  const body = sections
    .map(
      (section) =>
        `<section data-layout="${section.layout}" data-state="${section.state}"><div class="assistant" data-sidebar="${section.layout === 'rail' ? 'collapsed' : 'expanded'}">${section.html}</div></section>`,
    )
    .join('\n')
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<link rel="stylesheet" href="${href(join(here, 'status-mark.css'))}">
<style>
  html, body { margin: 0; }
  body { background: var(--bg-sidebar); }
  main { display: flex; align-items: flex-start; gap: 24px; padding: 8px; }
  section { flex: none; }
  .assistant { width: var(--sidebar-track-width); height: auto; overflow: visible; }
  .sidebar { height: auto; }
  .sidebar-scroll { flex: none; overflow: visible; }
</style>
<main>${body}</main>
<script>
  window.measureTeams = () => {
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    }
    return [...document.querySelectorAll('section[data-layout]')].flatMap((section) => {
      const layout = section.dataset.layout
      const state = section.dataset.state
      return [...section.querySelectorAll('button[data-team-id]')].map((row) => {
        const mark = row.querySelector('.team-status-mark')
        const name = row.querySelector('.team-row-name')
        const badge = row.querySelector('.count-badge')
        const tile = row.querySelector('.team-avatar-tile')
        const nameStyle = name ? getComputedStyle(name) : null
        return {
          layout,
          state,
          id: row.getAttribute('data-team-id'),
          status: row.getAttribute('data-status'),
          row: box(row),
          tile: tile ? box(tile) : null,
          name: name ? {
            ...box(name),
            scrollWidth: name.scrollWidth,
            clientWidth: name.clientWidth,
            ellipsis: nameStyle.textOverflow === 'ellipsis' && nameStyle.whiteSpace === 'nowrap',
          } : null,
          mark: mark ? { ...box(mark), status: mark.getAttribute('data-status') } : null,
          faces: [...row.querySelectorAll('.team-avatar-tile .avatar')].map(box),
          badge: badge ? box(badge) : null,
          more: row.querySelector('.team-avatar-more') !== null,
        }
      })
    })
  }
</script>`
}

function measureTeams(sections: readonly Section[]): RowProbe[] {
  const dir = mkdtempSync(join(tmpdir(), 'classify-team-row-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(sections))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 1400, height: 1400, webPreferences: { offscreen: true } })
    await win.loadFile(process.env.TEAM_ROW_HTML)
    const rows = await win.webContents.executeJavaScript('measureTeams()')
    process.stdout.write('TEAM_ROW_LAYOUT ' + JSON.stringify(rows) + '\\n')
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
      env: { ...process.env, TEAM_ROW_HTML: htmlPath },
      encoding: 'utf8',
      timeout: 90_000,
    },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) {
    throw new Error(
      `team row layout render failed (status ${String(result.status)}, signal ${String(result.signal)}, error ${String(result.error)})\n${result.stderr}`,
    )
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('TEAM_ROW_LAYOUT '))
  if (!line) throw new Error('team row layout render returned no rows')
  const parsed: unknown = JSON.parse(line.slice('TEAM_ROW_LAYOUT '.length))
  if (!Array.isArray(parsed)) throw new Error('team row layout rows were not a list')
  return parsed as RowProbe[]
}

const overlaps = (a: Box, b: Box) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5

const inside = (inner: Box, outer: Box) =>
  inner.left >= outer.left - 0.5 &&
  inner.top >= outer.top - 0.5 &&
  inner.right <= outer.right + 0.5 &&
  inner.bottom <= outer.bottom + 0.5

let probes: RowProbe[] = []
let sections: Section[] = []

beforeEach(async () => {
  sections = await captureSections()
  probes = measureTeams(sections)
}, 120_000)

afterEach(() => {
  cleanup()
  resetState()
})

describe('team row status layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps the expanded mark in its own trailing slot between a one-line name and the unread badge',
    () => {
      expect(probes).toHaveLength(40)
      const expanded = probes.filter((probe) => probe.layout === 'expanded')
      expect(expanded).toHaveLength(20)
      for (const probe of expanded) {
        const detail = JSON.stringify(probe)
        expect(probe.status, detail).toBe(probe.state)
        expect(probe.mark, detail).not.toBeNull()
        expect(probe.name, detail).not.toBeNull()
        expect(probe.faces, detail).toHaveLength(
          probe.id.startsWith('team-6') ? 3 : Number(probe.id.match(/team-(\d+)/)?.[1]),
        )
        if (!probe.mark || !probe.name) continue
        expect(probe.mark.status, detail).toBe(probe.state)
        expect(inside(probe.mark, probe.row), detail).toBe(true)
        expect(inside(probe.name, probe.row), detail).toBe(true)
        expect(overlaps(probe.name, probe.mark), detail).toBe(false)
        expect(probe.name.right, detail).toBeLessThanOrEqual(probe.mark.left + 0.5)
        expect(probe.name.ellipsis, detail).toBe(true)
        for (const face of probe.faces) {
          expect(inside(face, probe.row), detail).toBe(true)
          expect(overlaps(face, probe.mark), detail).toBe(false)
        }
        if (probe.badge) {
          expect(inside(probe.badge, probe.row), detail).toBe(true)
          expect(overlaps(probe.mark, probe.badge), detail).toBe(false)
          expect(probe.mark.right, detail).toBeLessThanOrEqual(probe.badge.left + 0.5)
          expect(probe.row.right - probe.badge.right, detail).toBeLessThanOrEqual(12.5)
        } else {
          expect(probe.row.right - probe.mark.right, detail).toBeLessThanOrEqual(12.5)
        }
        if (probe.id.startsWith('team-6')) {
          expect(probe.name.scrollWidth, detail).toBeGreaterThan(probe.name.clientWidth)
        } else {
          expect(probe.name.scrollWidth, detail).toBeLessThanOrEqual(probe.name.clientWidth + 1)
        }
      }
    },
    120_000,
  )

  it.skipIf(electronLibraries !== null)(
    'keeps the rail mark in the lower-left cell with up to three faces and no overlap with the unread badge',
    () => {
      const rail = probes.filter((probe) => probe.layout === 'rail')
      expect(rail).toHaveLength(20)
      for (const probe of rail) {
        const detail = JSON.stringify(probe)
        expect(probe.status, detail).toBe(probe.state)
        expect(probe.mark, detail).not.toBeNull()
        expect(probe.tile, detail).not.toBeNull()
        expect(probe.name, detail).toBeNull()
        expect(probe.more, detail).toBe(false)
        if (!probe.mark || !probe.tile) continue
        const count = Number(probe.id.match(/team-(\d+)/)?.[1])
        expect(probe.faces, detail).toHaveLength(Math.min(count, 3))
        expect(probe.row.width, detail).toBeCloseTo(40, 1)
        expect(probe.row.height, detail).toBeCloseTo(40, 1)
        expect(inside(probe.tile, probe.row), detail).toBe(true)
        expect(inside(probe.mark, probe.tile), detail).toBe(true)
        expect(probe.mark.left - probe.tile.left, detail).toBeLessThanOrEqual(0.5)
        expect(probe.tile.bottom - probe.mark.bottom, detail).toBeLessThanOrEqual(0.5)
        expect(probe.mark.right, detail).toBeLessThanOrEqual(probe.tile.left + probe.tile.width / 2)
        for (const face of probe.faces) {
          expect(inside(face, probe.tile), detail).toBe(true)
          expect(overlaps(face, probe.mark), detail).toBe(false)
        }
        if (probe.badge) {
          expect(overlaps(probe.mark, probe.badge), detail).toBe(false)
          expect(probe.badge.left, detail).toBeGreaterThanOrEqual(probe.mark.right)
          expect(probe.badge.right, detail).toBeGreaterThan(probe.row.right - 12)
          expect(probe.badge.bottom, detail).toBeGreaterThan(probe.row.bottom - 12)
        }
      }
    },
    120_000,
  )
})
