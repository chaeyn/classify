// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import { AssistantContext } from './context'
import { NOTIFICATION_DEFAULTS } from '../../shared/notifications'
import { BOT_ORDER_KEY, loadBotOrder, resetBotOrderCache } from './botOrder'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { resetTeamOrderCache } from './teamOrder'
import { hideBot, loadHiddenBots, resetHiddenBotsCache, saveHiddenBots } from './hiddenBots'
import { notificationSettingsStore } from './notificationPrefs'
import { SIDEBAR_WIDTH } from './panelWidths'
import {
  loadPinnedBots,
  pinBot,
  PINNED_BOTS_KEY,
  resetPinnedBotsCache,
  savePinnedBots,
} from './pinnedBots'
import { rosterLayout } from './rosterLayout'
import { appearanceStore } from './settings'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  name: id,
  emoji: null,
  title: `${id} title`,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
  ...extra,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    agent('chief', { name: 'Chief', status: 'working', activity: 'Reading notes' }),
    agent('research', { name: 'Research', status: 'thinking' }),
    agent('writing', { name: 'Writing' }),
  ],
  sessions: [
    {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Main',
      preview: 'Draft the weekly note.',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: true,
      briefing: false,
    },
    {
      key: 'agent:research:main',
      agentId: 'research',
      title: 'Main',
      preview: 'Found three sources on the topic.',
      updatedAt: 2,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
    {
      key: 'agent:writing:main',
      agentId: 'writing',
      title: 'Main',
      preview: 'Outline ready for review.',
      updatedAt: 3,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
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

async function renderSidebar(
  options: {
    width?: number
    collapsed?: boolean
    onCollapseToRail?: () => void
    onNewBot?: () => void
    onDesignBots?: () => void
    onOpenQuickChat?: (agentId: string) => void
    onWidthChange?: (width: number) => void
    index?: AssistantIndex
  } = {},
) {
  const {
    width = 272,
    collapsed = false,
    onCollapseToRail = () => {},
    onNewBot = () => {},
    onDesignBots,
    onOpenQuickChat,
    onWidthChange = () => {},
  } = options
  const api = stubApi(options.index)
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
  const sidebar = (isCollapsed: boolean) => (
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
          collapsed={isCollapsed}
          onOpenSettings={() => {}}
          onOpenQuickChat={onOpenQuickChat}
          onNewBot={onNewBot}
          onDesignBots={onDesignBots}
          width={width}
          widthMin={SIDEBAR_WIDTH.min}
          widthMax={SIDEBAR_WIDTH.max}
          onWidthChange={onWidthChange}
          onWidthReset={() => {}}
          onCollapseToRail={onCollapseToRail}
          onResizeDragChange={() => {}}
        />
      </UiProvider>
    </AssistantContext.Provider>
  )
  const { rerender } = render(sidebar(collapsed))
  return { api, store, setCollapsed: (next: boolean) => rerender(sidebar(next)) }
}

describe('rosterLayout helpers', () => {
  it('maps width and collapse into layout steps', () => {
    expect(rosterLayout(272, false)).toBe('wide')
    expect(rosterLayout(240, false)).toBe('medium')
    expect(rosterLayout(272, true)).toBe('rail')
  })
})

describe('Sidebar roster', () => {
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
    window.localStorage.clear()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    resetBotTeamsCache()
    resetTeamOrderCache()
  })

  it('opens Home from the top of the sidebar and shows the pending approval badge', async () => {
    const pending = {
      id: 'ap-1',
      kind: 'plugin' as const,
      agentId: 'chief',
      sessionKey: 'agent:chief:main',
      action: 'shell',
      detail: null,
      target: 'shell',
      severity: null,
      createdAtMs: null,
      expiresAtMs: null,
    }
    ;(window as { classify?: unknown }).classify = {
      approvals: {
        onChange: () => () => undefined,
        snapshot: async () => ({
          state: 'connected',
          pending: [pending, { ...pending, id: 'ap-2' }],
        }),
      },
    }
    try {
      const { store } = await renderSidebar()
      const home = await screen.findByRole('button', { name: 'Home, 2 pending approvals' })
      expect(home.getAttribute('aria-pressed')).toBe('false')
      expect(home.querySelector('.home-approval-badge')?.textContent).toBe('2')
      fireEvent.click(home)
      expect(store.getState().view).toEqual({ kind: 'home' })
      expect(home.getAttribute('aria-pressed')).toBe('true')
    } finally {
      delete (window as { classify?: unknown }).classify
    }
  })

  it('opens New bot from the Bots section action', async () => {
    const onNewBot = vi.fn()
    await renderSidebar({ onNewBot })
    const roster = screen.getByRole('navigation', { name: 'Bots' })
    expect(within(roster).queryByRole('button', { name: 'New bot' })).toBeNull()
    fireEvent.click(within(roster).getByRole('button', { name: 'Add bot' }))
    expect(onNewBot).toHaveBeenCalledTimes(1)
  })

  it('opens Designer from the Bots section action', async () => {
    const onDesignBots = vi.fn()
    await renderSidebar({ onDesignBots })
    const roster = screen.getByRole('navigation', { name: 'Bots' })
    fireEvent.click(within(roster).getByRole('button', { name: 'Design bots' }))
    expect(onDesignBots).toHaveBeenCalledTimes(1)
  })

  it('shows UpdateNeeded instead of Design bots on a server without designer.recommend', async () => {
    const previous = window.classify
    const classifyServer = {
      get: vi.fn(async () => ({ reach: null, status: { kind: 'connected', features: [] } })),
      onChange: vi.fn(() => () => undefined),
    }
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { connection: { classifyServer } },
    })
    try {
      await renderSidebar({ onDesignBots: () => {} })
      expect(
        await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
      ).toBeTruthy()
      const roster = screen.getByRole('navigation', { name: 'Bots' })
      expect(within(roster).queryByRole('button', { name: 'Design bots' })).toBeNull()
    } finally {
      Object.defineProperty(window, 'classify', { configurable: true, value: previous })
    }
  })

  it('shows created bots by default and collapses them independently of pinned bots', async () => {
    pinBot('chief')
    await renderSidebar()
    const toggle = screen.getByRole('button', { name: 'Bots' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /Research/ })).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: /Research/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Chief/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Teams' })).toBeTruthy()

    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: /Research/ })).toBeTruthy()
  })

  it('collapses teams under Teams and opens team creation without toggling the section', async () => {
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
    await renderSidebar()
    const section = screen.getByRole('group', { name: 'Teams' })
    const toggle = within(section).getByRole('button', { name: 'Teams' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(within(section).getByRole('button', { name: /Desk/ })).toBeTruthy()

    fireEvent.click(toggle)
    expect(within(section).queryByRole('button', { name: /Desk/ })).toBeNull()
    fireEvent.click(within(section).getByRole('button', { name: 'New team' }))
    expect(await screen.findByRole('dialog', { name: 'New team' })).toBeTruthy()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('reorders sidebar categories and restores the order across reload', async () => {
    await renderSidebar()
    const createdToggle = screen.getByRole('button', { name: 'Bots' })
    const groupsToggle = screen.getByRole('button', { name: 'Teams' })
    const groups = groupsToggle.closest('.sidebar-category')
    const createdHeader = createdToggle.closest('.sidebar-section-header')
    if (!groups || !createdHeader) throw new Error('Sidebar categories are missing')

    fireEvent.click(createdToggle)
    fireEvent.dragStart(createdHeader)
    fireEvent.dragOver(groups)
    expect(groups.getAttribute('data-drop-target')).toBe('before')
    fireEvent.drop(groups)
    expect(
      createdToggle.compareDocumentPosition(groupsToggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(createdToggle.getAttribute('aria-expanded')).toBe('false')

    cleanup()
    await renderSidebar()
    expect(
      screen.getAllByRole('button', { name: /^(Bots|Teams)$/ }).map((button) => button.textContent),
    ).toEqual(['Bots', 'Teams'])
  })

  it('badges each bot with the unread replies across its chats', async () => {
    const counted: AssistantIndex = {
      ...index,
      sessions: [
        ...index.sessions.map((row) =>
          row.agentId === 'research' ? { ...row, unread: true, unreadCount: 3 } : row,
        ),
        {
          key: 'agent:research:notes',
          agentId: 'research',
          title: 'Notes',
          preview: '',
          updatedAt: 4,
          unread: true,
          unreadCount: 2,
          readThrough: null,
          running: false,
          briefing: false,
        },
      ],
    }
    await renderSidebar({ index: counted })
    const research = screen.getByRole('button', { name: /Research/ })
    expect(research.getAttribute('aria-label')).toMatch(/, 5 unread$/)
    expect(within(research).getByText('5')).toBeTruthy()
  })

  it('lists bots without a Recent section and opens the main conversation', async () => {
    const { store } = await renderSidebar()
    expect(screen.queryByRole('region', { name: 'Recent chats' })).toBeNull()
    expect(screen.queryByText('Recent')).toBeNull()
    const research = screen.getByRole('button', { name: /Research/ })
    fireEvent.click(research)
    expect(store.getState().view).toMatchObject({
      agentId: 'research',
      session: { key: 'agent:research:main' },
    })
  })

  it('pins a bot from the context menu', async () => {
    await renderSidebar()
    const research = screen.getByRole('button', { name: /Research/ })
    fireEvent.contextMenu(research)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pin' }))
    expect(loadPinnedBots()).toEqual(['research'])
    expect(screen.getByRole('group', { name: 'Pinned bots' })).toBeTruthy()
    const pinned = screen.getByRole('group', { name: 'Pinned bots' })
    expect(within(pinned).getByRole('button', { name: /Research/ })).toBeTruthy()
  })

  it('shows no pin button on a pinned bot and unpins from the context menu', async () => {
    pinBot('research')
    const { store } = await renderSidebar()
    const currentView = store.getState().view
    const pinned = screen.getByRole('group', { name: 'Pinned bots' })
    expect(within(pinned).queryByRole('button', { name: 'Unpin' })).toBeNull()

    fireEvent.contextMenu(within(pinned).getByRole('button', { name: /Research/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Unpin' }))

    expect(loadPinnedBots()).toEqual([])
    expect(store.getState().view).toBe(currentView)
    const bots = screen.getByRole('list', { name: 'Bots' })
    expect(within(bots).getByRole('button', { name: /Research/ })).toBeTruthy()
  })

  it('edits a bot from the context menu with the name field focused', async () => {
    await renderSidebar()
    fireEvent.contextMenu(screen.getByRole('button', { name: /Research/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit bot' }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByDisplayValue('Research')
    await vi.waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.keyDown(input, { key: 'Escape' })
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('orders bot menu items cleanly without Open or Move up/down across expanded and rail layouts', async () => {
    pinBot('chief')
    hideBot('writing')
    const { setCollapsed } = await renderSidebar({ onOpenQuickChat: () => {} })

    fireEvent.contextMenu(screen.getByRole('button', { name: /Research/ }))
    const menu = await screen.findByRole('menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Pin',
      'Quick chat',
      'Hide bot',
      'Mute notifications',
      'Bot info',
      'Edit bot',
      'Delete bot',
    ])
    const separator = within(menu).getByRole('separator')
    expect(separator.nextElementSibling?.textContent).toBe('Delete bot')
    expect(within(menu).queryByRole('menuitem', { name: 'Open' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: 'Move up' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: 'Move down' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: 'Rename bot' })).toBeNull()
    fireEvent.keyDown(menu, { key: 'Escape' })

    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
    fireEvent.contextMenu(screen.getByRole('button', { name: /Writing/ }))
    const hiddenMenu = await screen.findByRole('menu')
    expect(
      within(hiddenMenu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Pin',
      'Quick chat',
      'Show in roster',
      'Mute notifications',
      'Bot info',
      'Edit bot',
      'Delete bot',
    ])
    fireEvent.keyDown(hiddenMenu, { key: 'Escape' })

    setCollapsed(true)
    fireEvent.contextMenu(screen.getByRole('button', { name: /Chief/ }))
    const railMenu = await screen.findByRole('menu')
    expect(
      within(railMenu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Unpin',
      'Quick chat',
      'Hide bot',
      'Mute notifications',
      'Bot info',
      'Edit bot',
      'Delete bot',
    ])
  })

  it('marks Delete bot with the danger tone', async () => {
    await renderSidebar()
    fireEvent.contextMenu(screen.getByRole('button', { name: /Research/ }))
    const item = await screen.findByRole('menuitem', { name: 'Delete bot' })
    expect(item.getAttribute('data-tone')).toBe('danger')
  })

  it('shows Delete bot disabled for the default bot', async () => {
    pinBot('writing')
    await renderSidebar()
    fireEvent.contextMenu(screen.getByRole('button', { name: /Chief/ }))
    const item = await screen.findByRole('menuitem', { name: 'Delete bot' })
    expect(item.getAttribute('data-disabled')).not.toBeNull()
  })

  it('opens the delete confirm dialog for a non-default bot', async () => {
    savePinnedBots([])
    await renderSidebar()
    fireEvent.contextMenu(screen.getByRole('button', { name: /Writing/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete bot' }))
    expect(await screen.findByRole('heading', { name: 'Delete Writing?' })).toBeTruthy()
    expect(screen.getByText(/from Classify Server/)).toBeTruthy()
  })

  it('allows Delete bot for a server bot with no server connected', async () => {
    savePinnedBots([])
    await renderSidebar()
    fireEvent.contextMenu(screen.getByRole('button', { name: /Writing/ }))
    const item = await screen.findByRole('menuitem', { name: 'Delete bot' })
    expect(item.getAttribute('data-disabled')).toBeNull()
    expect(item.getAttribute('title')).toBeNull()
  })

  it('shows a read-only reconnecting notice for a cached roster', async () => {
    savePinnedBots([])
    await renderSidebar({
      index: {
        ...index,
        serverPaired: true,
        rosterCached: true,
      },
    })
    const sidebar = screen.getByRole('complementary', { name: 'Bot roster' })
    expect(sidebar.getAttribute('data-roster-cached')).toBe('true')
    expect(screen.getByRole('status').textContent).toContain(
      'Reconnecting… Cached roster, read-only',
    )
    fireEvent.contextMenu(screen.getByRole('button', { name: /Writing/ }))
    const item = await screen.findByRole('menuitem', { name: 'Delete bot' })
    expect(item.getAttribute('data-disabled')).not.toBeNull()
  })

  it('disables Delete bot with the reason while Classify Server is not connected', async () => {
    savePinnedBots([])
    await renderSidebar({
      index: {
        ...index,
        server: { kind: 'reconnecting', retryInMs: 1000, reason: 'socket closed' },
      },
    })
    fireEvent.contextMenu(screen.getByRole('button', { name: /Writing/ }))
    const item = await screen.findByRole('menuitem', { name: 'Delete bot' })
    expect(item.getAttribute('data-disabled')).not.toBeNull()
    expect(item.getAttribute('title')).toBe('Connect to Classify Server to delete a bot.')
  })

  it('wide layout shows last-message previews and no pinned status line', async () => {
    pinBot('chief')
    await renderSidebar({ width: 272 })
    const sidebar = screen.getByRole('complementary', { name: 'Bot roster' })
    expect(sidebar.getAttribute('data-roster-layout')).toBe('wide')
    expect(screen.queryByText('Draft the weekly note.')).toBeNull()
    expect(screen.getByText('Found three sources on the topic.')).toBeTruthy()
    const pinned = screen.getByRole('group', { name: 'Pinned bots' })
    expect(within(pinned).queryByText('chief title')).toBeNull()
    expect(within(pinned).getByText('Chief').className).toContain('pinned-bot-name')
  })

  it('medium layout shows last-message previews and still omits the pinned status line', async () => {
    pinBot('chief')
    await renderSidebar({ width: 240 })
    const sidebar = screen.getByRole('complementary', { name: 'Bot roster' })
    expect(sidebar.getAttribute('data-roster-layout')).toBe('medium')
    expect(screen.queryByText('chief title')).toBeNull()
    expect(screen.getByText('Found three sources on the topic.')).toBeTruthy()
    const pinned = screen.getByRole('group', { name: 'Pinned bots' })
    expect(within(pinned).getByText('Chief')).toBeTruthy()
  })

  it('medium layout does not slice the preview to a fixed character count', async () => {
    const longPreview = `OpenGateway ${Array(4).fill('모델 목록이 안 보입니다.').join(' ')}`
    const longIndex: AssistantIndex = {
      ...index,
      sessions: index.sessions.map((row) =>
        row.agentId === 'research' ? { ...row, preview: longPreview } : row,
      ),
    }
    await renderSidebar({ width: 240, index: longIndex })
    expect(screen.getByText(longPreview)).toBeTruthy()
  })

  it('medium layout does not cap the preview at a fixed character width', async () => {
    const style = document.createElement('style')
    style.textContent = readFileSync(join(__dirname, 'panel.css'), 'utf8')
    document.head.append(style)
    try {
      await renderSidebar({ width: 240 })
      const preview = screen.getByText('Found three sources on the topic.')
      expect(preview.className).toContain('bot-row-preview')
      expect(getComputedStyle(preview).maxWidth).toBe('none')
    } finally {
      style.remove()
    }
  })

  it('hides the unread badge for a muted bot in the pin and in the list', async () => {
    await notificationSettingsStore.save({
      ...NOTIFICATION_DEFAULTS,
      mutedBots: ['writing', 'study'],
    })
    pinBot('writing')
    try {
      const counted: AssistantIndex = {
        ...index,
        agents: [...index.agents, agent('study', { name: 'Study' })],
        sessions: [
          ...index.sessions.map((row) =>
            row.agentId === 'writing' ? { ...row, unread: true, unreadCount: 2 } : row,
          ),
          {
            key: 'agent:research:notes',
            agentId: 'research',
            title: 'Notes',
            preview: '',
            updatedAt: 4,
            unread: true,
            unreadCount: 4,
            readThrough: null,
            running: false,
            briefing: false,
          },
          {
            key: 'agent:study:main',
            agentId: 'study',
            title: 'Main',
            preview: 'Chapter four',
            updatedAt: 5,
            unread: true,
            unreadCount: 3,
            readThrough: null,
            running: false,
            briefing: false,
          },
        ],
      }
      await renderSidebar({ index: counted, width: 272 })
      const pinned = screen.getByRole('group', { name: 'Pinned bots' })
      const writing = within(pinned).getByRole('button', { name: /Writing/ })
      const study = screen.getByRole('button', { name: /Study/ })
      const research = screen.getByRole('button', { name: /Research/ })
      expect(writing.querySelector('.count-badge')).toBeNull()
      expect(study.querySelector('.count-badge')).toBeNull()
      expect(research.querySelector('.count-badge')?.textContent).toBe('4')
      expect(research.getAttribute('aria-label')).toMatch(/, 4 unread$/)
    } finally {
      await notificationSettingsStore.save(NOTIFICATION_DEFAULTS)
    }
  })

  it.each([
    { width: 220, expectedFull: 'true', expectedJustify: 'space-evenly' },
    { width: 272, expectedFull: null, expectedJustify: 'center' },
  ])(
    'shows pinned avatars in a responsive flex grid at the top of the roster at $width px',
    async ({ width, expectedFull, expectedJustify }) => {
      const style = document.createElement('style')
      style.textContent = readFileSync(join(__dirname, 'panel.css'), 'utf8')
      document.head.append(style)
      try {
        savePinnedBots(['chief', 'research'])
        await renderSidebar({ width })
        const roster = screen.getByRole('navigation', { name: 'Bots' })
        const pinned = within(roster).getByRole('group', { name: 'Pinned bots' })
        expect(roster.firstElementChild?.classList.contains('sidebar-home')).toBe(true)
        expect(roster.children[1]).toBe(pinned)
        expect(pinned.getAttribute('data-full')).toBe(expectedFull)
        const computed = getComputedStyle(pinned)
        expect(computed.display).toBe('flex')
        expect(computed.flexWrap).toBe('wrap')
        expect(computed.justifyContent).toBe(expectedJustify)

        const rows = pinned.querySelectorAll('.pinned-bot-row')
        expect(
          Array.from(rows, (row) => row.querySelector('.pinned-bot-name')?.textContent),
        ).toEqual(['Chief', 'Research'])
        for (const row of rows) {
          expect(row.querySelector('.avatar[data-size="lg"]')).toBeTruthy()
          expect(getComputedStyle(row).flexDirection).toBe('column')
        }

        const writing = screen.getByRole('button', { name: /Writing/ })
        expect(pinned.contains(writing)).toBe(false)
        expect(screen.getByRole('group', { name: 'Teams' })).toBeTruthy()
      } finally {
        style.remove()
      }
    },
  )

  it.each([
    {
      layout: 'medium',
      width: 220,
      collapsed: false,
      count: 1,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'medium',
      width: 220,
      collapsed: false,
      count: 2,
      className: 'pinned-bot-grid',
      full: 'true',
    },
    {
      layout: 'medium',
      width: 220,
      collapsed: false,
      count: 3,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'medium',
      width: 220,
      collapsed: false,
      count: 4,
      className: 'pinned-bot-grid',
      full: 'true',
    },
    {
      layout: 'medium',
      width: 220,
      collapsed: false,
      count: 5,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'wide',
      width: 272,
      collapsed: false,
      count: 1,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'wide',
      width: 272,
      collapsed: false,
      count: 2,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'wide',
      width: 272,
      collapsed: false,
      count: 3,
      className: 'pinned-bot-grid',
      full: 'true',
    },
    {
      layout: 'wide',
      width: 272,
      collapsed: false,
      count: 4,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'wide',
      width: 272,
      collapsed: false,
      count: 5,
      className: 'pinned-bot-grid',
      full: null,
    },
    {
      layout: 'wide',
      width: 272,
      collapsed: false,
      count: 6,
      className: 'pinned-bot-grid',
      full: 'true',
    },
    {
      layout: 'rail',
      width: 272,
      collapsed: true,
      count: 2,
      className: 'bot-rail-stack',
      full: null,
    },
    {
      layout: 'rail',
      width: 272,
      collapsed: true,
      count: 3,
      className: 'bot-rail-stack',
      full: null,
    },
  ])(
    'sets pinned container class and data-full for $count pins in $layout layout',
    async ({ width, collapsed, count, className, full }) => {
      const agents = [
        ...index.agents,
        agent('pin-4', { name: 'Pin 4' }),
        agent('pin-5', { name: 'Pin 5' }),
        agent('pin-6', { name: 'Pin 6' }),
      ]
      savePinnedBots(agents.slice(0, count).map((row) => row.id))
      await renderSidebar({
        width,
        collapsed,
        index: {
          ...index,
          agents,
        },
      })
      const pinned = screen.getByRole('group', { name: 'Pinned bots' })
      expect(pinned.className).toBe(className)
      expect(pinned.getAttribute('data-full')).toBe(full)
    },
  )

  it('rail layout shows avatars only with name+action tooltips and bottom controls', async () => {
    pinBot('chief')
    await renderSidebar({ collapsed: true, width: 272 })
    const sidebar = screen.getByRole('complementary', { name: 'Bot roster' })
    expect(sidebar.getAttribute('data-roster-layout')).toBe('rail')
    expect(screen.queryByText('Briefings')).toBeNull()
    expect(screen.queryByText('Found three sources on the topic.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Expand sidebar' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New bot' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Bots' })).toBeNull()
    expect(screen.getByRole('button', { name: 'New team' })).toBeTruthy()
    expect(screen.getByRole('separator', { name: '' })).toBeTruthy()

    const chief = screen.getByRole('button', { name: /Chief/ })
    expect(chief.className).toContain('bot-rail-item')
    expect(chief.getAttribute('aria-label')).toMatch(/Reading notes/)
    vi.useFakeTimers()
    try {
      fireEvent.pointerMove(chief)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(screen.getByRole('tooltip', { name: /Chief · Reading notes/ })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps visible bot and team buttons when switching the sidebar layout', async () => {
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
    const { setCollapsed } = await renderSidebar()
    const bot = screen.getByRole('button', { name: /Research/ })
    const team = screen.getByRole('button', { name: /^Desk(?:,|$)/ })

    setCollapsed(true)
    expect(screen.getByRole('button', { name: /Research/ })).toBe(bot)
    expect(screen.getByRole('button', { name: /^Desk(?:,|$)/ })).toBe(team)
    setCollapsed(false)
    expect(screen.getByRole('button', { name: /Research/ })).toBe(bot)
    expect(screen.getByRole('button', { name: /^Desk(?:,|$)/ })).toBe(team)

    fireEvent.click(screen.getByRole('button', { name: 'Bots' }))
    fireEvent.click(screen.getByRole('button', { name: 'Teams' }))
    setCollapsed(true)
    expect(screen.getByRole('button', { name: /Research/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Desk(?:,|$)/ })).toBeTruthy()
    setCollapsed(false)
    expect(screen.queryByRole('button', { name: /Research/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Desk(?:,|$)/ })).toBeNull()
  })

  it('rail follows the expanded section and bot order', async () => {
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
    window.localStorage.setItem(BOT_ORDER_KEY, JSON.stringify(['writing', 'chief', 'research']))
    const { setCollapsed } = await renderSidebar({ width: 272 })
    const railLists = () =>
      Array.from(
        screen.getByRole('navigation', { name: 'Bots' }).querySelectorAll('ul.bot-rail-stack'),
        (list) => list.getAttribute('aria-label'),
      )
    const railBotNames = () =>
      Array.from(
        screen.getByRole('list', { name: 'Bots' }).querySelectorAll('.bot-rail-item'),
        (button) => button.getAttribute('aria-label'),
      )

    setCollapsed(true)
    expect(railLists()).toEqual(['Teams', 'Bots'])
    expect(railBotNames()[0]).toMatch(/^Writing/)

    setCollapsed(false)
    const createdToggle = screen.getByRole('button', { name: 'Bots' })
    const groupsHeader = screen
      .getByRole('button', { name: 'Teams' })
      .closest('.sidebar-section-header')
    const createdCategory = createdToggle.closest('.sidebar-category')
    if (!groupsHeader || !createdCategory) throw new Error('Sidebar categories are missing')
    fireEvent.dragStart(groupsHeader)
    fireEvent.dragOver(createdCategory)
    fireEvent.drop(createdCategory)

    setCollapsed(true)
    expect(railLists()).toEqual(['Bots', 'Teams'])
    expect(railBotNames()[0]).toMatch(/^Writing/)
  })

  it('resize handle below the medium min snaps to the rail', async () => {
    const onCollapseToRail = vi.fn()
    const onWidthChange = vi.fn()
    await renderSidebar({ width: 180, onCollapseToRail, onWidthChange })
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(onCollapseToRail).not.toHaveBeenCalled()
    expect(onWidthChange).toHaveBeenCalledWith(170)

    cleanup()
    await renderSidebar({ width: 160, onCollapseToRail })
    const minHandle = screen.getByRole('separator', { name: 'Resize sidebar' })
    fireEvent.keyDown(minHandle, { key: 'ArrowLeft' })
    expect(onCollapseToRail).toHaveBeenCalledTimes(1)
  })

  it('hides the resize handle when the sidebar is collapsed', async () => {
    await renderSidebar({ collapsed: true, width: 300 })
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull()
  })

  it('reorders unpinned bots by drag and restores the saved order across reload', async () => {
    await renderSidebar({ width: 272 })
    const unpinnedList = () => screen.getByRole('list', { name: 'Bots' })
    const botNames = () =>
      within(unpinnedList())
        .getAllByRole('button')
        .map((button) => button.querySelector('.bot-row-name')?.textContent)

    expect(botNames()).toEqual(['Chief', 'Research', 'Writing'])

    const writing = within(unpinnedList()).getByRole('button', { name: /Writing/ })
    const chief = within(unpinnedList()).getByRole('button', { name: /Chief/ })
    vi.spyOn(chief, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))
    fireEvent.dragStart(writing)
    fireEvent(chief, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 22 }))
    expect(chief.getAttribute('data-drop-target')).toBe('after')
    fireEvent(chief, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(chief, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent.dragEnd(writing)
    expect(chief.hasAttribute('data-drop-target')).toBe(false)

    expect(botNames()).toEqual(['Writing', 'Chief', 'Research'])
    expect(loadBotOrder()).toEqual(['writing', 'chief', 'research'])
    expect(window.localStorage.getItem(BOT_ORDER_KEY)).toBe(
      JSON.stringify(['writing', 'chief', 'research']),
    )

    cleanup()
    resetBotOrderCache()
    await renderSidebar({ width: 272 })
    expect(botNames()).toEqual(['Writing', 'Chief', 'Research'])
  })

  it('reorders bots at row edges and opens New team from the row body', async () => {
    await renderSidebar({ width: 272 })
    const unpinnedList = () => screen.getByRole('list', { name: 'Bots' })
    const botNames = () =>
      Array.from(unpinnedList().querySelectorAll('.bot-row-name'), (name) => name.textContent)
    const writing = within(unpinnedList()).getByRole('button', { name: /Writing/ })
    const chief = within(unpinnedList()).getByRole('button', { name: /Chief/ })
    vi.spyOn(chief, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(writing)
    fireEvent(chief, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(chief, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent.dragEnd(writing)
    expect(screen.queryByRole('dialog', { name: 'New team' })).toBeNull()
    expect(botNames()).toEqual(['Writing', 'Chief', 'Research'])

    const research = within(unpinnedList()).getByRole('button', { name: /Research/ })
    vi.spyOn(research, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))
    fireEvent.dragStart(chief)
    fireEvent(
      research,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 15 }),
    )
    expect(research.getAttribute('data-drop-target')).toBe('add')
    fireEvent(research, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 15 }))
    fireEvent.dragEnd(chief)

    const dialog = screen.getByRole('dialog', { name: 'New team' })
    const checked = (name: string) =>
      (within(dialog).getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement).checked
    expect(checked('Chief')).toBe(true)
    expect(checked('Research')).toBe(true)
    expect(checked('Writing')).toBe(false)
    expect(
      (within(dialog).getByRole('radio', { name: /Research/ }) as HTMLInputElement).checked,
    ).toBe(true)
  })

  it('reorders rail bots at the edges and opens New team from the rail body', async () => {
    await renderSidebar({ collapsed: true, width: 272 })
    const rail = screen.getByRole('navigation', { name: 'Bots' })
    const railNames = () =>
      Array.from(
        rail.querySelectorAll('.bot-rail-item'),
        (item) => item.getAttribute('aria-label')?.split(',')[0],
      )
    const writing = within(rail).getByRole('button', { name: /Writing/ })
    const chief = within(rail).getByRole('button', { name: /Chief/ })
    vi.spyOn(chief, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 40, 40))

    fireEvent.dragStart(writing)
    fireEvent(chief, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 5 }))
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(chief, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 5 }))
    fireEvent.dragEnd(writing)
    expect(screen.queryByRole('dialog', { name: 'New team' })).toBeNull()
    expect(railNames()).toEqual(['Writing', 'Chief', 'Research'])

    const research = within(rail).getByRole('button', { name: /Research/ })
    vi.spyOn(research, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 40, 40))
    const movedChief = within(rail).getByRole('button', { name: /Chief/ })
    fireEvent.dragStart(movedChief)
    fireEvent(
      research,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 20 }),
    )
    expect(research.getAttribute('data-drop-target')).toBe('add')
    fireEvent(research, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 20 }))
    fireEvent.dragEnd(movedChief)

    const dialog = screen.getByRole('dialog', { name: 'New team' })
    const checked = (name: string) =>
      (within(dialog).getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement).checked
    expect(checked('Chief')).toBe(true)
    expect(checked('Research')).toBe(true)
    expect(
      (within(dialog).getByRole('radio', { name: /Research/ }) as HTMLInputElement).checked,
    ).toBe(true)
  })

  it('reorders pinned bots among pins, blocks cross-section drags, and survives reload', async () => {
    savePinnedBots(['chief', 'research'])
    await renderSidebar({ width: 272 })
    const pinnedGroup = () => screen.getByRole('group', { name: 'Pinned bots' })
    const pinnedNames = () =>
      Array.from(pinnedGroup().querySelectorAll('.pinned-bot-name'), (name) => name.textContent)

    expect(pinnedNames()).toEqual(['Chief', 'Research'])

    const research = within(pinnedGroup()).getByRole('button', { name: /Research/ })
    const chief = within(pinnedGroup()).getByRole('button', { name: /Chief/ })
    vi.spyOn(chief, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 80, 80))
    const writing = within(screen.getByRole('list', { name: 'Bots' })).getByRole('button', {
      name: /Writing/,
    })
    vi.spyOn(writing, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(research)
    fireEvent(writing, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent(writing, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent.dragEnd(research)
    expect(pinnedNames()).toEqual(['Chief', 'Research'])
    expect(loadPinnedBots()).toEqual(['chief', 'research'])

    fireEvent.dragStart(research)
    fireEvent(
      chief,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 70, clientY: 30 }),
    )
    expect(chief.getAttribute('data-drop-target')).toBe('after')
    fireEvent(
      chief,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 32, clientY: 90 }),
    )
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(
      chief,
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 32, clientY: 90 }),
    )
    fireEvent.dragEnd(research)

    expect(pinnedNames()).toEqual(['Research', 'Chief'])
    expect(window.localStorage.getItem(PINNED_BOTS_KEY)).toBe(JSON.stringify(['research', 'chief']))

    cleanup()
    resetPinnedBotsCache()
    await renderSidebar({ width: 272 })
    expect(pinnedNames()).toEqual(['Research', 'Chief'])
  })

  it('moves a focused bot up or down with the keyboard and persists across reload', async () => {
    await renderSidebar({ width: 272 })
    const unpinnedList = () => screen.getByRole('list', { name: 'Bots' })
    const botNames = () =>
      within(unpinnedList())
        .getAllByRole('button')
        .map((button) => button.querySelector('.bot-row-name')?.textContent)

    const writing = within(unpinnedList()).getByRole('button', { name: /Writing/ })
    writing.focus()
    fireEvent.keyDown(writing, { key: 'ArrowUp', altKey: true })
    expect(botNames()).toEqual(['Chief', 'Writing', 'Research'])

    const chief = within(unpinnedList()).getByRole('button', { name: /Chief/ })
    chief.focus()
    fireEvent.keyDown(chief, { key: 'ArrowDown', altKey: true })
    expect(botNames()).toEqual(['Writing', 'Chief', 'Research'])

    cleanup()
    resetBotOrderCache()
    await renderSidebar({ width: 272 })
    expect(botNames()).toEqual(['Writing', 'Chief', 'Research'])
  })

  it('opens team creation from the rail footer', async () => {
    await renderSidebar({ collapsed: true })
    fireEvent.click(screen.getByRole('button', { name: 'New team' }))
    expect(await screen.findByRole('dialog', { name: 'New team' })).toBeTruthy()
  })

  it('hides bots under a standard collapsible Hidden bots section placed last and not draggable', async () => {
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
    const { setCollapsed } = await renderSidebar({ width: 272 })
    fireEvent.contextMenu(screen.getByRole('button', { name: /Writing/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide bot' }))
    expect(loadHiddenBots()).toEqual(['writing'])

    const hiddenGroup = screen.getByRole('group', { name: 'Hidden bots' })
    expect(hiddenGroup.className).toContain('sidebar-category')
    const header = hiddenGroup.querySelector('.sidebar-section-header')
    expect(header).not.toBeNull()
    expect(header?.getAttribute('draggable')).toBeNull()

    const toggle = within(hiddenGroup).getByRole('button', { name: /Hidden bots 1/ })
    expect(toggle.className).toContain('sidebar-section-toggle')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: /Writing/ })).toBeNull()

    const sectionOrder = () =>
      Array.from(
        screen
          .getByRole('navigation', { name: 'Bots' })
          .querySelectorAll('.sidebar-section-toggle'),
        (button) => button.textContent,
      )
    expect(sectionOrder()).toEqual(['Teams', 'Bots', 'Hidden bots 1'])

    const createdToggle = screen.getByRole('button', { name: 'Bots' })
    const groupsToggle = screen.getByRole('button', { name: 'Teams' })
    const createdCategory = createdToggle.closest('.sidebar-category')
    const groupsHeader = groupsToggle.closest('.sidebar-section-header')
    if (!createdCategory || !groupsHeader) throw new Error('Sidebar categories are missing')

    fireEvent.dragStart(groupsHeader)
    fireEvent.dragOver(hiddenGroup)
    expect(hiddenGroup.getAttribute('data-drop-target')).toBeNull()
    fireEvent.drop(hiddenGroup)
    expect(sectionOrder()).toEqual(['Teams', 'Bots', 'Hidden bots 1'])

    fireEvent.dragOver(createdCategory)
    fireEvent.drop(createdCategory)
    expect(sectionOrder()).toEqual(['Bots', 'Teams', 'Hidden bots 1'])

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /Writing/ })).toBeTruthy()

    setCollapsed(true)
    const railLists = Array.from(
      screen.getByRole('navigation', { name: 'Bots' }).querySelectorAll('ul.bot-rail-stack'),
      (list) => list.getAttribute('aria-label'),
    )
    expect(railLists).toEqual(['Bots', 'Teams'])
    expect(screen.queryByRole('button', { name: /Writing/ })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Hidden bots' })).toBeNull()

    setCollapsed(false)
    expect(
      screen.getByRole('button', { name: /Hidden bots 1/ }).getAttribute('aria-expanded'),
    ).toBe('true')
    expect(screen.getByRole('button', { name: /Writing/ })).toBeTruthy()
  })

  it('reorders hidden bots by drag and keyboard and survives reload', async () => {
    saveHiddenBots(['writing', 'research'])
    await renderSidebar({ width: 272 })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 2/ }))
    const hiddenList = () => screen.getByRole('list', { name: 'Hidden bots list' })
    const hiddenNames = () =>
      within(hiddenList())
        .getAllByRole('button')
        .map((button) => button.querySelector('.bot-row-name')?.textContent)
    expect(hiddenNames()).toEqual(['Writing', 'Research'])

    const writing = within(hiddenList()).getByRole('button', { name: /Writing/ })
    const research = within(hiddenList()).getByRole('button', { name: /Research/ })
    vi.spyOn(writing, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))
    fireEvent.dragStart(research)
    fireEvent(writing, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    expect(writing.getAttribute('data-drop-target')).toBe('before')
    fireEvent(writing, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent.dragEnd(research)
    expect(hiddenNames()).toEqual(['Research', 'Writing'])
    expect(loadHiddenBots()).toEqual(['research', 'writing'])

    const moved = within(hiddenList()).getByRole('button', { name: /Writing/ })
    moved.focus()
    fireEvent.keyDown(moved, { key: 'ArrowUp', altKey: true })
    expect(hiddenNames()).toEqual(['Writing', 'Research'])
    expect(loadHiddenBots()).toEqual(['writing', 'research'])

    cleanup()
    resetHiddenBotsCache()
    await renderSidebar({ width: 272 })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 2/ }))
    expect(hiddenNames()).toEqual(['Writing', 'Research'])
  })

  it('drags a bot from Bots into Hidden bots at the drop position', async () => {
    saveHiddenBots(['research'])
    await renderSidebar({ width: 272 })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
    const bots = () => screen.getByRole('list', { name: 'Bots' })
    const hiddenList = () => screen.getByRole('list', { name: 'Hidden bots list' })
    const writing = within(bots()).getByRole('button', { name: /Writing/ })
    const hiddenResearch = within(hiddenList()).getByRole('button', { name: /Research/ })
    vi.spyOn(hiddenResearch, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(writing)
    fireEvent(
      hiddenResearch,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 22 }),
    )
    expect(hiddenResearch.getAttribute('data-drop-target')).toBe('after')
    fireEvent(
      hiddenResearch,
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 22 }),
    )
    fireEvent.dragEnd(writing)

    expect(loadHiddenBots()).toEqual(['research', 'writing'])
    expect(loadPinnedBots()).toEqual([])
    expect(
      within(hiddenList())
        .getAllByRole('button')
        .map((button) => button.querySelector('.bot-row-name')?.textContent),
    ).toEqual(['Research', 'Writing'])
    expect(within(bots()).queryByRole('button', { name: /Writing/ })).toBeNull()
  })

  it('shows an empty Hidden bots header as a drop target during a drag', async () => {
    await renderSidebar({ width: 272 })
    const writing = within(screen.getByRole('list', { name: 'Bots' })).getByRole('button', {
      name: /Writing/,
    })
    fireEvent.dragStart(writing)
    const hiddenGroup = screen.getByRole('group', { name: 'Hidden bots' })
    const header = hiddenGroup.querySelector('.sidebar-section-header')
    if (!header) throw new Error('Hidden bots header is missing')
    expect(within(hiddenGroup).getByRole('button', { name: /Hidden bots 0/ })).toBeTruthy()
    fireEvent.dragOver(header)
    expect(hiddenGroup.getAttribute('data-drop-target')).toBe('after')
    fireEvent.drop(header)
    fireEvent.dragEnd(writing)

    expect(loadHiddenBots()).toEqual(['writing'])
    expect(screen.getByRole('button', { name: /Hidden bots 1/ })).toBeTruthy()
    expect(
      within(screen.getByRole('list', { name: 'Bots' })).queryByRole('button', { name: /Writing/ }),
    ).toBeNull()
  })

  it('drags a hidden bot back to Bots at the drop position', async () => {
    saveHiddenBots(['writing'])
    await renderSidebar({ width: 272 })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
    const hiddenList = () => screen.getByRole('list', { name: 'Hidden bots list' })
    const hiddenWriting = within(hiddenList()).getByRole('button', { name: /Writing/ })
    const bots = () => screen.getByRole('list', { name: 'Bots' })
    const chief = within(bots()).getByRole('button', { name: /Chief/ })
    vi.spyOn(chief, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(hiddenWriting)
    fireEvent(chief, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(chief, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent.dragEnd(hiddenWriting)

    expect(loadHiddenBots()).toEqual([])
    expect(loadBotOrder()).toEqual(['writing', 'chief', 'research'])
    expect(
      within(bots())
        .getAllByRole('button')
        .map((button) => button.querySelector('.bot-row-name')?.textContent),
    ).toEqual(['Writing', 'Chief', 'Research'])
  })

  it('drags a pinned bot into Hidden bots and a hidden bot into Pinned', async () => {
    savePinnedBots(['chief'])
    saveHiddenBots(['writing'])
    await renderSidebar({ width: 272 })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
    const pinnedGroup = () => screen.getByRole('group', { name: 'Pinned bots' })
    const hiddenList = () => screen.getByRole('list', { name: 'Hidden bots list' })
    const pinnedChief = within(pinnedGroup()).getByRole('button', { name: /Chief/ })
    const hiddenWriting = within(hiddenList()).getByRole('button', { name: /Writing/ })
    vi.spyOn(hiddenWriting, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(pinnedChief)
    fireEvent(
      hiddenWriting,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 22 }),
    )
    fireEvent(
      hiddenWriting,
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 22 }),
    )
    fireEvent.dragEnd(pinnedChief)

    expect(loadPinnedBots()).toEqual([])
    expect(loadHiddenBots()).toEqual(['writing', 'chief'])
    expect(
      within(hiddenList())
        .getAllByRole('button')
        .map((button) => button.querySelector('.bot-row-name')?.textContent),
    ).toEqual(['Writing', 'Chief'])

    cleanup()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    savePinnedBots(['research'])
    saveHiddenBots(['writing'])
    await renderSidebar({ width: 272 })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
    const research = within(screen.getByRole('group', { name: 'Pinned bots' })).getByRole(
      'button',
      { name: /Research/ },
    )
    vi.spyOn(research, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 80, 80))
    const hiddenWritingAgain = within(
      screen.getByRole('list', { name: 'Hidden bots list' }),
    ).getByRole('button', { name: /Writing/ })
    fireEvent.dragStart(hiddenWritingAgain)
    fireEvent(
      research,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 70, clientY: 30 }),
    )
    expect(research.getAttribute('data-drop-target')).toBe('after')
    fireEvent(
      research,
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 70, clientY: 30 }),
    )
    fireEvent.dragEnd(hiddenWritingAgain)

    expect(loadHiddenBots()).toEqual([])
    expect(loadPinnedBots()).toEqual(['research', 'writing'])
    expect(
      Array.from(
        screen.getByRole('group', { name: 'Pinned bots' }).querySelectorAll('.pinned-bot-name'),
        (name) => name.textContent,
      ),
    ).toEqual(['Research', 'Writing'])
  })

  it('marks expanded section lists with collapsible state and leaves rail lists untagged', async () => {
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
    saveHiddenBots(['writing'])
    const { setCollapsed } = await renderSidebar({ width: 272 })
    const bots = screen.getByRole('list', { name: 'Bots' })
    expect(bots.className).toContain('bot-list')
    expect(bots.getAttribute('data-state')).toBe('open')
    expect(bots.closest('.created-bots')).toBeTruthy()
    const teams = screen.getByRole('list', { name: 'Teams' })
    expect(teams.className).toContain('team-list')
    expect(teams.getAttribute('data-state')).toBe('open')
    expect(teams.closest('.teams-section')).toBeTruthy()

    const hiddenToggle = screen.getByRole('button', { name: /Hidden bots 1/ })
    fireEvent.click(hiddenToggle)
    const hidden = screen.getByRole('list', { name: 'Hidden bots list' })
    expect(hidden.className).toContain('bot-list')
    expect(hidden.getAttribute('data-state')).toBe('open')
    expect(hidden.closest('.hidden-bots')).toBeTruthy()
    fireEvent.click(hiddenToggle)
    expect(hiddenToggle.getAttribute('data-state')).toBe('closed')
    expect(screen.queryByRole('list', { name: 'Hidden bots list' })).toBeNull()

    setCollapsed(true)
    const nav = screen.getByRole('navigation', { name: 'Bots' })
    expect(nav.querySelector('.created-bots, .teams-section, .hidden-bots')).toBeNull()
    for (const list of nav.querySelectorAll('ul.bot-rail-stack')) {
      expect(list.getAttribute('data-state')).toBe('open')
    }
  })

  it('shows a hidden bot unread count quietly', async () => {
    saveHiddenBots(['writing'])
    const unreadIndex: AssistantIndex = {
      ...index,
      sessions: index.sessions.map((session) =>
        session.agentId === 'writing' ? { ...session, unread: true, unreadCount: 2 } : session,
      ),
    }
    await renderSidebar({ width: 272, index: unreadIndex })
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots 1/ }))
    const badge = screen
      .getByRole('list', { name: 'Hidden bots list' })
      .querySelector('.count-badge')
    expect(badge?.textContent).toBe('2')
    expect(badge?.getAttribute('data-quiet')).toBe('true')
  })

  it('mutes and unmutes a bot from its menu', async () => {
    await notificationSettingsStore.save(NOTIFICATION_DEFAULTS)
    await renderSidebar({ width: 272 })
    const writing = () => screen.getByRole('button', { name: /Writing/ })

    fireEvent.contextMenu(writing())
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mute notifications' }))
    await vi.waitFor(() => expect(notificationSettingsStore.get().mutedBots).toEqual(['writing']))

    fireEvent.contextMenu(writing())
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Unmute notifications' }))
    await vi.waitFor(() => expect(notificationSettingsStore.get().mutedBots).toEqual([]))
  })

  it('updates the sidebar theme attribute and surface colors live when appearance changes', async () => {
    appearanceStore.set({ ...appearanceStore.get(), theme: 'dark', material: 'solid' })
    await renderSidebar({ width: 272 })
    const sidebar = screen.getByRole('complementary', { name: 'Bot roster' })
    expect(sidebar.getAttribute('data-theme')).toBe('dark')
    expect(window.getComputedStyle(sidebar).backgroundColor).toBe('rgb(14, 14, 14)')

    act(() => {
      appearanceStore.set({ ...appearanceStore.get(), theme: 'light', material: 'solid' })
    })
    expect(sidebar.getAttribute('data-theme')).toBe('light')
    expect(window.getComputedStyle(sidebar).backgroundColor).toBe('rgb(250, 250, 251)')
    expect(document.documentElement.style.getPropertyValue('--bg-sidebar')).toBe('#fafafb')
  })
})
