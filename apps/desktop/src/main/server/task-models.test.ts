import type {
  Account,
  EventFrame,
  ModelList,
  Settings,
  TaskModels,
  TaskPatch,
} from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyTaskModels } from '../../shared/task-models'
import type { ServerSettingsSource } from './settings'
import { createTaskModelsService, type TaskModelsService } from './task-models'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

const claude: Account = {
  kind: 'api-key',
  id: 'acct-claude',
  label: 'Claude',
  skipUntil: null,
  error: null,
  status: 'unknown',
  provider: 'anthropic',
  baseUrl: null,
}

const openai: Account = {
  kind: 'api-key',
  id: 'acct-openai',
  label: 'OpenAI',
  skipUntil: null,
  error: null,
  status: 'ok',
  provider: 'openai',
  baseUrl: null,
}

function listed(account: string, id: string, name: string): ModelList {
  return {
    state: 'fresh',
    account,
    builtIn: false,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    models: [
      { id, label: name, efforts: ['low', 'medium', 'high'], contextWindow: null, images: true },
    ],
  }
}

function tasks(): TaskModels {
  const tier = {
    model: { account: 'acct-claude', model: 'claude-sonnet-4-6' },
    effort: 'medium',
    chain: [],
    source: 'auto' as const,
    change: null,
    followChat: false,
  }
  return {
    ...emptyTaskModels(),
    default: { ...tier, followChat: true },
    fast: { ...tier, model: { account: 'acct-claude', model: 'claude-haiku-4-5' } },
    standard: tier,
    deep: { ...tier, model: { account: 'acct-claude', model: 'claude-opus-4-6' } },
    visual: { ...tier, model: { account: 'acct-claude', model: 'claude-opus-4-6' } },
  }
}

function settingsOf(value: TaskModels): Settings {
  return { permission: 'full', effort: null, device: null, folder: null, tasks: value }
}

type FakeSource = ServerSettingsSource & {
  emit(frame: EventFrame): void
  setConnected(connected: boolean): void
  setUrl(url: string | null): void
  calls: { method: string; params: unknown }[]
}

function replaceTier(current: TaskModels, patch: TaskPatch): TaskModels {
  const previous = current[patch.tier]
  const nextTier = patch.reset
    ? { ...emptyTaskModels()[patch.tier], source: 'auto' as const, change: null }
    : {
        ...previous,
        ...(patch.model === undefined ? {} : { model: patch.model }),
        ...(patch.effort === undefined ? {} : { effort: patch.effort }),
        ...(patch.chain === undefined ? {} : { chain: patch.chain }),
        ...(patch.followChat === undefined ? {} : { followChat: patch.followChat }),
        source: 'manual' as const,
        change: null,
      }
  if (patch.tier === 'default') return { ...current, default: nextTier }
  if (patch.tier === 'fast') return { ...current, fast: nextTier }
  if (patch.tier === 'standard') return { ...current, standard: nextTier }
  if (patch.tier === 'deep') return { ...current, deep: nextTier }
  return { ...current, visual: nextTier }
}

function fakeSource(
  initial: TaskModels,
  overrides: { lists?: ModelList[]; accounts?: Account[] } = {},
): FakeSource {
  let url: string | null = 'paired'
  let connected = true
  let current = settingsOf(initial)
  const calls: FakeSource['calls'] = []
  const events = new Set<(frame: EventFrame) => void>()
  const status = new Set<() => void>()
  const lists = overrides.lists ?? [
    listed('acct-claude', 'claude-sonnet-4-6', 'Sonnet'),
    listed('acct-openai', 'gpt-4o', 'GPT-4o'),
  ]
  const accounts = overrides.accounts ?? [claude, openai]
  const call = async (method: string, params: unknown) => {
    calls.push({ method, params })
    if (method === 'settings.get') return current
    if (method === 'model.list') return { accounts: lists }
    if (method === 'account.list') return { accounts }
    if (method === 'settings.update') {
      const update = params as {
        task?: TaskPatch
        image?: { account: string; model: string } | null
      }
      const stored = current.tasks ?? emptyTaskModels()
      if (update.task) current = settingsOf(replaceTier(stored, update.task))
      else if (update.image) current = settingsOf({ ...stored, image: update.image })
      return current
    }
    throw new Error(`unexpected ${method}`)
  }
  return {
    url: () => url,
    isConnected: () => connected,
    call: call as ServerSettingsSource['call'],
    onEvent: (listener) => {
      events.add(listener)
      return () => events.delete(listener)
    },
    onStatusChange: (listener) => {
      status.add(listener)
      return () => status.delete(listener)
    },
    emit(frame) {
      for (const listener of events) listener(frame)
    },
    setConnected(next) {
      connected = next
      for (const listener of status) listener()
    },
    calls,
    setUrl(next: string | null) {
      url = next
      for (const listener of status) listener()
    },
  }
}

function open(initial = tasks()): { service: TaskModelsService; source: FakeSource } {
  const source = fakeSource(initial)
  const service = createTaskModelsService({ source })
  cleanups.push(() => service.stop())
  return { service, source }
}

describe('task models service', () => {
  it('is off until a server is paired', () => {
    const source = fakeSource(tasks())
    source.setUrl(null)
    const service = createTaskModelsService({ source })
    cleanups.push(() => service.stop())
    expect(service.snapshot()).toEqual({ state: 'off' })
  })

  it('loads task models and the models of connected accounts', async () => {
    const { service, source } = open()
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('ready')
    if (snapshot.state !== 'ready') return
    expect(snapshot.view.tasks.fast.model).toEqual({
      account: 'acct-claude',
      model: 'claude-haiku-4-5',
    })
    expect(snapshot.view.choices.map((choice) => choice.name)).toEqual(['Sonnet', 'GPT-4o'])
    expect(snapshot.view.choices.map((choice) => choice.icon)).toEqual([
      'providerApiKey',
      'providerApiKey',
    ])
    expect(source.calls.map((call) => call.method)).toEqual([
      'settings.get',
      'model.list',
      'account.list',
    ])
  })

  it('titles an API-key gateway choice by its account name with a neutral mark', async () => {
    const account: Account = {
      kind: 'api-key',
      id: 'og',
      label: 'OpenGateway',
      skipUntil: null,
      error: null,
      status: 'ok',
      provider: 'anthropic',
      baseUrl: 'https://gateway.example.com',
    }
    const source = fakeSource(tasks(), {
      accounts: [account],
      lists: [listed('og', 'claude-opus-5-5', 'Claude Opus 5.5')],
    })
    const service = createTaskModelsService({ source })
    cleanups.push(() => service.stop())
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('ready')
    if (snapshot.state !== 'ready') return
    expect(snapshot.view.choices[0]).toMatchObject({
      model: 'claude-opus-5-5',
      accountLabel: 'OpenGateway',
      icon: 'providerApiKey',
    })
  })

  it('shows one choice per model when three Claude accounts serve it', async () => {
    const accounts: Account[] = ['claude', 'claude-2', 'claude-3'].map((id) => ({
      kind: 'subscription',
      id,
      label: 'Claude',
      engine: 'claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    }))
    const lists = accounts.map((account) =>
      listed(account.id, 'claude-opus-5-5', 'Claude Opus 5.5'),
    )
    const source = fakeSource(tasks(), { lists, accounts })
    const service = createTaskModelsService({ source })
    cleanups.push(() => service.stop())
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('ready')
    if (snapshot.state !== 'ready') return
    expect(snapshot.view.choices).toHaveLength(1)
    expect(snapshot.view.choices[0]?.account).toBeUndefined()
    expect(snapshot.view.choices[0]).toMatchObject({
      model: 'claude-opus-5-5',
      name: 'Claude Opus 5.5',
      accountLabel: 'Claude',
    })
  })

  it('carries model metadata into task model choices', async () => {
    const metadata = {
      pricing: { input: 3, output: 15 },
      tools: true,
      family: 'claude',
      description: 'Claude Sonnet 4.6 for tests.',
      releasedAt: '2026-01-01T00:00:00.000Z',
    }
    const listedWithMetadata: ModelList = {
      state: 'fresh',
      account: 'acct-claude',
      builtIn: false,
      fetchedAt: '2026-01-01T00:00:00.000Z',
      models: [
        {
          id: 'claude-sonnet-4-6',
          label: 'Sonnet',
          efforts: ['low', 'medium', 'high'],
          contextWindow: null,
          images: true,
          ...metadata,
        },
      ],
    }
    const source = fakeSource(tasks(), {
      accounts: [claude],
      lists: [listedWithMetadata],
    })
    const service = createTaskModelsService({ source })
    cleanups.push(() => service.stop())
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('ready')
    if (snapshot.state !== 'ready') return
    expect(snapshot.view.choices[0]).toMatchObject(metadata)
    expect(snapshot.view.accountChoices[0]).toMatchObject(metadata)
  })

  it('keeps account picks for a server without model-only chains', async () => {
    const source = fakeSource(tasks())
    const service = createTaskModelsService({ source, modelOnly: () => false })
    cleanups.push(() => service.stop())
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('ready')
    if (snapshot.state !== 'ready') return
    expect(snapshot.view.choices.map((choice) => choice.account)).toEqual([
      'acct-claude',
      'acct-openai',
    ])
  })

  it('sends a tier change with settings.update', async () => {
    const { service, source } = open()
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    expect(
      await service.update({
        tier: 'deep',
        model: { account: 'acct-claude', model: 'claude-haiku-4-5' },
      }),
    ).toEqual({ ok: true })
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('ready')
    if (snapshot.state !== 'ready') return
    expect(snapshot.view.tasks.deep.model).toEqual({
      account: 'acct-claude',
      model: 'claude-haiku-4-5',
    })
    expect(snapshot.view.tasks.deep.source).toBe('manual')
    expect(source.calls.at(-1)).toMatchObject({
      method: 'settings.update',
      params: {
        task: { tier: 'deep', model: { account: 'acct-claude', model: 'claude-haiku-4-5' } },
      },
    })
  })

  it('drops a removed account from the menu and keeps a settings change', async () => {
    const { service, source } = open()
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    source.emit({ event: 'account', seq: 2, data: { change: 'delete', id: 'acct-openai' } })
    const ready = service.snapshot()
    expect(ready.state).toBe('ready')
    if (ready.state !== 'ready') return
    expect(ready.view.choices.map((choice) => choice.account)).toEqual([undefined])

    const base = tasks()
    const next = {
      ...base,
      fast: {
        ...base.fast,
        change:
          'Switched from claude-haiku-4-5 to gpt-4o-mini because the previous model is unavailable.',
      },
    }
    source.emit({ event: 'settings', seq: 3, data: settingsOf(next) })
    const changed = service.snapshot()
    expect(changed.state).toBe('ready')
    if (changed.state !== 'ready') return
    expect(changed.view.tasks.fast.change).toContain('Switched from claude-haiku-4-5')
  })

  it('keeps the last view while the server is offline', async () => {
    const { service, source } = open()
    await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
    source.setConnected(false)
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('offline')
    if (snapshot.state !== 'offline') return
    expect(snapshot.view?.tasks.deep.model?.model).toBe('claude-opus-4-6')
  })
})
