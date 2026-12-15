// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { METHOD_NAMES } from '@chaeyn/maru-protocol'
import type { AssistantApi } from '../../shared/assistant'
import { LOCAL_LOCATION, parseLocationId, sshLocation } from '../../shared/runs'
import type { ServerDevicesApi } from '../../shared/server-devices'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { maruServerAccountSource } from '../../main/server/accounts'
import { createServerDevicesService, type ServerDevicesService } from '../../main/server/devices'
import { FakeMaruServer } from '../../main/server/fake-server'
import { createMaruServerService } from '../../main/server/service'
import { createServerSettingsService, type ServerSettingsService } from '../../main/server/settings'
import { locationLabel } from '../runs/format'
import { AssistantContext } from './context'
import { DevicesSettings } from './DevicesSettings'
import { ServerDefaults } from './ServerDefaults'
import { SettingsModal } from './SettingsModal'
import type { SettingsSection } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  delete (window as { maru?: unknown }).maru
  for (const step of cleanups.splice(0).reverse()) await step()
})

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: String(publicKey.export({ format: 'jwk' }).x),
    sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

async function startServer() {
  const server = await FakeMaruServer.start()
  cleanups.push(() => server.close())
  server.setPrimaryDevice('home-server', 'primary')
  return server
}

type Client = { devices: ServerDevicesService; settings: ServerSettingsService }

async function openClient(server: FakeMaruServer): Promise<Client> {
  let text: string | null = null
  const connection = createMaruServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: identity(),
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const source = maruServerAccountSource(connection)
  const devices = createServerDevicesService({
    source,
    server: connection,
    exec: () => {
      throw new Error('no shell in this test')
    },
  })
  const settings = createServerSettingsService({ source })
  cleanups.push(() => {
    devices.stop()
    settings.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(devices.snapshot().state).toBe('ready'))
  await vi.waitFor(() => expect(settings.snapshot().state).toBe('ready'))
  return { devices, settings }
}

function devicesApi(service: ServerDevicesService): ServerDevicesApi {
  return { ...service, snapshot: async () => service.snapshot() }
}

function settingsApi(service: ServerSettingsService): ServerSettingsApi {
  return {
    snapshot: async () => service.snapshot(),
    update: (patch) => service.update(patch),
    updateBot: (edit) => service.updateBot(edit),
    readProfile: () => service.readProfile(),
    writeProfile: (input) => service.writeProfile(input),
    resetReplyStyle: () => service.resetReplyStyle(),
    onChange: (listener) => service.onChange(listener),
  }
}

const OFF: ServerDevicesApi = {
  snapshot: async () => ({ state: 'off' }),
  add: vi.fn(),
  rename: vi.fn(),
  revoke: vi.fn(),
  revokeMachine: vi.fn(),
  stopDaemon: vi.fn(),
  check: vi.fn(),
  move: vi.fn(),
  reconnect: vi.fn(),
  tally: vi.fn(),
  test: vi.fn(),
  oldMain: vi.fn(),
  computer: vi.fn(async () => ({ ok: false as const, error: 'not listed', missing: true })),
  grant: vi.fn(),
  onChange: () => () => undefined,
}

function setBridge(devices: ServerDevicesApi) {
  ;(window as { maru?: unknown }).maru = { serverDevices: devices }
}

function openWindow(
  children: React.ReactNode,
  serverSettings: ServerSettingsApi | null = null,
  platform = 'linux',
) {
  const host = document.createElement('div')
  document.body.append(host)
  render(
    <AssistantContext.Provider
      value={{
        store: createAssistantStore({
          snapshot: async () => ({
            index: { agents: [], sessions: [], routines: [] },
            runs: [],
            subagents: [],
          }),
          subscribe: () => () => undefined,
        } as unknown as AssistantApi),
        platform,
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
        serverSettings,
      }}
    >
      <UiProvider container={host}>{children}</UiProvider>
    </AssistantContext.Provider>,
    { container: host },
  )
  return within(host)
}

function rowNamed(view: ReturnType<typeof within>, name: string) {
  const row = view.getByText(name, { selector: '.settings-row-label' }).closest('.settings-row')
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`)
  return row
}

async function addDevice(view: ReturnType<typeof within>, host: string, name = '') {
  fireEvent.change(view.getByRole('textbox', { name: 'ssh host' }), { target: { value: host } })
  if (name)
    fireEvent.change(view.getByRole('textbox', { name: 'Name' }), { target: { value: name } })
  await act(async () => {
    fireEvent.click(view.getByRole('button', { name: 'Add device' }))
  })
}

describe('Settings → Devices on Maru Server', () => {
  it('lists the main device and ssh devices with their kinds', async () => {
    const server = await startServer()
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )

    expect(await view.findByText('home-server')).toBeTruthy()
    expect(within(rowNamed(view, 'home-server')).getByText('Main device')).toBeTruthy()
    expect(
      within(rowNamed(view, 'home-server')).queryByRole('button', { name: /^Revoke/ }),
    ).toBeNull()
    expect(within(rowNamed(view, 'Build box')).getByText(/ssh build-box/)).toBeTruthy()
  })

  it('adds an ssh device after the server probe', async () => {
    const server = await startServer()
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('home-server')

    await addDevice(view, 'build-box', 'Build box')

    expect(await view.findByText('Added Build box.')).toBeTruthy()
    expect(view.getByText('Build box', { selector: '.settings-row-label' })).toBeTruthy()
    expect(server.devices().find((device) => device.kind === 'ssh')).toMatchObject({
      name: 'Build box',
      sshAlias: 'build-box',
    })
  })

  it('shows the probe failure with a fix hint and adds nothing', async () => {
    const server = await startServer()
    server.probeFailures.set('far-box', 'host-key-unknown: far-box: host key is not known')
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('home-server')

    await addDevice(view, 'far-box')

    const alert = await view.findByRole('alert')
    expect(alert.textContent).toContain('Couldn’t add far-box: far-box: host key is not known')
    expect(alert.textContent).toContain('Run ssh far-box once on the server host')
    expect(server.devices()).toHaveLength(1)
  })

  it('keeps Add off for a value that is not an ssh host', async () => {
    const server = await startServer()
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('home-server')

    fireEvent.change(view.getByRole('textbox', { name: 'ssh host' }), {
      target: { value: '-oProxyCommand=x' },
    })

    expect((view.getByRole('button', { name: 'Add device' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('renames a device', async () => {
    const server = await startServer()
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('Build box')

    fireEvent.click(view.getByRole('button', { name: 'Rename Build box' }))
    fireEvent.change(view.getByRole('textbox', { name: 'Rename Build box' }), {
      target: { value: 'GPU box' },
    })
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    expect(await view.findByText('GPU box')).toBeTruthy()
    expect(server.devices().find((device) => device.id === 'ssh-1')?.name).toBe('GPU box')
  })

  it('asks before revoking and revokes only on confirm', async () => {
    const server = await startServer()
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('Build box')

    fireEvent.click(view.getByRole('button', { name: 'Revoke Build box' }))
    let dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Revoke Build box?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(server.requests.some((request) => request.method === 'device.revoke')).toBe(false)

    fireEvent.click(view.getByRole('button', { name: 'Revoke Build box' }))
    dialog = await screen.findByRole('alertdialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    })

    expect(await view.findByText('Revoked Build box.')).toBeTruthy()
    expect(view.queryByText('Build box', { selector: '.settings-row-label' })).toBeNull()
    expect(server.devices().find((device) => device.id === 'ssh-1')?.revoked).toBe(true)
  })

  it('updates the list from device events', async () => {
    const server = await startServer()
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('home-server')

    let added = server.devices()[0]
    act(() => {
      added = server.addSshDevice('Build box', 'build-box', 'ssh-1')
    })
    expect(await view.findByText('Build box')).toBeTruthy()

    act(() => {
      if (added) server.setDevice({ ...added, revoked: true })
    })
    await vi.waitFor(() => expect(view.queryByText('Build box')).toBeNull())
  })
})

describe('Settings navigation', () => {
  async function renderModal(section: SettingsSection) {
    render(
      <AssistantContext.Provider
        value={{
          store: createAssistantStore({
            snapshot: async () => ({
              index: { agents: [], sessions: [], routines: [] },
              runs: [],
              subagents: [],
            }),
            subscribe: () => () => undefined,
          } as unknown as AssistantApi),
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
          <SettingsModal
            section={section}
            connection={null}
            onSectionChange={vi.fn()}
            onClose={vi.fn()}
          />
        </UiProvider>
      </AssistantContext.Provider>,
    )
    await act(async () => undefined)
  }

  it('hides Devices when no Maru Server is paired', async () => {
    setBridge(OFF)
    await renderModal('devices')

    expect(screen.queryByRole('tab', { name: 'Devices' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy()
  })

  it('shows Devices when a Maru Server is paired', async () => {
    const server = await startServer()
    setBridge(devicesApi((await openClient(server)).devices))
    await renderModal('devices')

    expect(await screen.findByRole('tab', { name: 'Devices', selected: true })).toBeTruthy()
    expect(await screen.findByText('home-server')).toBeTruthy()
  })
})

describe('Server device locations', () => {
  it('lists the primary and ssh devices as locations for server bots and saves the choice', async () => {
    const server = await startServer()
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    const client = await openClient(server)
    const self = server.hellos.at(-1)?.device ?? ''
    act(() => {
      server.setDevice({
        id: self,
        kind: 'client',
        name: 'Laptop',
        pairedAt: null,
        lastSeenAt: null,
        revoked: false,
      })
    })
    setBridge(devicesApi(client.devices))
    const view = openWindow(<ServerDefaults />, settingsApi(client.settings))

    const trigger = await view.findByRole('button', {
      name: 'Server default location: Automatic',
    })
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    const items = screen.getAllByRole('menuitemradio').map((item) => item.textContent)
    expect(items.some((text) => text?.startsWith('home-server'))).toBe(true)
    expect(items.some((text) => text?.startsWith('Build box'))).toBe(true)
    expect(items.some((text) => text?.startsWith('Laptop'))).toBe(false)

    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: /^Build box/ }))
    })

    expect(
      await view.findByRole('button', { name: 'Server default location: Build box' }),
    ).toBeTruthy()
    expect(server.settings().device).toBe('ssh-1')
  })

  async function locationItems(view: ReturnType<typeof within>) {
    const trigger = await view.findByRole('button', {
      name: 'Server default location: Automatic',
    })
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    return screen
      .getAllByRole('menuitemradio')
      .map((item) => item.querySelector('.menu-item-title')?.textContent)
  }

  function placeMachines(server: FakeMaruServer, self: string) {
    const mac = 'a'.repeat(64)
    const row = { pairedAt: null, lastSeenAt: null, revoked: false }
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    server.setDevice({ id: self, kind: 'client', name: 'Laptop', ...row })
    server.setDevice({ id: 'dev-studio', kind: 'joined', name: 'Studio', ...row })
    server.setDevice({ id: 'dev-phone', kind: 'client', name: 'Phone', ...row })
    server.setMachineId(self, mac)
    server.setMachineId('dev-studio', mac)
  }

  it('offers one location per machine with a daemon, names this Mac, and saves its daemon', async () => {
    const server = await startServer()
    const client = await openClient(server)
    const self = server.hellos.at(-1)?.device ?? ''
    act(() => placeMachines(server, self))
    await vi.waitFor(() => {
      const snapshot = client.devices.snapshot()
      const machines = snapshot.state === 'ready' ? snapshot.machines : null
      expect(machines?.find((machine) => machine.self)?.daemon?.id).toBe('dev-studio')
    })
    setBridge(devicesApi(client.devices))
    const view = openWindow(<ServerDefaults />, settingsApi(client.settings), 'darwin')

    expect(await locationItems(view)).toEqual(['Automatic', 'home-server', 'Build box', 'This Mac'])

    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: /^This Mac/ }))
    })
    expect(
      await view.findByRole('button', { name: 'Server default location: This Mac' }),
    ).toBeTruthy()
    expect(server.settings().device).toBe('dev-studio')
  })

  it('offers device rows without app rows on a server without machine.list', async () => {
    const server = await startServer()
    server.features = METHOD_NAMES.filter((method) => method !== 'machine.list')
    const client = await openClient(server)
    const self = server.hellos.at(-1)?.device ?? ''
    act(() => placeMachines(server, self))
    await vi.waitFor(() => {
      const snapshot = client.devices.snapshot()
      expect(snapshot.state === 'ready' ? snapshot.devices.length : 0).toBe(5)
    })
    setBridge(devicesApi(client.devices))
    const view = openWindow(<ServerDefaults />, settingsApi(client.settings), 'darwin')

    expect(await locationItems(view)).toEqual(['Automatic', 'home-server', 'Build box', 'Studio'])
    expect(server.requests.some((request) => request.method === 'machine.list')).toBe(false)
  })

  it('leaves the location row out with no Maru Server devices', async () => {
    const server = await startServer()
    const client = await openClient(server)
    setBridge(OFF)
    const view = openWindow(<ServerDefaults />, settingsApi(client.settings))

    await view.findByRole('button', { name: /^Server default reasoning effort/ })
    expect(view.queryByRole('button', { name: /^Server default location/ })).toBeNull()
  })

  it('keeps saved and local locations as they were', () => {
    expect(locationLabel(undefined, LOCAL_LOCATION)).toBe('This computer')
    expect(locationLabel(undefined, sshLocation('build-box'))).toBe('build-box')
    expect(parseLocationId('device:primary')).toBeNull()
  })
})
