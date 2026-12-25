// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type {
  DeviceComputer,
  ServerDevice,
  ServerDevicesApi,
  ServerDevicesSnapshot,
  ServerMachine,
  ServerMachinePart,
} from '../../shared/server-devices'
import { languageStore } from '../i18n'
import { DevicesSettings } from './DevicesSettings'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  languageStore.set('en')
  Reflect.deleteProperty(window, 'classify')
})

const AT = '2026-01-02T03:04:05.000Z'
const VERSION = '20261204.1.0'

const part = (
  patch: Partial<ServerMachinePart> & Pick<ServerMachinePart, 'id' | 'kind'>,
): ServerMachinePart => ({
  lastSeenAt: AT,
  state: 'online',
  version: VERSION,
  sshAlias: null,
  ...patch,
})

const device = (
  patch: Partial<ServerDevice> & Pick<ServerDevice, 'id' | 'kind' | 'name'>,
): ServerDevice => ({
  sshAlias: null,
  pairedAt: AT,
  lastSeenAt: AT,
  online: true,
  self: false,
  ...patch,
})

const PRIMARY_MACHINE: ServerMachine = {
  id: 'm-primary',
  name: 'Home server',
  merged: false,
  state: 'online',
  version: VERSION,
  self: false,
  app: null,
  daemon: part({ id: 'dev-primary', kind: 'primary' }),
}

const MERGED_MAC: ServerMachine = {
  id: 'm-mac',
  name: 'mac',
  merged: true,
  state: 'online',
  version: VERSION,
  self: true,
  app: part({ id: 'dev-app', kind: 'client' }),
  daemon: part({ id: 'dev-mac', kind: 'joined' }),
}

const APP_ONLY_MAC: ServerMachine = {
  id: 'm-app-only',
  name: 'Maru (desktop)',
  merged: false,
  state: 'online',
  version: VERSION,
  self: true,
  app: part({ id: 'dev-app', kind: 'client' }),
  daemon: null,
}

const UNMERGED_DAEMON: ServerMachine = {
  id: 'dev-mac',
  name: 'mac',
  merged: false,
  state: 'online',
  version: VERSION,
  self: false,
  app: null,
  daemon: part({ id: 'dev-mac', kind: 'joined' }),
}

const UNMERGED_APP: ServerMachine = {
  id: 'dev-app',
  name: 'Maru (desktop)',
  merged: false,
  state: 'online',
  version: VERSION,
  self: true,
  app: part({ id: 'dev-app', kind: 'client' }),
  daemon: null,
}

const NO_DRIVER: DeviceComputer = {
  ok: true,
  installed: false,
  version: null,
  pinned: true,
  accessibility: 'unknown',
  screenRecording: 'unknown',
  reason: null,
}

const UNPINNED_DRIVER: DeviceComputer = {
  ok: true,
  installed: true,
  version: '0.59.0',
  pinned: false,
  accessibility: 'granted',
  screenRecording: 'granted',
  reason: null,
}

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

function makeApi({
  machines,
  devices = [
    device({ id: 'dev-primary', kind: 'primary', name: 'Home server' }),
    device({ id: 'dev-mac', kind: 'joined', name: 'mac' }),
    device({ id: 'dev-app', kind: 'client', name: 'Maru (desktop)', self: true }),
  ],
  computerByDevice = {},
  stopDaemonResult = { ok: true as const },
  revokeMachineResult = { ok: true as const },
}: {
  machines: readonly ServerMachine[] | null
  devices?: readonly ServerDevice[]
  computerByDevice?: Record<string, DeviceComputer>
  stopDaemonResult?: { ok: true } | { ok: false; error: string; problem: null }
  revokeMachineResult?: { ok: true } | { ok: false; error: string; problem: null }
}) {
  const listeners = new Set<(snapshot: ServerDevicesSnapshot) => void>()
  let currentMachines = machines ? [...machines] : null
  const snapshot = (): ServerDevicesSnapshot => ({
    state: 'ready',
    devices,
    machines: currentMachines,
    main: { reach: null, previous: null, handover: null, move: null },
  })
  const emit = () => {
    for (const listener of listeners) listener(snapshot())
  }
  const rename = vi.fn<ServerDevicesApi['rename']>(async () => ({ ok: true }))
  const revoke = vi.fn<ServerDevicesApi['revoke']>(async () => ({ ok: true }))
  const revokeMachine = vi.fn<ServerDevicesApi['revokeMachine']>(async (id) => {
    if (revokeMachineResult.ok && currentMachines) {
      currentMachines = currentMachines.filter((machine) => machine.id !== id)
      emit()
    }
    return revokeMachineResult
  })
  const stopDaemon = vi.fn<ServerDevicesApi['stopDaemon']>(async (id) => {
    if (stopDaemonResult.ok && currentMachines) {
      currentMachines = currentMachines.flatMap((machine) =>
        machine.id === id
          ? machine.app
            ? [{ ...machine, merged: false, daemon: null }]
            : []
          : [machine],
      )
      emit()
    }
    return stopDaemonResult
  })
  const computer = vi.fn<ServerDevicesApi['computer']>(
    async (id) => computerByDevice[id] ?? NO_DRIVER,
  )
  const api: ServerDevicesApi = {
    snapshot: async () => snapshot(),
    add: vi.fn(),
    rename,
    revoke,
    revokeMachine,
    stopDaemon,
    refresh: vi.fn(),
    check: vi.fn(),
    move: vi.fn(),
    reconnect: vi.fn(),
    tally: vi.fn(),
    test: vi.fn(),
    oldMain: vi.fn(),
    computer,
    grant: vi.fn(async () => ({ ok: true, text: 'ok' })),
    createPairing: vi.fn(),
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return { api, rename, revoke, revokeMachine, stopDaemon, computer }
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
  return { view: within(host) }
}

function rowNamed(view: ReturnType<typeof within>, name: string): HTMLElement {
  const row = view.getByText(name, { selector: '.settings-row-label' }).closest('.settings-row')
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`)
  return row
}

describe('DevicesSettings one row per machine', () => {
  it('renders a merged machine as one row with This device, online state, version, and Workers toggle', async () => {
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api, rename } = makeApi({ machines: [PRIMARY_MACHINE, MERGED_MAC] })
    const { view } = open(api)

    await view.findByText('mac', { selector: '.settings-row-label' })
    const mac = rowNamed(view, 'mac')
    expect(within(mac).getByText('This device')).toBeTruthy()
    expect(within(mac).getByText('Online')).toBeTruthy()
    expect(within(mac).getByText('v20261204.1')).toBeTruthy()
    expect(within(mac).getByText('App + Workers running')).toBeTruthy()
    expect(
      within(mac)
        .getByRole('switch', { name: 'Run Workers on this Mac' })
        .getAttribute('aria-checked'),
    ).toBe('true')
    expect(view.queryByText('Maru (desktop)')).toBeNull()

    fireEvent.click(within(mac).getByRole('button', { name: 'Rename mac' }))
    fireEvent.change(view.getByRole('textbox', { name: 'Rename mac' }), {
      target: { value: 'Studio Mac' },
    })
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })
    expect(rename).toHaveBeenCalledWith({ id: 'dev-mac', name: 'Studio Mac' })
  })

  it('shows App only on an app-only machine', async () => {
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api } = makeApi({ machines: [PRIMARY_MACHINE, APP_ONLY_MAC] })
    const { view } = open(api)

    await view.findByText('Maru (desktop)', { selector: '.settings-row-label' })
    const appRow = rowNamed(view, 'Maru (desktop)')
    expect(within(appRow).getByText('This device')).toBeTruthy()
    expect(within(appRow).getByText('App only')).toBeTruthy()
    expect(within(appRow).queryByRole('switch')).toBeNull()
    expect(within(appRow).queryByRole('button', { name: 'Turn on Workers' })).toBeNull()
  })

  it('shows the cua-driver warning on the merged This device machine row', async () => {
    connectedTo([
      'device.list',
      'machine.list',
      'machine.revoke',
      'machine.daemon.stop',
      'computer.status',
    ])
    const { api, computer } = makeApi({
      machines: [PRIMARY_MACHINE, MERGED_MAC],
      computerByDevice: { 'dev-mac': UNPINNED_DRIVER },
    })
    const { view } = open(api)

    await view.findByText('mac', { selector: '.settings-row-label' })
    const mac = rowNamed(view, 'mac')
    const warning = await within(mac).findByText(
      'Computer use: cua-driver 0.59.0 is installed, but Classify uses 0.62.1. Install 0.62.1 on this Mac.',
    )
    expect(warning.closest('.devices-computer')?.getAttribute('data-tone')).toBe('warn')
    expect(within(mac).getByText('This device')).toBeTruthy()
    expect(computer).toHaveBeenCalledWith('dev-mac')
  })

  it('keeps unmerged old records as separate rows', async () => {
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api } = makeApi({ machines: [PRIMARY_MACHINE, UNMERGED_DAEMON, UNMERGED_APP] })
    const { view } = open(api)

    await view.findByText('mac', { selector: '.settings-row-label' })
    const daemonRow = rowNamed(view, 'mac')
    const appRow = rowNamed(view, 'Maru (desktop)')
    expect(within(daemonRow).queryByText('This device')).toBeNull()
    expect(within(daemonRow).getByText('Joined · runs Workers for the server')).toBeTruthy()
    expect(within(appRow).getByText('This device')).toBeTruthy()
    expect(within(appRow).getByText('App only')).toBeTruthy()
  })

  it('stops only the daemon when toggling Run Workers on this Mac off', async () => {
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api, stopDaemon } = makeApi({ machines: [PRIMARY_MACHINE, MERGED_MAC] })
    const { view } = open(api)

    await view.findByText('mac', { selector: '.settings-row-label' })
    const toggle = view.getByRole('switch', { name: 'Run Workers on this Mac' })
    await act(async () => {
      fireEvent.click(toggle)
    })

    expect(stopDaemon).toHaveBeenCalledWith('m-mac')
    expect(await view.findByText('Stopped Workers on mac.')).toBeTruthy()
    const row = rowNamed(view, 'mac')
    expect(within(row).getByText('App only')).toBeTruthy()
    expect(within(row).queryByRole('switch')).toBeNull()
  })

  it('restores the toggle and shows an error when stopping the daemon fails', async () => {
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api } = makeApi({
      machines: [PRIMARY_MACHINE, MERGED_MAC],
      stopDaemonResult: { ok: false, error: 'daemon refused', problem: null },
    })
    const { view } = open(api)

    const toggle = await view.findByRole('switch', { name: 'Run Workers on this Mac' })
    await act(async () => {
      fireEvent.click(toggle)
    })

    expect(await view.findByText('Couldn’t stop Workers on mac: daemon refused')).toBeTruthy()
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
  })

  it('confirms cutting both app and daemon on machine revoke and calls machine.revoke', async () => {
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api, revoke, revokeMachine } = makeApi({ machines: [PRIMARY_MACHINE, MERGED_MAC] })
    const { view } = open(api)

    await view.findByText('mac', { selector: '.settings-row-label' })
    fireEvent.click(view.getByRole('button', { name: 'Revoke mac' }))

    const dialog = within(await screen.findByRole('alertdialog'))
    expect(dialog.getByText('Revoke mac?')).toBeTruthy()
    expect(
      dialog.getByText(
        'This disconnects both this app and the daemon on this machine from Classify Server at once. Workers, computer use, and device connections stop here. Pair it again with a new code to reconnect.',
      ),
    ).toBeTruthy()

    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Revoke' }))
    })
    expect(revokeMachine).toHaveBeenCalledWith('m-mac')
    expect(revoke).not.toHaveBeenCalled()
    expect(await view.findByText('Revoked mac.')).toBeTruthy()
  })

  it('falls back to device.list rows on an older server without machine.list', async () => {
    connectedTo(['device.list', 'device.rename', 'device.revoke'])
    const { api, revoke, revokeMachine } = makeApi({ machines: [PRIMARY_MACHINE, MERGED_MAC] })
    const { view } = open(api)

    await view.findByText('Maru (desktop)', { selector: '.settings-row-label' })
    expect(view.getByText('mac', { selector: '.settings-row-label' })).toBeTruthy()
    expect(view.queryByRole('switch')).toBeNull()

    fireEvent.click(view.getByRole('button', { name: 'Revoke mac' }))
    const dialog = within(await screen.findByRole('alertdialog'))
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Revoke' }))
    })
    expect(revoke).toHaveBeenCalledWith('dev-mac')
    expect(revokeMachine).not.toHaveBeenCalled()
  })

  it('renders Korean strings while keeping Worker in English', async () => {
    languageStore.set('ko')
    connectedTo(['device.list', 'machine.list', 'machine.revoke', 'machine.daemon.stop'])
    const { api } = makeApi({ machines: [PRIMARY_MACHINE, MERGED_MAC, APP_ONLY_MAC] })
    const { view } = open(api)

    await view.findByText('mac', { selector: '.settings-row-label' })
    const mac = rowNamed(view, 'mac')
    expect(within(mac).getByText('이 기기')).toBeTruthy()
    expect(within(mac).getByText('온라인')).toBeTruthy()
    expect(within(mac).getByText('앱 + Worker 실행 중')).toBeTruthy()
    expect(within(mac).getByRole('switch', { name: '이 Mac에서 Worker 실행' })).toBeTruthy()

    const app = rowNamed(view, 'Maru (desktop)')
    expect(within(app).getByText('앱 전용')).toBeTruthy()
  })
})
