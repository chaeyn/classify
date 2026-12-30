// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { MODEL_APPLY_FEATURE } from '@chaeyn/classify-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { ModelApplyInput, ModelApplyResult } from '../../shared/bot-models'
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

const DISCONNECTED: BotConnection = {
  connected: false,
  status: { kind: 'off' },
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

const FOLLOWING_VIEW: ControlsView = {
  ...VIEW,
  settings: { model: null, thinkingLevel: null, permissionMode: null },
}

const OVERRIDE_VIEW: ControlsView = {
  ...VIEW,
  settings: { model: 'acme/b', thinkingLevel: 'high', permissionMode: null },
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

type SetupOptions = {
  controls?: (target: {
    agentId: string | null
    sessionKey: string | null
    refresh?: boolean
  }) => ControlsView | Promise<ControlsView>
  applyModel?: (input: ModelApplyInput) => Promise<ModelApplyResult>
  patchSession?: (
    sessionKey: string,
    patch: Record<string, unknown>,
  ) => Promise<{ ok: true; view: ControlsView } | { ok: false; error: string }>
  link?: BotConnection
}

function setup(
  group: ServerTeam = team,
  controlsView: ControlsView = VIEW,
  agentList: readonly Agent[] = agents,
  options: SetupOptions = {},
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
  const patchSession = vi.fn(async (sessionKey: string, patch: Record<string, unknown>) => {
    if (options.patchSession) return options.patchSession(sessionKey, patch)
    return {
      ok: true as const,
      view: { ...controlsView, settings: { ...controlsView.settings, ...patch } },
    }
  })
  const controls = vi.fn(
    async (target: { agentId: string | null; sessionKey: string | null; refresh?: boolean }) =>
      options.controls ? options.controls(target) : controlsView,
  )
  const stub = {
    controls,
    patchSession,
    updateTeam,
    deleteTeam: vi.fn(async () => ({ ok: true as const })),
    ...(options.applyModel ? { applyModel: options.applyModel } : {}),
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
          link={options.link ?? LIVE}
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

async function openApplyPicker() {
  const button = await waitFor(() => {
    const node = screen.getByRole('button', { name: 'Apply to all members' }) as HTMLButtonElement
    if (node.disabled) throw new Error('Apply to all members is disabled')
    return node
  })
  fireEvent.keyDown(button, { key: 'Enter' })
  await act(async () => undefined)
  return screen.getByRole('menu')
}

async function openModelsTab() {
  selectTab('Models')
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
  it('opens in a read-only view with members, tabs, and a separate Models tab', async () => {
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
    expect(screen.getByRole('tab', { name: 'Models' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Memory' })).toBeTruthy()

    const list = screen.getByRole('list', { name: /Members/ })
    const leadRow = within(list).getByText('Lead').closest('li') as HTMLElement
    expect(within(leadRow).getByText('Leader')).toBeTruthy()
    expect(within(leadRow).getByText('Research lead')).toBeTruthy()
    expect(within(list).getByText('Scout')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Model for Lead' })).toBeNull()

    await openModelsTab()
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    const scout = screen.getByRole('group', { name: 'Model for Scout' })
    expect(within(lead).getByText('Lead')).toBeTruthy()
    expect(within(lead).getByText('Leader')).toBeTruthy()
    expect(within(scout).getByText('Scout')).toBeTruthy()
    expect(within(scout).getByText('Member')).toBeTruthy()
  })

  it('lists the coordinator first even when memberIds lists a member first', async () => {
    const swapped: ServerTeam = { ...team, memberIds: ['scout', 'lead'] }
    setup(swapped)
    await act(async () => undefined)
    await openModelsTab()
    expect(
      screen
        .getAllByRole('group', { name: /^Model for / })
        .map((node) => node.getAttribute('aria-label')),
    ).toEqual(['Model for Lead', 'Model for Scout'])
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
    await openModelsTab()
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
    await openModelsTab()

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
    const { stub } = setup(older)
    await act(async () => undefined)
    await openModelsTab()
    const member = screen.getByRole('group', { name: 'Model for Scout' })
    expect(
      within(member).getByText("You can set this member's model on Classify Server."),
    ).toBeTruthy()
    expect(
      screen.getByText(
        'You can apply a model to all members only when every member has a seat on Classify Server.',
      ),
    ).toBeTruthy()
    const apply = screen.getByRole('button', { name: 'Apply to all members' }) as HTMLButtonElement
    expect(apply.disabled).toBe(true)

    await pickModel('Model for Lead', 'Model B')
    expect(stub.patchSession).toHaveBeenCalledWith(team.sessionKey, { model: 'acme/b' })
  })

  it('shows Set by team and Follows bot source badges from per-member settings', async () => {
    setup(team, VIEW, agents, {
      controls: (target) =>
        target.sessionKey === team.sessionKey ? OVERRIDE_VIEW : FOLLOWING_VIEW,
    })
    await act(async () => undefined)
    await openModelsTab()
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    const leadTrigger = await within(lead).findByRole('button', { name: /^Model and effort:/ })
    expect(leadTrigger.textContent).toBe('Model BHigh')
    expect(within(lead).getAllByText('Model B')).toHaveLength(1)
    expect(lead.querySelector('.team-info-member-model-name')).toBeNull()
    expect(lead.querySelector('.team-info-member-model-line')).toBeNull()
    expect(lead.querySelectorAll('.team-info-member-model-trigger')).toHaveLength(1)
    const leadRow = lead.querySelector('.team-info-member-model-row') as HTMLElement
    const teamBadge = leadRow.querySelector('.team-info-member-badge') as HTMLElement
    expect(teamBadge.textContent).toBe('Set by team')
    expect(teamBadge.getAttribute('data-source')).toBe('team')

    const scout = screen.getByRole('group', { name: 'Model for Scout' })
    await within(scout).findByRole('button', { name: /^Model and effort:/ })
    const scoutRow = scout.querySelector('.team-info-member-model-row') as HTMLElement
    const botBadge = scoutRow.querySelector('.team-info-member-badge') as HTMLElement
    expect(botBadge.textContent).toBe('Follows bot')
    expect(botBadge.getAttribute('data-source')).toBe('bot')
  })

  it('follows the bot model from a member picker only when an override is active', async () => {
    const { stub } = setup(team, VIEW, agents, {
      controls: (target) =>
        target.sessionKey === team.sessionKey ? OVERRIDE_VIEW : FOLLOWING_VIEW,
    })
    await act(async () => undefined)
    await openModelsTab()
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    const button = await within(lead).findByRole('button', { name: /^Model and effort:/ })
    fireEvent.keyDown(button, { key: 'Enter' })
    await act(async () => undefined)
    const follow = screen.getByRole('menuitem', { name: /^Follow bot model/ })
    expect(follow.textContent).toContain('Model A Medium')
    fireEvent.click(follow)
    await act(async () => undefined)
    expect(stub.patchSession).toHaveBeenCalledWith(team.sessionKey, {
      model: null,
      thinkingLevel: null,
    })

    const scout = screen.getByRole('group', { name: 'Model for Scout' })
    const scoutButton = await within(scout).findByRole('button', { name: /^Model and effort:/ })
    fireEvent.keyDown(scoutButton, { key: 'Enter' })
    await act(async () => undefined)
    expect(screen.queryByRole('menuitem', { name: /^Follow bot model/ })).toBeNull()
  })

  it('scopes a picker change to this member or all members after confirmation', async () => {
    connectedTo([])
    const { stub } = setup()
    await act(async () => undefined)
    await openModelsTab()

    await pickModel('Model for Lead', 'Model B')
    expect(stub.patchSession).toHaveBeenCalledTimes(1)
    expect(stub.patchSession).toHaveBeenCalledWith(team.sessionKey, { model: 'acme/b' })

    const scout = screen.getByRole('group', { name: 'Model for Scout' })
    const button = await within(scout).findByRole('button', { name: /^Model and effort:/ })
    fireEvent.keyDown(button, { key: 'Enter' })
    await act(async () => undefined)
    expect(
      screen.getByRole('menuitemradio', { name: 'This member' }).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'All members' }))
    await act(async () => undefined)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Model B' }),
    )
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(stub.patchSession).toHaveBeenCalledTimes(3))
    expect(stub.patchSession).toHaveBeenNthCalledWith(2, team.sessionKey, {
      model: 'acme/b',
      thinkingLevel: null,
    })
    expect(stub.patchSession).toHaveBeenNthCalledWith(3, seatSessionKey('scout', 'desk'), {
      model: 'acme/b',
      thinkingLevel: null,
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText('Applied to 2 members.')).toBeTruthy()
  })

  it('applies a model to all members through model.apply', async () => {
    connectedTo([MODEL_APPLY_FEATURE])
    const applyModel = vi.fn(async () => ({
      ok: true as const,
      scope: 'overrides' as const,
      changed: 2,
    }))
    setup(team, VIEW, agents, { applyModel })
    await act(async () => undefined)
    await openModelsTab()

    const menu = await openApplyPicker()
    expect(menu.querySelector('.model-picker-current')).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: /^Follow each bot’s model/ })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model B' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    expect(
      within(dialog).getByText('Every member uses Model B with Default effort from the next turn.'),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(applyModel).toHaveBeenCalledTimes(1))
    expect(applyModel).toHaveBeenCalledWith({
      scope: 'overrides',
      sessionKeys: [team.sessionKey, seatSessionKey('scout', 'desk')],
      model: 'acme/b',
      effort: null,
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    const summary = screen.getByRole('status')
    expect(within(summary).getByText('Applied to 2 members.')).toBeTruthy()
    expect(within(summary).getByText('The new model applies from the next turn.')).toBeTruthy()
  })

  it('clears all member overrides through model.apply', async () => {
    connectedTo([MODEL_APPLY_FEATURE])
    const applyModel = vi.fn(async () => ({
      ok: true as const,
      scope: 'overrides' as const,
      changed: 2,
    }))
    setup(team, VIEW, agents, { applyModel })
    await act(async () => undefined)
    await openModelsTab()

    const menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Follow each bot’s model/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Follow each bot’s model?' })
    expect(
      within(dialog).getByText('Every member follows its bot’s model again from the next turn.'),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }))
    await waitFor(() =>
      expect(applyModel).toHaveBeenCalledWith({
        scope: 'overrides',
        sessionKeys: [team.sessionKey, seatSessionKey('scout', 'desk')],
        model: null,
        effort: null,
      }),
    )
    await waitFor(() => expect(screen.getByText('Cleared for 2 members.')).toBeTruthy())
  })

  it('falls back to conversation patches when the server lacks model.apply', async () => {
    connectedTo([])
    const applyModel = vi.fn(async () => ({
      ok: true as const,
      scope: 'overrides' as const,
      changed: 2,
    }))
    const { stub } = setup(team, VIEW, agents, { applyModel })
    await act(async () => undefined)
    await openModelsTab()

    let menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model B' }))
    let dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(stub.patchSession).toHaveBeenCalledTimes(2))
    expect(stub.patchSession).toHaveBeenNthCalledWith(1, team.sessionKey, {
      model: 'acme/b',
      thinkingLevel: null,
    })
    expect(stub.patchSession).toHaveBeenNthCalledWith(2, seatSessionKey('scout', 'desk'), {
      model: 'acme/b',
      thinkingLevel: null,
    })
    expect(applyModel).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText('Applied to 2 members.')).toBeTruthy()

    menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Follow each bot’s model/ }))
    dialog = await screen.findByRole('alertdialog', { name: 'Follow each bot’s model?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(stub.patchSession).toHaveBeenCalledTimes(4))
    expect(stub.patchSession).toHaveBeenNthCalledWith(3, team.sessionKey, {
      model: null,
      thinkingLevel: null,
    })
    expect(stub.patchSession).toHaveBeenNthCalledWith(4, seatSessionKey('scout', 'desk'), {
      model: null,
      thinkingLevel: null,
    })
    expect(applyModel).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('Cleared for 2 members.')).toBeTruthy())
  })

  it('updates the apply effort draft without closing the picker and resets it on reopen', async () => {
    connectedTo([])
    const { stub } = setup()
    await act(async () => undefined)
    await openModelsTab()

    let menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Low' }))
    await act(async () => undefined)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Model B' }),
    )
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    expect(
      within(dialog).getByText('Every member uses Model B with Low effort from the next turn.'),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(stub.patchSession).toHaveBeenCalledTimes(2))
    expect(stub.patchSession).toHaveBeenNthCalledWith(1, team.sessionKey, {
      model: 'acme/b',
      thinkingLevel: 'low',
    })
    expect(stub.patchSession).toHaveBeenNthCalledWith(2, seatSessionKey('scout', 'desk'), {
      model: 'acme/b',
      thinkingLevel: 'low',
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    menu = await openApplyPicker()
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Default' }).getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('applies an effort to all members from a row scope', async () => {
    connectedTo([])
    const { stub } = setup()
    await act(async () => undefined)
    await openModelsTab()
    const scout = screen.getByRole('group', { name: 'Model for Scout' })
    const button = await within(scout).findByRole('button', { name: /^Model and effort:/ })
    fireEvent.keyDown(button, { key: 'Enter' })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'All members' }))
    await act(async () => undefined)
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Medium' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    expect(
      within(dialog).getByText('Every member uses Medium effort from the next turn.'),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(stub.patchSession).toHaveBeenCalledTimes(2))
    expect(stub.patchSession).toHaveBeenNthCalledWith(1, team.sessionKey, {
      thinkingLevel: 'medium',
    })
    expect(stub.patchSession).toHaveBeenNthCalledWith(2, seatSessionKey('scout', 'desk'), {
      thinkingLevel: 'medium',
    })
    await waitFor(() => expect(screen.getByText('Updated 2 members.')).toBeTruthy())
  })

  it('shows failed members and retries only the failed one in sequential fallback', async () => {
    connectedTo([])
    let failSeat = true
    const patchSession = vi.fn(async (sessionKey: string, patch: Record<string, unknown>) => {
      if (sessionKey === seatSessionKey('scout', 'desk') && failSeat) {
        return { ok: false as const, error: 'Save failed.' }
      }
      return {
        ok: true as const,
        view: { ...VIEW, settings: { ...VIEW.settings, ...patch } },
      }
    })
    setup(team, VIEW, agents, { patchSession })
    await act(async () => undefined)
    await openModelsTab()

    const menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model B' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() =>
      expect(screen.getByText('Scout could not change. Save failed.')).toBeTruthy(),
    )
    expect(screen.getByText('Applied to 1 member.')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()

    failSeat = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByText('Applied to 2 members.')).toBeTruthy())
    expect(screen.queryByText('Scout could not change. Save failed.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(patchSession).toHaveBeenCalledTimes(3)
    expect(patchSession).toHaveBeenNthCalledWith(3, seatSessionKey('scout', 'desk'), {
      model: 'acme/b',
      thinkingLevel: null,
    })
  })

  it('shows an atomic failure inline, retries through model.apply, and disables Retry while pending', async () => {
    connectedTo([MODEL_APPLY_FEATURE])
    const resolvers: ((value: ModelApplyResult) => void)[] = []
    let calls = 0
    const applyModel = vi.fn(async () => {
      calls += 1
      if (calls === 1) return { ok: false as const, error: 'Server refused.' }
      return new Promise<ModelApplyResult>((resolve) => {
        resolvers.push(resolve)
      })
    })
    setup(team, VIEW, agents, { applyModel })
    await act(async () => undefined)
    await openModelsTab()

    const menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model B' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() =>
      expect(screen.getByText('Lead could not change. Server refused.')).toBeTruthy(),
    )
    expect(screen.getByText('Scout could not change. Server refused.')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(applyModel).toHaveBeenCalledTimes(2))
    const retry = screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement
    expect(retry.disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'Apply to all members' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.click(retry)
    expect(applyModel).toHaveBeenCalledTimes(2)

    resolvers[0]?.({ ok: true, scope: 'overrides', changed: 2 })
    await waitFor(() => expect(screen.getByText('Applied to 2 members.')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.queryByText('Lead could not change. Server refused.')).toBeNull()
  })

  it('disables the confirm dialog and Apply while a bulk write is pending', async () => {
    connectedTo([MODEL_APPLY_FEATURE])
    const resolvers: ((value: ModelApplyResult) => void)[] = []
    const applyModel = vi.fn(
      () =>
        new Promise<ModelApplyResult>((resolve) => {
          resolvers.push(resolve)
        }),
    )
    setup(team, VIEW, agents, { applyModel })
    await act(async () => undefined)
    await openModelsTab()

    const menu = await openApplyPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model B' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Apply to all members?' })
    const confirmButton = within(dialog).getByRole('button', {
      name: 'Apply',
    }) as HTMLButtonElement
    fireEvent.click(confirmButton)
    await waitFor(() => expect(applyModel).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(confirmButton.disabled).toBe(true))
    const cancelButton = within(dialog).getByRole('button', {
      name: 'Cancel',
    }) as HTMLButtonElement
    expect(cancelButton.disabled).toBe(true)
    expect(
      (
        screen.getByRole('button', {
          name: 'Apply to all members',
          hidden: true,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
    fireEvent.click(confirmButton)
    expect(applyModel).toHaveBeenCalledTimes(1)

    resolvers[0]?.({ ok: true, scope: 'overrides', changed: 2 })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(screen.getByText('Applied to 2 members.')).toBeTruthy())
  })

  it('shows a per-member change error inline', async () => {
    setup(team, VIEW, agents, {
      patchSession: vi.fn(async () => ({ ok: false as const, error: 'Save refused.' })),
    })
    await act(async () => undefined)
    await openModelsTab()
    await pickModel('Model for Lead', 'Model B')
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    expect(within(lead).getByRole('alert').textContent).toBe(
      'Could not change this chat: Save refused.',
    )
  })

  it('shows a load failure with Retry and loads again on Retry', async () => {
    let failed = false
    const { stub } = setup(team, VIEW, agents, {
      controls: (target) => {
        if (target.sessionKey === team.sessionKey && !failed) {
          failed = true
          throw new Error('Server down')
        }
        return VIEW
      },
    })
    await act(async () => undefined)
    await openModelsTab()
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    expect((await within(lead).findByRole('alert')).textContent).toBe('Server down')
    fireEvent.click(within(lead).getByRole('button', { name: 'Retry' }))
    expect(await within(lead).findByRole('button', { name: /^Model and effort:/ })).toBeTruthy()
    expect(stub.controls).toHaveBeenCalledWith({
      agentId: 'lead',
      sessionKey: team.sessionKey,
      refresh: true,
    })
  })

  it('shows Loading models… while the controls load', async () => {
    setup(team, VIEW, agents, {
      controls: (target) =>
        target.sessionKey === team.sessionKey
          ? new Promise<ControlsView>(() => undefined)
          : FOLLOWING_VIEW,
    })
    await act(async () => undefined)
    await openModelsTab()
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    expect(within(lead).getByText('Loading models…')).toBeTruthy()
    expect(within(lead).queryByRole('button', { name: /^Model and effort:/ })).toBeNull()
  })

  it('disables model editing while disconnected', async () => {
    setup(team, VIEW, agents, { link: DISCONNECTED })
    await act(async () => undefined)
    await openModelsTab()
    const lead = screen.getByRole('group', { name: 'Model for Lead' })
    const chip = within(lead).getByRole('button', {
      name: /Connect to Classify Server to change this\.$/,
    })
    expect(chip.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(chip, { key: 'Enter' })
    fireEvent.click(chip)
    await act(async () => undefined)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(
      (screen.getByRole('button', { name: 'Apply to all members' }) as HTMLButtonElement).disabled,
    ).toBe(true)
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
    const models = screen.getByRole('tab', { name: 'Models' })
    const memory = screen.getByRole('tab', { name: 'Memory' })
    expect((members as HTMLButtonElement).disabled).toBe(false)
    expect((models as HTMLButtonElement).disabled).toBe(false)
    expect((memory as HTMLButtonElement).disabled).toBe(false)
    members.focus()
    expect(document.activeElement).toBe(members)

    await act(async () => {
      fireEvent.keyDown(members, { key: 'ArrowRight' })
    })
    await waitFor(() => expect(models.getAttribute('aria-selected')).toBe('true'))
    await act(async () => {
      fireEvent.keyDown(models, { key: 'ArrowRight' })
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
    expect(screen.getByRole('tab', { name: '모델' })).toBeTruthy()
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

  it('shows Korean labels for the Models tab, confirm dialog, and summary', async () => {
    connectedTo([MODEL_APPLY_FEATURE])
    const applyModel = vi.fn(async () => ({
      ok: true as const,
      scope: 'overrides' as const,
      changed: 2,
    }))
    setup(team, VIEW, agents, { applyModel })
    await act(async () => {
      setCurrentLanguage('ko')
    })
    selectTab('모델')
    await act(async () => undefined)

    const button = await waitFor(() => {
      const node = screen.getByRole('button', { name: '모든 멤버에 적용' }) as HTMLButtonElement
      if (node.disabled) throw new Error('apply disabled')
      return node
    })
    fireEvent.keyDown(button, { key: 'Enter' })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    const dialog = await screen.findByRole('alertdialog', { name: '모든 멤버에 적용할까요?' })
    expect(
      within(dialog).getByText('모든 멤버가 다음 턴부터 Model B 모델을 기본값 추론 수준으로 써요.'),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '적용' }))
    await waitFor(() => expect(screen.getByText('멤버 2명에게 적용했어요.')).toBeTruthy())
    expect(screen.getByText('새 모델은 다음 턴부터 적용돼요.')).toBeTruthy()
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
