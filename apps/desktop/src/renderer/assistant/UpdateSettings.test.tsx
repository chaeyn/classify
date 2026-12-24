// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdaterSnapshot } from '../../shared/updater'
import { AssistantContext } from './context'
import { UpdateSettings } from './UpdateSettings'
import type { AssistantState, AssistantStore } from './store'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (window as { classify?: unknown }).classify
})

function snapshot(status: UpdaterSnapshot['status']): UpdaterSnapshot {
  return {
    status,
    settings: { autoCheck: true, channel: 'stable' },
    currentVersion: '0.1.0',
    releaseNotes: '',
    allowed: true,
    gate: { kind: 'hidden' },
    server: null,
    devices: [],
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

function renderSettings(running = false) {
  return render(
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
        <UpdateSettings />
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

describe('UpdateSettings', () => {
  it('keeps the version notice without automatic checks or a feedback row', () => {
    renderSettings()
    expect(screen.getByText('Unavailable in the browser preview')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull()
  })

  it('shows Restart to update when an update is ready and restarts on click', async () => {
    const ready = snapshot({ kind: 'ready', version: '0.2.0' })
    const restartToUpdate = vi.fn(async () => ({ ok: true as const }))
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => ready,
        check: async () => ready,
        restartToUpdate,
        onChange: () => () => undefined,
      },
    }
    renderSettings()
    const button = await screen.findByRole('button', { name: 'Restart to update' })
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(
      'Version 0.2.0 is ready. Restart to update.',
    )
    fireEvent.click(button)
    await waitFor(() => expect(restartToUpdate).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks before restarting while a bot run is active and continues on confirm', async () => {
    const ready = snapshot({ kind: 'ready', version: '0.2.0' })
    const restartToUpdate = vi.fn(async () => ({ ok: true as const }))
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => ready,
        check: async () => ready,
        restartToUpdate,
        onChange: () => () => undefined,
      },
    }
    renderSettings(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('Bot runs are still active.')
    expect(restartToUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Restart anyway' }))
    await waitFor(() => expect(restartToUpdate).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('keeps Check for updates for other states and checks on click', async () => {
    const check = vi.fn(async () => snapshot({ kind: 'not-available' }))
    ;(window as { classify?: unknown }).classify = {
      updater: {
        get: async () => snapshot({ kind: 'not-available' }),
        check,
        restartToUpdate: vi.fn(),
        onChange: () => () => undefined,
      },
    }
    renderSettings()
    const button = await screen.findByRole('button', { name: 'Check for updates' })
    expect(screen.queryByRole('button', { name: 'Restart to update' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('You are up to date.')
    fireEvent.click(button)
    await waitFor(() => expect(check).toHaveBeenCalledOnce())
  })
})
