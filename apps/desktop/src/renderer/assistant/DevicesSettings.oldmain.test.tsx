// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerReach } from '../../shared/connection'
import type {
  OldMainResult,
  ServerDevice,
  ServerDevicesApi,
  ServerDevicesSnapshot,
} from '../../shared/server-devices'
import { DevicesSettings } from './DevicesSettings'
import { UiProvider } from './ui'

afterEach(cleanup)

const AT = '2026-01-02T03:04:05.000Z'

const row = (patch: Pick<ServerDevice, 'id' | 'kind' | 'name'>): ServerDevice => ({
  sshAlias: null,
  pairedAt: AT,
  lastSeenAt: AT,
  online: true,
  self: false,
  ...patch,
})

function stub(previous: ClassifyServerReach, keepUntil: string, result: OldMainResult) {
  const snapshot: ServerDevicesSnapshot = {
    state: 'ready',
    devices: [
      row({ id: 'home', kind: 'primary', name: 'Home server' }),
      row({ id: 'laptop', kind: 'joined', name: 'Laptop' }),
    ],
    main: {
      reach: { kind: 'ssh', host: 'home-server', port: 8787 },
      previous,
      handover: { device: 'laptop', name: 'Laptop', at: AT, keepUntil },
      move: null,
    },
  }
  const oldMain = vi.fn<ServerDevicesApi['oldMain']>(async () => result)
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
    oldMain,
    computer: vi.fn(async () => ({ ok: false as const, error: 'not listed', missing: true })),
    grant: vi.fn(),
    createPairing: vi.fn(),
    onChange: () => () => undefined,
  }
  return { api, oldMain }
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

const LATER = '2099-01-01T00:00:00.000Z'

describe('the old main device', () => {
  it('says when it stopped being the main device and how long its copy is kept', async () => {
    const view = open(
      stub({ kind: 'address', url: 'ws://127.0.0.1:8787' }, LATER, { state: 'done' }).api,
    )
    expect(
      await view.findByText(
        'Was the main device until 2026-01-02. Its copy is kept until 2099-01-01.',
      ),
    ).toBeTruthy()
    expect(view.getByRole('button', { name: 'Go back to Laptop' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Delete the copy on Laptop' })).toBeTruthy()
  })

  it('warns that work on the new main device is lost and shows the command it cannot run', async () => {
    const { api, oldMain } = stub({ kind: 'address', url: 'wss://classify.example.com' }, LATER, {
      state: 'done',
    })
    const view = open(api)
    fireEvent.click(await view.findByRole('button', { name: 'Go back to Laptop' }))

    const dialog = within(await screen.findByRole('alertdialog'))
    expect(dialog.getByText('Go back to Laptop?')).toBeTruthy()
    expect(dialog.getByText(/Everything done on Home server since then is lost/)).toBeTruthy()
    expect(
      dialog.getByText(/Document edits this app still holds are kept and sent back/),
    ).toBeTruthy()
    expect(dialog.getByText('classify primary back')).toBeTruthy()
    expect(dialog.queryByRole('button', { name: 'Go back' })).toBeNull()
    expect(oldMain).not.toHaveBeenCalled()
  })

  it('runs Go back on this computer and shows a failure with the command to finish', async () => {
    const { api, oldMain } = stub({ kind: 'address', url: 'ws://127.0.0.1:8787' }, LATER, {
      state: 'failed',
      error: 'Home server could not be told to stop.',
      command: 'classify primary back',
    })
    const view = open(api)
    fireEvent.click(await view.findByRole('button', { name: 'Go back to Laptop' }))
    const dialog = within(await screen.findByRole('alertdialog'))
    expect(dialog.getByText('This app runs classify primary back on this computer.')).toBeTruthy()

    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Go back' }))
    })

    expect(oldMain).toHaveBeenCalledWith('back')
    expect(dialog.getByRole('alert').textContent).toContain(
      'Home server could not be told to stop.',
    )
    expect(dialog.getByRole('alert').textContent).toContain('classify primary back')
  })

  it('deletes the copy over ssh to the previous host', async () => {
    const { api, oldMain } = stub({ kind: 'ssh', host: 'test-box', port: 8787 }, LATER, {
      state: 'done',
    })
    const view = open(api)
    fireEvent.click(await view.findByRole('button', { name: 'Delete the copy on Laptop' }))
    const dialog = within(await screen.findByRole('alertdialog'))
    expect(
      dialog.getByText('This app runs classify primary forget over ssh to test-box.'),
    ).toBeTruthy()

    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Delete copy' }))
    })

    expect(oldMain).toHaveBeenCalledWith('forget')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('offers nothing once the copy is past its time', async () => {
    const view = open(
      stub({ kind: 'address', url: 'ws://127.0.0.1:8787' }, '2020-01-01T00:00:00.000Z', {
        state: 'done',
      }).api,
    )
    await view.findByText('Laptop')
    expect(view.queryByRole('button', { name: 'Go back to Laptop' })).toBeNull()
  })
})
