// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import { NO_OVERRIDES, type ControlsView } from '../../shared/session-settings'
import { UPDATER_DEFAULTS, type UpdaterSnapshot } from '../../shared/updater'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { AssistantContext } from './context'
import { createFakeServerSettings } from './fakeServerSettings'
import { appearanceStore, chatDefaultsStore } from './settings'
import { SettingsModal } from './SettingsModal'
import type { SettingsSection } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  window.localStorage.removeItem('maru.settings.advanced-collapsed')
  chatDefaultsStore.set(NO_OVERRIDES)
  delete (window as { classify?: unknown }).classify
})

const VIEW: ControlsView = {
  models: [
    {
      ref: 'acme/model-a',
      name: 'Model A',
      unavailable: null,
      thinkingLevels: [{ id: 'high', label: 'high' }],
      thinkingDefault: null,
    },
  ],
  settings: NO_OVERRIDES,
  defaults: {
    model: 'acme/model-a',
    thinkingLevel: null,
    thinkingLevels: [],
    permissionMode: null,
  },
}

function api(): AssistantApi {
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
    controls: vi.fn(async () => VIEW),
    patchSession: vi.fn(async () => ({ ok: true as const, view: VIEW })),
    subscribe: vi.fn(() => () => undefined),
  }
}

async function renderSettings(
  section: SettingsSection = 'general',
  serverSettings?: ServerSettingsApi,
) {
  const store = createAssistantStore(api())
  store.start()
  function Settings() {
    const [selected, setSelected] = useState(section)
    return (
      <SettingsModal
        section={selected}
        connection={null}
        onSectionChange={setSelected}
        onClose={vi.fn()}
      />
    )
  }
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
        serverSettings,
      }}
    >
      <UiProvider container={null}>
        <Settings />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await act(async () => undefined)
}

const root = document.documentElement
const savedAppearance = () => JSON.parse(window.localStorage.getItem('maru.appearance') ?? 'null')

describe('SettingsModal', () => {
  it('shows only language, voice input language, theme, and reply suggestions in General', async () => {
    await renderSettings('general', createFakeServerSettings())
    const general = screen.getByRole('tabpanel', { name: 'General' })
    expect(within(general).getByRole('radiogroup', { name: 'Theme' })).toBeTruthy()
    expect(within(general).getByRole('radiogroup', { name: 'Language' })).toBeTruthy()
    expect(within(general).getByRole('combobox', { name: 'Voice input language' })).toBeTruthy()
    expect(within(general).queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(within(general).queryByRole('radiogroup', { name: 'Transparency' })).toBeNull()
    expect(within(general).queryByRole('radiogroup', { name: 'App icon' })).toBeNull()
    expect(within(general).queryByRole('switch', { name: 'Show Maru on Discord' })).toBeNull()
  })

  it('finds a settings section by a control label and opens the result with Enter', async () => {
    await renderSettings()
    const search = screen.getByRole('searchbox', { name: 'Search settings' }) as HTMLInputElement

    fireEvent.change(search, { target: { value: 'no matching settings' } })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.getByRole('status').textContent).toBe('No settings found.')

    fireEvent.change(search, { target: { value: 'sound' } })
    expect(screen.getAllByRole('tab')).toEqual([screen.getByRole('tab', { name: 'Notifications' })])
    fireEvent.keyDown(search, { key: 'Enter' })

    expect(search.value).toBe('')
    expect(screen.getByRole('tab', { name: 'General' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Notifications', selected: true })).toBeTruthy()
    const panel = screen.getByRole('tabpanel', { name: 'Notifications' })
    expect(within(panel).getByRole('switch', { name: 'Play a sound' })).toBeTruthy()
  })

  it('shows the installed version and update controls in the Updates tab', async () => {
    const snapshot: UpdaterSnapshot = {
      currentVersion: '0.4.2-beta.1',
      releaseNotes: '',
      status: { kind: 'idle' },
      settings: UPDATER_DEFAULTS,
      allowed: true,
      gate: { kind: 'hidden' },
      server: null,
      devices: [],
    }
    Object.assign(window, {
      classify: {
        updater: {
          get: async () => snapshot,
          onChange: () => () => undefined,
        },
      },
    })
    await renderSettings()

    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Updates' }), { key: 'Enter' })

    const panel = screen.getByRole('tabpanel', { name: 'Updates' })
    expect(await within(panel).findByText('0.4.2-beta.1 · Beta build')).toBeTruthy()
    expect(within(panel).getByRole('radiogroup', { name: 'Update channel' })).toBeTruthy()
    expect(
      within(panel).queryByRole('switch', { name: 'Check for updates automatically' }),
    ).toBeNull()
    expect(within(panel).queryByRole('button', { name: 'Send feedback' })).toBeNull()
    expect(within(panel).getByRole('button', { name: 'Check for updates' })).toBeTruthy()
  })

  it('switches the theme on <html> and remembers the choice', async () => {
    await renderSettings()

    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(root.dataset['theme']).toBe('light')
    expect(screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(root.dataset['theme']).toBe('dark')
    expect(savedAppearance()).toMatchObject({ theme: 'dark' })
  })

  it('follows the OS color scheme when set to System', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? false : true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    await renderSettings()

    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Theme' })).getByRole('radio', {
        name: 'System',
      }),
    )
    expect(root.dataset['theme']).toBe('light')
    vi.unstubAllGlobals()
  })

  it('does not offer a manual accent picker', async () => {
    await renderSettings()
    expect(screen.queryByRole('radiogroup', { name: 'Accent color' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Custom accent hex' })).toBeNull()
  })

  it('changes the Mac Dock icon and remembers the selected artwork', async () => {
    appearanceStore.set({ ...appearanceStore.get(), appIcon: 'color' })
    const setAppIcon = vi.fn()
    Object.assign(window, {
      classify: { platform: 'darwin', setWindowMaterial: vi.fn(), setAppIcon },
    })
    await renderSettings()

    const picker = within(screen.getByRole('radiogroup', { name: 'App icon' }))
    const outline = picker.getByRole('radio', { name: 'Outline' })
    const color = picker.getByRole('radio', { name: 'Color' })
    const darkOutline = picker.getByRole('radio', { name: 'Dark outline' })
    expect(color.getAttribute('aria-checked')).toBe('true')
    expect(picker.getAllByRole('radio')).toHaveLength(3)

    fireEvent.click(outline)
    expect(outline.getAttribute('aria-checked')).toBe('true')
    expect(savedAppearance()).toMatchObject({ appIcon: 'outline' })
    expect(setAppIcon).toHaveBeenLastCalledWith('outline')

    fireEvent.click(darkOutline)
    expect(darkOutline.getAttribute('aria-checked')).toBe('true')
    expect(savedAppearance()).toMatchObject({ appIcon: 'dark-outline' })
    expect(setAppIcon).toHaveBeenLastCalledWith('dark-outline')

    fireEvent.click(color)
    expect(color.getAttribute('aria-checked')).toBe('true')
    expect(savedAppearance()).toMatchObject({ appIcon: 'color' })
    expect(setAppIcon).toHaveBeenLastCalledWith('color')
  })

  it('keeps a saved Dock icon and the other appearance choices when changing it', async () => {
    const setAppIcon = vi.fn()
    Object.assign(window, {
      classify: { platform: 'darwin', setWindowMaterial: vi.fn(), setAppIcon },
    })
    appearanceStore.set({ theme: 'dark', material: 'solid', appIcon: 'outline' })
    await renderSettings()

    const picker = within(screen.getByRole('radiogroup', { name: 'App icon' }))
    expect(picker.getByRole('radio', { name: 'Outline' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(picker.getByRole('radio', { name: 'Dark outline' }))
    expect(savedAppearance()).toMatchObject({
      theme: 'dark',
      material: 'solid',
      appIcon: 'dark-outline',
    })
    expect(setAppIcon).toHaveBeenLastCalledWith('dark-outline')
  })

  it('hides the Dock icon picker on other platforms', async () => {
    Object.assign(window, { classify: { platform: 'win32' } })
    await renderSettings()

    expect(screen.queryByRole('radiogroup', { name: 'App icon' })).toBeNull()
  })

  it('does not show Computer use under Advanced on macOS', async () => {
    Object.assign(window, { classify: { platform: 'darwin' } })
    await renderSettings()

    const names = within(screen.getByRole('group', { name: 'Advanced' }))
      .getAllByRole('tab')
      .map((tab) => tab.textContent)
    expect(names).toEqual(['Connection', 'Workspaces', 'Cleanup'])
    expect(screen.queryByRole('tab', { name: 'Computer use' })).toBeNull()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'computer use' },
    })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.getByRole('status').textContent).toBe('No settings found.')
  })

  it('does not offer a permission picker for new chats', async () => {
    await renderSettings()

    expect(screen.queryByRole('button', { name: /^Default permissions/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Permissions:/ })).toBeNull()
  })

  it('shows the nine settings sections and the device pages under Advanced', async () => {
    await renderSettings()

    const names = (label: string) =>
      within(screen.getByRole('group', { name: label }))
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    expect(names('App')).toEqual(['General', 'Notifications', 'Updates'])
    expect(names('Bots')).toEqual(['Models', 'Usage', 'Memory', 'Keys'])
    expect(screen.queryByRole('group', { name: 'Connections' })).toBeNull()
    expect(names('Advanced')).toEqual(['Connection', 'Workspaces', 'Cleanup'])
    expect(screen.queryByRole('tab', { name: 'Designer' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Notes' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Voice' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Setup check' })).toBeNull()
  })

  it('starts with Advanced expanded and remembers when the user collapses it', async () => {
    window.localStorage.removeItem('maru.settings.advanced-collapsed')
    await renderSettings()

    const toggle = screen.getByRole('button', { name: 'Advanced' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Cleanup' })).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('tab', { name: 'Cleanup' })).toBeNull()
    expect(window.localStorage.getItem('maru.settings.advanced-collapsed')).toBe('1')

    cleanup()
    await renderSettings()
    expect(screen.getByRole('button', { name: 'Advanced' }).getAttribute('aria-expanded')).toBe(
      'false',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    expect(window.localStorage.getItem('maru.settings.advanced-collapsed')).toBeNull()
  })

  it('lists Workspaces among the sections and explains it needs the desktop app', async () => {
    await renderSettings('workspaces')

    expect(screen.getByRole('tab', { name: 'Workspaces', selected: true })).toBeTruthy()
    expect(screen.getByText('Workspaces need the desktop app.')).toBeTruthy()
  })

  it('shows model accounts as shared across all bots', async () => {
    await renderSettings('account')

    expect(screen.getByRole('tab', { name: 'Models', selected: true })).toBeTruthy()
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByText(/Shared across all bots/)).toBeTruthy()
  })
})
