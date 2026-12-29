// @vitest-environment jsdom
import type { TaskPatch } from '@chaeyn/classify-protocol'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import type {
  ClassifyServerApi,
  ClassifyServerStatus,
  ClassifyServerView,
} from '../../shared/connection'
import {
  NO_OVERRIDES,
  type Choice,
  type ControlsView,
  type ModelOption,
} from '../../shared/session-settings'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import type { TaskModelsApi } from '../../shared/task-models'
import { AccountSettings } from './AccountSettings'
import { AssistantContext } from './context'
import { createFakeSubscriptions } from './fakeSubscriptions'
import { createFakeTaskModels } from './fakeTaskModels'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const LEVELS: Choice[] = ['low', 'medium', 'high'].map((id) => ({ id, label: id }))

const MODELS: ModelOption[] = [
  {
    ref: '@auto/claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5',
    short: 'Claude Sonnet 5.5',
    group: 'Claude',
    provider: 'claude',
    account: 'Claude Pro',
    accountIdentity: 'person@example.com',
    unavailable: null,
    thinkingLevels: LEVELS,
    thinkingDefault: null,
    status: 'current',
    isNew: true,
    contextWindow: 200000,
    images: true,
    tools: true,
    pricing: { input: 3, output: 15 },
    family: 'claude',
    description: 'Balanced model for coding and writing.',
    releasedAt: '2026-10-01T00:00:00.000Z',
  },
  {
    ref: '@auto/gpt-5',
    name: 'GPT-5',
    short: 'GPT-5',
    group: 'ChatGPT',
    provider: 'chatgpt',
    account: 'Work key',
    accountIdentity: 'work@example.com',
    unavailable: null,
    thinkingLevels: [{ id: 'low', label: 'low' }],
    thinkingDefault: null,
    status: 'current',
    contextWindow: 128000,
    images: false,
    tools: true,
    pricing: { input: 1, output: 4 },
    family: 'gpt',
    releasedAt: '2026-06-01T00:00:00.000Z',
  },
  {
    ref: '@auto/claude-opus-4-6',
    name: 'Claude Opus 4.6',
    short: 'Claude Opus 4.6',
    group: 'Claude',
    provider: 'claude',
    account: 'Claude Pro',
    unavailable: null,
    thinkingLevels: [],
    thinkingDefault: null,
    status: 'legacy',
  },
  {
    ref: '@auto/offline-model',
    name: 'Offline Model',
    short: 'Offline Model',
    group: 'Offline',
    provider: 'openai-compatible',
    account: 'Work key',
    unavailable: 'Signed out',
    thinkingLevels: [],
    thinkingDefault: null,
  },
]

function controlsView(overrides: Partial<ControlsView> = {}): ControlsView {
  return {
    models: MODELS,
    settings: NO_OVERRIDES,
    defaults: {
      model: null,
      thinkingLevel: null,
      thinkingLevels: [],
      permissionMode: null,
    },
    ...overrides,
  }
}

function baseIndex(server: ClassifyServerStatus): AssistantIndex {
  return {
    server,
    agents: [
      {
        id: 'chief',
        name: 'Chief',
        emoji: null,
        title: null,
        isDefault: true,
        status: 'idle',
        unread: 0,
        activity: null,
      },
    ],
    sessions: [],
    routines: [],
  }
}

function stubAssistantApi(
  server: ClassifyServerStatus,
  overrides: Partial<AssistantApi> = {},
): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index: baseIndex(server), runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(async () => controlsView()),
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
  }
}

function watchedTaskModels(variant: string) {
  const fake = createFakeTaskModels(variant)
  const update = vi.fn((patch: TaskPatch) => fake.api.update(patch))
  return {
    api: { ...fake.api, update } as TaskModelsApi,
    update,
  }
}

async function mount(
  options: {
    server?: ClassifyServerStatus
    api?: Partial<AssistantApi>
    taskModels?: TaskModelsApi
    subscriptions?: SubscriptionsApi
  } = {},
) {
  const server = options.server ?? { kind: 'connected' as const }
  const store = createAssistantStore(stubAssistantApi(server, options.api))
  store.start()
  const taskModels = options.taskModels ?? createFakeTaskModels('ready').api
  const subscriptions = options.subscriptions ?? createFakeSubscriptions()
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
        subscriptions,
        taskModels,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <AccountSettings />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { store, subscriptions, taskModels }
}

function setServerFeatures(features: readonly string[]) {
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

async function directoryRegion() {
  return await screen.findByRole('region', { name: 'Model directory' })
}

describe('Settings models directory', () => {
  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'classify')
  })

  it('shows connected provider sections and opens Connect from a row and Connect button', async () => {
    await mount()
    const directory = await directoryRegion()
    const claude = await within(directory).findByRole('button', {
      name: 'Claude, 2 models, Connected',
    })
    expect(
      within(directory).getByRole('button', { name: 'ChatGPT, 1 model, Connected' }),
    ).toBeTruthy()
    expect(
      within(directory).getByRole('button', { name: 'Offline, 1 model, Signed out' }),
    ).toBeTruthy()
    expect(within(directory).getByText('Models run on Classify Server.')).toBeTruthy()

    fireEvent.click(claude)
    expect(await screen.findByRole('dialog', { name: 'Connect a provider' })).toBeTruthy()

    cleanup()
    await mount()
    const second = await directoryRegion()
    const connect = await within(second).findByRole('button', { name: 'Connect' })
    fireEvent.click(connect)
    expect(await screen.findByRole('dialog', { name: 'Connect a provider' })).toBeTruthy()
  })

  it('searches, counts, clears, and reports no matches', async () => {
    await mount()
    const directory = await directoryRegion()
    const search = await within(directory).findByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'gpt' } })
    expect(within(directory).getByRole('status').textContent).toBe('1 model found')
    const results = directory.querySelector('.models-directory-results')
    if (!(results instanceof HTMLElement)) throw new Error('no results')
    expect(within(results).getByText('GPT-5')).toBeTruthy()
    expect(within(results).getByText('gpt-5')).toBeTruthy()
    expect(within(results).queryByText('Claude Sonnet 5.5')).toBeNull()
    expect(results.querySelector('.provider-mark')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'work@example.com' } })
    expect(within(directory).getByRole('status').textContent).toBe('1 model found')
    expect(within(directory).getByText('GPT-5')).toBeTruthy()

    fireEvent.change(search, { target: { value: '200000' } })
    expect(within(directory).getByRole('status').textContent).toBe('1 model found')
    expect(within(directory).getByText('Claude Sonnet 5.5')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'high' } })
    expect(within(directory).getByRole('status').textContent).toBe('1 model found')
    expect(within(directory).getByText('Claude Sonnet 5.5')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'claude' } })
    expect(within(directory).getByRole('status').textContent).toBe('2 models found')
    const claudeGroup = within(directory).getByRole('group', { name: 'Claude' })
    expect(within(claudeGroup).getAllByRole('listitem')).toHaveLength(2)

    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(within(directory).getByRole('status').textContent).toBe('No models match "zzz".')
    expect(directory.querySelector('.models-directory-results')).toBeNull()

    fireEvent.click(within(directory).getByRole('button', { name: 'Clear search' }))
    expect((search as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(
      within(directory).getByRole('button', { name: 'Claude, 2 models, Connected' }),
    ).toBeTruthy()
  })

  it('shows metadata badges and New/Legacy only where the server allows', async () => {
    await mount()
    const directory = await directoryRegion()
    const search = await within(directory).findByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'claude-sonnet' } })
    const row = directory.querySelector(".models-directory-row[data-model='claude-sonnet-5-5']")
    if (!(row instanceof HTMLElement)) throw new Error('no Sonnet row')
    expect(row.querySelector('.model-new-badge')?.textContent).toBe('New')
    expect(row.querySelector('.model-legacy-badge')).toBeNull()
    const chips = [...row.querySelectorAll('.model-meta-chip')].map((chip) => chip.textContent)
    expect(chips).toEqual([
      'Context 200K',
      'Images',
      'Tools',
      '$3 / $15 per million tokens',
      'claude',
      'Released Oct 2026',
      'Reasoning',
    ])
    expect(row.querySelector('.choice-detail')?.textContent).toBe(
      'Balanced model for coding and writing.',
    )

    fireEvent.change(search, { target: { value: 'opus' } })
    const legacy = directory.querySelector(".models-directory-row[data-model='claude-opus-4-6']")
    if (!(legacy instanceof HTMLElement)) throw new Error('no legacy row')
    expect(legacy.querySelector('.model-legacy-badge')?.textContent).toBe('Legacy')
    expect(legacy.querySelector('.model-new-badge')).toBeNull()
  })

  it('hides metadata badges on older servers while keeping reasoning and Legacy', async () => {
    setServerFeatures([])
    await mount()
    const directory = await directoryRegion()
    const search = await within(directory).findByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'claude-sonnet' } })
    const row = directory.querySelector(".models-directory-row[data-model='claude-sonnet-5-5']")
    if (!(row instanceof HTMLElement)) throw new Error('no Sonnet row')
    expect(row.querySelector('.model-new-badge')).toBeNull()
    expect(row.querySelector('.choice-detail')).toBeNull()
    expect([...row.querySelectorAll('.model-meta-chip')].map((chip) => chip.textContent)).toEqual([
      'Reasoning',
    ])

    fireEvent.change(search, { target: { value: 'opus' } })
    const legacy = directory.querySelector(".models-directory-row[data-model='claude-opus-4-6']")
    expect(legacy?.querySelector('.model-legacy-badge')?.textContent).toBe('Legacy')
  })

  it('shows offline, loading, empty, and error states', async () => {
    await mount({ server: { kind: 'off' } })
    const offline = await directoryRegion()
    expect(
      await within(offline).findByText(
        'Classify Server is not connected. Reconnect to browse models.',
      ),
    ).toBeTruthy()
    expect(within(offline).queryByRole('searchbox')).toBeNull()
    cleanup()

    const pending = new Promise<ControlsView>(() => undefined)
    await mount({ api: { controls: vi.fn(() => pending) } })
    const loading = await directoryRegion()
    expect((await within(loading).findByRole('status')).textContent).toBe('Loading models…')
    cleanup()

    await mount({
      api: { controls: vi.fn(async () => controlsView({ models: [] })) },
    })
    const empty = await directoryRegion()
    expect(await within(empty).findByText('No connected models yet.')).toBeTruthy()
    expect(within(empty).getByRole('button', { name: 'Connect' })).toBeTruthy()
    cleanup()

    await mount({
      api: { controls: vi.fn(async () => Promise.reject(new Error('Server is down'))) },
    })
    const failed = await directoryRegion()
    expect((await within(failed).findByRole('alert')).textContent).toBe(
      'Couldn’t load models. Server is down',
    )
    cleanup()

    await mount({
      api: {
        controls: vi.fn(async () =>
          controlsView({ models: [], modelsError: 'No model accounts on Classify Server.' }),
        ),
      },
    })
    const viewError = await directoryRegion()
    expect((await within(viewError).findByRole('alert')).textContent).toBe(
      'No model accounts on Classify Server.',
    )
  })
})

describe('Settings new bot default', () => {
  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'classify')
  })

  async function defaultCard() {
    return await screen.findByRole('region', { name: 'New bot default' })
  }

  it('shows the automatic default model, effort, and disabled reset', async () => {
    await mount()
    const card = await defaultCard()
    expect(
      await within(card).findByRole('button', {
        name: 'Model and effort: Claude Sonnet Medium',
      }),
    ).toBeTruthy()
    const effort = within(card).getByRole('combobox', { name: 'Effort' })
    expect((effort as HTMLSelectElement).value).toBe('medium')
    expect(within(card).getByText('Automatic')).toBeTruthy()
    expect(
      within(card).getByRole<HTMLButtonElement>('button', { name: 'Reset to automatic' }).disabled,
    ).toBe(true)
    expect(
      within(card).getByText(
        'New chats and bots without a direct chain or tier fall back to this model.',
      ),
    ).toBeTruthy()
  })

  it('saves a model pick without scope pills and switches to manual', async () => {
    const tasks = watchedTaskModels('ready')
    await mount({ taskModels: tasks.api })
    const card = await defaultCard()
    const trigger = await within(card).findByRole('button', {
      name: 'Model and effort: Claude Sonnet Medium',
    })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    await act(async () => undefined)
    const menu = screen.getByRole('menu')
    expect(within(menu).queryByText('Scope')).toBeNull()
    expect(within(menu).queryByRole('radiogroup', { name: 'Scope' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^GPT-6\.2 Sol/ }))
    await vi.waitFor(() =>
      expect(tasks.update).toHaveBeenCalledWith({
        tier: 'default',
        model: { model: 'gpt-6.2-sol' },
      }),
    )
    await vi.waitFor(() =>
      expect(
        within(card).getByRole('button', { name: 'Model and effort: GPT-6.2 Sol Medium' }),
      ).toBeTruthy(),
    )
    expect(within(card).getByText('Manual')).toBeTruthy()
    await vi.waitFor(() =>
      expect(
        within(card).getByRole<HTMLButtonElement>('button', { name: 'Reset to automatic' })
          .disabled,
      ).toBe(false),
    )
  })

  it('saves effort and resets to automatic', async () => {
    const tasks = watchedTaskModels('manual')
    await mount({ taskModels: tasks.api })
    const card = await defaultCard()
    expect(
      await within(card).findByRole('button', {
        name: 'Model and effort: GPT-6.2 Sol High',
      }),
    ).toBeTruthy()
    expect(within(card).getByText('Manual')).toBeTruthy()
    const effort = within(card).getByRole('combobox', { name: 'Effort' })
    fireEvent.change(effort, { target: { value: 'low' } })
    await vi.waitFor(() =>
      expect(tasks.update).toHaveBeenCalledWith({ tier: 'default', effort: 'low' }),
    )
    await vi.waitFor(() =>
      expect(
        within(card).getByRole('button', { name: 'Model and effort: GPT-6.2 Sol Low' }),
      ).toBeTruthy(),
    )
    await vi.waitFor(() =>
      expect(
        within(card).getByRole<HTMLButtonElement>('button', { name: 'Reset to automatic' })
          .disabled,
      ).toBe(false),
    )
    fireEvent.click(within(card).getByRole('button', { name: 'Reset to automatic' }))
    await vi.waitFor(() =>
      expect(tasks.update).toHaveBeenCalledWith({ tier: 'default', reset: true }),
    )
    await vi.waitFor(() => expect(within(card).getByText('Automatic')).toBeTruthy())
    expect(
      within(card).getByRole<HTMLButtonElement>('button', { name: 'Reset to automatic' }).disabled,
    ).toBe(true)
  })

  it('shows save errors and offline, loading, and failed states', async () => {
    const fake = createFakeTaskModels('manual')
    const update = vi.fn(async () => ({ ok: false as const, error: 'Server refused the change' }))
    await mount({ taskModels: { ...fake.api, update } as TaskModelsApi })
    const card = await defaultCard()
    fireEvent.click(await within(card).findByRole('button', { name: 'Reset to automatic' }))
    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Couldn’t save: Server refused the change',
    )
    cleanup()

    await mount({ taskModels: createFakeTaskModels('offline').api })
    expect(
      await within(await defaultCard()).findByText(
        'Classify Server is not connected. Reconnect to change the new bot default.',
      ),
    ).toBeTruthy()
    cleanup()

    await mount({ taskModels: createFakeTaskModels('loading').api })
    expect((await within(await defaultCard()).findByRole('status')).textContent).toBe(
      'Loading the new bot default…',
    )
    cleanup()

    await mount({ taskModels: createFakeTaskModels('failed').api })
    expect((await within(await defaultCard()).findByRole('alert')).textContent).toBe(
      'Couldn’t load the new bot default. Classify Server did not answer.',
    )
  })
})
