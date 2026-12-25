// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { parsePairingLink } from '@chaeyn/classify-protocol'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import type { ServerDevicesApi } from '../../shared/server-devices'
import { classifyServerAccountSource } from '../../main/server/accounts'
import { createServerDevicesService, type ServerDevicesService } from '../../main/server/devices'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { createClassifyServerService } from '../../main/server/service'
import { AssistantContext } from './context'
import { DevicesSettings } from './DevicesSettings'
import { SettingsModal } from './SettingsModal'
import type { SettingsSection } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  delete (window as { classify?: unknown }).classify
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
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.setPrimaryDevice('home-server', 'primary')
  return server
}

type Client = { devices: ServerDevicesService }

async function openClient(server: FakeClassifyServer): Promise<Client> {
  let text: string | null = null
  const connection = createClassifyServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: identity(),
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const source = classifyServerAccountSource(connection)
  const devices = createServerDevicesService({
    source,
    server: connection,
    exec: () => {
      throw new Error('no shell in this test')
    },
  })
  cleanups.push(() => {
    devices.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(devices.snapshot().state).toBe('ready'))
  return { devices }
}

function devicesApi(service: ServerDevicesService): ServerDevicesApi {
  return { ...service, snapshot: async () => service.snapshot() }
}

const OFF: ServerDevicesApi = {
  snapshot: async () => ({ state: 'off' }),
  add: vi.fn(),
  rename: vi.fn(),
  revoke: vi.fn(),
  revokeMachine: vi.fn(),
  stopDaemon: vi.fn(),
  refresh: vi.fn(),
  check: vi.fn(),
  move: vi.fn(),
  reconnect: vi.fn(),
  tally: vi.fn(),
  test: vi.fn(),
  oldMain: vi.fn(),
  computer: vi.fn(async () => ({ ok: false as const, error: 'not listed', missing: true })),
  grant: vi.fn(),
  createPairing: vi.fn(),
  onChange: () => () => undefined,
}

function setBridge(devices: ServerDevicesApi) {
  ;(window as { classify?: unknown }).classify = { serverDevices: devices }
}

function openWindow(children: React.ReactNode) {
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
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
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

describe('Settings → Devices on Classify Server', () => {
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

  it('pairs a phone with an address QR code and makes a new code on request', async () => {
    const server = await startServer()
    const view = openWindow(
      <DevicesSettings api={devicesApi((await openClient(server)).devices)} />,
    )
    await view.findByText('home-server')

    const address = view.getByRole('textbox', {
      name: 'Server address for the phone',
    }) as HTMLInputElement
    expect(address.value).toBe(server.url)
    const qr = await view.findByRole('img', { name: 'Pairing QR code' })
    expect(qr.tagName.toLowerCase()).toBe('svg')
    const link = view.getByText(/^classify:\/\/pair\?/).textContent ?? ''
    expect(parsePairingLink(link)).toMatchObject({
      kind: 'address',
      address: server.url,
      name: 'iPhone',
    })
    expect(view.getByText(/^Code expires in /)).toBeTruthy()
    const adds = () => server.requests.filter((frame) => frame.method === 'device.add')
    expect(adds()).toHaveLength(1)
    expect(adds()[0]?.params).toMatchObject({ kind: 'client', name: 'iPhone' })

    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'New code' }))
    })
    await vi.waitFor(() => expect(adds()).toHaveLength(2))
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

  it('hides Devices when no Classify Server is paired', async () => {
    setBridge(OFF)
    await renderModal('devices')

    expect(screen.queryByRole('tab', { name: 'Devices' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy()
  })

  it('shows Devices when a Classify Server is paired', async () => {
    const server = await startServer()
    setBridge(devicesApi((await openClient(server)).devices))
    await renderModal('devices')

    expect(await screen.findByRole('tab', { name: 'Devices', selected: true })).toBeTruthy()
    expect(await screen.findByText('home-server')).toBeTruthy()
  })
})
