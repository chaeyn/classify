// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import {
  NO_OVERRIDES,
  type BotModelPatch,
  type ControlsView,
  type PatchResult,
  type SettingsPatch,
} from '../../shared/session-settings'
import { ModelControls } from './ChatControls'
import { AssistantContext } from './context'
import { chatDefaultsStore } from './settings'
import { bindSettingsNav } from './settingsNav'
import { createAssistantStore } from './store'
import { ToastHost } from './ToastHost'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'
import { useChatControls } from './useChatControls'

afterEach(() => {
  cleanup()
  resetToasts()
  chatDefaultsStore.set(NO_OVERRIDES)
})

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

function Harness({
  sessionKey,
  connected,
  busy = false,
  scope,
}: {
  sessionKey: string | null
  connected: boolean
  busy?: boolean
  scope?: 'composer' | 'none'
}) {
  const model = useChatControls('chief', sessionKey, {
    connected,
    status: connected ? { kind: 'connected' } : { kind: 'off' },
  })
  return (
    <>
      <ModelControls model={model} busy={busy} scope={scope} />
      {model.error && <p role="alert">{model.error}</p>}
      <output data-testid="settings">{JSON.stringify(model.settings)}</output>
      <ToastHost placement="titlebar" />
    </>
  )
}

function setup({
  sessionKey = 'agent:chief:desk' as string | null,
  connected = true,
  busy = false,
  scope,
  controls = async (): Promise<ControlsView> => VIEW,
  patch = async (_sessionKey: string, settings: SettingsPatch): Promise<PatchResult> => ({
    ok: true,
    view: { ...VIEW, settings: { ...VIEW.settings, ...settings } },
  }),
  updateBot = async (_target: unknown, settings: BotModelPatch): Promise<PatchResult> => ({
    ok: true,
    view: {
      ...VIEW,
      defaults: {
        ...VIEW.defaults,
        ...(settings.model === undefined ? {} : { model: settings.model }),
        ...(settings.thinkingLevel === undefined ? {} : { thinkingLevel: settings.thinkingLevel }),
      },
    },
  }),
}: {
  sessionKey?: string | null
  connected?: boolean
  busy?: boolean
  scope?: 'composer' | 'none'
  controls?: (target: unknown) => Promise<ControlsView>
  patch?: (sessionKey: string, patch: SettingsPatch) => Promise<PatchResult>
  updateBot?: (target: unknown, patch: BotModelPatch) => Promise<PatchResult>
} = {}) {
  const api = {
    controls: vi.fn(controls),
    patchSession: vi.fn(patch),
    updateBotModel: vi.fn(updateBot),
  } as unknown as AssistantApi
  const store = createAssistantStore(api)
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
      <UiProvider container={null}>
        <Harness sessionKey={sessionKey} connected={connected} busy={busy} scope={scope} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return api
}

const open = async (name: RegExp) => {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' })
  await act(async () => undefined)
}

describe('chat controls', () => {
  it('shows the model and effort as separate labels without a chevron', async () => {
    setup()
    await act(async () => undefined)

    const button = screen.getByRole('button', { name: 'Model and effort: Model A High' })
    expect(within(button).getByText('Model A')).toBeTruthy()
    expect(within(button).getByText('High')).toBeTruthy()
    expect(button.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reset model and effort' })).toBeNull()
    await open(/^Model and effort:/)
    const menu = screen.getByRole('menu')
    const current = menu.querySelector('.model-picker-current') as HTMLElement
    expect(current.textContent).toContain('Model A')
    expect(current.textContent).toContain('High')
    expect(within(menu).getByRole('menuitemradio', { name: 'Default' })).toBeTruthy()
    expect(screen.queryByText('Recommended model')).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /^Use default/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Reasoning effort:/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Permissions:/ })).toBeNull()
  })

  it('clears the conversation override without touching permission', async () => {
    const api = setup()
    await act(async () => undefined)

    await open(/^Model and effort:/)
    const follow = screen.getByRole('menuitem', { name: /^Follow bot model/ })
    expect(follow.textContent).toContain('Model A Medium')
    fireEvent.click(follow)
    await act(async () => undefined)

    expect(api.patchSession).toHaveBeenCalledWith('agent:chief:desk', {
      model: null,
      thinkingLevel: null,
    })
  })

  it('patches the chat when a model is picked and shows what Classify Server saved', async () => {
    const api = setup()
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    await act(async () => undefined)

    expect(api.patchSession).toHaveBeenCalledWith('agent:chief:desk', { model: 'acme/b' })
    expect(screen.getByRole('button', { name: 'Model and effort: Model B High' })).toBeTruthy()
  })

  it('puts the old value back and says why when Classify Server rejects a change', async () => {
    setup({
      patch: async () => ({ ok: false, error: 'This run cannot apply the model while active.' }),
    })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    await act(async () => undefined)

    expect(screen.getByRole('button', { name: 'Model and effort: Model A High' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('cannot apply the model while active')
  })

  it('disables every control with the reason when Classify Server is not connected', async () => {
    const api = setup({ connected: false })
    await act(async () => undefined)

    const model = screen.getByRole('button', { name: /^Model and effort:/ })
    expect(model.getAttribute('aria-disabled')).toBe('true')
    expect(model.getAttribute('aria-label')).toContain('Connect to Classify Server to change this.')
    expect(api.controls).not.toHaveBeenCalled()
  })

  it('starts a new chat from the Settings defaults and keeps changes local until the first send', async () => {
    chatDefaultsStore.set({ model: 'acme/b', thinkingLevel: 'low', permissionMode: 'full' })
    const api = setup({ sessionKey: null })
    await act(async () => undefined)

    expect(JSON.parse(screen.getByTestId('settings').textContent ?? '')).toEqual({
      model: null,
      thinkingLevel: null,
      permissionMode: null,
    })
    expect(screen.getByRole('button', { name: 'Model and effort: Model A Medium' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reset model and effort' })).toBeNull()
    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Extra high' }))
    await act(async () => undefined)

    expect(
      screen.getByRole('button', { name: 'Model and effort: Model A Extra high' }),
    ).toBeTruthy()
    expect(JSON.parse(screen.getByTestId('settings').textContent ?? '').thinkingLevel).toBe('xhigh')
    expect(api.patchSession).not.toHaveBeenCalled()
  })

  it('shows why the model list failed and retries with a catalog refresh', async () => {
    const failed: ControlsView = {
      ...VIEW,
      models: [],
      modelsError: 'The server denied models.list: missing scope operator.read',
    }
    let rebuilt = false
    const api = setup({
      controls: async (target) => {
        if ((target as { refresh?: boolean }).refresh) rebuilt = true
        return rebuilt ? VIEW : failed
      },
    })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    expect(screen.getByRole('status').textContent).toBe(
      'Couldn’t load models. The server denied models.list: missing scope operator.read',
    )
    expect(screen.queryByRole('menuitem', { name: 'Retry' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)

    expect(api.controls).toHaveBeenLastCalledWith({
      agentId: 'chief',
      sessionKey: 'agent:chief:desk',
      refresh: true,
    })
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: 'Model B' })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('opens the model menu with the error and Check again when the controls cannot be read', async () => {
    const api = setup({
      controls: async () => {
        throw new Error('request timed out after 90000ms')
      },
    })
    await act(async () => undefined)

    const chip = screen.getByRole('button', { name: /^Model and effort:/ })
    expect(chip.getAttribute('aria-disabled')).toBeNull()
    await open(/^Model and effort:/)
    expect(screen.getByRole('status').textContent).toContain('request timed out')
    expect(screen.queryByRole('menuitem', { name: 'Retry' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)
    expect(api.controls).toHaveBeenCalledTimes(2)
  })

  it('says when Classify Server is still loading some providers', async () => {
    setup({
      controls: async () => ({ ...VIEW, modelsNotice: 'Still loading models from acme.' }),
    })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    expect(screen.getByRole('status').textContent).toBe('Still loading models from acme.')
    expect(screen.getByRole('menuitemradio', { name: 'Model A' })).toBeTruthy()
  })

  it('routes this chat and this bot scopes to their own targets and resets scope on reopen', async () => {
    const api = setup()
    await act(async () => undefined)

    await open(/^Model and effort:/)
    expect(
      screen.getByRole('menuitemradio', { name: 'This chat' }).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    await act(async () => undefined)
    expect(api.patchSession).toHaveBeenCalledWith('agent:chief:desk', { model: 'acme/b' })
    expect(api.updateBotModel).not.toHaveBeenCalled()

    await open(/^Model and effort:/)
    expect(
      screen.getByRole('menuitemradio', { name: 'This chat' }).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'This bot' }))
    expect(
      screen.getByRole('menuitemradio', { name: 'This bot' }).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }))
    await act(async () => undefined)
    expect(api.updateBotModel).toHaveBeenCalledWith(
      { agentId: 'chief', sessionKey: 'agent:chief:desk' },
      { thinkingLevel: 'low' },
    )
    expect(api.patchSession).toHaveBeenCalledTimes(1)
  })

  it('picks a bot model under This bot and keeps the chat override untouched', async () => {
    const api = setup()
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'This bot' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    await act(async () => undefined)

    expect(api.updateBotModel).toHaveBeenCalledWith(
      { agentId: 'chief', sessionKey: 'agent:chief:desk' },
      { model: 'acme/b' },
    )
    expect(api.patchSession).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Model and effort: Model B High' })).toBeTruthy()
  })

  it('warns before switching a tier bot to a direct model and honours cancel or confirm', async () => {
    let release: (value: PatchResult) => void = () => undefined
    const held = new Promise<PatchResult>((resolve) => {
      release = resolve
    })
    const updateBot = vi.fn(
      async (_target: unknown, _patch: BotModelPatch): Promise<PatchResult> => held,
    )
    setup({
      controls: async () => ({
        ...VIEW,
        defaults: { ...VIEW.defaults, tier: 'standard' },
      }),
      updateBot,
    })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'This bot' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    let dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Switch to a direct model?')).toBeTruthy()
    expect(within(dialog).getByText(/Standard task tier/)).toBeTruthy()
    expect(updateBot).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await act(async () => undefined)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(updateBot).not.toHaveBeenCalled()

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'This bot' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    dialog = await screen.findByRole('alertdialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Switch model' }))
    })
    expect(
      (screen.getByRole('button', { name: 'Switch model' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await act(async () => {
      release({
        ok: true,
        view: {
          ...VIEW,
          defaults: { ...VIEW.defaults, model: 'acme/b', tier: null },
        },
      })
      await held
    })
    await act(async () => undefined)
    expect(updateBot).toHaveBeenCalledWith(
      { agentId: 'chief', sessionKey: 'agent:chief:desk' },
      { model: 'acme/b' },
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows the next-turn toast after a busy target saves a model change', async () => {
    setup({ busy: true })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    await act(async () => undefined)

    const toast = await screen.findByText('The new model applies from the next turn.')
    expect(toast.closest('.toast-host')?.getAttribute('data-placement')).toBe('titlebar')
  })

  it('checks models again while keeping the menu open and shows the loading notice or a failure', async () => {
    let release: (value: ControlsView) => void = () => undefined
    const pending = new Promise<ControlsView>((resolve) => {
      release = resolve
    })
    const api = setup({
      controls: async (target) => {
        if ((target as { refresh?: boolean }).refresh) return pending
        return VIEW
      },
    })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)
    expect(api.controls).toHaveBeenLastCalledWith({
      agentId: 'chief',
      sessionKey: 'agent:chief:desk',
      refresh: true,
    })
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(screen.getByText('Checking models…')).toBeTruthy()
    expect(
      screen.getByRole('menuitem', { name: 'Check again' }).getAttribute('aria-disabled'),
    ).toBe('true')
    await act(async () => {
      release({ ...VIEW, modelsNotice: 'Still loading models from acme.' })
      await pending
    })
    await act(async () => undefined)
    expect(screen.getByRole('status').textContent).toBe('Still loading models from acme.')
    expect(screen.queryByText('Checking models…')).toBeNull()
    cleanup()

    const failing = setup({
      controls: async (target) => {
        if ((target as { refresh?: boolean }).refresh) {
          throw new Error('request timed out')
        }
        return VIEW
      },
    })
    await act(async () => undefined)
    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)
    expect(failing.controls).toHaveBeenLastCalledWith({
      agentId: 'chief',
      sessionKey: 'agent:chief:desk',
      refresh: true,
    })
    expect(screen.getByRole('status').textContent).toContain('request timed out')
    expect(screen.queryByText('Checking models…')).toBeNull()
  })

  it('rolls back a rejected bot change and shows the error', async () => {
    setup({
      updateBot: async () => ({ ok: false, error: 'This bot cannot change.' }),
    })
    await act(async () => undefined)

    await open(/^Model and effort:/)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'This bot' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }))
    await act(async () => undefined)

    expect(screen.getByRole('button', { name: 'Model and effort: Model A High' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain(
      'Could not change this bot: This bot cannot change.',
    )
  })

  it('opens Settings > Models when the account has no usable model', async () => {
    const listener = vi.fn()
    const unbind = bindSettingsNav(listener)
    try {
      setup({
        controls: async () => ({
          ...VIEW,
          models: [
            {
              ref: 'acme/a',
              name: 'Model A',
              unavailable: 'Work key: signed out',
              thinkingLevels: LEVELS,
              thinkingDefault: null,
            },
          ],
        }),
      })
      await act(async () => undefined)

      await open(/^Model and effort:/)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Settings > Models' }))
      await act(async () => undefined)
      expect(listener).toHaveBeenCalledWith('account')
    } finally {
      unbind()
    }
  })
})
