// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantIndex, Run } from '../../shared/assistant'
import type {
  BotModelsLoad,
  BotModelsView,
  ModelApplyInput,
  ModelApplyResult,
} from '../../shared/bot-models'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import { formatModelRef } from '../../shared/model-chains'
import type { ModelOption } from '../../shared/session-settings'
import { emptyTaskModels } from '../../shared/task-models'
import type { TaskModelsApi } from '../../shared/task-models'
import { setCurrentLanguage } from '../../shared/i18n'
import type { AssistantStore } from './store'
import { BotModelCard } from './BotModelCard'
import { AssistantContext } from './context'
import { listToasts } from './toasts'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
  Reflect.deleteProperty(window, 'classify')
})

const AGENT: Agent = {
  id: 'test-bot',
  name: 'Test Bot',
  emoji: null,
  title: 'Research helper',
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
}

const LEVELS = ['low', 'medium', 'high'].map((id) => ({ id, label: id }))

function model(
  ref: string,
  name: string,
  group: string,
  provider: string,
  account: string,
): ModelOption {
  return {
    ref,
    name,
    short: name,
    group,
    provider,
    account,
    unavailable: null,
    thinkingLevels: LEVELS,
    thinkingDefault: null,
    status: 'current',
  }
}

const MODELS: ModelOption[] = [
  model('@auto/claude-opus', 'Claude Opus', 'Claude', 'claude', 'Claude Pro'),
  model('@auto/claude-sonnet', 'Claude Sonnet', 'Claude', 'claude', 'Claude Pro'),
  model('@auto/claude-haiku', 'Claude Haiku', 'Claude', 'claude', 'Claude Pro'),
  model('@auto/gpt-5', 'GPT-5', 'ChatGPT', 'chatgpt', 'Work key'),
  {
    ...model('@auto/offline', 'Offline Model', 'Offline', 'openai-compatible', 'Work key'),
    unavailable: 'Signed out',
  },
]

const ACCOUNT_MODELS: ModelOption[] = [
  model('plan/claude-opus', 'Claude Opus · Claude Pro', 'Claude', 'claude', 'Claude Pro'),
  model('work/claude-opus', 'Claude Opus · Work key', 'Claude', 'claude', 'Work key'),
  model('plan/claude-sonnet', 'Claude Sonnet · Claude Pro', 'Claude', 'claude', 'Claude Pro'),
  model('plan/claude-haiku', 'Claude Haiku · Claude Pro', 'Claude', 'claude', 'Claude Pro'),
  model('plan/gpt-5', 'GPT-5 · Claude Pro', 'ChatGPT', 'chatgpt', 'Claude Pro'),
  model('work/gpt-5', 'GPT-5 · Work key', 'ChatGPT', 'chatgpt', 'Work key'),
]

function standardTasks() {
  const base = emptyTaskModels()
  return {
    ...base,
    standard: {
      ...base.standard,
      model: { model: 'claude-sonnet' },
      effort: 'high',
      chain: [{ model: 'claude-haiku' }],
    },
  }
}

type ViewOptions = Partial<BotModelsView> & {
  chain?: BotModelsView['chain']
  tier?: BotModelsView['tier']
  effort?: string | null
}

function makeView(options: ViewOptions = {}): BotModelsView {
  const chain = options.chain ?? [{ model: 'claude-opus' }, { model: 'claude-sonnet' }]
  const tier = options.tier ?? null
  const effort = options.effort ?? null
  const tasks = options.tasks ?? standardTasks()
  const primary = chain[0] ?? null
  return {
    botId: 'test-bot',
    botName: 'Test Bot',
    chain,
    tier,
    effort,
    effective: options.effective ?? {
      model: primary,
      effort,
    },
    models: options.models ?? MODELS,
    accountModels: options.accountModels ?? ACCOUNT_MODELS,
    modelsError: options.modelsError ?? null,
    modelsNotice: options.modelsNotice ?? null,
    tasks,
    conversations: options.conversations ?? [],
    bots: options.bots ?? [
      {
        id: 'test-bot',
        name: 'Test Bot',
        tier,
        primary: primary === null ? null : formatModelRef(primary),
        effort,
      },
      { id: 'helper', name: 'Helper', tier: null, primary: '@auto/gpt-5', effort: null },
    ],
  }
}

function tierView(): BotModelsView {
  return makeView({
    chain: [],
    tier: 'standard',
    effective: { model: { model: 'claude-sonnet' }, effort: 'high' },
    bots: [
      {
        id: 'test-bot',
        name: 'Test Bot',
        tier: 'standard',
        primary: '@auto/claude-sonnet',
        effort: null,
      },
      { id: 'helper', name: 'Helper', tier: null, primary: '@auto/gpt-5', effort: null },
    ],
  })
}

function setServerFeatures(features: readonly string[] | undefined) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'wss://test-box.example.com:8787' },
    status: {
      kind: 'connected',
      ...(features === undefined ? {} : { features }),
    },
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

function runningRun(agentId: string, sessionKey: string, runId = 'run-1'): Run {
  return {
    runId,
    sessionKey,
    agentId,
    state: 'running',
    startedAt: 0,
    endedAt: null,
    progress: null,
    draft: '',
    error: null,
    steps: [],
  }
}

type SetupOptions = {
  view?: BotModelsView
  loadResult?: BotModelsLoad
  runs?: Record<string, Run>
  offline?: boolean
}

function setup(options: SetupOptions = {}) {
  const holder = { view: options.view ?? makeView() }
  const state = {
    index: {
      server: options.offline === true ? { kind: 'off' as const } : { kind: 'connected' as const },
      agents: [],
      sessions: [],
      routines: [],
    } satisfies AssistantIndex,
    runs: options.runs ?? {},
  }
  const botModels = vi.fn(async (): Promise<BotModelsLoad> => {
    if (options.loadResult) return options.loadResult
    return { ok: true, view: holder.view }
  })
  const updateBotModel = vi.fn(
    async (
      _target: unknown,
      _patch: unknown,
    ): Promise<{ ok: true } | { ok: false; error: string }> => ({ ok: true }),
  )
  const saveModelChain = vi.fn(
    async (_input: unknown): Promise<{ ok: true } | { ok: false; error: string }> => ({
      ok: true,
    }),
  )
  const applyModel = vi.fn(async (input: ModelApplyInput): Promise<ModelApplyResult> => {
    if (input.scope === 'bots') {
      return { ok: true, scope: 'bots', bots: [], changed: 0, tierCleared: 0 }
    }
    return {
      ok: true,
      scope: 'overrides',
      changed: 'conversations' in input ? input.conversations.length : input.sessionKeys.length,
    }
  })
  const patchSession = vi.fn(
    async (
      _key: string,
      _patch: unknown,
    ): Promise<{ ok: true } | { ok: false; error: string }> => ({
      ok: true,
    }),
  )
  const taskUpdate = vi.fn(
    async (_patch: unknown): Promise<{ ok: true } | { ok: false; error: string }> => ({
      ok: true,
    }),
  )
  const taskModels: TaskModelsApi = {
    snapshot: async () => ({
      state: 'ready',
      view: { tasks: holder.view.tasks, choices: [], accountChoices: [], accounts: [] },
    }),
    update: taskUpdate,
    updateImage: async () => ({ ok: true }),
    onChange: () => () => undefined,
  }
  const store = {
    subscribe: () => () => undefined,
    getState: () => state,
    dispatch: vi.fn(),
    botModels,
    updateBotModel,
    saveModelChain,
    applyModel,
    patchSession,
  } as unknown as AssistantStore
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
        taskModels,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <BotModelCard agent={AGENT} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return {
    holder,
    store: store as unknown as {
      botModels: typeof botModels
      updateBotModel: typeof updateBotModel
      saveModelChain: typeof saveModelChain
      applyModel: typeof applyModel
      patchSession: typeof patchSession
    },
    botModels,
    updateBotModel,
    saveModelChain,
    applyModel,
    patchSession,
    taskUpdate,
  }
}

async function waitForCard() {
  await screen.findByRole('button', { name: /^Model and effort:/ })
}

async function openModelPicker() {
  const trigger = await screen.findByRole('button', { name: /^Model and effort:/ })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  await act(async () => undefined)
  return await screen.findByRole('menu')
}

async function clickItem(element: HTMLElement) {
  fireEvent.click(element)
  await act(async () => undefined)
}

function sourceSegment(name: string) {
  return screen.getByRole('radio', { name })
}

describe('BotModelCard', () => {
  it('shows the effective model, effort, provider mark, and source line', async () => {
    setup({ view: makeView({ effort: 'high' }) })
    await waitForCard()
    const trigger = screen.getByRole('button', { name: 'Model and effort: Claude Opus High' })
    expect(trigger.querySelector('.provider-mark')).toBeTruthy()
    expect(screen.getByText('Direct chain', { selector: '.bot-model-source-line' })).toBeTruthy()
    expect(screen.queryByText(/use a different model/)).toBeNull()
  })

  it('picks a model for this bot and keeps the current effort', async () => {
    const h = setup({ view: makeView({ effort: 'high' }) })
    await waitForCard()
    const menu = await openModelPicker()
    expect(
      within(menu).getByRole('menuitemradio', { name: 'This bot' }).getAttribute('aria-checked'),
    ).toBe('true')
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    await waitFor(() =>
      expect(h.updateBotModel).toHaveBeenCalledWith(
        { agentId: 'test-bot', sessionKey: null },
        { model: '@auto/gpt-5', thinkingLevel: 'high' },
      ),
    )
  })

  it('confirms switching a task-tier bot to a direct model', async () => {
    const h = setup({ view: tierView() })
    await waitForCard()
    const menu = await openModelPicker()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/follows the Standard task tier/)).toBeTruthy()
    expect(h.updateBotModel).not.toHaveBeenCalled()
    await clickItem(within(dialog).getByRole('button', { name: 'Switch model' }))
    await waitFor(() =>
      expect(h.updateBotModel).toHaveBeenCalledWith(
        { agentId: 'test-bot', sessionKey: null },
        { model: '@auto/gpt-5', thinkingLevel: 'high' },
      ),
    )
  })

  it('shows a busy toast when a bot has a running turn', async () => {
    const h = setup({
      view: makeView({ effort: 'high' }),
      runs: { 'run-1': runningRun('test-bot', 'agent:test-bot:main') },
    })
    await waitForCard()
    const menu = await openModelPicker()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    await waitFor(() => expect(h.updateBotModel).toHaveBeenCalled())
    expect(listToasts().some((toast) => toast.message.includes('applies from the next turn'))).toBe(
      true,
    )
  })

  it('saves a task tier from the source row', async () => {
    const h = setup({ view: makeView() })
    await waitForCard()
    await clickItem(sourceSegment('Task tier'))
    const picker = screen.getByRole('button', { name: 'Task tier: Choose a task tier' })
    fireEvent.keyDown(picker, { key: 'Enter' })
    await act(async () => undefined)
    const menu = await screen.findByRole('menu')
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'Standard' }))
    await waitFor(() =>
      expect(h.saveModelChain).toHaveBeenCalledWith({ agentId: 'test-bot', tier: 'standard' }),
    )
  })

  it('shows the task tier chain read-only and converts it to a direct chain on Save', async () => {
    const h = setup({ view: tierView() })
    await waitForCard()
    expect(screen.getByText('Task tier: Standard')).toBeTruthy()
    expect(screen.queryByText(/read-only here/)).toBeNull()
    expect(screen.queryByText(/A direct chain clears/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Remove / })).toBeNull()
    const tierList = screen.getByRole('list', { name: 'Fallbacks for Test Bot' })
    expect(within(tierList).getByText('Claude Sonnet')).toBeTruthy()
    expect(within(tierList).getByText('Claude Haiku')).toBeTruthy()
    await clickItem(screen.getByRole('button', { name: 'Use direct chain' }))
    expect(screen.getByText('Fallback 2')).toBeTruthy()
    await clickItem(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(h.saveModelChain).toHaveBeenCalledWith({
        agentId: 'test-bot',
        primary: '@auto/claude-sonnet',
        fallbacks: ['@auto/claude-haiku'],
      }),
    )
  })

  it('adds, reorders, removes, and saves fallbacks while excluding used entries', async () => {
    const h = setup({ view: makeView() })
    await waitForCard()
    const add = screen.getByRole('button', { name: 'Add fallback' })
    fireEvent.keyDown(add, { key: 'Enter' })
    await act(async () => undefined)
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Opus/ })).toBeNull()
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Sonnet/ })).toBeNull()
    expect(menu.querySelector('.model-picker-current')).toBeNull()
    expect(menu.querySelector('.model-picker-effort')).toBeNull()
    expect(menu.querySelector('.model-picker-scope-pills')).toBeNull()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    expect(screen.getByText('Fallback 3')).toBeTruthy()
    await clickItem(screen.getByRole('button', { name: 'Move GPT-5 up' }))
    let rows = [...screen.getByRole('list', { name: 'Fallbacks for Test Bot' }).children]
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Primary'),
      expect.stringContaining('GPT-5'),
      expect.stringContaining('Claude Sonnet'),
    ])
    await clickItem(screen.getByRole('button', { name: 'Move GPT-5 down' }))
    rows = [...screen.getByRole('list', { name: 'Fallbacks for Test Bot' }).children]
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Primary'),
      expect.stringContaining('Claude Sonnet'),
      expect.stringContaining('GPT-5'),
    ])
    await clickItem(screen.getByRole('button', { name: 'Remove GPT-5' }))
    expect(screen.queryByText('GPT-5')).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Add fallback' }), { key: 'Enter' })
    await act(async () => undefined)
    const again = await screen.findByRole('menu')
    await clickItem(within(again).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    await clickItem(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(h.saveModelChain).toHaveBeenCalledWith({
        agentId: 'test-bot',
        primary: '@auto/claude-opus',
        fallbacks: ['@auto/claude-sonnet', '@auto/gpt-5'],
      }),
    )
  })

  it('adds a pinned account entry from the fallback picker', async () => {
    const h = setup({ view: makeView() })
    await waitForCard()
    const add = screen.getByRole('button', { name: 'Add fallback' })
    fireEvent.keyDown(add, { key: 'Enter' })
    await act(async () => undefined)
    const menu = await screen.findByRole('menu')
    const pin = within(menu).getByRole('menuitem', { name: 'Pin account for GPT-5' })
    fireEvent.keyDown(pin, { key: 'ArrowRight' })
    await act(async () => undefined)
    const account = await screen.findByRole('menuitem', { name: 'GPT-5 · Work key' })
    await clickItem(account)
    expect(screen.getByText('GPT-5 · Work key')).toBeTruthy()
    await clickItem(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(h.saveModelChain).toHaveBeenCalledWith({
        agentId: 'test-bot',
        primary: '@auto/claude-opus',
        fallbacks: ['@auto/claude-sonnet', 'work/gpt-5'],
      }),
    )
  })

  it('stops at eight fallbacks and disables adding more', async () => {
    const many = [
      'claude-opus',
      'claude-sonnet',
      'claude-haiku',
      'gpt-4',
      'gpt-4.1',
      'gpt-4o',
      'gpt-5',
      'gpt-5-mini',
      'gpt-5-nano',
    ]
    const chain = many.map((id) => ({ model: id }))
    setup({
      view: makeView({
        chain,
        models: [...MODELS],
      }),
    })
    await waitForCard()
    expect(screen.getByText('8 of 8 fallbacks used')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Add fallback' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('clears conversation overrides with model.apply when advertised and reports busy turns', async () => {
    setServerFeatures(['model-apply'])
    const h = setup({
      view: makeView({
        conversations: [
          {
            id: 'conv-1',
            sessionKey: 'agent:test-bot:main',
            kind: 'main',
            model: '@auto/gpt-5',
            effort: null,
          },
          {
            id: 'conv-2',
            sessionKey: 'agent:test-bot:seat-desk',
            kind: 'seat',
            model: null,
            effort: 'low',
          },
        ],
      }),
      runs: { 'run-1': runningRun('test-bot', 'agent:test-bot:main') },
    })
    await waitForCard()
    expect(screen.getByText('2 conversations and team seats use a different model')).toBeTruthy()
    h.applyModel.mockImplementation(async () => {
      h.holder.view = makeView({ conversations: [] })
      return { ok: true, scope: 'overrides', changed: 2 }
    })
    await clickItem(screen.getByRole('button', { name: 'Use the bot’s model too' }))
    await waitFor(() =>
      expect(h.applyModel).toHaveBeenCalledWith({
        scope: 'overrides',
        conversations: ['conv-1', 'conv-2'],
        model: null,
        effort: null,
      }),
    )
    await waitFor(() => expect(screen.getByText(/Updated 2 conversations/)).toBeTruthy())
    expect(screen.getByText(/Turns already running keep the old model/)).toBeTruthy()
    expect(screen.queryByText(/use a different model/)).toBeNull()
  })

  it('clears overrides with conversation.settings when the bulk feature is missing', async () => {
    setServerFeatures([])
    const h = setup({
      view: makeView({
        conversations: [
          {
            id: 'conv-1',
            sessionKey: 'agent:test-bot:main',
            kind: 'main',
            model: '@auto/gpt-5',
            effort: null,
          },
        ],
      }),
    })
    await waitForCard()
    expect(screen.getByText('1 conversation or team seat uses a different model')).toBeTruthy()
    await clickItem(screen.getByRole('button', { name: 'Use the bot’s model too' }))
    await waitFor(() =>
      expect(h.patchSession).toHaveBeenCalledWith('agent:test-bot:main', {
        model: null,
        thinkingLevel: null,
      }),
    )
    expect(h.applyModel).not.toHaveBeenCalled()
  })

  it('confirms All bots and applies through model.apply when advertised', async () => {
    setServerFeatures(['model-apply'])
    const h = setup({
      view: makeView({
        bots: [
          {
            id: 'test-bot',
            name: 'Test Bot',
            tier: null,
            primary: '@auto/claude-opus',
            effort: null,
          },
          {
            id: 'helper',
            name: 'Helper',
            tier: 'standard',
            primary: '@auto/claude-sonnet',
            effort: null,
          },
          { id: 'third', name: 'Third', tier: null, primary: '@auto/claude-sonnet', effort: null },
        ],
      }),
    })
    h.applyModel.mockResolvedValue({
      ok: true,
      scope: 'bots',
      bots: [],
      changed: 2,
      tierCleared: 1,
    })
    await waitForCard()
    const menu = await openModelPicker()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'All bots' }))
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'Claude Sonnet, Claude' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('2 of 3 bots will change to Claude Sonnet.')).toBeTruthy()
    expect(
      within(dialog).getByText('1 bot follows a task tier and will switch to a direct chain.'),
    ).toBeTruthy()
    expect(within(dialog).getByText(/Turns already running keep the old model/)).toBeTruthy()
    const checkbox = within(dialog).getByRole('checkbox', {
      name: /Also update the Default task tier/,
    }) as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    await clickItem(within(dialog).getByRole('button', { name: 'Update bots' }))
    await waitFor(() =>
      expect(h.applyModel).toHaveBeenCalledWith({
        scope: 'bots',
        ids: ['test-bot', 'helper', 'third'],
        model: '@auto/claude-sonnet',
        effort: null,
        keepFallbacks: true,
        includesNewBotDefault: true,
      }),
    )
    expect(await within(dialog).findByText('Updated 2 bots. 1 task tier was cleared.')).toBeTruthy()
    expect(within(dialog).getByText('The Default task tier was updated.')).toBeTruthy()
  })

  it('falls back to one bot.update per bot and updates the Default tier when missing', async () => {
    setServerFeatures([])
    const h = setup({
      view: makeView({
        bots: [
          {
            id: 'test-bot',
            name: 'Test Bot',
            tier: null,
            primary: '@auto/claude-opus',
            effort: null,
          },
          {
            id: 'helper',
            name: 'Helper',
            tier: 'standard',
            primary: '@auto/claude-sonnet',
            effort: null,
          },
        ],
      }),
    })
    h.updateBotModel.mockImplementation(async (target) => {
      const agentId = (target as { agentId?: string | null }).agentId
      return agentId === 'helper'
        ? { ok: false as const, error: 'busy bot' }
        : { ok: true as const }
    })
    await waitForCard()
    const menu = await openModelPicker()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'All bots' }))
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    const dialog = await screen.findByRole('alertdialog')
    await clickItem(within(dialog).getByRole('button', { name: 'Update bots' }))
    await waitFor(() =>
      expect(h.updateBotModel).toHaveBeenCalledWith(
        { agentId: 'test-bot', sessionKey: null },
        { model: '@auto/gpt-5', thinkingLevel: null },
      ),
    )
    expect(h.updateBotModel).toHaveBeenCalledWith(
      { agentId: 'helper', sessionKey: null },
      { model: '@auto/gpt-5', thinkingLevel: null },
    )
    expect(h.applyModel).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(h.taskUpdate).toHaveBeenCalledWith({
        tier: 'default',
        model: { model: 'gpt-5' },
        effort: null,
      }),
    )
    expect(within(dialog).getByText('Updated 1 bot. 0 task tiers were cleared.')).toBeTruthy()
    expect(within(dialog).getByText(/1 bot could not be updated: Helper/)).toBeTruthy()
  })

  it('uses sequential bot updates when the batch is over the bulk limit', async () => {
    setServerFeatures(['model-apply'])
    const bots = Array.from({ length: 101 }, (_, index) => ({
      id: `bot-${index}`,
      name: `Bot ${index}`,
      tier: null,
      primary: '@auto/claude-opus',
      effort: null,
    }))
    const h = setup({ view: makeView({ bots }) })
    h.updateBotModel.mockResolvedValue({ ok: true })
    await waitForCard()
    const menu = await openModelPicker()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'All bots' }))
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    const dialog = await screen.findByRole('alertdialog')
    await clickItem(within(dialog).getByRole('button', { name: 'Update bots' }))
    await waitFor(() => expect(h.updateBotModel).toHaveBeenCalledTimes(101))
    expect(h.applyModel).not.toHaveBeenCalled()
    expect(
      await within(dialog).findByText('Updated 101 bots. 0 task tiers were cleared.'),
    ).toBeTruthy()
  })

  it('shows save errors inline', async () => {
    const h = setup({ view: makeView() })
    h.updateBotModel.mockResolvedValue({ ok: false as const, error: 'server refused' })
    await waitForCard()
    const menu = await openModelPicker()
    await clickItem(within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('server refused')
  })

  it('keeps the source toggle full width without wrapping its segments', () => {
    const segmented = readFileSync(join(__dirname, 'settings-segmented.css'), 'utf8')
    const segmentRule = /\.settings-segmented > \.segment\s*\{[^}]*\}/.exec(segmented)?.[0] ?? ''
    expect(segmentRule).toContain('min-width: 0')
    expect(segmentRule).toContain('overflow: hidden')
    expect(segmentRule).toContain('text-overflow: ellipsis')
    expect(segmentRule).toContain('white-space: nowrap')
    const models = readFileSync(join(__dirname, 'bot-models.css'), 'utf8')
    const source = /\.bot-model-source\s*\{[^}]*\}/.exec(models)?.[0] ?? ''
    expect(source).toContain('flex-direction: column')
    const field = /\.bot-model-source-field\s*\{[^}]*\}/.exec(models)?.[0] ?? ''
    expect(field).toContain('width: 100%')
    expect(models).toMatch(/\.bot-model-source-field \.settings-segmented\s*\{[^}]*width: 100%/s)
  })

  it('shows loading, error, unavailable, and offline states', async () => {
    setup({ loadResult: { ok: false, error: 'could not read bot' } })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('could not read bot')
    cleanup()

    setup({ loadResult: { ok: false, error: 'need newer', unavailable: true } })
    expect(await screen.findByText('Model settings need a newer Classify app.')).toBeTruthy()
    cleanup()

    setup({ view: makeView(), offline: true })
    expect(
      await screen.findByText('Connect to Classify Server to change this bot’s model.'),
    ).toBeTruthy()
    const trigger = screen.getByRole('button', { name: /^Model and effort:/ })
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
  })
})
