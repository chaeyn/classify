// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { MemoryApi } from '../../shared/memory'
import type { MemoryRecordsApi } from '../../shared/memoryRecords'
import { NO_OVERRIDES } from '../../shared/session-settings'
import type { TeamMemoryApi, TeamMemoryView } from '../../shared/teamMemory'
import type { TeamRoutingApi, TeamRoutingView } from '../../shared/teamRoutingAdmin'
import type { BotTeam } from '../../shared/teamModel'
import { AssistantContext } from './context'
import { createFakeMemory } from './fakeMemory'
import { createFakeMemoryRecords, setMemoryRecordsApi } from './memoryRecordsClient'
import { MemorySettings } from './MemorySettings'
import { createAssistantStore } from './store'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { setTeamMemoryApi } from './teamMemoryClient'
import { setTeamRoutingApi } from './teamRoutingClient'
import { UiProvider } from './ui'

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', FakeResizeObserver)

const PROJECT_REF = 'repo:11111111111111111111111111111111'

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
  rules: [{ text: 'Workers commit once per step.', date: '2030-01-02' }],
  tokens: 60,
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
  ],
  tokens: 30,
  cap: 600,
  max: 20,
}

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

async function renderMemory(options: { memory?: MemoryApi; api?: MemoryRecordsApi } = {}) {
  const api = options.api ?? createFakeMemoryRecords()
  setMemoryRecordsApi(api)
  const store = createAssistantStore(assistantApi())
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
  return api
}

function teamApi(): TeamMemoryApi {
  return {
    read: vi.fn(async () => ({ ok: true as const, value: structuredClone(TEAM_VIEW) })),
    change: vi.fn(async () => ({
      ok: true as const,
      value: { ...TEAM_VIEW, message: 'msg-team-1' },
    })),
  }
}

function routingApi(): TeamRoutingApi {
  return {
    read: vi.fn(async () => ({ ok: true as const, value: structuredClone(ROUTING_VIEW) })),
    change: vi.fn(async () => ({
      ok: true as const,
      value: { ...ROUTING_VIEW, message: 'msg-routing-1' },
    })),
  }
}

async function openRow(summary: string) {
  const text = await screen.findByText(summary)
  const button = text.closest('button') as HTMLButtonElement
  fireEvent.click(button)
  return button.closest('li') as HTMLElement
}

async function selectMenuOption(button: HTMLElement, option: string) {
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  const item = await screen.findByRole('menuitemradio', { name: option })
  fireEvent.click(item)
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
  setTeamMemoryApi(null)
  setTeamRoutingApi(null)
  setMemoryRecordsApi(null)
  Reflect.deleteProperty(window, 'classify')
})

describe('MemoryRecordsSettings', () => {
  it('shows structured records for the current bot with scope and status tabs', async () => {
    await renderMemory()
    expect(await screen.findByText('Staging server hostname is test-box.')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Scope' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Status' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Global' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Bot' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Team' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Project' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Pending review/ })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Facts' })).toBeNull()
    const pending = screen.getByRole('button', { name: /^Pending review/ })
    expect(within(pending).getByText('2')).toBeTruthy()
    const active = screen.getByRole('button', { name: 'Active' })
    expect(within(active).queryByText('2')).toBeNull()
    expect(screen.getByText('Pinned')).toBeTruthy()
    expect(screen.getByText('staging-host')).toBeTruthy()
    expect(screen.getByText('#staging')).toBeTruthy()
    const newButton = screen.getByRole('button', { name: 'New memory' })
    expect(newButton.getAttribute('data-variant')).toBe('primary')
    expect(screen.getByRole('region', { name: 'Files' })).toBeTruthy()
  })

  it('approves and rejects pending items with exact labels', async () => {
    const api = await renderMemory()
    const approve = vi.spyOn(api, 'approve')
    const reject = vi.spyOn(api, 'reject')
    fireEvent.click(screen.getByRole('button', { name: /^Pending review/ }))
    const row = await screen.findByText('Staging runs use the spare test account.')
    const item = row.closest('li') as HTMLElement
    fireEvent.click(within(item).getByRole('button', { name: 'Approve' }))
    expect(approve).toHaveBeenCalledWith('mem_0000000000000009')
    expect(await screen.findByText('Approved.')).toBeTruthy()
    expect(screen.queryByText('Staging runs use the spare test account.')).toBeNull()

    const second = await screen.findByText('Routine summaries go out at 09:00.')
    const secondItem = second.closest('li') as HTMLElement
    fireEvent.click(within(secondItem).getByRole('button', { name: 'Reject' }))
    expect(reject).toHaveBeenCalledWith('mem_000000000000000a')
    expect(await screen.findByText('Rejected.')).toBeTruthy()
    expect(
      await screen.findByText(
        'Nothing waiting for review. Memories written by routines and Workers wait here.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('Staging runs use the spare test account.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Active' }))
    expect(await screen.findByText('Staging runs use the spare test account.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Retired' }))
    expect(await screen.findByText('Routine summaries go out at 09:00.')).toBeTruthy()
  })

  it('opens a row and loads its detail with metadata and lineage', async () => {
    const api = await renderMemory()
    const read = vi.spyOn(api, 'read')
    const row = await openRow('Staging server hostname is test-box.')
    expect(read).toHaveBeenCalledWith('mem_0000000000000001')
    expect(
      await within(row).findByText(
        'Use test-box for staging checks. Never point staging traffic at the production host.',
      ),
    ).toBeTruthy()
    expect(within(row).getByText('Durable')).toBeTruthy()
    expect(within(row).getByText('Created')).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'Retire' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Superseded' }))
    const supersededRow = await openRow('Weekly plan draft is due Tuesday.')
    expect(within(supersededRow).getByText('Replaced by')).toBeTruthy()
    expect(within(supersededRow).getByText('mem_0000000000000003')).toBeTruthy()
    expect(within(supersededRow).queryByText('Detail')).toBeNull()
  })

  it('corrects a record inline and keeps the previous version in Superseded', async () => {
    const api = await renderMemory()
    const original = api.correct.bind(api)
    const correct = vi.spyOn(api, 'correct').mockImplementation(async (input) => {
      const result = await original(input)
      return result.ok
        ? { ...result, value: { ...result.value, warnings: ['Use an absolute date.'] } }
        : result
    })
    const row = await openRow('Weekly plan draft is due Wednesday.')
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }))
    const summary = (await within(row).findByLabelText('Summary')) as HTMLTextAreaElement
    expect(summary.value).toBe('Weekly plan draft is due Wednesday.')
    fireEvent.change(summary, { target: { value: 'Weekly plan draft is due Thursday.' } })
    const tags = within(row).getByLabelText('Tags') as HTMLInputElement
    fireEvent.change(tags, { target: { value: 'schedule, plan' } })
    const save = within(row).getByRole('button', { name: 'Save changes' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    expect(screen.queryByRole('button', { name: 'New memory' })).toBeNull()
    await act(async () => {
      fireEvent.click(save)
    })
    expect(correct).toHaveBeenCalledWith({
      id: 'mem_0000000000000003',
      summary: 'Weekly plan draft is due Thursday.',
      kind: 'preference',
      retention: 'standard',
      tags: ['schedule', 'plan'],
      pinned: false,
    })
    expect(await screen.findByText('Saved. The previous version is in Superseded.')).toBeTruthy()
    expect(screen.getByText('Use an absolute date.')).toBeTruthy()
    expect(screen.getByText('Weekly plan draft is due Thursday.')).toBeTruthy()
    expect(screen.queryByText('Weekly plan draft is due Wednesday.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Superseded' }))
    expect(await screen.findByText('Weekly plan draft is due Wednesday.')).toBeTruthy()
  })

  it('retires with a chosen reason and restores a retired record', async () => {
    const api = await renderMemory()
    const retire = vi.spyOn(api, 'retire')
    const restore = vi.spyOn(api, 'restore')
    const row = await openRow(
      'Release notes use plain words and name an owner for every blocked task.',
    )
    fireEvent.click(within(row).getByRole('button', { name: 'Retire' }))
    const reasonButton = await within(row).findByRole('button', { name: /^Reason:/ })
    await selectMenuOption(reasonButton, 'Replaced by a newer memory')
    const submit = within(row).getByRole('button', { name: 'Retire' }) as HTMLButtonElement
    await act(async () => {
      fireEvent.click(submit)
    })
    expect(retire).toHaveBeenCalledWith('mem_0000000000000002', 'superseded')
    expect(await screen.findByText('Retired.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Retired' }))
    const retiredRow = await openRow(
      'Release notes use plain words and name an owner for every blocked task.',
    )
    fireEvent.click(within(retiredRow).getByRole('button', { name: 'Restore' }))
    expect(restore).toHaveBeenCalledWith('mem_0000000000000002')
    expect(await screen.findByText('Restored.')).toBeTruthy()
    expect(
      screen.queryByText('Release notes use plain words and name an owner for every blocked task.'),
    ).toBeNull()
  })

  it('saves a new record, shows duplicates, and reports subject hints', async () => {
    const api = await renderMemory()
    const save = vi.spyOn(api, 'save')
    fireEvent.click(screen.getByRole('button', { name: 'New memory' }))
    expect(screen.queryByRole('button', { name: 'New memory' })).toBeNull()
    const saveButton = screen.getByRole('button', { name: 'Save memory' }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)
    const summary = screen.getByLabelText('Summary') as HTMLTextAreaElement
    fireEvent.change(summary, { target: { value: 'Staging server hostname is test-box.' } })
    expect(saveButton.disabled).toBe(false)
    await act(async () => {
      fireEvent.click(saveButton)
    })
    expect(await screen.findByText('Already remembered as mem_0000000000000001.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save memory' })).toBeTruthy()

    fireEvent.change(summary, { target: { value: 'Staging host uses the spare key.' } })
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'weekly-plan' } })
    fireEvent.change(screen.getByLabelText('Tags'), {
      target: { value: 'staging, deploy, staging' },
    })
    fireEvent.change(screen.getByLabelText('Detail'), { target: { value: 'Use the spare key.' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Pinned' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))
    })
    expect(save).toHaveBeenLastCalledWith({
      summary: 'Staging host uses the spare key.',
      kind: 'fact',
      retention: 'durable',
      pinned: true,
      scopeKind: 'bot',
      scopeRef: 'chief',
      subject: 'weekly-plan',
      detail: 'Use the spare key.',
      tags: ['staging', 'deploy'],
    })
    expect(await screen.findByText('Saved.')).toBeTruthy()
    expect(screen.getByText('Subject already used by mem_0000000000000003.')).toBeTruthy()
    expect(await screen.findByText('Staging host uses the spare key.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'New memory' })).toBeTruthy()
  })

  it('sends volatile expiry days and shows save warnings', async () => {
    const api = await renderMemory()
    const save = vi.spyOn(api, 'save')
    fireEvent.click(screen.getByRole('button', { name: 'New memory' }))
    fireEvent.change(screen.getByLabelText('Summary'), {
      target: { value: 'Deploy the release tomorrow.' },
    })
    await selectMenuOption(screen.getByRole('button', { name: /^Retention:/ }), 'Volatile')
    const expires = screen.getByLabelText('Expires in days') as HTMLInputElement
    expect(expires.value).toBe('7')
    fireEvent.change(expires, { target: { value: '3' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))
    })
    expect(save).toHaveBeenCalledWith({
      summary: 'Deploy the release tomorrow.',
      kind: 'fact',
      retention: 'volatile',
      pinned: false,
      scopeKind: 'bot',
      scopeRef: 'chief',
      expiresDays: 3,
    })
    expect(await screen.findByText('Saved.')).toBeTruthy()
    expect(screen.getByText('Relative time phrase: use an absolute date instead.')).toBeTruthy()
    expect(await screen.findByText('Deploy the release tomorrow.')).toBeTruthy()
  })

  it('shows distinct empty states per filter and hides Expired when none exist', async () => {
    await renderMemory({
      memory: createFakeMemory('empty'),
      api: createFakeMemoryRecords('empty'),
    })
    expect(
      await screen.findByText(
        'No active memories yet. Add one so bots recall it when a topic comes up.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Expired' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pending review' }))
    expect(
      await screen.findByText(
        'Nothing waiting for review. Memories written by routines and Workers wait here.',
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Superseded' }))
    expect(
      await screen.findByText(
        'No superseded memories. When you correct a memory, its older version stays here.',
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retired' }))
    expect(
      await screen.findByText('No retired memories. Memories you retire stay here.'),
    ).toBeTruthy()
  })

  it('loads the next page with Show more', async () => {
    await renderMemory({ api: createFakeMemoryRecords('many') })
    await screen.findByText(/Site note 1:/)
    expect(document.querySelectorAll('.memory-record-row').length).toBe(50)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await act(async () => undefined)
    expect(await screen.findByText(/Site note 65:/)).toBeTruthy()
    expect(document.querySelectorAll('.memory-record-row').length).toBe(65)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('filters project records by the project scopes reported by memory.status', async () => {
    const api = await renderMemory()
    const list = vi.spyOn(api, 'list')
    fireEvent.click(screen.getByRole('button', { name: 'Project' }))
    expect(
      await screen.findByText('Keep the old parts catalog until the new one is checked.'),
    ).toBeTruthy()
    expect(list).toHaveBeenLastCalledWith({
      status: 'active',
      limit: 50,
      scopeKind: 'project',
      scopeRef: PROJECT_REF,
    })
    expect(screen.getByRole('button', { name: `Project: ${PROJECT_REF}` })).toBeTruthy()
  })

  it('keeps team memory rules and routing rules below team records', async () => {
    seedBotTeams([TEAM])
    setTeamMemoryApi(teamApi())
    setTeamRoutingApi(routingApi())
    await renderMemory()
    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    expect(await screen.findByText('Workers commit once per finished step.')).toBeTruthy()
    const teamCard = await screen.findByRole('region', { name: 'Team memory' })
    expect(within(teamCard).getByText('Workers commit once per step.')).toBeTruthy()
    const routingCard = await screen.findByRole('region', { name: 'Routing rules' })
    expect(
      within(routingCard).getByText('Posts like "upload a beta" are answered by Classify Release'),
    ).toBeTruthy()
  })

  it('lists bot memory files below records and deletes one after typed confirmation', async () => {
    await renderMemory()
    const files = await screen.findByRole('region', { name: 'Files' })
    const row = (await within(files).findByText('Profile')).closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/Type Delete/i), {
      target: { value: 'Delete' },
    })
    const confirm = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement
    await act(async () => {
      fireEvent.click(confirm)
    })
    expect(within(files).queryByText('Profile')).toBeNull()
    expect(within(files).getAllByText('Journal').length).toBeGreaterThan(0)
  })

  it('shows a quiet error when a change fails', async () => {
    const api = createFakeMemoryRecords()
    api.approve = vi.fn(async () => ({
      ok: false as const,
      code: 'failed' as const,
      error: 'Server refused this.',
    }))
    await renderMemory({ api })
    fireEvent.click(screen.getByRole('button', { name: /^Pending review/ }))
    const row = (await screen.findByText('Staging runs use the spare test account.')).closest(
      'li',
    ) as HTMLElement
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Approve' }))
    })
    expect(await screen.findByText("Couldn't change memory: Server refused this.")).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(
      "Couldn't change memory: Server refused this.",
    )
  })

  it('falls back to the legacy facts and files view on an older server', async () => {
    await renderMemory({ api: createFakeMemoryRecords('outdated') })
    expect(await screen.findByRole('region', { name: 'Facts' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Files' })).toBeTruthy()
    expect(screen.getByText('Staging server hostname is test-box.')).toBeTruthy()
    expect(document.querySelector('.memory-filter-tabs')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New memory' })).toBeNull()
  })
})
