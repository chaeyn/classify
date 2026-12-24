// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import { NOTIFICATION_DEFAULTS } from '../../shared/notifications'
import { AssistantContext } from './context'
import { resetBotOrderCache } from './botOrder'
import { loadTeamOrder, resetTeamOrderCache, TEAM_ORDER_KEY } from './teamOrder'
import { loadBotTeams, resetBotTeamsCache, seedBotTeams } from './teams'
import { seedGroup } from './teamFixture.test-util'
import { notificationSettingsStore } from './notificationPrefs'
import { SIDEBAR_WIDTH } from './panelWidths'
import { resetHiddenBotsCache } from './hiddenBots'
import { resetPinnedBotsCache } from './pinnedBots'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { resetToasts } from './toasts'
import { ToastHost } from './ToastHost'
import { SERVER_TEAM } from '../../shared/teams'
import { UiProvider } from './ui'

const agent = (id: string): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
})

function makeIndex(agentIds: readonly string[]): AssistantIndex {
  return {
    server: { kind: 'connected' },
    agents: agentIds.map(agent),
    sessions: agentIds.map((id) => ({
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
    routines: [],
  }
}

function stubApi(index: AssistantIndex, overrides: Partial<AssistantApi> = {}): AssistantApi {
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
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn(() => () => undefined),
    ...overrides,
  } satisfies AssistantApi
}

async function renderSidebar(
  index: AssistantIndex,
  overrides: Partial<AssistantApi> = {},
  options: { collapsed?: boolean } = {},
) {
  const api = stubApi(index, overrides)
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
  render(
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
        <ToastHost />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { api, store }
}

function seedDesk() {
  seedGroup({ name: 'Desk', coordinatorId: 'chief', memberIds: ['research'] })
}

function seedTeams() {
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
    {
      id: 'launch',
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research'],
      sessionKey: 'agent:chief:group-launch',
      createdAt: 2,
      updatedAt: 2,
    },
    {
      id: 'ops',
      name: 'Ops',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research'],
      sessionKey: 'agent:chief:group-ops',
      createdAt: 3,
      updatedAt: 3,
    },
  ])
}

function teamNames(): (string | null | undefined)[] {
  return within(screen.getByRole('list', { name: 'Teams' }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label')?.split(',')[0])
}

describe('Sidebar groups', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetBotTeamsCache()
    resetPinnedBotsCache()
    resetHiddenBotsCache()
    resetBotOrderCache()
    resetTeamOrderCache()
    resetToasts()
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    resetBotTeamsCache()
    resetBotOrderCache()
    resetTeamOrderCache()
    resetToasts()
  })

  it('keeps New team clickable with one bot and explains why Create is off', async () => {
    await renderSidebar(makeIndex(['chief']))
    const button = screen.getByRole('button', { name: 'New team' })
    expect(button.hasAttribute('disabled')).toBe(false)
    fireEvent.click(button)
    const dialog = screen.getByRole('dialog', { name: 'New team' })
    expect(within(dialog).getByText(/needs at least 2 bots/)).toBeTruthy()
    expect(
      within(dialog).getByRole('button', { name: 'Create team' }).hasAttribute('disabled'),
    ).toBe(true)
  })

  it('shows team unread on the team row and personal unread on the bot row, apart', async () => {
    seedDesk()
    const index = makeIndex(['chief', 'research'])
    const withUnread: AssistantIndex = {
      ...index,
      agents: index.agents.map((entry) =>
        entry.id === 'research' ? { ...entry, unread: 1 } : entry,
      ),
      sessions: [
        ...index.sessions.map((session) =>
          session.agentId === 'research' ? { ...session, unread: true, unreadCount: 1 } : session,
        ),
        {
          key: 'agent:chief:group-desk',
          agentId: 'chief',
          title: 'Desk',
          preview: '',
          updatedAt: 2,
          unread: true,
          unreadCount: 3,
          readThrough: null,
          running: false,
          briefing: false,
        },
      ],
    }
    await renderSidebar(withUnread)
    const team = screen.getByRole('button', { name: /^Desk,/ })
    expect(within(team).getByLabelText('3 unread')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^research.*1 unread/ })).toBeTruthy()
    expect(screen.queryByLabelText('4 unread')).toBeNull()
  })

  it('renames and deletes a team through the row menu on the server', async () => {
    const updateTeam = vi.fn(async () => ({ ok: true as const }))
    const deleteTeam = vi.fn(async () => ({ ok: true as const }))
    const index: AssistantIndex = {
      ...makeIndex(['chief', 'research']),
      serverTeams: [
        {
          id: 'desk',
          name: 'Desk',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: 'agent:chief:group-desk',
          createdAt: 1,
          updatedAt: 1,
          backend: SERVER_TEAM,
        },
      ],
    }
    await renderSidebar(index, { updateTeam, deleteTeam })
    const row = await screen.findByRole('button', { name: 'Desk, 2 bots' })

    fireEvent.contextMenu(row)
    const menu = await screen.findByRole('menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Edit team', 'Mute notifications', 'Delete team'])
    expect(within(menu).queryByRole('menuitem', { name: 'Open' })).toBeNull()
    expect(within(menu).getByRole('separator').nextElementSibling?.textContent).toBe('Delete team')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit team' }))
    const edit = screen.getByRole('dialog', { name: 'Edit team' })
    fireEvent.change(within(edit).getByDisplayValue('Desk'), { target: { value: 'Front desk' } })
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        id: 'desk',
        name: 'Front desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
      }),
    )

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Desk, 2 bots' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete team' }))
    const confirm = screen.getByRole('dialog', { name: 'Delete Desk?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete team' }))
    await vi.waitFor(() => expect(deleteTeam).toHaveBeenCalledWith('desk'))
  })

  it('mutes and unmutes a group from its row menu', async () => {
    await notificationSettingsStore.save(NOTIFICATION_DEFAULTS)
    seedDesk()
    await renderSidebar(makeIndex(['chief', 'research']))
    const row = await screen.findByRole('button', { name: 'Desk, 2 bots' })

    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mute notifications' }))
    await vi.waitFor(() =>
      expect(notificationSettingsStore.get().mutedTeams).toEqual(['agent:chief:group-desk']),
    )
    expect(notificationSettingsStore.get().mutedBots).toEqual([])

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Desk, 2 bots' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Unmute notifications' }))
    await vi.waitFor(() => expect(notificationSettingsStore.get().mutedTeams).toEqual([]))
  })

  it('fills dialog content width for New team and Edit team name inputs while settings inputs keep --url-input-width', async () => {
    const readCss = (name: string) =>
      readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
    const style = document.createElement('style')
    style.textContent = `${readCss('./tokens.css')}\n${readCss('./panel.css')}`
    document.head.append(style)
    const settingsInput = document.createElement('input')
    settingsInput.className = 'text-input'
    document.body.append(settingsInput)
    try {
      seedDesk()
      await renderSidebar(makeIndex(['chief', 'research']))
      fireEvent.click(screen.getByRole('button', { name: 'New team' }))
      const createDialog = screen.getByRole('dialog', { name: 'New team' })
      const createInput = within(createDialog).getByPlaceholderText('Research desk')
      const createField = createInput.closest('.team-field')
      if (!(createField instanceof HTMLElement)) throw new Error('missing team-field')
      const createFieldStyle = getComputedStyle(createField)
      expect(createFieldStyle.display).toBe('flex')
      expect(createFieldStyle.flexDirection).toBe('column')

      const createInputStyle = getComputedStyle(createInput)
      expect(createInputStyle.width).toBe('100%')
      expect(createInputStyle.boxSizing).toBe('border-box')
      expect(createInputStyle.minWidth).toBe('0px')

      fireEvent.click(within(createDialog).getByRole('button', { name: 'Cancel' }))
      fireEvent.contextMenu(await screen.findByRole('button', { name: 'Desk, 2 bots' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit team' }))
      const editDialog = screen.getByRole('dialog', { name: 'Edit team' })
      const editInput = within(editDialog).getByDisplayValue('Desk')
      const editInputStyle = getComputedStyle(editInput)
      expect(editInputStyle.width).toBe('100%')
      expect(editInputStyle.boxSizing).toBe('border-box')
      expect(editInputStyle.minWidth).toBe('0px')

      expect(getComputedStyle(settingsInput).width).toBe('260px')
    } finally {
      settingsInput.remove()
      style.remove()
    }
  })

  it('draws the composed team tile in the rail and expanded sidebar', async () => {
    seedBotTeams([
      {
        id: 'launch-crew',
        name: 'Launch crew',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing', 'study'],
        sessionKey: 'agent:chief:group-launch-crew',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'solo',
        name: 'Solo',
        coordinatorId: 'chief',
        memberIds: ['chief'],
        sessionKey: 'agent:chief:group-solo',
        createdAt: 2,
        updatedAt: 2,
      },
    ])

    await renderSidebar(
      makeIndex(['chief', 'research', 'writing', 'study']),
      {},
      { collapsed: true },
    )
    const launch = screen.getByRole('button', { name: 'Launch crew, 4 bots' })
    expect(launch.querySelectorAll('.avatar')).toHaveLength(4)
    expect(
      [...launch.querySelectorAll<HTMLElement>('.team-avatar-cell')].map(
        (cell) => cell.dataset.cell,
      ),
    ).toEqual(['top-left', 'top-right', 'bottom-left', 'bottom-right'])
    expect(launch.querySelector('.team-avatar-more')).toBeNull()
    expect(launch.getAttribute('draggable')).toBe('true')

    const solo = screen.getByRole('button', { name: 'Solo, 1 bot' })
    expect(solo.querySelectorAll('.avatar')).toHaveLength(1)
    expect(
      [...solo.querySelectorAll<HTMLElement>('.team-avatar-cell')].map((cell) => cell.dataset.cell),
    ).toEqual(['single'])

    cleanup()
    await renderSidebar(
      makeIndex(['chief', 'research', 'writing', 'study']),
      {},
      { collapsed: false },
    )
    const expandedLaunch = screen.getByRole('button', { name: 'Launch crew, 4 bots' })
    expect(expandedLaunch.querySelector('.team-avatar-tile')).not.toBeNull()
    expect(expandedLaunch.querySelectorAll('.avatar')).toHaveLength(4)
    expect(expandedLaunch.querySelector('.team-avatar-more')).toBeNull()
    expect(expandedLaunch.getAttribute('draggable')).toBe('true')

    const expandedSolo = screen.getByRole('button', { name: 'Solo, 1 bot' })
    fireEvent.dragStart(expandedSolo)
    fireEvent.dragOver(expandedLaunch)
    fireEvent.drop(expandedLaunch)
    fireEvent.dragEnd(expandedSolo)
    expect(loadBotTeams().map((group) => group.id)).toEqual(['launch-crew', 'solo'])
  })

  it('adds a dragged bot to a team dropped on its expanded or rail row', async () => {
    const updateTeam = vi.fn(async () => ({ ok: true as const }))
    const index: AssistantIndex = {
      ...makeIndex(['chief', 'research', 'writing']),
      serverTeams: [
        {
          id: 'desk',
          name: 'Desk',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: 'agent:chief:group-desk',
          createdAt: 1,
          updatedAt: 1,
          backend: SERVER_TEAM,
        },
      ],
    }
    const { store } = await renderSidebar(index, { updateTeam })
    const bots = screen.getByRole('list', { name: 'Bots' })
    const writing = within(bots).getByRole('button', { name: /^writing/ })
    const team = await screen.findByRole('button', { name: 'Desk, 2 bots' })

    fireEvent.dragStart(writing)
    fireEvent.dragOver(team)
    expect(team.getAttribute('data-drop-target')).not.toBeNull()
    fireEvent.drop(team)
    fireEvent.dragEnd(writing)

    await vi.waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        id: 'desk',
        name: 'Desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing'],
      }),
    )
    expect(store.getState().view).toMatchObject({ kind: 'agent', agentId: 'chief' })
    expect(team.hasAttribute('data-drop-target')).toBe(false)

    cleanup()
    updateTeam.mockClear()
    resetBotTeamsCache()
    await renderSidebar(index, { updateTeam }, { collapsed: true })
    const railWriting = screen.getByRole('button', { name: /^writing/ })
    const railTeam = await screen.findByRole('button', { name: 'Desk, 2 bots' })
    fireEvent.dragStart(railWriting)
    fireEvent.dragOver(railTeam)
    expect(railTeam.getAttribute('data-drop-target')).not.toBeNull()
    fireEvent.drop(railTeam)
    fireEvent.dragEnd(railWriting)

    await vi.waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        id: 'desk',
        name: 'Desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing'],
      }),
    )
  })

  it('ignores dropping a bot on a team that already has it or is full', async () => {
    const updateTeam = vi.fn(async () => ({ ok: true as const }))
    const index: AssistantIndex = {
      ...makeIndex([
        'chief',
        'research',
        'writing',
        'study',
        'art',
        'ops',
        'sales',
        'legal',
        'support',
      ]),
      serverTeams: [
        {
          id: 'desk',
          name: 'Desk',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: 'agent:chief:group-desk',
          createdAt: 1,
          updatedAt: 1,
          backend: SERVER_TEAM,
        },
        {
          id: 'full',
          name: 'Full',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research', 'writing', 'study', 'art', 'ops', 'sales', 'legal'],
          sessionKey: 'agent:chief:group-full',
          createdAt: 2,
          updatedAt: 2,
          backend: SERVER_TEAM,
        },
      ],
    }
    await renderSidebar(index, { updateTeam })
    const bots = screen.getByRole('list', { name: 'Bots' })
    const research = within(bots).getByRole('button', { name: /^research/ })
    const desk = await screen.findByRole('button', { name: 'Desk, 2 bots' })
    fireEvent.dragStart(research)
    fireEvent.dragOver(desk)
    expect(desk.hasAttribute('data-drop-target')).toBe(false)
    fireEvent.drop(desk)
    fireEvent.dragEnd(research)

    const support = within(bots).getByRole('button', { name: /^support/ })
    const full = await screen.findByRole('button', { name: 'Full, 8 bots' })
    fireEvent.dragStart(support)
    fireEvent.dragOver(full)
    expect(full.hasAttribute('data-drop-target')).toBe(false)
    fireEvent.drop(full)
    fireEvent.dragEnd(support)

    await Promise.resolve()
    expect(updateTeam).not.toHaveBeenCalled()
  })

  it('opens New team with the dragged and target bots when a bot is dropped on a bot row', async () => {
    const createTeam = vi.fn(async () => ({ ok: true as const }))
    await renderSidebar(makeIndex(['chief', 'research', 'writing']), { createTeam })
    const bots = screen.getByRole('list', { name: 'Bots' })
    const writing = within(bots).getByRole('button', { name: /^writing/ })
    const research = within(bots).getByRole('button', { name: /^research/ })
    vi.spyOn(research, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(writing)
    fireEvent(
      research,
      new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 15 }),
    )
    fireEvent(research, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 15 }))
    fireEvent.dragEnd(writing)

    const dialog = await screen.findByRole('dialog', { name: 'New team' })
    const box = (name: string) =>
      within(dialog).getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement
    expect(box('research').checked).toBe(true)
    expect(box('writing').checked).toBe(true)
    expect(box('chief').checked).toBe(false)
    expect(
      (within(dialog).getByRole('radio', { name: /research/ }) as HTMLInputElement).checked,
    ).toBe(true)
    expect(within(dialog).getByText('Members (2/8)')).toBeTruthy()
    expect(Array.from(bots.querySelectorAll('.bot-row-name'), (name) => name.textContent)).toEqual([
      'chief',
      'research',
      'writing',
    ])
    expect(createTeam).not.toHaveBeenCalled()
    expect(research.hasAttribute('data-drop-target')).toBe(false)

    fireEvent.change(within(dialog).getByPlaceholderText('Research desk'), {
      target: { value: 'Desk' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create team' }))
    await vi.waitFor(() =>
      expect(createTeam).toHaveBeenCalledWith({
        id: expect.any(String),
        name: 'Desk',
        coordinatorId: 'research',
        memberIds: ['research', 'writing'],
      }),
    )
  })

  it('reorders teams by drag in the expanded sidebar and saves the order', async () => {
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research']))
    expect(teamNames()).toEqual(['Desk', 'Launch', 'Ops'])

    const desk = screen.getByRole('button', { name: 'Desk, 2 bots' })
    const ops = screen.getByRole('button', { name: 'Ops, 2 bots' })
    vi.spyOn(ops, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))
    fireEvent.dragStart(desk)
    expect(desk.getAttribute('data-dragging')).toBe('true')
    fireEvent(ops, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    expect(ops.getAttribute('data-drop-target')).toBe('before')
    fireEvent(ops, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 22 }))
    expect(ops.getAttribute('data-drop-target')).toBe('after')
    fireEvent(ops, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 22 }))
    fireEvent.dragEnd(desk)
    expect(teamNames()).toEqual(['Launch', 'Ops', 'Desk'])
    expect(loadTeamOrder()).toEqual(['launch', 'ops', 'desk'])
    expect(window.localStorage.getItem(TEAM_ORDER_KEY)).toBe(
      JSON.stringify(['launch', 'ops', 'desk']),
    )

    cleanup()
    resetBotTeamsCache()
    resetTeamOrderCache()
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research']))
    expect(teamNames()).toEqual(['Launch', 'Ops', 'Desk'])
  })

  it('reorders only teams when a team is dragged while a bot drop still adds a member', async () => {
    const updateTeam = vi.fn(async () => ({ ok: true as const }))
    const index: AssistantIndex = {
      ...makeIndex(['chief', 'research', 'writing']),
      serverTeams: [
        {
          id: 'desk',
          name: 'Desk',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: 'agent:chief:group-desk',
          createdAt: 1,
          updatedAt: 1,
          backend: SERVER_TEAM,
        },
        {
          id: 'launch',
          name: 'Launch',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: 'agent:chief:group-launch',
          createdAt: 2,
          updatedAt: 2,
          backend: SERVER_TEAM,
        },
        {
          id: 'ops',
          name: 'Ops',
          coordinatorId: 'chief',
          memberIds: ['chief', 'research'],
          sessionKey: 'agent:chief:group-ops',
          createdAt: 3,
          updatedAt: 3,
          backend: SERVER_TEAM,
        },
      ],
    }
    await renderSidebar(index, { updateTeam })
    const bots = screen.getByRole('list', { name: 'Bots' })
    const writing = within(bots).getByRole('button', { name: /^writing/ })
    const desk = screen.getByRole('button', { name: 'Desk, 2 bots' })
    const launch = screen.getByRole('button', { name: 'Launch, 2 bots' })
    vi.spyOn(launch, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))

    fireEvent.dragStart(desk)
    fireEvent(writing, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 15 }))
    fireEvent(writing, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 15 }))
    fireEvent.dragEnd(desk)
    expect(screen.queryByRole('dialog', { name: 'New team' })).toBeNull()
    expect(teamNames()).toEqual(['Desk', 'Launch', 'Ops'])
    expect(loadTeamOrder()).toEqual([])

    fireEvent.dragStart(writing)
    fireEvent(launch, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 15 }))
    expect(launch.getAttribute('data-drop-target')).toBe('add')
    fireEvent(launch, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 15 }))
    fireEvent.dragEnd(writing)
    await vi.waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        id: 'launch',
        name: 'Launch',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing'],
      }),
    )
    expect(teamNames()).toEqual(['Desk', 'Launch', 'Ops'])
    expect(loadTeamOrder()).toEqual([])
  })

  it('moves a focused team with Alt+Arrow keys, announces it, and persists across reload', async () => {
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research']))
    const launch = screen.getByRole('button', { name: 'Launch, 2 bots' })
    expect(launch.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
    launch.focus()
    fireEvent.keyDown(launch, { key: 'ArrowUp', altKey: true })
    expect(teamNames()).toEqual(['Launch', 'Desk', 'Ops'])
    expect(loadTeamOrder()).toEqual(['launch', 'desk', 'ops'])
    expect(screen.getByText('Moved Launch to position 1 of 3')).toBeTruthy()

    const desk = screen.getByRole('button', { name: 'Desk, 2 bots' })
    desk.focus()
    fireEvent.keyDown(desk, { key: 'ArrowDown', altKey: true })
    expect(teamNames()).toEqual(['Launch', 'Ops', 'Desk'])
    expect(screen.getByText('Moved Desk to position 3 of 3')).toBeTruthy()

    cleanup()
    resetBotTeamsCache()
    resetTeamOrderCache()
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research']))
    expect(teamNames()).toEqual(['Launch', 'Ops', 'Desk'])
  })

  it('reorders teams by drag and keyboard in the rail layout', async () => {
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research']), {}, { collapsed: true })
    const ops = screen.getByRole('button', { name: 'Ops, 2 bots' })
    const launch = screen.getByRole('button', { name: 'Launch, 2 bots' })
    vi.spyOn(launch, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 40, 40))
    fireEvent.dragStart(ops)
    fireEvent(launch, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 5 }))
    expect(launch.getAttribute('data-drop-target')).toBe('before')
    fireEvent(launch, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 5 }))
    fireEvent.dragEnd(ops)
    expect(teamNames()).toEqual(['Desk', 'Ops', 'Launch'])
    expect(loadTeamOrder()).toEqual(['desk', 'ops', 'launch'])

    const desk = screen.getByRole('button', { name: 'Desk, 2 bots' })
    desk.focus()
    fireEvent.keyDown(desk, { key: 'ArrowDown', altKey: true })
    expect(teamNames()).toEqual(['Ops', 'Desk', 'Launch'])
    expect(loadTeamOrder()).toEqual(['ops', 'desk', 'launch'])
    expect(screen.getByText('Moved Desk to position 2 of 3')).toBeTruthy()
  })

  it('applies saved team order, ignores unknown ids, and appends new teams', async () => {
    window.localStorage.setItem(TEAM_ORDER_KEY, JSON.stringify(['ops', 'missing', 'desk']))
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research']))
    expect(teamNames()).toEqual(['Ops', 'Desk', 'Launch'])

    const ops = screen.getByRole('button', { name: 'Ops, 2 bots' })
    ops.focus()
    fireEvent.keyDown(ops, { key: 'ArrowDown', altKey: true })
    expect(teamNames()).toEqual(['Desk', 'Ops', 'Launch'])
    expect(loadTeamOrder()).toEqual(['desk', 'ops', 'launch'])
  })

  it('keeps reordering bots by drag when teams are present', async () => {
    seedTeams()
    await renderSidebar(makeIndex(['chief', 'research', 'writing']))
    const bots = screen.getByRole('list', { name: 'Bots' })
    const writing = within(bots).getByRole('button', { name: /^writing/ })
    const chief = within(bots).getByRole('button', { name: /^chief/ })
    vi.spyOn(chief, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30))
    fireEvent.dragStart(writing)
    fireEvent(chief, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 8 }))
    expect(chief.getAttribute('data-drop-target')).toBe('before')
    fireEvent(chief, new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 8 }))
    fireEvent.dragEnd(writing)
    expect(Array.from(bots.querySelectorAll('.bot-row-name'), (name) => name.textContent)).toEqual([
      'writing',
      'chief',
      'research',
    ])
    expect(teamNames()).toEqual(['Desk', 'Launch', 'Ops'])
    expect(loadTeamOrder()).toEqual([])
  })

  it('shows Teams above Bots by default and respects a saved order', async () => {
    seedDesk()
    await renderSidebar(makeIndex(['chief', 'research']))
    const sectionToggles = () =>
      screen.getAllByRole('button', { name: /^(Bots|Teams)$/ }).map((button) => button.textContent)
    expect(sectionToggles()).toEqual(['Teams', 'Bots'])

    cleanup()
    resetBotTeamsCache()
    seedDesk()
    window.localStorage.setItem('maru.sidebar-first-section', 'created')
    await renderSidebar(makeIndex(['chief', 'research']))
    expect(sectionToggles()).toEqual(['Bots', 'Teams'])

    cleanup()
    resetBotTeamsCache()
    seedDesk()
    window.localStorage.setItem('maru.sidebar-first-section', 'groups')
    await renderSidebar(makeIndex(['chief', 'research']))
    expect(sectionToggles()).toEqual(['Teams', 'Bots'])

    cleanup()
    resetBotTeamsCache()
    seedDesk()
    window.localStorage.clear()
    await renderSidebar(makeIndex(['chief', 'research']), {}, { collapsed: true })
    const railLists = Array.from(
      screen.getByRole('navigation', { name: 'Bots' }).querySelectorAll('ul.bot-rail-stack'),
      (list) => list.getAttribute('aria-label'),
    )
    expect(railLists).toEqual(['Teams', 'Bots'])
  })
})
