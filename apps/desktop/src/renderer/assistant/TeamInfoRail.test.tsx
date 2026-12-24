// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { ControlsView } from '../../shared/session-settings'
import type { TeamMemoryApi, TeamMemoryView } from '../../shared/teamMemory'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { setCurrentLanguage } from '../../shared/i18n'
import type { BotConnection } from './connection'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { TeamInfoRail } from './TeamInfoRail'
import { followServerTeams, loadBotTeams, resetBotTeamsCache, subscribeBotTeams } from './teams'
import { setTeamMemoryApi } from './teamMemoryClient'
import { UiProvider } from './ui'

const LIVE: BotConnection = {
  connected: true,
  status: { kind: 'connected' },
}

const LEVELS = ['low', 'medium', 'high', 'xhigh'].map((id) => ({ id, label: id }))

const VIEW: ControlsView = {
  models: [
    {
      ref: 'acme/a',
      name: 'Model A',
      unavailable: null,
      thinkingLevels: LEVELS,
      thinkingDefault: null,
    },
    {
      ref: 'acme/b',
      name: 'Model B',
      unavailable: null,
      thinkingLevels: LEVELS,
      thinkingDefault: null,
    },
  ],
  settings: { model: null, thinkingLevel: 'high', permissionMode: 'guarded' },
  defaults: {
    model: 'acme/a',
    thinkingLevel: 'medium',
    thinkingLevels: LEVELS,
    permissionMode: 'full',
  },
}

const team: ServerTeam = {
  id: 'desk',
  name: 'Research desk',
  coordinatorId: 'lead',
  memberIds: ['lead', 'scout'],
  sessionKey: teamSessionKey('lead', 'desk'),
  createdAt: 1,
  updatedAt: 1,
  backend: SERVER_TEAM,
  seatKeys: { scout: seatSessionKey('scout', 'desk') },
}

const agent = (id: string, name: string, title: string | null = null): Agent => ({
  id,
  name,
  emoji: null,
  title,
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
})

const agents = [
  agent('lead', 'Lead', 'Research lead'),
  agent('scout', 'Scout'),
  agent('writer', 'Writer'),
]

const TEAM_MEMORY: TeamMemoryView = {
  rules: [
    { text: 'Workers commit once per step.', date: '2030-01-02' },
    { text: 'Report blocked work in the morning summary.', date: null },
  ],
  tokens: 120,
  cap: 600,
}

const EMPTY_MEMORY: TeamMemoryView = { rules: [], tokens: 0, cap: 600 }

function Harness({
  initial,
  agentList,
  link,
  onClose,
  onDeleted,
}: {
  initial: ServerTeam
  agentList: readonly Agent[]
  link: BotConnection
  onClose(): void
  onDeleted(): void
}) {
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const group = teams.find((candidate) => candidate.id === initial.id) ?? initial
  return (
    <TeamInfoRail
      group={group}
      agents={agentList}
      link={link}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  )
}

function setup(
  group: ServerTeam = team,
  controlsView: ControlsView = VIEW,
  agentList: readonly Agent[] = agents,
) {
  const updateTeam = vi.fn(
    async (input: {
      id: string
      name: string
      coordinatorId: string
      memberIds: readonly string[]
    }) => {
      followServerTeams([{ ...group, name: input.name, memberIds: [...input.memberIds] }])
      return { ok: true as const }
    },
  )
  const stub = {
    controls: vi.fn(async () => controlsView),
    patchSession: vi.fn(async (_sessionKey: string, patch: Record<string, unknown>) => ({
      ok: true as const,
      view: { ...controlsView, settings: { ...controlsView.settings, ...patch } },
    })),
    updateTeam,
    deleteTeam: vi.fn(async () => ({ ok: true as const })),
  }
  const store = createAssistantStore(stub as unknown as AssistantApi)
  followServerTeams([group])
  const onClose = vi.fn()
  const onDeleted = vi.fn()
  const rendered = render(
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
        <Harness
          initial={group}
          agentList={agentList}
          link={LIVE}
          onClose={onClose}
          onDeleted={onDeleted}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { stub, onClose, onDeleted, container: rendered.container }
}

function setMemory(initial: TeamMemoryView = TEAM_MEMORY) {
  let view = structuredClone(initial)
  const api = {
    read: vi.fn(async () => ({ ok: true as const, value: structuredClone(view) })),
    change: vi.fn(async (_team: string, input: Parameters<TeamMemoryApi['change']>[1]) => {
      if (input.op === 'remove') {
        view = {
          ...view,
          rules: view.rules.filter((rule) => rule.text !== input.old),
          tokens: 60,
        }
      }
      if (input.op === 'clear') view = { ...view, rules: [], tokens: 0 }
      return { ok: true as const, value: { ...view, message: 'msg-team-1' } }
    }),
  } satisfies TeamMemoryApi
  setTeamMemoryApi(api)
  return api
}

function connectedTo(features: readonly string[], teamMemory?: TeamMemoryApi) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer }, teamMemory },
    configurable: true,
    writable: true,
  })
}

async function pickModel(groupName: string, item: string) {
  const group = screen.getByRole('group', { name: groupName })
  const button = await within(group).findByRole('button', { name: /^Model and effort:/ })
  fireEvent.keyDown(button, { key: 'Enter' })
  await act(async () => undefined)
  fireEvent.click(screen.getByRole('menuitemradio', { name: item }))
  await act(async () => undefined)
}

async function openEdit() {
  fireEvent.click(screen.getByRole('button', { name: 'Edit team' }))
  return screen.findByRole('dialog', { name: 'Edit team' })
}

function selectTab(name: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name }))
}

async function openMemoryTab() {
  selectTab('Memory')
  return screen.findByRole('region', { name: 'Team memory' })
}

function confirmWord(dialog: HTMLElement, word: string) {
  const button = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(within(dialog).getByLabelText(new RegExp(`Type ${word}`, 'i')), {
    target: { value: word },
  })
  return button
}

beforeEach(() => {
  setCurrentLanguage('en')
})

afterEach(() => {
  cleanup()
  resetBotTeamsCache()
  setTeamMemoryApi(null)
  window.localStorage.clear()
  Reflect.deleteProperty(window, 'classify')
  setCurrentLanguage('en')
})

describe('TeamInfoRail', () => {
  it('opens in a read-only view with members, model pickers, and tabs', async () => {
    setup()
    await act(async () => undefined)
    expect(screen.getByRole('heading', { name: 'Research desk' })).toBeTruthy()
    expect(screen.getByText('2 bots')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete team' })).toBeNull()

    const members = screen.getByRole('tab', { name: 'Members' })
    expect(members.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Memory' })).toBeTruthy()

    const list = screen.getByRole('list', { name: /Members/ })
    const leadRow = within(list).getByText('Lead').closest('li') as HTMLElement
    expect(within(leadRow).getByText('Leader')).toBeTruthy()
    expect(within(leadRow).getByText('Research lead')).toBeTruthy()
    expect(within(list).getByText('Scout')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Model for Lead' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Model for Scout' })).toBeTruthy()
  })

  it('shows the current Claude model in each saved member picker', async () => {
    const claudeView: ControlsView = {
      ...VIEW,
      models: [
        {
          ref: '@auto/claude-opus-5-5',
          name: 'Claude Opus 5.5',
          group: 'Claude',
          provider: 'claude',
          account: 'Claude',
          short: 'Claude Opus 5.5',
          unavailable: null,
          thinkingLevels: LEVELS,
          thinkingDefault: null,
        },
        ...VIEW.models,
      ],
    }
    setup(team, claudeView)
    await act(async () => undefined)
    for (const name of ['Model for Lead', 'Model for Scout']) {
      const picker = screen.getByRole('group', { name })
      const button = await within(picker).findByRole('button', { name: /^Model and effort:/ })
      fireEvent.keyDown(button, { key: 'Enter' })
      await act(async () => undefined)
      expect(screen.getByRole('menuitemradio', { name: 'Claude Opus 5.5, Claude' })).toBeTruthy()
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      await act(async () => undefined)
    }
  })

  it('lets the leader and a member pick their own models directly', async () => {
    const { stub, onClose } = setup()
    await act(async () => undefined)

    await pickModel('Model for Lead', 'Model B')
    expect(stub.patchSession).toHaveBeenNthCalledWith(1, team.sessionKey, { model: 'acme/b' })

    await pickModel('Model for Scout', 'Model B')
    expect(stub.patchSession).toHaveBeenNthCalledWith(2, seatSessionKey('scout', 'desk'), {
      model: 'acme/b',
    })
    expect(stub.patchSession.mock.calls.some(([key]) => String(key).endsWith(':main'))).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Close team settings' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('says a member model is set on Classify Server when there is no seat', async () => {
    const { seatKeys: _seatKeys, ...older } = team
    setup(older)
    await act(async () => undefined)
    const member = screen.getByRole('group', { name: 'Model for Scout' })
    expect(
      within(member).getByText("You can set this member's model on Classify Server."),
    ).toBeTruthy()
  })

  it('opens the edit dialog from the pencil and discards changes on Cancel', async () => {
    const { stub } = setup()
    await act(async () => undefined)

    fireEvent.click(screen.getByRole('button', { name: 'Edit team' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit team' })
    const name = within(dialog).getByRole('textbox', { name: 'Name' }) as HTMLInputElement
    expect(name.value).toBe('Research desk')
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(3)
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Delete team' })).toBeTruthy()

    fireEvent.change(name, { target: { value: 'Changed' } })
    const scout = within(dialog).getByRole('checkbox', { name: /Scout/ }) as HTMLInputElement
    expect(scout.checked).toBe(true)
    fireEvent.click(scout)
    expect(scout.checked).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit team' })).toBeNull())
    expect(screen.getByRole('heading', { name: 'Research desk' })).toBeTruthy()
    expect(screen.getByText('2 bots')).toBeTruthy()
    expect(stub.updateTeam).not.toHaveBeenCalled()

    const reopened = await openEdit()
    expect(
      (within(reopened).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value,
    ).toBe('Research desk')
    expect(
      (within(reopened).getByRole('checkbox', { name: /Scout/ }) as HTMLInputElement).checked,
    ).toBe(true)
  })

  it('saves edits from the dialog and refreshes the header', async () => {
    const { stub } = setup()
    await act(async () => undefined)

    const dialog = await openEdit()
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Front desk' },
    })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Writer/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(stub.updateTeam).toHaveBeenCalledWith({
        id: 'desk',
        name: 'Front desk',
        coordinatorId: 'lead',
        memberIds: ['lead', 'scout', 'writer'],
      }),
    )
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Front desk' })).toBeTruthy())
    expect(screen.getByText('3 bots')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('reaches team deletion only through the edit dialog', async () => {
    const { stub, onDeleted } = setup()
    await act(async () => undefined)
    expect(screen.queryByRole('button', { name: 'Delete team' })).toBeNull()

    const edit = await openEdit()
    fireEvent.click(within(edit).getByRole('button', { name: 'Delete team' }))
    const confirm = await screen.findByRole('dialog', { name: 'Delete Research desk?' })
    expect(screen.queryByRole('dialog', { name: 'Edit team' })).toBeNull()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete team' }))

    await waitFor(() => expect(stub.deleteTeam).toHaveBeenCalledWith('desk'))
    expect(onDeleted).toHaveBeenCalledTimes(1)
  })

  it('shows team memory rules with dates and usage in the Memory tab', async () => {
    const api = setMemory()
    setup()
    await act(async () => undefined)

    const panel = await openMemoryTab()
    expect(await within(panel).findByText('Workers commit once per step.')).toBeTruthy()
    expect(within(panel).getByText('As of 2030-01-02')).toBeTruthy()
    expect(within(panel).getByText('Report blocked work in the morning summary.')).toBeTruthy()
    expect(within(panel).getByText('2 rules')).toBeTruthy()
    expect(within(panel).getByText('120 of 600 tokens')).toBeTruthy()
    expect(within(panel).getByRole('heading', { name: 'Team memory' })).toBeTruthy()
    expect(api.read).toHaveBeenCalledWith('desk')
  })

  it('shows the empty state in the Memory tab', async () => {
    setMemory(EMPTY_MEMORY)
    setup()
    await act(async () => undefined)

    selectTab('Memory')
    expect(await screen.findByText('No team rules yet.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('shows UpdateNeeded in the Memory tab without reading on an old server', async () => {
    const api = setMemory()
    connectedTo([], api)
    setup()
    await act(async () => undefined)

    selectTab('Memory')
    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(document.querySelector('.bot-info-section .update-needed')).toBeTruthy()
    expect(api.read).not.toHaveBeenCalled()
  })

  it('deletes one team rule after typed confirmation', async () => {
    const api = setMemory()
    setup()
    await act(async () => undefined)
    const panel = await openMemoryTab()
    const row = (await within(panel).findByText('Workers commit once per step.')).closest(
      'li',
    ) as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Delete this team rule?')).toBeTruthy()
    const button = confirmWord(dialog, 'Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(api.change).toHaveBeenCalledWith('desk', {
      op: 'remove',
      old: 'Workers commit once per step.',
    })
    expect(within(panel).queryByText('Workers commit once per step.')).toBeNull()
    expect(within(panel).getByText('Report blocked work in the morning summary.')).toBeTruthy()
  })

  it('deletes all team rules after typed confirmation', async () => {
    const api = setMemory()
    setup()
    await act(async () => undefined)
    const panel = await openMemoryTab()
    fireEvent.click(await within(panel).findByRole('button', { name: 'Delete all' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Delete all team rules?')).toBeTruthy()
    const button = confirmWord(dialog, 'Team memory')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(api.change).toHaveBeenCalledWith('desk', { op: 'clear' })
    expect(await within(panel).findByText('No team rules yet.')).toBeTruthy()
    expect(
      (within(panel).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('keeps the pencil and tabs focusable and moves to Memory with ArrowRight', async () => {
    setMemory()
    setup()
    await act(async () => undefined)

    const pencil = screen.getByRole('button', { name: 'Edit team' })
    pencil.focus()
    expect(document.activeElement).toBe(pencil)
    const members = screen.getByRole('tab', { name: 'Members' })
    const memory = screen.getByRole('tab', { name: 'Memory' })
    expect((members as HTMLButtonElement).disabled).toBe(false)
    expect((memory as HTMLButtonElement).disabled).toBe(false)
    members.focus()
    expect(document.activeElement).toBe(members)

    await act(async () => {
      fireEvent.keyDown(members, { key: 'ArrowRight' })
    })
    await waitFor(() => expect(memory.getAttribute('aria-selected')).toBe('true'))
    expect(await screen.findByText('Workers commit once per step.')).toBeTruthy()
  })

  it('shows Korean labels and the Korean empty state', async () => {
    setMemory(EMPTY_MEMORY)
    setup()
    await act(async () => {
      setCurrentLanguage('ko')
    })
    expect(screen.getByRole('tab', { name: '멤버' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '메모리' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '팀 편집' })).toBeTruthy()

    selectTab('메모리')
    expect(await screen.findByText('아직 팀 규칙이 없어요.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '팀 편집' }))
    const dialog = await screen.findByRole('dialog', { name: '팀 편집' })
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '팀 삭제' })).toBeTruthy()
  })

  it('keeps the header fixed and scrolls only the tab panel with many members', async () => {
    const manyIds = ['lead', ...Array.from({ length: 15 }, (_, index) => `m${index + 1}`)]
    const manyAgents = manyIds.map((id) =>
      agent(id, id === 'lead' ? 'Lead' : `Member ${id.slice(1)}`),
    )
    const many: ServerTeam = { ...team, memberIds: manyIds, seatKeys: {} }
    const { container } = setup(many, VIEW, manyAgents)

    const header = container.querySelector('.bot-info-rail-header')
    expect(header).toBeTruthy()
    for (const scroll of Array.from(container.querySelectorAll('.rail-scroll'))) {
      expect(scroll.contains(header)).toBe(false)
    }
    const panel = screen.getByRole('tabpanel')
    expect(panel.classList.contains('rail-scroll')).toBe(true)
    const list = within(panel).getByRole('list', { name: /Members/ })
    expect(within(list).getByText('Member 15')).toBeTruthy()
    expect(list.closest('.rail-scroll')).toBe(panel)
  })
})
