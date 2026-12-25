// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type {
  DeviceComputer,
  ServerDevice,
  ServerDevicesApi,
  ServerDevicesSnapshot,
} from '../../shared/server-devices'
import { DevicesSettings } from './DevicesSettings'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
})

const AT = '2026-01-02T03:04:05.000Z'

const device = (patch: Pick<ServerDevice, 'id' | 'kind' | 'name'>): ServerDevice => ({
  sshAlias: null,
  pairedAt: AT,
  lastSeenAt: AT,
  online: true,
  self: false,
  ...patch,
})

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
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

const NEEDS_GRANT: DeviceComputer = {
  ok: true,
  installed: true,
  version: '0.62.1',
  pinned: true,
  accessibility: 'granted',
  screenRecording: 'denied',
  reason: null,
}

const NO_DRIVER: DeviceComputer = { ...NEEDS_GRANT, installed: false, version: null }

function devicesApi(statuses: Record<string, DeviceComputer[]>) {
  const snapshot: ServerDevicesSnapshot = {
    state: 'ready',
    devices: [
      device({ id: 'home', kind: 'primary', name: 'Home server' }),
      device({ id: 'mac', kind: 'joined', name: 'Test Mac' }),
    ],
    main: { reach: null, previous: null, handover: null, move: null },
  }
  const computer = vi.fn<ServerDevicesApi['computer']>(async (id) => {
    const queue = statuses[id] ?? [NO_DRIVER]
    return queue.length > 1 ? (queue.shift() ?? NO_DRIVER) : (queue[0] ?? NO_DRIVER)
  })
  const grant = vi.fn<ServerDevicesApi['grant']>(async () => ({
    ok: true,
    text: 'permissions guide started',
  }))
  const api: ServerDevicesApi = {
    snapshot: async () => snapshot,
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
    computer,
    grant,
    createPairing: vi.fn(),
    onChange: () => () => undefined,
  }
  return { api, computer, grant }
}

function open(api: ServerDevicesApi) {
  const host = document.createElement('div')
  document.body.append(host)
  render(
    <UiProvider container={host}>
      <DevicesSettings api={api} />
    </UiProvider>,
    { container: host },
  )
  return within(host)
}

function rowNamed(view: ReturnType<typeof within>, name: string): HTMLElement {
  const row = view.getByText(name, { selector: '.settings-row-label' }).closest('.settings-row')
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`)
  return row
}

describe('computer use on a device row', () => {
  it('shows the cua-driver permissions of a Mac and grants them with one press', async () => {
    connectedTo(['device.list', 'computer.status', 'computer.grant'])
    const granted: DeviceComputer = { ...NEEDS_GRANT, screenRecording: 'granted' }
    const { api, grant } = devicesApi({ mac: [NEEDS_GRANT, granted] })
    const view = open(api)
    await view.findByText(
      'Computer use: cua-driver 0.62.1. Accessibility allowed. Screen Recording not allowed.',
    )
    const mac = rowNamed(view, 'Test Mac')
    expect(within(rowNamed(view, 'Home server')).queryByText(/Computer use/)).toBeNull()

    fireEvent.click(within(mac).getByRole('button', { name: 'Grant computer use on Test Mac' }))
    await waitFor(() => expect(grant).toHaveBeenCalledWith('mac'))
    await within(mac).findByText(
      'Computer use: cua-driver 0.62.1. Accessibility allowed. Screen Recording allowed.',
    )
    expect(within(mac).queryByRole('button', { name: /Grant/ })).toBeNull()
  })

  it('tells the person to allow Classify Server and check again while a permission is still off', async () => {
    connectedTo(['device.list', 'computer.status', 'computer.grant'])
    const { api, computer } = devicesApi({ mac: [NEEDS_GRANT] })
    const view = open(api)
    const mac = await view.findByText(/Screen Recording not allowed/)
    const row = mac.closest('.settings-row')
    if (!(row instanceof HTMLElement)) throw new Error('no row')
    fireEvent.click(within(row).getByRole('button', { name: 'Grant computer use on Test Mac' }))
    await within(row).findByText(
      'The permission prompts opened on Test Mac. Allow Classify Server (or CuaDriver, when cua-driver was installed on its own) under Accessibility and Screen Recording in System Settings > Privacy & Security, then check again.',
    )
    const calls = computer.mock.calls.length
    fireEvent.click(within(row).getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(computer.mock.calls.length).toBe(calls + 1))
  })

  it('re-checks permissions automatically when the window regains focus and stops once allowed', async () => {
    connectedTo(['device.list', 'computer.status', 'computer.grant'])
    const granted: DeviceComputer = { ...NEEDS_GRANT, screenRecording: 'granted' }
    const { api, computer } = devicesApi({ mac: [NEEDS_GRANT, granted] })
    const view = open(api)
    await view.findByText(
      'Computer use: cua-driver 0.62.1. Accessibility allowed. Screen Recording not allowed.',
    )
    const mac = rowNamed(view, 'Test Mac')

    fireEvent(window, new Event('focus'))
    await within(mac).findByText(
      'Computer use: cua-driver 0.62.1. Accessibility allowed. Screen Recording allowed.',
    )
    expect(within(mac).queryByRole('button', { name: /Grant/ })).toBeNull()

    const calls = computer.mock.calls.length
    fireEvent(window, new Event('focus'))
    await new Promise((done) => setTimeout(done, 20))
    expect(computer.mock.calls.length).toBe(calls)
  })

  it('shows that cua-driver is installing in the background, and why it failed, on a Mac that has none yet', async () => {
    connectedTo(['device.list', 'computer.status', 'computer.grant'])
    const installing: DeviceComputer = {
      ...NO_DRIVER,
      reason: 'Installing cua-driver 0.62.1 in the background.',
    }
    const failed: DeviceComputer = {
      ...NO_DRIVER,
      reason: 'The cua-driver 0.62.1 installer exited with code 22.',
    }
    const { api } = devicesApi({ home: [installing], mac: [failed] })
    const view = open(api)
    expect(await view.findByText('Installing cua-driver 0.62.1 in the background.')).toBeTruthy()
    expect(
      await view.findByText('The cua-driver 0.62.1 installer exited with code 22.'),
    ).toBeTruthy()
    expect(view.queryByRole('button', { name: /Grant/ })).toBeNull()
  })

  it('asks an older Classify Server nothing and shows no computer row or raw error', async () => {
    connectedTo(['device.list'])
    const { api, computer } = devicesApi({ mac: [NEEDS_GRANT] })
    const view = open(api)
    await view.findByText('Test Mac', { selector: '.settings-row-label' })
    await new Promise((done) => setTimeout(done, 20))
    expect(computer).not.toHaveBeenCalled()
    expect(view.queryByText(/Computer use/)).toBeNull()
    expect(view.queryByText(/unknown method/)).toBeNull()
  })

  it('shows nothing for a Mac that has no cua-driver, or a Mac on an older Maru', async () => {
    connectedTo(['device.list', 'computer.status', 'computer.grant'])
    const { api, computer } = devicesApi({
      home: [NO_DRIVER],
      mac: [
        {
          ok: false,
          error: 'This needs a newer Maru on Test Mac. Update Maru there.',
          missing: false,
        },
      ],
    })
    const view = open(api)
    await waitFor(() => expect(computer).toHaveBeenCalledTimes(2))
    expect(view.queryByText(/Computer use/)).toBeNull()
  })
})
