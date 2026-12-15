// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import type { ModelChainsView } from '../../shared/model-chains'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { NO_OVERRIDES, type ControlsView } from '../../shared/session-settings'
import type { TaskModelsApi } from '../../shared/task-models'
import { ChatModelSettings } from './ChatModelSettings'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantStore } from './store'
import { ToastHost } from './ToastHost'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  resetToasts()
  setCurrentLanguage('en')
})

const MODELS: ControlsView = {
  models: [
    {
      ref: 'anthropic/claude-opus-5-5',
      name: 'Claude Opus 5.5',
      unavailable: null,
      thinkingLevels: ['low', 'medium', 'high'].map((id) => ({ id, label: id })),
      thinkingDefault: 'medium',
    },
    {
      ref: 'anthropic/claude-sonnet-5-5',
      name: 'Claude Sonnet 5.5',
      unavailable: null,
      thinkingLevels: ['low', 'medium', 'high'].map((id) => ({ id, label: id })),
      thinkingDefault: 'medium',
    },
  ],
  settings: NO_OVERRIDES,
  defaults: {
    model: 'anthropic/claude-opus-5-5',
    thinkingLevel: 'high',
    thinkingLevels: [],
    permissionMode: 'full',
  },
}

const CHAINS: ModelChainsView = {
  ok: true,
  readOnlyReason: null,
  chains: [
    {
      agentId: 'chief',
      name: 'Chief',
      primary: 'anthropic/claude-opus-5-5',
      fallbacks: ['anthropic/claude-sonnet-5-5'],
    },
  ],
}

function setup({
  taskModels = null,
  serverSettings = null,
  chains = CHAINS,
  controls = async () => MODELS,
}: {
  taskModels?: TaskModelsApi | null
  serverSettings?: ServerSettingsApi | null
  chains?: ModelChainsView
  controls?: AssistantStore['controls']
} = {}) {
  const store = {
    modelChains: vi.fn(async () => chains),
    controls: vi.fn(controls),
    saveModelChain: vi.fn(async () => ({ ok: true as const })),
  }
  const view = render(
    <AssistantContext.Provider
      value={
        {
          store: store as unknown as AssistantStore,
          serverSettings,
        } as AssistantEnvironment
      }
    >
      <UiProvider container={null}>
        <ToastHost />
        <ChatModelSettings taskModels={taskModels} serverSettings={serverSettings} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { store, view }
}

const openMenu = async (name: RegExp) => {
  fireEvent.keyDown(await screen.findByRole('button', { name }), { key: 'Enter' })
  await act(async () => undefined)
}

describe('ChatModelSettings', () => {
  it('renders the section while the model list is still loading', () => {
    const { view } = setup()
    expect(view.container.querySelector('.chat-model-settings')).toBeTruthy()
  })

  it('shows the manifest default and each bot, and saves the bot chain with its effort', async () => {
    const { store } = setup()
    expect(
      await screen.findByRole('button', { name: 'Account default model: Claude Opus 5.5' }),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Account default effort: Medium' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Chief model: Claude Opus 5.5' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Chief effort: High' })).toBeTruthy()

    await openMenu(/^Chief model:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Sonnet 5.5' }))
    await act(async () => undefined)

    expect(store.saveModelChain).toHaveBeenCalledWith({
      agentId: 'chief',
      primary: 'anthropic/claude-sonnet-5-5',
      fallbacks: [],
      effort: 'high',
    })
  })

  it('loads account models and their effort choices with no bots', async () => {
    const { store } = setup({ chains: { ...CHAINS, chains: [] } })
    await openMenu(/^Account default model:/)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude Sonnet 5.5' }))
    expect(store.controls).toHaveBeenCalledExactlyOnceWith({ agentId: null, sessionKey: null })
    await openMenu(/^Account default effort:/)
    expect(screen.getByRole('menuitemradio', { name: 'High' })).toBeTruthy()
  })

  it.each([
    ['en', /^Account default model:/, 'Couldn’t load models.'],
    ['ko', /^계정 기본 모델:/, '모델을 불러오지 못했어요.'],
  ] as const)('shows a single load failure toast in %s', async (language, menu, message) => {
    setCurrentLanguage(language)
    setup({
      chains: { ...CHAINS, chains: [] },
      controls: async () => {
        throw new Error(`Error invoking remote method 'assistant:controls': Error: ${message}`)
      },
    })
    await openMenu(menu)
    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.getAllByText(message)).toHaveLength(1)
    expect(screen.getByText(message).closest('.toast')?.getAttribute('data-tone')).toBe('error')
  })

  it('saves the account default on the Default tier and the account effort', async () => {
    const taskModels = {
      snapshot: vi.fn(async () => ({ state: 'off' as const })),
      update: vi.fn(async () => ({ ok: true as const })),
      updateImage: vi.fn(async () => ({ ok: true as const })),
      onChange: vi.fn(() => () => undefined),
    }
    const serverSettings = {
      snapshot: vi.fn(async () => ({ state: 'off' as const })),
      update: vi.fn(async () => ({ ok: true as const })),
      updateBot: vi.fn(async () => ({ ok: true as const })),
      readProfile: vi.fn(async () => ({ ok: false as const, error: 'no' })),
      writeProfile: vi.fn(async () => ({ ok: false as const, error: 'no' })),
      resetReplyStyle: vi.fn(async () => ({ ok: true as const })),
      onChange: vi.fn(() => () => undefined),
    }
    setup({ taskModels, serverSettings })
    await screen.findByRole('button', { name: 'Account default model: Claude Opus 5.5' })

    await openMenu(/^Account default model:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Sonnet 5.5' }))
    await act(async () => undefined)

    expect(taskModels.update).toHaveBeenCalledWith({
      tier: 'default',
      model: { account: 'anthropic', model: 'claude-sonnet-5-5' },
      effort: 'medium',
    })
    expect(serverSettings.update).toHaveBeenCalledWith({ effort: 'medium' })

    await openMenu(/^Account default effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }))
    await act(async () => undefined)

    expect(serverSettings.update).toHaveBeenLastCalledWith({ effort: 'high' })
    expect(taskModels.update).toHaveBeenLastCalledWith({
      tier: 'default',
      model: { account: 'anthropic', model: 'claude-sonnet-5-5' },
      effort: 'high',
    })
  })
})
