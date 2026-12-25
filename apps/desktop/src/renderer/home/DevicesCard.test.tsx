// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import type {
  ServerDeviceCapacity,
  ServerDevicesApi,
  ServerDevicesSnapshot,
  ServerMachine,
} from '../../shared/server-devices'
import { DevicesCard } from './DevicesCard'

const FRESH = new Date().toISOString()
const STALE = '2020-01-01T00:00:00.000Z'
const GB = 1024 ** 3

function capacity(extra: Partial<ServerDeviceCapacity> = {}): ServerDeviceCapacity {
  return {
    cores: 8,
    load: 4,
    totalMemory: 16 * GB,
    freeMemory: 8 * GB,
    workers: 0,
    reportedAt: FRESH,
    gpus: [
      {
        name: 'GPU A',
        utilizationPct: 20,
        memoryTotalBytes: 8 * GB,
        memoryUsedBytes: 2 * GB,
      },
      {
        name: 'GPU B',
        utilizationPct: 40,
        memoryTotalBytes: 8 * GB,
        memoryUsedBytes: 4 * GB,
      },
    ],
    storage: { totalBytes: 1000, freeBytes: 250 },
    ...extra,
  }
}

function host(
  id: string,
  name: string,
  report: ServerDeviceCapacity,
  extra: Partial<ServerMachine> = {},
  daemonState: 'online' | 'offline' = 'online',
): ServerMachine {
  return {
    id,
    name,
    merged: false,
    state: daemonState,
    version: null,
    self: false,
    app: null,
    daemon: {
      id: `daemon-${id}`,
      kind: 'joined',
      lastSeenAt: null,
      state: daemonState,
      version: null,
      sshAlias: null,
      capacity: report,
    },
    ...extra,
  }
}

function client(id: string, name: string): ServerMachine {
  return {
    id,
    name,
    merged: false,
    state: 'online',
    version: null,
    self: false,
    app: {
      id: `app-${id}`,
      kind: 'client',
      lastSeenAt: null,
      state: 'online',
      version: null,
      sshAlias: null,
      capacity: null,
    },
    daemon: null,
  }
}

const SNAPSHOT: ServerDevicesSnapshot = {
  state: 'ready',
  devices: [],
  machines: [
    host('self', 'Home server', capacity(), { self: true, merged: true }),
    host('gpu', 'GPU server', capacity({ gpus: [] })),
    host('stale', 'Old server', capacity({ reportedAt: STALE }), {}, 'offline'),
    client('phone', 'iPhone'),
  ],
  main: { reach: null, previous: null, handover: null, move: null },
}

function stubDevices(snapshot: ServerDevicesSnapshot = SNAPSHOT) {
  const api: ServerDevicesApi = {
    snapshot: vi.fn(async () => snapshot),
    onChange: vi.fn(() => () => undefined),
    add: vi.fn(),
    rename: vi.fn(),
    createPairing: vi.fn(),
    revoke: vi.fn(),
    revokeMachine: vi.fn(),
    stopDaemon: vi.fn(),
    check: vi.fn(),
    move: vi.fn(),
    reconnect: vi.fn(),
    tally: vi.fn(),
    test: vi.fn(),
    oldMain: vi.fn(),
    computer: vi.fn(),
    grant: vi.fn(),
  } as unknown as ServerDevicesApi
  ;(window as { classify?: { serverDevices?: ServerDevicesApi } }).classify = {
    serverDevices: api,
  }
  return api
}

beforeEach(() => setCurrentLanguage('en', ['en-US']))

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
  delete (window as { classify?: unknown }).classify
})

describe('DevicesCard', () => {
  it('shows three rows by default, meters, stale text, and the client note', async () => {
    const api = stubDevices()
    const onOpenDetails = vi.fn()
    const { container } = render(<DevicesCard onOpenDetails={onOpenDetails} />)
    await waitFor(() => expect(api.snapshot).toHaveBeenCalled())
    await waitFor(() => expect(container.querySelectorAll('.home-device-row')).toHaveLength(3))

    expect(screen.getByText('2 online, iPhone app connected')).toBeTruthy()
    const rows = [...container.querySelectorAll<HTMLElement>('.home-device-row')]
    const homeRow = rows[0]
    expect(homeRow?.textContent).toContain('Home server')
    const meters = [...(homeRow?.querySelectorAll('.home-meter') ?? [])]
    expect(meters.map((meter) => meter.querySelector('.home-meter-label')?.textContent)).toEqual([
      'CPU',
      'RAM',
      'GPU 30%',
      'Storage',
    ])
    expect(meters[0]?.querySelector('.home-meter-value')?.textContent).toBe('50%')
    expect(meters[1]?.querySelector('.home-meter-value')?.textContent).toBe('8.0/16.0G')
    expect(meters[3]?.querySelector('.home-meter-value')?.textContent).toBe('75%')
    expect(meters[0]?.getAttribute('title')).toContain('CPU 50%')

    const gpuRow = rows[1]
    expect(
      [...(gpuRow?.querySelectorAll('.home-meter-label') ?? [])].map((node) => node.textContent),
    ).toEqual(['CPU', 'RAM', 'Storage'])

    expect(rows[2]?.textContent).toContain('Device status is stale')
    expect(within(rows[2] as HTMLElement).queryByText('Old server')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '1 machines more' }))
    expect(container.querySelectorAll('.home-device-row')).toHaveLength(4)
    expect(screen.getByText('App connected')).toBeTruthy()
    expect(screen.getByText(/Connected only through the app/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(container.querySelectorAll('.home-device-row')).toHaveLength(3)

    fireEvent.click(rows[0] as HTMLElement)
    expect(onOpenDetails).toHaveBeenCalledTimes(1)
  })

  it('shows a loading state and opens details from the header', async () => {
    stubDevices({ state: 'loading' })
    const onOpenDetails = vi.fn()
    render(<DevicesCard onOpenDetails={onOpenDetails} />)
    expect(await screen.findByText('Loading devices…')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(onOpenDetails).toHaveBeenCalledTimes(1)
  })

  it('hides the card when no server is configured', () => {
    ;(window as { classify?: unknown }).classify = {
      serverDevices: { snapshot: async () => ({ state: 'off' }), onChange: () => () => undefined },
    }
    const { container } = render(<DevicesCard onOpenDetails={() => {}} />)
    expect(container.firstChild).toBeNull()
  })
})
