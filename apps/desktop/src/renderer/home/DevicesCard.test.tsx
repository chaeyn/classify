// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDateTime, setCurrentLanguage } from '../../shared/i18n'
import type {
  MainDeviceOutcome,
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
  const listeners = new Set<(next: ServerDevicesSnapshot) => void>()
  const refresh = vi.fn<() => Promise<MainDeviceOutcome>>(async () => ({ ok: true }))
  const api: ServerDevicesApi = {
    snapshot: vi.fn(async () => snapshot),
    onChange: vi.fn((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
    add: vi.fn(),
    rename: vi.fn(),
    createPairing: vi.fn(),
    revoke: vi.fn(),
    revokeMachine: vi.fn(),
    stopDaemon: vi.fn(),
    refresh,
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
  const push = (next: ServerDevicesSnapshot) => {
    for (const listener of listeners) listener(next)
  }
  return { api, refresh, push }
}

const REPORTED_TIME = formatDateTime(new Date(STALE), { hour: '2-digit', minute: '2-digit' })
const FRESH_TIME = formatDateTime(new Date(FRESH), { hour: '2-digit', minute: '2-digit' })

beforeEach(() => setCurrentLanguage('en', ['en-US']))

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
  delete (window as { classify?: unknown }).classify
})

describe('DevicesCard', () => {
  it('shows three rows by default, meters, stale rows, and the client note', async () => {
    const { api } = stubDevices()
    const onOpenDetails = vi.fn()
    const { container } = render(<DevicesCard onOpenDetails={onOpenDetails} />)
    await waitFor(() => expect(api.snapshot).toHaveBeenCalled())
    await waitFor(() => expect(container.querySelectorAll('.home-device-row')).toHaveLength(3))

    expect(screen.getByText('2 online, iPhone app connected')).toBeTruthy()
    const headButtons = [
      ...container.querySelectorAll<HTMLButtonElement>('.home-card-devices .home-card-head button'),
    ]
    expect(
      headButtons.map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(['Refresh devices', 'Details'])
    const rows = [...container.querySelectorAll<HTMLElement>('.home-device-row')]
    const homeRow = rows[0]
    expect(homeRow?.textContent).toContain('Home server')
    expect(homeRow?.dataset.stale).toBeUndefined()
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
    expect(meters[0]?.getAttribute('title')).toContain(`Reported ${FRESH_TIME}`)

    const gpuRow = rows[1]
    expect(
      [...(gpuRow?.querySelectorAll('.home-meter-label') ?? [])].map((node) => node.textContent),
    ).toEqual(['CPU', 'RAM', 'Storage'])

    const staleRow = rows[2]
    expect(within(staleRow as HTMLElement).queryByText('Old server')).toBeTruthy()
    expect(staleRow?.textContent).toContain('Offline')
    expect(staleRow?.dataset.stale).toBe('true')
    expect(staleRow?.querySelector('.home-device-reported')?.textContent).toBe(
      `Reported ${REPORTED_TIME}`,
    )
    const staleMeters = [...(staleRow?.querySelectorAll('.home-meter') ?? [])]
    expect(
      staleMeters.map((meter) => meter.querySelector('.home-meter-label')?.textContent),
    ).toEqual(['CPU', 'RAM', 'GPU 30%', 'Storage'])
    expect(staleMeters[0]?.querySelector('.home-meter-value')?.textContent).toBe('50%')
    expect(staleMeters[3]?.querySelector('.home-meter-value')?.textContent).toBe('75%')
    const staleLabel = staleRow?.getAttribute('aria-label') ?? ''
    expect(staleLabel).toContain('Old server, Offline')
    expect(staleLabel).toContain('Device status is stale')
    expect(staleLabel).toContain(`Reported ${REPORTED_TIME}`)
    expect(staleLabel).toContain('CPU 50%')
    expect(staleLabel).toContain('GPU 30%')
    expect(staleLabel).toContain('Storage 75%')

    fireEvent.click(screen.getByRole('button', { name: '1 machines more' }))
    expect(container.querySelectorAll('.home-device-row')).toHaveLength(4)
    expect(screen.getByText('App connected')).toBeTruthy()
    expect(screen.getByText(/Connected only through the app/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(container.querySelectorAll('.home-device-row')).toHaveLength(3)

    fireEvent.click(rows[0] as HTMLElement)
    expect(onOpenDetails).toHaveBeenCalledTimes(1)
  })

  it('marks an online host with an old report as stale and keeps its last known meters', async () => {
    const snapshot: ServerDevicesSnapshot = {
      state: 'ready',
      devices: [],
      machines: [host('stale-online', 'Slow server', capacity({ reportedAt: STALE }))],
      main: { reach: null, previous: null, handover: null, move: null },
    }
    stubDevices(snapshot)
    const { container } = render(<DevicesCard onOpenDetails={() => {}} />)
    await waitFor(() => expect(container.querySelector('.home-device-row')).toBeTruthy())
    const row = container.querySelector<HTMLElement>('.home-device-row') as HTMLElement
    expect(row.dataset.stale).toBe('true')
    expect(row.textContent).toContain('Online')
    expect(row.querySelector('.home-device-stale-tag')?.textContent).toBe('Stale')
    expect(row.querySelector('.home-device-reported')?.textContent).toBe(
      `Reported ${REPORTED_TIME}`,
    )
    expect(
      [...(row.querySelectorAll('.home-meter-label') ?? [])].map((n) => n.textContent),
    ).toEqual(['CPU', 'RAM', 'GPU 30%', 'Storage'])
  })

  it('shows a loading state, disables refresh, and opens details from the header', async () => {
    stubDevices({ state: 'loading' })
    const onOpenDetails = vi.fn()
    render(<DevicesCard onOpenDetails={onOpenDetails} />)
    expect(await screen.findByText('Loading devices…')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Refresh devices' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(onOpenDetails).toHaveBeenCalledTimes(1)
  })

  it('disables refresh while offline or failed', async () => {
    const snapshots: readonly ServerDevicesSnapshot[] = [
      {
        state: 'offline',
        devices: [],
        machines: [host('self', 'Home server', capacity())],
        main: { reach: null, previous: null, handover: null, move: null },
      },
      { state: 'failed', error: 'offline' },
    ]
    for (const snapshot of snapshots) {
      stubDevices(snapshot)
      const { unmount } = render(<DevicesCard onOpenDetails={() => {}} />)
      const button = await screen.findByRole('button', { name: 'Refresh devices' })
      expect((button as HTMLButtonElement).disabled).toBe(true)
      unmount()
    }
  })

  it('refreshes through the api, shows a busy state, and applies the updated snapshot', async () => {
    const { refresh, push } = stubDevices()
    let finish!: (result: MainDeviceOutcome) => void
    refresh.mockImplementation(
      () =>
        new Promise<MainDeviceOutcome>((resolve) => {
          finish = resolve
        }),
    )
    const { container } = render(<DevicesCard onOpenDetails={() => {}} />)
    const button = await screen.findByRole('button', { name: 'Refresh devices' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.dataset.busy).toBe('true')

    const updated: ServerDevicesSnapshot = {
      ...SNAPSHOT,
      machines: [
        host('self', 'Home server', capacity(), { self: true, merged: true }),
        host('gpu', 'GPU server', capacity({ gpus: [] })),
        host('stale', 'Old server', capacity()),
        client('phone', 'iPhone'),
      ],
    }
    act(() => push(updated))
    await act(async () => {
      finish({ ok: true })
    })
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Refresh devices' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    const oldRow = [...container.querySelectorAll<HTMLElement>('.home-device-row')].find((node) =>
      node.textContent?.includes('Old server'),
    )
    expect(oldRow?.dataset.stale).toBeUndefined()
    expect(oldRow?.textContent).toContain('Online')
    expect(oldRow?.querySelector('.home-device-reported')).toBeNull()
    expect(oldRow?.querySelectorAll('.home-meter')).toHaveLength(4)
  })

  it('shows a refresh failure inline without crashing', async () => {
    const { refresh } = stubDevices()
    refresh.mockResolvedValue({ ok: false, error: 'machine.list failed' })
    render(<DevicesCard onOpenDetails={() => {}} />)
    const button = await screen.findByRole('button', { name: 'Refresh devices' })
    fireEvent.click(button)
    expect(await screen.findByText('Could not refresh devices: machine.list failed')).toBeTruthy()
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  })

  it('hides the card when no server is configured', () => {
    ;(window as { classify?: unknown }).classify = {
      serverDevices: { snapshot: async () => ({ state: 'off' }), onChange: () => () => undefined },
    }
    const { container } = render(<DevicesCard onOpenDetails={() => {}} />)
    expect(container.firstChild).toBeNull()
  })
})
