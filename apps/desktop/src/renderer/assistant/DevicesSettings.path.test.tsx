// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ClassifyServerApi,
  ClassifyServerReach,
  ClassifyServerView,
} from '../../shared/connection'
import type {
  ServerDevice,
  ServerDevicesApi,
  ServerDevicesSnapshot,
} from '../../shared/server-devices'
import { DevicesSettings } from './DevicesSettings'
import { resetRelayLimitNotice } from './connection'
import { resetToasts } from './toasts'
import { ToastHost } from './ToastHost'

const KEY_REACH: ClassifyServerReach = {
  kind: 'key',
  server: 'home',
  publicKey: 'test-key',
  relays: ['https://relay.example.com'],
}

const PRIMARY: ServerDevice = {
  id: 'dev-primary',
  kind: 'primary',
  name: 'Home server',
  sshAlias: null,
  pairedAt: null,
  lastSeenAt: null,
  online: true,
  self: false,
}

const SNAPSHOT: ServerDevicesSnapshot = {
  state: 'ready',
  devices: [PRIMARY],
  main: { reach: KEY_REACH, previous: null, handover: null, move: null },
}

const api: ServerDevicesApi = {
  snapshot: async () => SNAPSHOT,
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

function connection(view: ClassifyServerView): ClassifyServerApi {
  return {
    get: async () => view,
    pair: vi.fn(),
    remove: vi.fn(),
    move: vi.fn(),
    onChange: () => () => undefined,
  }
}

afterEach(() => {
  cleanup()
  resetToasts()
  resetRelayLimitNotice()
  delete (window as { classify?: unknown }).classify
})

describe('DevicesSettings path and relay limit', () => {
  it('shows the active path and RTT on the main device row', async () => {
    const view: ClassifyServerView = {
      reach: KEY_REACH,
      status: { kind: 'connected' },
      path: { kind: 'direct', rtt: 12 },
    }
    render(<DevicesSettings api={api} connection={connection(view)} />)
    expect(await screen.findByText('Direct, 12 ms')).toBeTruthy()
  })

  it('shows the relay limit toast and copies the deploy command', async () => {
    const writeText = vi.fn()
    ;(window as { classify?: unknown }).classify = { clipboard: { writeText } }
    const view: ClassifyServerView = {
      reach: KEY_REACH,
      status: {
        kind: 'reconnecting',
        retryInMs: 1000,
        reason: 'The relay reached its daily free limit.',
        relayLimit: { resetAt: '2026-01-02T03:04:05.000Z' },
      },
      path: null,
    }
    render(
      <>
        <DevicesSettings api={api} connection={connection(view)} />
        <ToastHost />
        <ToastHost placement="titlebar" />
      </>,
    )
    expect(await screen.findByText(/The relay reached its daily free limit/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use my own relay' }))
    expect(writeText).toHaveBeenCalledWith('classify relay deploy')
    expect(await screen.findByText('Copied classify relay deploy.')).toBeTruthy()
  })
})
