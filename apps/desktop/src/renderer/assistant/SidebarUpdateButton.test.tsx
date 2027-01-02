/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdaterSnapshot } from '../../shared/updater'
import { AssistantContext } from './context'
import { SidebarUpdateButton } from './SidebarUpdateButton'
import type { AssistantState, AssistantStore } from './store'
import { UiProvider } from './ui'

function snapshot(
  status: UpdaterSnapshot['status'],
  gate: UpdaterSnapshot['gate'] = { kind: 'hidden' },
  server: string | null = null,
  devices: UpdaterSnapshot['devices'] = [],
): UpdaterSnapshot {
  return {
    status,
    settings: { autoCheck: true, channel: 'stable' },
    currentVersion: '0.1.0',
    releaseNotes: '',
    allowed: true,
    gate,
    server,
    devices,
  }
}

function storeWith(running: boolean): AssistantStore {
  const state = {
    runs: running ? { r1: { state: 'running' } } : {},
    subagents: {},
    index: { sessions: [] },
  } as unknown as AssistantState
  return {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
}

function renderButton(running = false) {
  render(
    <AssistantContext.Provider
      value={{
        store: storeWith(running),
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <SidebarUpdateButton hintSide="top" />
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (window as { classify?: unknown }).classify
  window.history.replaceState(null, '', '/')
})

function focusByKeyboard(element: HTMLElement) {
  fireEvent.keyDown(document, { key: 'Tab' })
  act(() => {
    element.focus()
  })
}

describe('SidebarUpdateButton', () => {
  it('counts up toward the reported download percentage and restores the update icon at ready', async () => {
    let push: (next: UpdaterSnapshot) => void = () => undefined
    let frame: FrameRequestCallback = () => undefined
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => snapshot({ kind: 'available', version: '0.2.0' }),
        onChange: (listener: typeof push) => {
          push = listener
          return () => undefined
        },
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    act(() => push(snapshot({ kind: 'downloading', percent: 28.7 })))
    expect(button.textContent).toBe('28%')
    expect(button.querySelector('.lucide-ellipsis')).toBeNull()
    expect(button.getAttribute('aria-busy')).toBe('true')

    act(() => push(snapshot({ kind: 'downloading', percent: 99.9 })))
    expect(button.textContent).toBe('28%')
    act(() => frame(0))
    act(() => frame(80))
    expect(Number.parseInt(button.textContent ?? '', 10)).toBeGreaterThan(28)
    expect(Number.parseInt(button.textContent ?? '', 10)).toBeLessThan(99)
    act(() => frame(240))
    expect(button.textContent).toBe('99%')

    act(() => push(snapshot({ kind: 'ready', version: '0.2.0' })))
    expect(button.querySelector('svg')).not.toBeNull()
    expect(button.getAttribute('aria-busy')).toBe('false')
  })

  it('shows a running download without a known version and skips motion when requested', async () => {
    let push: (next: UpdaterSnapshot) => void = () => undefined
    let initial: (next: UpdaterSnapshot) => void = () => undefined
    const frame = vi.fn()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.stubGlobal('requestAnimationFrame', frame)
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: () => new Promise<UpdaterSnapshot>((resolve) => (initial = resolve)),
        onChange: (listener: typeof push) => {
          push = listener
          return () => undefined
        },
      },
    }
    renderButton()
    act(() => push(snapshot({ kind: 'downloading', percent: 52 })))
    const button = screen.getByRole('button', { name: /^Update/ })
    expect(button.textContent).toBe('52%')
    expect((button as HTMLButtonElement).disabled).toBe(true)
    await act(async () => initial(snapshot({ kind: 'available', version: '0.2.0' })))
    expect(button.textContent).toBe('52%')
    act(() => push(snapshot({ kind: 'downloading', percent: 85 })))
    expect(button.textContent).toBe('85%')
    expect(frame).not.toHaveBeenCalled()
  })

  it('renders nothing without an update', async () => {
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => snapshot({ kind: 'not-available' }),
        onChange: () => () => undefined,
      },
    }
    renderButton()
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Update/ })).toBeNull())
  })

  it('shows a primary cloud button and restarts through the fake updater', async () => {
    const restart = vi.fn(async () => ({ ok: true as const }))
    const ready = snapshot({ kind: 'ready', version: '0.2.0' })
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => ready,
        check: async () => ready,
        restartToUpdate: restart,
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    expect(button.className).toContain('sidebar-footer-update')
    expect(button.querySelector('svg')).not.toBeNull()
    focusByKeyboard(button)
    expect((await screen.findByRole('tooltip')).textContent).toContain('0.1.0 → 0.2.0')
    fireEvent.click(button)
    await waitFor(() => expect(restart).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.querySelector('.lucide-ellipsis')).not.toBeNull()
  })

  it('brings the button back with the error when the restart fails', async () => {
    const restart = vi.fn(async () => ({ ok: false as const, message: 'Server update failed.' }))
    const ready = snapshot({ kind: 'ready', version: '0.2.0' })
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => ready,
        check: async () => ready,
        restartToUpdate: restart,
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    fireEvent.click(button)
    expect((await screen.findByRole('alertdialog')).textContent).toContain('Server update failed.')
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(button.querySelector('.lucide-ellipsis')).toBeNull()
    expect(button.querySelector('svg')).not.toBeNull()
  })

  it('asks before restarting over a running agent', async () => {
    const restart = vi.fn(async () => ({ ok: true as const }))
    const ready = snapshot({ kind: 'ready', version: '0.2.0' })
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => ready,
        check: async () => ready,
        restartToUpdate: restart,
        onChange: () => () => undefined,
      },
    }
    renderButton(true)
    fireEvent.click(await screen.findByRole('button', { name: /^Update/ }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    expect(restart).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Restart anyway' }))
    await waitFor(() => expect(restart).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(
      screen.getByRole('button', { name: /^Update/ }).querySelector('.lucide-ellipsis'),
    ).not.toBeNull()
  })

  it('checks when the feed reports an update that is not downloaded yet', async () => {
    const check = vi.fn(async () => snapshot({ kind: 'error', message: 'offline' }))
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () =>
          snapshot({ kind: 'idle' }, { kind: 'optional', latest: '0.3.0', text: 'Notes' }),
        check,
        restartToUpdate: vi.fn(),
        onChange: () => () => undefined,
      },
    }
    renderButton()
    fireEvent.click(await screen.findByRole('button', { name: /^Update/ }))
    await waitFor(() => expect(check).toHaveBeenCalledOnce())
    expect((await screen.findByRole('alertdialog')).textContent).toContain('offline')
  })

  it('updates a server that is behind with one press', async () => {
    let current = snapshot({ kind: 'not-available' }, undefined, '0.0.9')
    const listeners = new Set<(value: UpdaterSnapshot) => void>()
    const restartToUpdate = vi.fn()
    const updateServer = vi.fn(async () => {
      current = snapshot({ kind: 'not-available' }, undefined, '0.1.0')
      for (const listener of listeners) listener(current)
      return { ok: true as const }
    })
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => current,
        check: async () => current,
        restartToUpdate,
        updateServer,
        updateDevices: vi.fn(async () => ({ ok: true as const })),
        onChange: (listener: (value: UpdaterSnapshot) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    focusByKeyboard(button)
    const tip = (await screen.findByRole('tooltip')).textContent
    expect(tip).toContain('Main device')
    expect(tip).toContain('0.0.9 → 0.1.0')
    fireEvent.click(button)
    await waitFor(() => expect(updateServer).toHaveBeenCalledOnce())
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Update/ })).toBeNull())
    expect(restartToUpdate).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows why a server update failed on the button', async () => {
    const updateServer = vi.fn(async () => ({
      ok: false as const,
      message: 'Classify Server did not update.',
    }))
    const behind = snapshot({ kind: 'not-available' }, undefined, '0.0.9')
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => behind,
        check: async () => behind,
        restartToUpdate: vi.fn(),
        updateServer,
        updateDevices: vi.fn(async () => ({ ok: true as const })),
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    fireEvent.click(button)
    expect((await screen.findByRole('alertdialog')).textContent).toContain(
      'Classify Server did not update.',
    )
    expect((button as HTMLButtonElement).disabled).toBe(false)
  })

  it('updates the app when the server is ahead', async () => {
    const restart = vi.fn(async () => ({ ok: true as const }))
    const check = vi.fn(async () =>
      snapshot({ kind: 'ready', version: '0.2.0' }, undefined, '0.2.0'),
    )
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => snapshot({ kind: 'not-available' }, undefined, '0.2.0'),
        check,
        restartToUpdate: restart,
        updateServer: vi.fn(),
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    focusByKeyboard(button)
    expect((await screen.findByRole('tooltip')).textContent).toContain('0.1.0 → 0.2.0')
    fireEvent.click(button)
    await waitFor(() => expect(restart).toHaveBeenCalledOnce())
    expect(check).toHaveBeenCalledOnce()
  })

  it('uses the audit query when fake mode asks for an update', async () => {
    window.history.replaceState(null, '', '/?fake=1&fakeUpdate=ready')
    const get = vi.fn(async () => snapshot({ kind: 'disabled', reason: 'dev' }))
    ;(window as { classify?: unknown }).classify = {
      updater: { get, check: get, restartToUpdate: vi.fn(), onChange: () => () => undefined },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    focusByKeyboard(button)
    expect((await screen.findByRole('tooltip')).textContent).toContain('0.1.0 → 0.2.0')
    fireEvent.click(button)
    await waitFor(() => expect(button.querySelector('.lucide-ellipsis')).not.toBeNull())
    expect(get).not.toHaveBeenCalled()
  })

  it('lists every device that is behind, and names the same content on the button', async () => {
    const devices = [
      {
        id: 'd1',
        name: 'Test Mac',
        version: '0.0.9',
        online: false,
        lastSeenAt: '2026-03-04T09:30:00.000Z',
      },
      { id: 'd2', name: 'Test Box', version: '0.1.0', online: true, lastSeenAt: null },
    ]
    const current = snapshot({ kind: 'ready', version: '0.2.0' }, undefined, '0.0.9', devices)
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => current,
        check: async () => current,
        restartToUpdate: vi.fn(),
        updateServer: vi.fn(),
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    focusByKeyboard(button)
    const tip = (await screen.findByRole('tooltip')).textContent ?? ''
    for (const part of [
      'This app',
      'Main device',
      'Test Mac (joined device)',
      'Test Box (joined device)',
      '0.0.9 → 0.2.0',
      '0.1.0 → 0.2.0',
      'Offline, last seen',
      'Ready to update',
    ]) {
      expect(tip).toContain(part)
      expect(button.getAttribute('aria-label')).toContain(part)
    }
    expect(document.querySelectorAll('.sidebar-update-hint-row')).toHaveLength(4)
  })

  it('enables the button for a joined device alone and updates only the devices', async () => {
    const devices = [
      { id: 'd1', name: 'Test Mac', version: '0.0.9', online: true, lastSeenAt: null },
    ]
    const current = snapshot({ kind: 'not-available' }, undefined, '0.1.0', devices)
    const restartToUpdate = vi.fn()
    const updateServer = vi.fn()
    const updateDevices = vi.fn(async () => ({ ok: true as const }))
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => current,
        check: async () => current,
        restartToUpdate,
        updateServer,
        updateDevices,
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    expect(button.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(updateDevices).toHaveBeenCalledOnce())
    expect(updateServer).not.toHaveBeenCalled()
    expect(restartToUpdate).not.toHaveBeenCalled()
    expect(button.getAttribute('aria-label')).toContain('Test Mac (joined device)')
  })

  it('starts the devices before the server when the server is behind', async () => {
    const behind = snapshot({ kind: 'not-available' }, undefined, '0.0.9')
    const order: string[] = []
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => behind,
        check: async () => behind,
        restartToUpdate: vi.fn(),
        updateDevices: async () => {
          order.push('devices')
          return { ok: true as const }
        },
        updateServer: async () => {
          order.push('server')
          return { ok: true as const }
        },
        onChange: () => () => undefined,
      },
    }
    renderButton()
    fireEvent.click(await screen.findByRole('button', { name: /^Update/ }))
    await waitFor(() => expect(order).toEqual(['devices', 'server']))
  })

  it('shows a busy and a failed device with a retry that updates that device alone', async () => {
    const devices = [
      {
        id: 'd1',
        name: 'Test Mac',
        version: '0.0.9',
        online: true,
        lastSeenAt: null,
        result: { state: 'busy' as const, workers: 2 },
      },
      {
        id: 'd2',
        name: 'Test Box',
        version: '0.0.9',
        online: true,
        lastSeenAt: null,
        result: { state: 'failed' as const, message: 'No network.' },
      },
    ]
    const current = snapshot({ kind: 'not-available' }, undefined, '0.1.0', devices)
    const updateDevice = vi.fn(async () => ({ ok: true as const }))
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => current,
        check: async () => current,
        restartToUpdate: vi.fn(),
        updateServer: vi.fn(),
        updateDevices: vi.fn(),
        updateDevice,
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    focusByKeyboard(button)
    const tip = (await screen.findByRole('tooltip')).textContent ?? ''
    expect(tip).toContain('Waiting for 2 Workers')
    expect(tip).toContain('Failed: No network.')
    const retries = await screen.findAllByRole('button', { name: 'Retry' })
    expect(retries).toHaveLength(2)
    fireEvent.click(retries[1] as HTMLElement)
    expect(updateDevice).toHaveBeenCalledWith('d2')
  })

  it('shows the reason on the row after a server update fails', async () => {
    const behind = snapshot({ kind: 'not-available' }, undefined, '0.0.9')
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => behind,
        check: async () => behind,
        restartToUpdate: vi.fn(),
        updateServer: async () => ({ ok: false as const, message: 'No network.' }),
        updateDevices: async () => ({ ok: true as const }),
        onChange: () => () => undefined,
      },
    }
    renderButton()
    const button = await screen.findByRole('button', { name: /^Update/ })
    fireEvent.click(button)
    await screen.findByRole('alertdialog')
    expect(button.getAttribute('aria-label')).toContain('Failed: No network.')
  })

  it('hides the button when only an offline joined device is behind', async () => {
    const current = snapshot({ kind: 'not-available' }, undefined, '0.1.0', [
      {
        id: 'mac',
        name: 'Test Mac',
        version: '0.0.9',
        online: false,
        lastSeenAt: '2026-03-04T09:30:00.000Z',
      },
    ])
    ;(window as { classify?: unknown }).classify = {
      updater: { get: async () => current, onChange: () => () => undefined },
    }
    renderButton()
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('button', { name: /^Update/ })).toBeNull()
  })

  it('finishes for online devices, names the waiting one, and removes a device that never connected', async () => {
    const devices = [
      { id: 'box', name: 'Test Box', version: '0.0.9', online: true, lastSeenAt: null },
      { id: 'mac', name: 'Test Mac', version: '0.0.9', online: false, lastSeenAt: null },
    ]
    const current = snapshot({ kind: 'not-available' }, undefined, '0.1.0', devices)
    const updateDevices = vi.fn(async () => ({ ok: true as const }))
    const revoke = vi.fn(async () => ({ ok: true as const }))
    ;(window as { classify?: unknown }).classify = {
      updater: { get: async () => current, updateDevices, onChange: () => () => undefined },
      serverDevices: { revoke },
    }
    renderButton()
    fireEvent.click(await screen.findByRole('button', { name: /^Update/ }))
    await waitFor(() => expect(updateDevices).toHaveBeenCalledOnce())
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('Test Mac (joined device)')
    expect(dialog.textContent).toContain('Never connected')
    expect(dialog.textContent).not.toContain('Test Box')
    fireEvent.click(screen.getByRole('button', { name: 'Remove device' }))
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('mac'))
    await waitFor(() => expect(screen.queryByText('Test Mac (joined device)')).toBeNull())
  })
})
