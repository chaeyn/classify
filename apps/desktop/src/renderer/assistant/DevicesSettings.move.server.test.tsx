// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi } from '../../shared/connection'
import type { ServerDevicesApi } from '../../shared/server-devices'
import { classifyServerAccountSource } from '../../main/server/accounts'
import { createServerDevicesService, type ServerDevicesService } from '../../main/server/devices'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { createClassifyServerService, type ClassifyServerService } from '../../main/server/service'
import { DevicesSettings } from './DevicesSettings'
import { UiProvider } from './ui'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  for (const step of cleanups.splice(0).reverse()) await step()
})

const AT = '2026-01-02T03:04:05.000Z'
const KEEP = '2026-01-09T03:04:05.000Z'

async function startServer(): Promise<FakeClassifyServer> {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  return server
}

async function twoServers() {
  const source = await startServer()
  source.setPrimaryDevice('Laptop', 'laptop')
  source.addSshDevice('Home server', 'home-server', 'home')
  source.createBot('ops', 'Ops')
  const target = await startServer()
  target.setPrimaryDevice('Home server', 'home')
  target.setDevice({
    id: 'laptop',
    kind: 'joined',
    name: 'Laptop',
    pairedAt: AT,
    lastSeenAt: AT,
    revoked: false,
  })
  target.createBot('ops', 'Ops')
  return { source, target }
}

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: String(publicKey.export({ format: 'jwk' }).x),
    sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

type Client = {
  connection: ClassifyServerService
  devices: ServerDevicesService
  publicKey: string
}

async function openClient(server: FakeClassifyServer): Promise<Client> {
  let text: string | null = null
  const key = identity()
  const connection = createClassifyServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: key,
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const devices = createServerDevicesService({
    source: classifyServerAccountSource(connection),
    server: connection,
    exec: () => {
      throw new Error('no shell in this test')
    },
    testPollMs: 10,
    testWaitMs: 5000,
  })
  cleanups.push(() => {
    devices.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(devices.snapshot().state).toBe('ready'))
  return { connection, devices, publicKey: key.publicKey }
}

function devicesApi(service: ServerDevicesService): ServerDevicesApi {
  return { ...service, snapshot: async () => service.snapshot() }
}

function connectionApi(service: ClassifyServerService): ClassifyServerApi {
  return {
    get: async () => service.view(),
    pair: (input) => service.pair(input),
    remove: async () => service.remove(),
    move: (reach) => service.move(reach),
    onChange: (listener) => service.onView(listener),
  }
}

function open(client: Client) {
  const host = document.createElement('div')
  document.body.append(host)
  render(
    <UiProvider container={host}>
      <DevicesSettings
        api={devicesApi(client.devices)}
        connection={connectionApi(client.connection)}
      />
    </UiProvider>,
    { container: host },
  )
  return within(host)
}

function rowNamed(view: ReturnType<typeof within>, name: string) {
  const row = view.getByText(name, { selector: '.settings-row-label' }).closest('.settings-row')
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`)
  return row
}

async function press(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

describe('Make this the main device', () => {
  it('marks the main device and says how this app reaches it', async () => {
    const { source } = await twoServers()
    const view = open(await openClient(source))

    await view.findByText('Laptop')
    const main = rowNamed(view, 'Laptop')
    expect(within(main).getByText('Main device')).toBeTruthy()
    expect(within(main).getByText('This app reaches it at')).toBeTruthy()
    expect(within(main).getByTitle(source.url).textContent).toBe(source.url)
    expect(main.querySelector('.devices-action-spacer')).toBeTruthy()
    expect(within(main).getByRole('button', { name: 'Change' })).toBeTruthy()
    expect(
      within(rowNamed(view, 'Home server')).getByRole('button', {
        name: 'Make this the main device…',
      }),
    ).toBeTruthy()
    expect(within(main).queryByRole('button', { name: 'Make this the main device…' })).toBeNull()
  })

  it('holds Move on a blocker, then moves and reconnects with the same device key', async () => {
    const { source, target } = await twoServers()
    const client = await openClient(source)
    const device = client.connection.paired()?.device ?? ''
    target.addDevice(client.publicKey, device)
    source.moveCheck = {
      ...source.moveCheck,
      blockers: [
        { on: 'source', text: 'Turn t-1 is running. Wait for it or stop it.' },
        {
          on: 'target',
          text: 'Home server needs tmux 3.2 or newer.',
          fix: 'sudo apt install tmux',
        },
      ],
    }
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    target.onSend = (turn) => {
      if ('trigger' in turn) setTimeout(() => target.reply(turn.id, 'Hello from Home server.'), 5)
    }
    const view = open(client)
    await view.findByText('Home server')
    await press(
      within(rowNamed(view, 'Home server')).getByRole('button', {
        name: 'Make this the main device…',
      }),
    )

    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText('How will Classify reach Home server?')).toBeTruthy()
    expect((dialog.getByLabelText('ssh host') as HTMLInputElement).value).toBe('home-server')
    await press(dialog.getByRole('radio', { name: 'At an address' }))
    fireEvent.change(dialog.getByLabelText('Address'), { target: { value: target.url } })
    await press(dialog.getByRole('button', { name: 'Check' }))

    expect(await dialog.findByText('Turn t-1 is running. Wait for it or stop it.')).toBeTruthy()
    expect(dialog.getByRole('button', { name: 'Move' })).toHaveProperty('disabled', true)
    expect(dialog.getByText('sudo apt install tmux')).toBeTruthy()
    await press(dialog.getByRole('button', { name: 'Copy command' }))
    expect(writeText).toHaveBeenCalledWith('sudo apt install tmux')
    expect(await dialog.findByRole('button', { name: 'Copied' })).toBeTruthy()

    source.moveCheck = {
      blockers: [],
      notes: ['The app on Work laptop does not follow by itself.'],
      signIns: [
        {
          name: 'claude',
          source: { version: '2.1.0', signedIn: true },
          target: { version: '2.1.0', signedIn: false },
          signInAfter: true,
        },
      ],
      secrets: { carry: false, lost: ['Model account OpenAI key', 'Hook deploy'] },
    }
    await press(dialog.getByRole('button', { name: 'Check again' }))
    await vi.waitFor(() =>
      expect(dialog.getByRole('button', { name: 'Move' })).toHaveProperty('disabled', false),
    )
    expect(dialog.getByText('Sign in on Home server after the move')).toBeTruthy()

    await press(dialog.getByRole('button', { name: 'Move' }))
    const lost = dialog.getByRole('list', { name: 'Does not carry over' })
    expect(within(lost).getByText('Model account OpenAI key')).toBeTruthy()
    expect(within(lost).getByText('Hook deploy')).toBeTruthy()
    const signIns = dialog.getByRole('list', { name: 'Sign in on Home server' })
    expect(within(signIns).getByText('claude')).toBeTruthy()
    expect(source.moveRequests).toEqual([])

    await press(dialog.getByRole('button', { name: 'Move' }))
    await vi.waitFor(() => expect(source.move()?.phase).toBe('locked'))
    expect(source.moveRequests[0]).toMatchObject({
      target: 'home',
      reach: { kind: 'address', url: target.url },
      withoutSecrets: true,
    })

    act(() => {
      source.setMovePhase('carried')
    })
    act(() => {
      source.setMovePhase('handed-over', { handedOverAt: AT, keepUntil: KEEP })
      source.retire({ name: 'Home server', address: null, at: AT })
    })

    expect(await dialog.findByText('Connected to Home server.')).toBeTruthy()
    expect(target.hellos.map((hello) => hello.device)).toContain(device)
    expect(target.pairRequests).toBe(0)
    expect(client.connection.stored()).toMatchObject({
      reach: { kind: 'address', url: target.url },
      device,
      previous: { kind: 'address', url: source.url },
      handover: { device: 'laptop', name: 'Laptop', at: AT, keepUntil: KEEP },
    })

    await press(await dialog.findByRole('button', { name: 'Send a test message' }))
    expect((await dialog.findByRole('status', { name: 'Reply' })).textContent).toBe(
      'Hello from Home server.',
    )
  })

  it('stops at a cancelled move and keeps this app where it was', async () => {
    const { source } = await twoServers()
    const client = await openClient(source)
    const view = open(client)
    await view.findByText('Home server')
    await press(
      within(rowNamed(view, 'Home server')).getByRole('button', {
        name: 'Make this the main device…',
      }),
    )
    const dialog = within(await screen.findByRole('dialog'))
    await press(dialog.getByRole('button', { name: 'Check' }))
    await vi.waitFor(() =>
      expect(dialog.getByRole('button', { name: 'Move' })).toHaveProperty('disabled', false),
    )
    await press(dialog.getByRole('button', { name: 'Move' }))
    await press(dialog.getByRole('button', { name: 'Move' }))
    await vi.waitFor(() => expect(source.move()?.phase).toBe('locked'))

    act(() => {
      source.setMovePhase('cancelled', { reason: 'Home server did not answer.' })
    })

    expect(await dialog.findByText('Home server did not answer.')).toBeTruthy()
    expect(dialog.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(client.connection.stored()?.reach).toEqual({ kind: 'address', url: source.url })

    source.moveCheck = {
      ...source.moveCheck,
      blockers: [{ on: 'target', text: 'Home server did not answer.' }],
    }
    await press(dialog.getByRole('button', { name: 'Try again' }))
    expect(await dialog.findByRole('alert', { name: 'Blockers' })).toBeTruthy()
    expect(dialog.getByText('How will Classify reach Home server?')).toBeTruthy()
    expect(dialog.getByRole('button', { name: 'Move' })).toHaveProperty('disabled', true)
  })

  it('groups the check into blockers, warnings, outside folders, ssh devices, and sign-ins, each with its fix', async () => {
    const { source } = await twoServers()
    const vaultFix = `tar -C /home/test -cf - 'Classify Vault' | ssh home-server "mkdir -p /home/test && tar -C /home/test -xf -"`
    source.moveCheck = {
      blockers: [],
      notes: ['The app on Work laptop does not follow by itself.'],
      signIns: [],
      secrets: { carry: true, lost: [] },
      folders: [{ path: '/home/test/Classify Vault', kind: 'vault', fix: vaultFix }],
      ssh: [
        { device: 'dev-web', name: 'Web box', host: 'web', reached: true, reason: null, fix: null },
        {
          device: 'dev-gpu',
          name: 'GPU box',
          host: 'gpu',
          reached: false,
          reason: 'Permission denied (publickey).',
          fix: 'On Home server, run ssh-copy-id gpu.',
        },
      ],
    }
    const client = await openClient(source)
    const view = open(client)
    await view.findByText('Home server')
    await press(
      within(rowNamed(view, 'Home server')).getByRole('button', {
        name: 'Make this the main device…',
      }),
    )
    const dialog = within(await screen.findByRole('dialog'))
    await press(dialog.getByRole('button', { name: 'Check' }))

    const warnings = within(await dialog.findByRole('region', { name: 'Warnings' }))
    expect(warnings.getByText('The app on Work laptop does not follow by itself.')).toBeTruthy()
    const folders = within(dialog.getByRole('region', { name: 'Folders outside the data folder' }))
    expect(folders.getByText('/home/test/Classify Vault')).toBeTruthy()
    expect(folders.getByText('Vault')).toBeTruthy()
    expect(folders.getByText(vaultFix)).toBeTruthy()
    const ssh = within(dialog.getByRole('region', { name: 'ssh devices from Home server' }))
    expect(ssh.getByText('Reached')).toBeTruthy()
    expect(ssh.getByText('Not reached: Permission denied (publickey).')).toBeTruthy()
    expect(ssh.getByText('On Home server, run ssh-copy-id gpu.')).toBeTruthy()
    expect(dialog.getByRole('button', { name: 'Move' })).toHaveProperty('disabled', false)

    await press(dialog.getByRole('button', { name: 'Move' }))
    const stay = dialog.getByRole('list', { name: 'Folders that stay' })
    expect(within(stay).getByText('/home/test/Classify Vault')).toBeTruthy()
    const unreached = dialog.getByRole('list', { name: 'Not reached from Home server' })
    expect(within(unreached).getByText('GPU box')).toBeTruthy()
    expect(within(unreached).queryByText('Web box')).toBeNull()
  })
})
