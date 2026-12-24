// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import { NO_OVERRIDES, type ControlsView, type PatchResult } from '../../shared/session-settings'
import { ModelControls } from './ChatControls'
import { AssistantContext } from './context'
import { chatDefaultsStore } from './settings'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'
import { useChatControls } from './useChatControls'

afterEach(() => {
  cleanup()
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

function Harness({ sessionKey, connected }: { sessionKey: string | null; connected: boolean }) {
  const model = useChatControls('chief', sessionKey, {
    connected,
    status: connected ? { kind: 'connected' } : { kind: 'off' },
  })
  return (
    <>
      <ModelControls model={model} />
      {model.error && <p role="alert">{model.error}</p>}
      <output data-testid="settings">{JSON.stringify(model.settings)}</output>
    </>
  )
}

function setup({
  sessionKey = 'agent:chief:desk' as string | null,
  connected = true,
  controls = async (): Promise<ControlsView> => VIEW,
  patch = async (): Promise<PatchResult> => ({
    ok: true,
    view: { ...VIEW, settings: { ...VIEW.settings, model: 'acme/b' } },
  }),
}: {
  sessionKey?: string | null
  connected?: boolean
  controls?: (target: unknown) => Promise<ControlsView>
  patch?: () => Promise<PatchResult>
} = {}) {
  const api = {
    controls: vi.fn(controls),
    patchSession: vi.fn(patch),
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
        <Harness sessionKey={sessionKey} connected={connected} />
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
    expect(screen.getByRole('menuitemradio', { name: 'Default Recommended model' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /^Use default/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Reasoning effort:/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Permissions:/ })).toBeNull()
  })

  it('clears the conversation override without touching permission', async () => {
    const api = setup()
    await act(async () => undefined)

    await open(/^Model and effort:/)
    const defaults = screen.getByRole('menuitemradio', { name: 'Default Recommended model' })
    expect(defaults.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(defaults)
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
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry' }))
    await act(async () => undefined)

    expect(api.controls).toHaveBeenLastCalledWith({
      agentId: 'chief',
      sessionKey: 'agent:chief:desk',
      refresh: true,
    })
    await open(/^Model and effort:/)
    expect(screen.getByRole('menuitemradio', { name: 'Model B' })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('opens the model menu with the error and Retry when the controls cannot be read', async () => {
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
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry' }))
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
})
