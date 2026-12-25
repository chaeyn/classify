// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { MemoryApi } from '../../shared/memory'
import { NO_OVERRIDES } from '../../shared/session-settings'
import type { TeamMemoryApi, TeamMemoryView } from '../../shared/teamMemory'
import type { TeamRoutingApi, TeamRoutingView } from '../../shared/teamRoutingAdmin'
import type { BotTeam } from '../../shared/teamModel'
import { AssistantContext } from './context'
import { createFakeMemory } from './fakeMemory'
import { MemorySettings } from './MemorySettings'
import { createAssistantStore } from './store'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { setTeamMemoryApi } from './teamMemoryClient'
import { setTeamRoutingApi } from './teamRoutingClient'
import { UiProvider } from './ui'

const TEAM: BotTeam = {
  id: 'design-review',
  name: 'Design review',
  coordinatorId: 'chief',
  memberIds: ['chief', 'research'],
  sessionKey: 'agent:chief:group-design-review',
  createdAt: 1,
  updatedAt: 1,
}

const TEAM_VIEW: TeamMemoryView = {
  rules: [
    { text: 'Workers commit once per step.', date: '2030-01-02' },
    { text: 'Report blocked work in the morning summary.', date: null },
  ],
  tokens: 120,
  cap: 600,
}

const ROUTING_VIEW: TeamRoutingView = {
  rules: [
    {
      text: 'Posts like "upload a beta" are answered by Classify Release',
      about: 'upload a beta',
      bot: 'classify-release',
      learned: true,
      active: true,
      date: '2030-01-02',
    },
    {
      text: 'Posts like "invoice questions" are answered by Ada',
      about: 'invoice questions',
      bot: 'ada',
      learned: false,
      active: true,
      date: '2030-01-03',
    },
    {
      text: 'Posts like "old bot reports" are answered by Retired bot',
      about: 'old bot reports',
      bot: 'retired-bot',
      learned: false,
      active: false,
      date: '2030-01-04',
    },
  ],
  tokens: 84,
  cap: 600,
  max: 20,
}

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
}

function teamApi(
  initial: TeamMemoryView = TEAM_VIEW,
  change?: TeamMemoryApi['change'],
): TeamMemoryApi {
  let view = structuredClone(initial)
  const api = {
    read: vi.fn(async () => ({ ok: true as const, value: structuredClone(view) })),
    change: vi.fn(
      change ??
        (async (_team, input) => {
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
    ),
  } satisfies TeamMemoryApi
  setTeamMemoryApi(api)
  return api
}

function routingApi(
  initial: TeamRoutingView = ROUTING_VIEW,
  change?: TeamRoutingApi['change'],
): TeamRoutingApi {
  let view = structuredClone(initial)
  const api = {
    read: vi.fn(async () => ({ ok: true as const, value: structuredClone(view) })),
    change: vi.fn(
      change ??
        (async (_team, input) => {
          if (input.op === 'remove') {
            view = {
              ...view,
              rules: view.rules.filter((rule) => rule.text !== input.old),
              tokens: 56,
            }
          }
          if (input.op === 'clear') view = { ...view, rules: [], tokens: 0 }
          return { ok: true as const, value: { ...view, message: 'msg-team-routing-1' } }
        }),
    ),
  } satisfies TeamRoutingApi
  setTeamRoutingApi(api)
  return api
}

async function openTeam(value: string) {
  const picker = await screen.findByRole('button', { name: /^Bot or team:/ })
  fireEvent.pointerDown(picker, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  return screen.findByRole('menuitemradio', { name: value })
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
  setTeamMemoryApi(null)
  setTeamRoutingApi(null)
  Reflect.deleteProperty(window, 'classify')
})

function assistantApi(agent: Partial<Agent> = {}): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({
      index: {
        server: { kind: 'connected' as const },
        agents: [
          {
            id: 'chief',
            name: 'Chief',
            emoji: null,
            title: null,
            isDefault: true,
            status: 'idle' as const,
            unread: 0,
            activity: null,
            ...agent,
          },
        ],
        sessions: [],
        routines: [],
      },
      runs: [],
      subagents: [],
    })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(async () => ({
      models: [],
      settings: NO_OVERRIDES,
      defaults: {
        model: null,
        thinkingLevel: null,
        thinkingLevels: [],
        permissionMode: null,
      },
    })),
    patchSession: vi.fn(async () => ({
      ok: true as const,
      view: {
        models: [],
        settings: NO_OVERRIDES,
        defaults: {
          model: null,
          thinkingLevel: null,
          thinkingLevels: [],
          permissionMode: null,
        },
      },
    })),
    subscribe: vi.fn(() => () => undefined),
  }
}

async function renderMemorySettings(options: { agent?: Partial<Agent>; memory?: MemoryApi } = {}) {
  const store = createAssistantStore(assistantApi(options.agent))
  store.start()
  await act(async () => {
    await Promise.resolve()
  })
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: options.memory ?? createFakeMemory(),
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <MemorySettings />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await act(async () => undefined)
}

async function confirmDialog(word: string) {
  const dialog = await screen.findByRole('dialog')
  const button = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(within(dialog).getByLabelText(new RegExp(`Type ${word}`, 'i')), {
    target: { value: word },
  })
  return { dialog, button }
}

describe('MemorySettings', () => {
  it('shows facts and files in plain words with one bot picker', async () => {
    await renderMemorySettings()
    expect(await screen.findByText('Staging server hostname is test-box.')).toBeTruthy()
    expect(screen.getByText('As of 2030-01-01')).toBeTruthy()
    expect(screen.getByText('Weekly plan draft is due Wednesday.')).toBeTruthy()
    const files = screen.getByRole('region', { name: 'Files' })
    expect(within(files).getByText('Profile')).toBeTruthy()
    expect(within(files).getAllByText('Journal').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /^Bot or team:/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Memory type:/ })).toBeNull()
    expect(screen.queryByText('Retention')).toBeNull()
    expect(screen.queryByText('Cleanup thresholds')).toBeNull()
    expect(screen.queryByText('History')).toBeNull()
    expect(document.querySelector('select')).toBeNull()
  })

  it('deletes one fact after typed confirmation', async () => {
    const memory = createFakeMemory()
    await renderMemorySettings({ memory })
    const facts = screen.getByRole('region', { name: 'Facts' })
    const row = (await within(facts).findByText('Staging server hostname is test-box.')).closest(
      'li',
    ) as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { button } = await confirmDialog('Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(within(facts).queryByText('Staging server hostname is test-box.')).toBeNull()
    expect(within(facts).getByText('Weekly plan draft is due Wednesday.')).toBeTruthy()
    const file = await memory.read('chief', 'MEMORY.md')
    if ('error' in file) throw new Error(file.error)
    expect(file.content).not.toContain('Staging server hostname is test-box.')
    expect(file.content).toContain('Weekly plan draft is due Wednesday.')
  })

  it('deletes one file after typed confirmation', async () => {
    await renderMemorySettings()
    const files = screen.getByRole('region', { name: 'Files' })
    const row = (await within(files).findByText('Profile')).closest('li') as HTMLElement
    expect(within(row).getByText(/USER\.md/)).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { dialog, button } = await confirmDialog('Delete')
    expect(within(dialog).getByText('USER.md', { selector: 'code' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(button)
    })
    expect(within(files).queryByText('Profile')).toBeNull()
    expect(within(files).getAllByText('Journal').length).toBeGreaterThan(0)
  })

  it('deletes all facts after typed confirmation', async () => {
    await renderMemorySettings()
    const facts = screen.getByRole('region', { name: 'Facts' })
    fireEvent.click(within(facts).getByRole('button', { name: 'Delete all' }))
    const { button } = await confirmDialog('Facts')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(await within(facts).findByText('No memory items yet.')).toBeTruthy()
    expect(
      (within(facts).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('deletes all memory files after typed confirmation', async () => {
    await renderMemorySettings()
    const files = screen.getByRole('region', { name: 'Files' })
    fireEvent.click(within(files).getByRole('button', { name: 'Delete all' }))
    const { button } = await confirmDialog('Files')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(await within(files).findByText('No files yet.')).toBeTruthy()
    expect(
      (within(files).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('shows empty states and keeps Delete all off with no memory', async () => {
    await renderMemorySettings({ memory: createFakeMemory('empty') })
    expect(await screen.findByText('No memory items yet.')).toBeTruthy()
    expect(screen.getByText('No files yet.')).toBeTruthy()
    const facts = screen.getByRole('region', { name: 'Facts' })
    const files = screen.getByRole('region', { name: 'Files' })
    expect(
      (within(facts).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (within(files).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('hides delete controls and explains why when memory is read-only', async () => {
    const memory = createFakeMemory()
    memory.load = vi.fn(async (agentId) => {
      const snapshot = await createFakeMemory().load(agentId)
      if ('error' in snapshot) return snapshot
      return { ...snapshot, access: { canWrite: false as const, reason: 'Memory is read-only.' } }
    })
    await renderMemorySettings({ memory })
    expect(await screen.findByText('Memory is read-only.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete all' })).toBeNull()
  })

  it('lists bots and teams in the picker and shows team memory instead of bot cards', async () => {
    seedBotTeams([TEAM])
    teamApi()
    routingApi()
    await renderMemorySettings()
    fireEvent.pointerDown(screen.getByRole('button', { name: /^Bot or team:/ }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    })
    expect(await screen.findByRole('menuitemradio', { name: 'Chief, Bots' })).toBeTruthy()
    expect(screen.getByText('Bots')).toBeTruthy()
    expect(screen.getByText('Teams')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Design review, Teams' }))

    const card = await screen.findByRole('region', { name: 'Team memory' })
    expect(within(card).getByText('Workers commit once per step.')).toBeTruthy()
    expect(within(card).getByText('As of 2030-01-02')).toBeTruthy()
    expect(within(card).getByText('Report blocked work in the morning summary.')).toBeTruthy()
    expect(within(card).getByText('2 rules')).toBeTruthy()
    expect(within(card).getByText('120 of 600 tokens')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Bot or team: Design review' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Facts' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Files' })).toBeNull()
  })

  it('deletes one team rule after typed confirmation', async () => {
    seedBotTeams([TEAM])
    const api = teamApi()
    routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Team memory' })
    const row = (await within(card).findByText('Workers commit once per step.')).closest(
      'li',
    ) as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { button } = await confirmDialog('Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(api.change).toHaveBeenCalledWith('design-review', {
      op: 'remove',
      old: 'Workers commit once per step.',
    })
    expect(within(card).queryByText('Workers commit once per step.')).toBeNull()
    expect(within(card).getByText('Report blocked work in the morning summary.')).toBeTruthy()
  })

  it('deletes all team rules after typed confirmation', async () => {
    seedBotTeams([TEAM])
    const api = teamApi()
    routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Team memory' })
    fireEvent.click(within(card).getByRole('button', { name: 'Delete all' }))
    const { button } = await confirmDialog('Team memory')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(api.change).toHaveBeenCalledWith('design-review', { op: 'clear' })
    expect(await within(card).findByText('No team rules yet.')).toBeTruthy()
    expect(
      (within(card).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('warns when team memory is over the token cap', async () => {
    seedBotTeams([TEAM])
    teamApi({ rules: TEAM_VIEW.rules, tokens: 676, cap: 600 })
    routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Team memory' })
    expect(within(card).getByText('676 of 600 tokens')).toBeTruthy()
    expect(
      within(card).getByText('Over the 600-token limit. Members use the newest rules that fit.'),
    ).toBeTruthy()
  })

  it('shows UpdateNeeded in place of the team card on an old server', async () => {
    connectedTo([])
    seedBotTeams([TEAM])
    const api = teamApi()
    const routing = routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = document.querySelector('.memory-team-group') as HTMLElement
    expect(
      await within(card).findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(card.querySelector('.update-needed')).toBeTruthy()
    expect(api.read).not.toHaveBeenCalled()
    const routingCard = document.querySelector('.memory-routing-group') as HTMLElement
    expect(
      within(routingCard).getByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(routingCard.querySelector('.update-needed')).toBeTruthy()
    expect(routing.read).not.toHaveBeenCalled()
  })

  it('reports a failed team rule change and keeps the rule', async () => {
    seedBotTeams([TEAM])
    teamApi(TEAM_VIEW, async () => ({
      ok: false,
      code: 'conflict',
      error: 'This rule changed since.',
    }))
    routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Team memory' })
    const row = (await within(card).findByText('Workers commit once per step.')).closest(
      'li',
    ) as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { button } = await confirmDialog('Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(
      await within(card).findByText("Couldn't change team memory: This rule changed since."),
    ).toBeTruthy()
    expect(within(card).getByText('Workers commit once per step.')).toBeTruthy()
  })

  it('shows the routing rules card after team memory with dates and labels', async () => {
    seedBotTeams([TEAM])
    teamApi()
    routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const memoryCard = await screen.findByRole('region', { name: 'Team memory' })
    const routingCard = await screen.findByRole('region', { name: 'Routing rules' })
    expect(
      memoryCard.compareDocumentPosition(routingCard) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      within(routingCard).getByText(
        'Rules that decide which bot answers a similar post in Design review.',
      ),
    ).toBeTruthy()
    expect(
      within(routingCard).getByText('Posts like "upload a beta" are answered by Classify Release'),
    ).toBeTruthy()
    expect(within(routingCard).getByText('As of 2030-01-02')).toBeTruthy()
    expect(within(routingCard).getByText('Learned')).toBeTruthy()
    expect(
      within(routingCard).getByText('Posts like "invoice questions" are answered by Ada'),
    ).toBeTruthy()
    expect(within(routingCard).getByText('As of 2030-01-03')).toBeTruthy()
    expect(
      within(routingCard).getByText('Posts like "old bot reports" are answered by Retired bot'),
    ).toBeTruthy()
    expect(within(routingCard).getByText('As of 2030-01-04')).toBeTruthy()
    expect(within(routingCard).getByText('Not used')).toBeTruthy()
    expect(within(routingCard).getByText('3 rules')).toBeTruthy()
    expect(within(routingCard).getByText('84 of 600 tokens')).toBeTruthy()
  })

  it('deletes one routing rule after typed confirmation', async () => {
    seedBotTeams([TEAM])
    teamApi()
    const api = routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Routing rules' })
    const row = (
      await within(card).findByText('Posts like "upload a beta" are answered by Classify Release')
    ).closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Delete this routing rule?')).toBeTruthy()
    const { button } = await confirmDialog('Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(api.change).toHaveBeenCalledWith('design-review', {
      op: 'remove',
      old: 'Posts like "upload a beta" are answered by Classify Release',
    })
    expect(
      within(card).queryByText('Posts like "upload a beta" are answered by Classify Release'),
    ).toBeNull()
    expect(
      within(card).getByText('Posts like "invoice questions" are answered by Ada'),
    ).toBeTruthy()
  })

  it('deletes all routing rules after typed confirmation', async () => {
    seedBotTeams([TEAM])
    teamApi()
    const api = routingApi()
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Routing rules' })
    fireEvent.click(within(card).getByRole('button', { name: 'Delete all' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Delete all routing rules?')).toBeTruthy()
    const { button } = await confirmDialog('Routing rules')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(api.change).toHaveBeenCalledWith('design-review', { op: 'clear' })
    expect(
      await within(card).findByText(
        'No routing rules yet. Classify adds one when you let another bot answer.',
      ),
    ).toBeTruthy()
    expect(
      (within(card).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('shows the routing empty state with zero of the token cap', async () => {
    seedBotTeams([TEAM])
    teamApi()
    routingApi({ ...ROUTING_VIEW, rules: [], tokens: 0 })
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Routing rules' })
    expect(
      within(card).getByText(
        'No routing rules yet. Classify adds one when you let another bot answer.',
      ),
    ).toBeTruthy()
    expect(within(card).getByText('0 rules')).toBeTruthy()
    expect(within(card).getByText('0 of 600 tokens')).toBeTruthy()
    expect(
      (within(card).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('reports a failed routing rule change and keeps the rule', async () => {
    seedBotTeams([TEAM])
    teamApi()
    routingApi(ROUTING_VIEW, async () => ({
      ok: false,
      code: 'conflict',
      error: 'This rule changed since.',
    }))
    await renderMemorySettings()
    fireEvent.click(await openTeam('Design review, Teams'))
    const card = await screen.findByRole('region', { name: 'Routing rules' })
    const row = (
      await within(card).findByText('Posts like "upload a beta" are answered by Classify Release')
    ).closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { button } = await confirmDialog('Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(
      await within(card).findByText("Couldn't change routing rules: This rule changed since."),
    ).toBeTruthy()
    expect(
      within(card).getByText('Posts like "upload a beta" are answered by Classify Release'),
    ).toBeTruthy()
  })
})
