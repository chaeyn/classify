// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import { AssistantContext } from './context'
import { loadBotOrder, resetBotOrderCache } from './botOrder'
import { resetHiddenBotsCache } from './hiddenBots'
import { resetPinnedBotsCache } from './pinnedBots'
import { resetTeamOrderCache } from './teamOrder'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { SIDEBAR_WIDTH } from './panelWidths'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const BOT_NAMES = ['Chief', 'Research', 'Writing', 'Design', 'Review', 'Study', 'Build', 'Ops']

const agent = (name: string, isDefault: boolean): Agent => ({
  id: name.toLowerCase(),
  name,
  emoji: null,
  title: `${name} title`,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: BOT_NAMES.map((name, position) => agent(name, position === 0)),
  sessions: BOT_NAMES.map((name, position) => ({
    key: `agent:${name.toLowerCase()}:main`,
    agentId: name.toLowerCase(),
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

function stubApi(current: AssistantIndex = index): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index: current, runs: [], subagents: [] })),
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
    subscribe: vi.fn(() => () => undefined),
  } satisfies AssistantApi
}

async function renderSidebar(options: { collapsed?: boolean } = {}) {
  const api = stubApi()
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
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
          collapsed={options.collapsed ?? false}
          onOpenSettings={() => {}}
          width={272}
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
  return { ...view, store }
}

function installFrameQueue() {
  let nextId = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextId += 1
    frames.set(nextId, callback)
    return nextId
  })
  vi.stubGlobal('cancelAnimationFrame', (frameId: number) => {
    frames.delete(frameId)
  })
  const runOne = () => {
    const callbacks = [...frames.values()]
    frames.clear()
    act(() => {
      for (const callback of callbacks) callback(16)
    })
  }
  const runAll = (limit = 80) => {
    for (let count = 0; count < limit && frames.size > 0; count += 1) runOne()
  }
  return { pending: () => frames.size, runOne, runAll }
}

function makeScrollableNav(options: { scrollHeight?: number; scrollTop?: number } = {}) {
  const nav = screen.getByRole('navigation', { name: 'Bots' }) as HTMLElement
  const scroll = { top: options.scrollTop ?? 0 }
  Object.defineProperty(nav, 'scrollHeight', {
    configurable: true,
    value: options.scrollHeight ?? 1000,
  })
  Object.defineProperty(nav, 'clientHeight', { configurable: true, value: 200 })
  Object.defineProperty(nav, 'scrollTop', {
    configurable: true,
    get: () => scroll.top,
    set: (value: number) => {
      scroll.top = value
    },
  })
  vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 200))
  return { nav, scroll }
}

function botList() {
  return screen.getByRole('list', { name: 'Bots' })
}

function botButton(name: string) {
  return within(botList()).getByRole('button', { name: new RegExp(name) })
}

function botButtonNames() {
  return Array.from(botList().querySelectorAll('.bot-row-name'), (element) => element.textContent)
}

function dragOver(target: Element, clientY: number, clientX = 100) {
  fireEvent(
    target,
    new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX, clientY }),
  )
}

describe('Sidebar drag auto-scroll', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    resetBotTeamsCache()
    resetTeamOrderCache()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    window.localStorage.clear()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    resetBotTeamsCache()
    resetTeamOrderCache()
  })

  it('scrolls down near the bottom edge, up near the top, faster nearer the edge, and not in the middle', async () => {
    const frames = installFrameQueue()
    await renderSidebar()
    frames.runAll()
    const { scroll } = makeScrollableNav()

    fireEvent.dragStart(botButton('Writing'))
    frames.runAll()
    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(1)
    frames.runOne()
    expect(scroll.top).toBeGreaterThan(0)

    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(1)

    dragOver(botButton('Research'), 100)
    expect(frames.pending()).toBe(0)
    const still = scroll.top
    frames.runAll()
    expect(scroll.top).toBe(still)

    scroll.top = 400
    dragOver(botButton('Research'), 160)
    frames.runOne()
    const fartherDelta = scroll.top - 400

    const beforeNear = scroll.top
    dragOver(botButton('Research'), 195)
    frames.runOne()
    const nearerDelta = scroll.top - beforeNear
    expect(nearerDelta).toBeGreaterThan(fartherDelta)

    const beforeTop = scroll.top
    dragOver(botButton('Research'), 5)
    expect(frames.pending()).toBe(1)
    frames.runOne()
    expect(scroll.top).toBeLessThan(beforeTop)

    fireEvent.dragEnd(botButton('Writing'))
    expect(frames.pending()).toBe(0)
  })

  it('stops on dragleave or dragend and does not scroll an unscrollable nav', async () => {
    const frames = installFrameQueue()
    await renderSidebar()
    frames.runAll()
    const { nav } = makeScrollableNav()

    fireEvent.dragStart(botButton('Writing'))
    frames.runAll()
    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(1)
    fireEvent.dragLeave(nav)
    expect(frames.pending()).toBe(0)

    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(1)
    fireEvent.dragEnd(botButton('Writing'))
    expect(frames.pending()).toBe(0)

    Object.defineProperty(nav, 'scrollHeight', { configurable: true, value: 200 })
    fireEvent.dragStart(botButton('Writing'))
    frames.runAll()
    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(0)
    fireEvent.dragEnd(botButton('Writing'))
  })

  it('does not scroll without a bot drag or during team and section header drags', async () => {
    seedBotTeams([
      {
        id: 'desk',
        name: 'Desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
        sessionKey: 'agent:chief:group-desk',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    const frames = installFrameQueue()
    await renderSidebar()
    frames.runAll()
    makeScrollableNav()

    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(0)

    const team = screen.getByRole('button', { name: /^Desk(?:,|$)/ })
    fireEvent.dragStart(team)
    frames.runAll()
    dragOver(team, 195)
    expect(frames.pending()).toBe(0)
    fireEvent.dragEnd(team)

    const header = screen.getByRole('button', { name: 'Teams' }).closest('.sidebar-section-header')
    if (!header) throw new Error('Teams header is missing')
    fireEvent.dragStart(header)
    frames.runAll()
    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(0)
    fireEvent.dragEnd(header)
  })

  it('cancels the scroll frame when the sidebar unmounts', async () => {
    const frames = installFrameQueue()
    const { unmount } = await renderSidebar()
    frames.runAll()
    makeScrollableNav()

    fireEvent.dragStart(botButton('Writing'))
    frames.runAll()
    dragOver(botButton('Research'), 195)
    expect(frames.pending()).toBe(1)
    unmount()
    expect(frames.pending()).toBe(0)
  })

  it('moves the drop target to the row revealed by scrolling and drops the bot at the end', async () => {
    const frames = installFrameQueue()
    await renderSidebar()
    frames.runAll()
    const { scroll } = makeScrollableNav({ scrollHeight: 336 })
    const buttons = within(botList()).getAllByRole('button')
    buttons.forEach((button, position) => {
      vi.spyOn(button, 'getBoundingClientRect').mockImplementation(
        () => new DOMRect(0, position * 40 - scroll.top, 220, 40),
      )
    })

    fireEvent.dragStart(botButton('Writing'))
    frames.runAll()
    dragOver(buttons[0] as Element, 180)
    frames.runAll()
    expect(scroll.top).toBe(136)
    expect(frames.pending()).toBe(0)

    const ops = botButton('Ops')
    expect(ops.getAttribute('data-drop-target')).toBe('after')
    fireEvent(
      ops,
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 100, clientY: 180 }),
    )
    fireEvent.dragEnd(botButton('Writing'))

    expect(botButtonNames()).toEqual([
      'Chief',
      'Research',
      'Design',
      'Review',
      'Study',
      'Build',
      'Ops',
      'Writing',
    ])
    expect(loadBotOrder()).toEqual([
      'chief',
      'research',
      'design',
      'review',
      'study',
      'build',
      'ops',
      'writing',
    ])
  })

  it('moves the drop target to the row revealed by scrolling up and drops the bot at the top', async () => {
    const frames = installFrameQueue()
    await renderSidebar()
    frames.runAll()
    const { scroll } = makeScrollableNav({ scrollHeight: 336, scrollTop: 136 })
    const buttons = within(botList()).getAllByRole('button')
    buttons.forEach((button, position) => {
      vi.spyOn(button, 'getBoundingClientRect').mockImplementation(
        () => new DOMRect(0, position * 40 - scroll.top, 220, 40),
      )
    })

    fireEvent.dragStart(botButton('Ops'))
    frames.runAll()
    dragOver(buttons[0] as Element, 8)
    frames.runAll()
    expect(scroll.top).toBe(0)
    expect(frames.pending()).toBe(0)

    const chief = botButton('Chief')
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(
      chief,
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 100, clientY: 8 }),
    )
    fireEvent.dragEnd(botButton('Ops'))

    expect(botButtonNames()).toEqual([
      'Ops',
      'Chief',
      'Research',
      'Writing',
      'Design',
      'Review',
      'Study',
      'Build',
    ])
    expect(loadBotOrder()).toEqual([
      'ops',
      'chief',
      'research',
      'writing',
      'design',
      'review',
      'study',
      'build',
    ])
  })
})
