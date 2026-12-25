// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { MacServerApi } from '../../shared/mac-server'
import type {
  ServerDevicesApi,
  ServerDevicesSnapshot,
  ServerMachine,
  ServerMachinePart,
} from '../../shared/server-devices'
import { DevicesSettings } from './DevicesSettings'
import { createFakeMacServer, type FakeMacCliMode, type FakeMacServerMode } from './fakeMacServer'
import { listToasts, resetToasts } from './toasts'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  resetToasts()
  Reflect.deleteProperty(window, 'classify')
})

const AT = '2026-01-02T03:04:05.000Z'

const part = (id: string, kind: ServerMachinePart['kind']): ServerMachinePart => ({
  id,
  kind,
  lastSeenAt: AT,
  state: 'online',
  version: '20261204.1.0',
  sshAlias: null,
})

const machine = (patch: Partial<ServerMachine> & Pick<ServerMachine, 'id' | 'name'>) => ({
  merged: false,
  state: 'online' as const,
  version: '20261204.1.0',
  self: false,
  app: null,
  daemon: null,
  ...patch,
})

const HOME_SERVER = machine({
  id: 'm-home',
  name: 'Home server',
  daemon: part('d-home', 'primary'),
})
const JOINED_MAC = machine({
  id: 'm-mac',
  name: 'Test Mac',
  merged: true,
  self: true,
  app: part('d-app', 'client'),
  daemon: part('d-mac', 'joined'),
})
const MAIN_MAC = machine({
  id: 'm-mac',
  name: 'Test Mac',
  merged: true,
  self: true,
  app: part('d-app', 'client'),
  daemon: part('d-mac', 'primary'),
})

function connected() {
  const view: ClassifyServerView = {
    reach: { kind: 'ssh', host: 'test-box', port: 8787 },
    status: { kind: 'connected', features: ['device.list', 'machine.list', 'machine.daemon.stop'] },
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

function devicesApi(machines: readonly ServerMachine[]): ServerDevicesApi {
  const snapshot: ServerDevicesSnapshot = {
    state: 'ready',
    devices: [],
    machines,
    main: { reach: null, previous: null, handover: null, move: null },
  }
  return {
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
    computer: vi.fn(async () => ({
      ok: true as const,
      installed: false,
      version: null,
      pinned: true,
      accessibility: 'unknown' as const,
      screenRecording: 'unknown' as const,
      reason: null,
    })),
    grant: vi.fn(),
    createPairing: vi.fn(),
    onChange: () => () => undefined,
  }
}

function spyOn(api: MacServerApi) {
  return {
    ...api,
    retry: vi.fn(api.retry),
    rejoin: vi.fn(api.rejoin),
    setRun: vi.fn(api.setRun),
    linkCli: vi.fn(api.linkCli),
    addToPath: vi.fn(api.addToPath),
  }
}

async function open(
  machines: readonly ServerMachine[],
  mode: FakeMacServerMode,
  cli: FakeMacCliMode = 'linked',
) {
  connected()
  const macApi = spyOn(createFakeMacServer(mode, cli))
  render(
    <UiProvider container={document.body}>
      <DevicesSettings api={devicesApi(machines)} macApi={macApi} />
    </UiProvider>,
  )
  await screen.findByText('Test Mac', { selector: '.settings-row-label' })
  const row = screen
    .getByText('Test Mac', { selector: '.settings-row-label' })
    .closest('.settings-row')
  if (!(row instanceof HTMLElement)) throw new Error('no row for this Mac')
  return { row: within(row), macApi }
}

describe('Settings → Devices on this Mac', () => {
  it('shows the server status and the switch on this Mac’s row only', async () => {
    const { row } = await open([HOME_SERVER, JOINED_MAC], 'joined')
    expect(
      row.getByText('Classify Server 20261204.1 runs on this Mac for the main device.'),
    ).toBeTruthy()
    expect(
      row
        .getByRole('switch', { name: 'Run Classify Server on this Mac' })
        .getAttribute('aria-checked'),
    ).toBe('true')
    expect(row.queryByRole('switch', { name: 'Run Workers on this Mac' })).toBeNull()
    expect(row.getByText('The classify command works in Terminal.')).toBeTruthy()
    expect(screen.getAllByRole('switch')).toHaveLength(1)
  })

  it('turns the server off on a joined Mac', async () => {
    const { row, macApi } = await open([HOME_SERVER, JOINED_MAC], 'joined')
    await act(async () => {
      fireEvent.click(row.getByRole('switch', { name: 'Run Classify Server on this Mac' }))
    })
    expect(macApi.setRun).toHaveBeenCalledWith(false)
    expect(
      row.getByText('Classify Server does not run on this Mac. Its files and data are kept.'),
    ).toBeTruthy()
  })

  it('refuses to turn the server off while this Mac is the main device', async () => {
    const { row, macApi } = await open([MAIN_MAC], 'ready')
    await act(async () => {
      fireEvent.click(row.getByRole('switch', { name: 'Run Classify Server on this Mac' }))
    })
    expect(macApi.setRun).not.toHaveBeenCalled()
    expect(listToasts().map((toast) => toast.message)).toEqual([
      'This Mac is the main device. Move it to another device first.',
    ])
  })

  it('shows a failed step with Try again', async () => {
    const { row, macApi } = await open([HOME_SERVER, JOINED_MAC], 'failed')
    expect(
      row.getByText('classify service install failed: launchctl bootstrap gui/501 returned 5.'),
    ).toBeTruthy()
    await act(async () => {
      fireEvent.click(row.getByRole('button', { name: 'Try again' }))
    })
    expect(macApi.retry).toHaveBeenCalledTimes(1)
  })

  it('offers Join again instead of Try again when the device key does not match', async () => {
    const { row, macApi } = await open([HOME_SERVER, JOINED_MAC], 'mismatch')
    expect(
      row.getByText(
        'This Mac’s device key does not match its join record, so Classify Server cannot start.',
      ),
    ).toBeTruthy()
    expect(row.queryByRole('button', { name: 'Try again' })).toBeNull()
    await act(async () => {
      fireEvent.click(row.getByRole('button', { name: 'Join again' }))
    })
    expect(macApi.rejoin).toHaveBeenCalledTimes(1)
    expect(
      row.getByText('Classify Server 20261204.1 runs on this Mac for the main device.'),
    ).toBeTruthy()
  })

  it.each<[FakeMacCliMode, string, string | null]>([
    ['missing', 'The classify command is not linked.', 'Link the classify command'],
    [
      'not-on-path',
      '/Users/test/.local/bin/classify is not on your PATH, so Terminal does not find classify.',
      'Add to PATH',
    ],
    ['shadowed', 'Terminal runs another classify first: /opt/homebrew/bin/classify.', null],
    ['foreign', '/Users/test/.local/bin/classify is another program. Classify left it.', null],
  ])('checks the classify command when it is %s', async (cli, text, action) => {
    const { row, macApi } = await open([HOME_SERVER, JOINED_MAC], 'joined', cli)
    expect(row.getByText(text)).toBeTruthy()
    if (action === null) {
      expect(
        row.queryByRole('button', { name: /Link the classify command|Add to PATH/ }),
      ).toBeNull()
      return
    }
    await act(async () => {
      fireEvent.click(row.getByRole('button', { name: action }))
    })
    expect(cli === 'missing' ? macApi.linkCli : macApi.addToPath).toHaveBeenCalledTimes(1)
    expect(row.getByText('The classify command works in Terminal.')).toBeTruthy()
  })

  it('adds nothing off a Mac', async () => {
    connected()
    render(
      <UiProvider container={document.body}>
        <DevicesSettings api={devicesApi([HOME_SERVER, JOINED_MAC])} macApi={null} />
      </UiProvider>,
    )
    await screen.findByText('Test Mac', { selector: '.settings-row-label' })
    expect(screen.queryByRole('switch', { name: 'Run Classify Server on this Mac' })).toBeNull()
    expect(screen.getByRole('switch', { name: 'Run Workers on this Mac' })).toBeTruthy()
  })
})
