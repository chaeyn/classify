// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_LOCATION,
  NOTIFY_DEFAULTS,
  PLACE_DEFAULTS,
  sshLocation,
  type WorkspacesSettings as Settings,
  type WorkspacesSettingsView,
} from '../../shared/runs'
import { UiProvider } from '../assistant/ui'
import { locationControlKind } from './locationControl'
import { WorkspacesSettings } from './WorkspacesSettings'

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const view = (settings: Settings): WorkspacesSettingsView => ({
  settings,
  locations: [
    { id: LOCAL_LOCATION, kind: 'local', label: 'This Mac' },
    ...settings.remotes.map((remote) => ({
      id: sshLocation(remote.host),
      kind: 'ssh' as const,
      label: remote.host,
    })),
  ],
  recentFolders: {},
  fromEnv: [],
})

const EMPTY: Settings = {
  local: PLACE_DEFAULTS.local,
  remotes: [],
  defaultLocation: LOCAL_LOCATION,
  ...NOTIFY_DEFAULTS,
}

async function renderSettings(initial: Settings = EMPTY) {
  const runs = {
    settings: vi.fn(async () => view(initial)),
    saveSettings: vi.fn(async (settings: Settings) => ({
      ok: true as const,
      view: view(settings),
    })),
    testHost: vi.fn(async () => ({ ok: true as const, tmux: true })),
  }
  Object.assign(window, {
    classify: {
      runs,
      assistant: {
        snapshot: vi.fn(async () => ({
          index: {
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
          },
          runs: [],
          subagents: [],
        })),
      },
    },
  })
  render(
    <UiProvider container={null}>
      <WorkspacesSettings />
    </UiProvider>,
  )
  await screen.findByRole('heading', { name: 'This Mac' })
  return runs
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  })
}

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
})

describe('WorkspacesSettings', () => {
  it('adds a host, makes it the default, and saves both', async () => {
    const runs = await renderSettings()

    fireEvent.click(screen.getByRole('button', { name: 'Add host' }))
    const host = screen.getByRole('group', { name: 'new host' })
    fireEvent.change(within(host).getByLabelText('ssh host'), {
      target: { value: 'home-server' },
    })
    fireEvent.click(screen.getByRole('radio', { name: 'home-server' }))
    await save()

    expect(runs.saveSettings).toHaveBeenCalledWith({
      local: PLACE_DEFAULTS.local,
      remotes: [{ host: 'home-server', ...PLACE_DEFAULTS.ssh }],
      defaultLocation: sshLocation('home-server'),
      ...NOTIFY_DEFAULTS,
    })
    expect(screen.getByText(/^Saved\./)).toBeTruthy()
  })

  it('switches Default location to a menu when host names do not fit the segments', async () => {
    const long = 'build-server-with-a-long-hostname.example.com'
    const runs = await renderSettings({
      ...EMPTY,
      remotes: [{ host: long, ...PLACE_DEFAULTS.ssh }],
    })

    expect(screen.queryByRole('radio', { name: long })).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Default location: This Mac' }), {
      key: 'Enter',
    })
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('menuitemradio', { name: long }))
    await save()

    expect(runs.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ defaultLocation: sshLocation(long) }),
    )
  })

  it('removing the default host saves this computer as the default', async () => {
    const runs = await renderSettings({
      ...EMPTY,
      remotes: [{ host: 'home-server', ...PLACE_DEFAULTS.ssh }],
      defaultLocation: sshLocation('home-server'),
    })

    fireEvent.click(screen.getByRole('button', { name: 'Remove home-server' }))
    await save()

    expect(runs.saveSettings).toHaveBeenCalledWith({ ...EMPTY })
  })

  it('shows why a host is invalid and does not save', async () => {
    const runs = await renderSettings()

    fireEvent.click(screen.getByRole('button', { name: 'Add host' }))
    fireEvent.change(screen.getByLabelText('ssh host'), { target: { value: '-oProxyCommand' } })
    await save()

    expect(runs.saveSettings).not.toHaveBeenCalled()
    expect(screen.getByText(/Enter an ssh host or alias/)).toBeTruthy()
  })
})

describe('locationControlKind', () => {
  it('keeps segments for up to three short names', () => {
    expect(locationControlKind(['This Mac', 'test-box', 'home-server'])).toBe('segmented')
  })

  it('uses a menu for long names or more than three places', () => {
    expect(locationControlKind(['This Mac', 'workstation-long-name'])).toBe('select')
    expect(locationControlKind(['This Mac', 'a', 'b', 'c'])).toBe('select')
  })
})
