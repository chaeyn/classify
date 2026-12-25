// @vitest-environment jsdom
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ServerDevice,
  ServerDevicesApi,
  ServerDevicesSnapshot,
} from '../../shared/server-devices'
import { DevicesSettings } from './DevicesSettings'
import { UiProvider } from './ui'

afterEach(cleanup)

const AT = '2026-01-02T03:04:05.000Z'
const URL = 'wss://maru-home-primary.example.com:8443'

const device = (
  patch: Pick<ServerDevice, 'id' | 'kind' | 'name'> & { self?: boolean },
): ServerDevice => ({
  sshAlias: patch.kind === 'ssh' ? 'gpu-box' : null,
  pairedAt: AT,
  lastSeenAt: AT,
  online: true,
  self: false,
  ...patch,
})

function api(): ServerDevicesApi {
  const snapshot: ServerDevicesSnapshot = {
    state: 'ready',
    devices: [
      device({ id: 'home', kind: 'primary', name: 'Home server' }),
      device({ id: 'gpu', kind: 'ssh', name: 'GPU box' }),
      device({ id: 'app', kind: 'client', name: 'Maru (desktop)', self: true }),
    ],
    main: {
      reach: { kind: 'address', url: URL },
      previous: null,
      handover: null,
      move: null,
    },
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
    computer: vi.fn(async () => ({ ok: false as const, error: 'not listed', missing: true })),
    grant: vi.fn(),
    createPairing: vi.fn(),
    onChange: () => () => undefined,
  }
}

function rowNamed(view: ReturnType<typeof within>, name: string): HTMLElement {
  const row = view.getByText(name, { selector: '.settings-row-label' }).closest('.settings-row')
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`)
  return row
}

describe('device row layout', () => {
  it('keeps the address whole and lines Rename up with an empty Revoke slot', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    render(
      <UiProvider container={host}>
        <DevicesSettings api={api()} />
      </UiProvider>,
      { container: host },
    )
    const view = within(host)
    const address = await view.findByTitle(URL)
    expect(address.classList.contains('devices-address')).toBe(true)
    expect(address.textContent).toBe(URL)
    expect(view.getByText('This app reaches it at')).toBeTruthy()

    const main = rowNamed(view, 'Home server')
    expect(main.querySelector('.devices-action-spacer')?.textContent).toBe('Revoke')
    expect(within(main).queryByRole('button', { name: /^Revoke/ })).toBeNull()
    const mainActions = [...(main.querySelector('.devices-row-actions')?.children ?? [])].map(
      (node) => node.textContent,
    )
    expect(mainActions).toEqual(['Rename', 'Revoke'])

    const ssh = rowNamed(view, 'GPU box')
    expect(
      [...(ssh.querySelector('.devices-row-actions')?.querySelectorAll('button') ?? [])].map(
        (button) => button.textContent,
      ),
    ).toEqual(['Make this the main device…', 'Rename', 'Revoke'])
    expect(ssh.querySelector('.devices-action-spacer')).toBeNull()
  })
})
