// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import type { RemoteShell } from '../../shared/remote-shell'
import { LOCAL_LOCATION, sessionKey, type RunId, type RunsListing } from '../../shared/runs'
import { AssistantContext } from '../assistant/context'
import { createAssistantStore } from '../assistant/store'
import { UiProvider } from '../assistant/ui'
import type { SessionPaneApi } from '../runs/SessionTerminal'
import { CloseTerminalDialog, PaneBody } from './PaneBodies'
import { createPane, resetPaneIds } from './splitTree'
import { requestClosePane, resetWorkspaceState } from './workspaceStore'

const KEY = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'shell-1' as RunId })
const setScreenReader = vi.fn()
const reconnect = vi.fn()
const paneState = { interactive: true, canReconnect: false, status: 'Live' }

const LISTING: RunsListing = {
  locations: [{ id: LOCAL_LOCATION, kind: 'local', label: 'This Mac', problem: null }],
  runs: [],
  terminals: [{ key: KEY, location: LOCAL_LOCATION, name: 'shell-1', cwd: '~', persistent: true }],
}

vi.mock('../runs/useRuns', () => ({
  useRuns: () => ({ listing: LISTING, error: false, opening: new Set() }),
  refreshRuns: () => undefined,
  sessionOpened: () => undefined,
}))

const closePane = vi.fn()
vi.mock('./paneWindowContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./paneWindowContext')>()),
  useClosePane: () => closePane,
}))

vi.mock('../runs/SessionTerminal', async () => {
  const { useEffect } = await import('react')
  return {
    ConfirmAction: () => null,
    SessionTerminal: ({ onPaneApi }: { onPaneApi?: (api: SessionPaneApi | null) => void }) => {
      useEffect(() => {
        onPaneApi?.({
          findOpen: false,
          openFind: () => undefined,
          closeFind: () => undefined,
          screenReader: false,
          setScreenReader,
          status: paneState.status,
          canReconnect: paneState.canReconnect,
          reconnect,
          interactive: paneState.interactive,
        })
      }, [onPaneApi])
      return <div data-testid="session-terminal" />
    },
  }
})

const api = new Proxy(
  {},
  { get: (_, name) => (name === 'subscribe' ? () => () => undefined : async () => undefined) },
) as AssistantApi

function renderTerminalPane() {
  return render(
    <AssistantContext.Provider
      value={{
        store: createAssistantStore(api),
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <PaneBody
          pane={createPane('terminal', KEY, 'term-1')}
          focused
          maximized={false}
          onOpenConnection={() => undefined}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

const closeTerminal = vi.fn()
const openTerminal = vi.fn()
const remoteListeners = new Set<(remote: RemoteShell | null) => void>()
const subscribeRemote = (_key: string, listener: (remote: RemoteShell | null) => void) => {
  remoteListeners.add(listener)
  return () => remoteListeners.delete(listener)
}
const pushRemote = (remote: RemoteShell | null) =>
  act(() => {
    for (const listener of remoteListeners) listener(remote)
  })

beforeEach(() => {
  resetWorkspaceState()
  resetPaneIds()
  Object.assign(paneState, { interactive: true, canReconnect: false, status: 'Live' })
  closeTerminal.mockResolvedValue({ ok: true })
  ;(window as unknown as { classify: unknown }).classify = {
    runs: { closeTerminal, openTerminal, onData: () => () => undefined, onRemote: subscribeRemote },
  }
})

function setEnded(ended: { code: number | null; output: string } = { code: 3, output: 'bye now' }) {
  const terminal = LISTING.terminals[0]
  if (!terminal) throw new Error('expected a terminal')
  Object.assign(terminal, { ended })
}

afterEach(() => {
  const terminal = LISTING.terminals[0]
  if (terminal) delete (terminal as { ended?: unknown }).ended
  remoteListeners.clear()
  cleanup()
  vi.clearAllMocks()
})

describe('terminal pane chrome (#246)', () => {
  it('has exactly one header row with the live status in it', async () => {
    const { container } = renderTerminalPane()
    const pane = screen.getByRole('region', { name: /terminal/i })
    expect(pane.querySelectorAll('header')).toHaveLength(1)
    const header = container.querySelector('header')
    if (!header) throw new Error('expected header')
    await waitFor(() => expect(within(header).getByRole('status').textContent).toBe('Live'))
  })

  it('keeps Screen reader mode out of the header and in the overflow menu', async () => {
    renderTerminalPane()
    expect(screen.queryByRole('button', { name: 'Screen reader mode' })).toBeNull()
    const more = screen.getByRole('button', { name: 'More terminal options' })
    await act(async () => {
      fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Screen reader mode' })
    expect(screen.getByRole('menuitem', { name: 'Change location or folder…' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(item)
    })
    expect(setScreenReader).toHaveBeenCalledWith(true)
  })
})

describe('an ended terminal pane', () => {
  it('shows the exit code and last output instead of an empty body', () => {
    setEnded()
    renderTerminalPane()
    expect(screen.getByText('The shell exited with code 3.')).toBeTruthy()
    expect(screen.getByText('Last output')).toBeTruthy()
    expect(screen.getByText('bye now')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restart shell' })).toBeTruthy()
    expect(screen.queryByTestId('session-terminal')).toBeNull()
  })

  it('closes the dead tmux window when the pane closes', async () => {
    setEnded()
    renderTerminalPane()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Close/ }))
    })
    expect(closeTerminal).toHaveBeenCalledWith(KEY)
    expect(closePane).toHaveBeenCalledTimes(1)
  })

  it('says when the shell exited without a code', () => {
    setEnded({ code: null, output: '' })
    renderTerminalPane()
    expect(screen.getByText('The shell exited.')).toBeTruthy()
    expect(screen.queryByText('Last output')).toBeNull()
    expect(document.querySelector('.pane-terminal-output')).toBeNull()
  })

  it('shows no last output block when only whitespace was printed', () => {
    setEnded({ code: 0, output: ' \n\t ' })
    renderTerminalPane()
    expect(screen.getByText('The shell exited with code 0.')).toBeTruthy()
    expect(screen.queryByText('Last output')).toBeNull()
    expect(document.querySelector('.pane-terminal-output')).toBeNull()
  })

  it('keeps every line of a long last output in the scroll block', () => {
    const output = Array.from({ length: 220 }, (_, index) => `line ${String(index + 1)}`).join('\n')
    setEnded({ code: 0, output })
    renderTerminalPane()
    expect(document.querySelector('.pane-terminal-output')?.textContent).toBe(output)
  })

  it('shows why Restart shell failed and keeps the ended output', async () => {
    setEnded({ code: 0, output: 'bye now' })
    openTerminal.mockResolvedValue({
      ok: false,
      reason: 'Could not start a shell on this computer.',
    })
    renderTerminalPane()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restart shell' }))
    })
    expect(screen.getByRole('alert').textContent).toBe('Could not start a shell on this computer.')
    expect(screen.getByText('bye now')).toBeTruthy()
    expect(closeTerminal).not.toHaveBeenCalled()
  })
})

describe('terminal header over ssh', () => {
  function headerText(container: HTMLElement) {
    return container.querySelector('.pane-header-secondary')?.textContent ?? ''
  }

  it('shows the ssh host and remote path, then the local location again', () => {
    const { container } = renderTerminalPane()
    expect(headerText(container)).toBe('This MacLive~')

    pushRemote({ host: 'build-box', cwd: null, shellHost: 'test-mac' })
    expect(headerText(container)).toBe('This Mac → build-boxLive')

    pushRemote({ host: 'build-box', cwd: '/srv/app', shellHost: 'test-mac' })
    expect(headerText(container)).toBe('This Mac → build-boxLive/srv/app')
    expect(LISTING.terminals[0]?.location).toBe(LOCAL_LOCATION)
    expect(LISTING.terminals[0]?.cwd).toBe('~')

    pushRemote(null)
    expect(headerText(container)).toBe('This MacLive~')
  })
})

describe('closing a terminal pane (#304)', () => {
  function shellExited() {
    Object.assign(paneState, { interactive: false, canReconnect: true, status: 'Disconnected' })
  }

  it('asks to confirm while the shell is live', () => {
    renderTerminalPane()
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }))
    expect(
      screen.getByText('Classify ends the shell and anything still running in it.'),
    ).toBeTruthy()
    expect(closeTerminal).not.toHaveBeenCalled()
    expect(closePane).not.toHaveBeenCalled()
  })

  it('closes at once, without the confirm, when the shell already exited', async () => {
    shellExited()
    renderTerminalPane()
    expect(screen.getByRole('status').textContent).toBe('Shell ended')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Close/ }))
    })
    expect(
      screen.queryByText('Classify ends the shell and anything still running in it.'),
    ).toBeNull()
    expect(closeTerminal).toHaveBeenCalledWith(KEY)
    expect(closePane).toHaveBeenCalledTimes(1)
  })

  it('still closes the pane when ending the dead session fails', async () => {
    shellExited()
    closeTerminal.mockRejectedValue(new Error('gone'))
    renderTerminalPane()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Close/ }))
    })
    expect(closePane).toHaveBeenCalledTimes(1)
  })

  it('offers Close anyway when Maru could not end a live shell', async () => {
    closeTerminal.mockResolvedValue({ ok: false, reason: 'unreachable' })
    renderTerminalPane()
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close terminal' }))
    })
    expect(screen.getByRole('alert').textContent).toBe('Could not close the terminal.')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }))
    })
    expect(closePane).toHaveBeenCalledTimes(1)
  })

  it('restarts the shell in the same place, in the same pane', async () => {
    shellExited()
    openTerminal.mockResolvedValue({
      ok: true,
      terminal: { key: 'term/local/shell-2', location: LOCAL_LOCATION, name: 'x', cwd: '~' },
    })
    renderTerminalPane()
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restart shell' }))
    })
    expect(openTerminal).toHaveBeenCalledWith({ location: LOCAL_LOCATION, folder: '~' })
    expect(closeTerminal).toHaveBeenCalledWith(KEY)
    expect(closePane).not.toHaveBeenCalled()
  })
})

function pressEnterOnActive() {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) throw new Error('expected focused element')
  const allowed = fireEvent.keyDown(active, { key: 'Enter' })
  if (allowed && active instanceof HTMLButtonElement && !active.disabled) {
    fireEvent.click(active)
  }
}

describe('CloseTerminalDialog default focus', () => {
  it('focuses Close terminal on open so Enter triggers onConfirm', async () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const onCloseAnyway = vi.fn()
    render(
      <CloseTerminalDialog
        open
        name="shell-1"
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
        onCloseAnyway={onCloseAnyway}
      />,
    )
    const closeButton = screen.getByRole('button', { name: 'Close terminal' })
    expect(document.activeElement).toBe(closeButton)
    await act(async () => {
      pressEnterOnActive()
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onCloseAnyway).not.toHaveBeenCalled()
  })

  it('calls onOpenChange(false) on Escape without triggering onConfirm', () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const onCloseAnyway = vi.fn()
    render(
      <CloseTerminalDialog
        open
        name="shell-1"
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
        onCloseAnyway={onCloseAnyway}
      />,
    )
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close terminal' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('focuses Close anyway when the failure state shows', async () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn().mockRejectedValue(new Error('unreachable'))
    const onCloseAnyway = vi.fn()
    render(
      <CloseTerminalDialog
        open
        name="shell-1"
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
        onCloseAnyway={onCloseAnyway}
      />,
    )
    await act(async () => {
      pressEnterOnActive()
    })
    expect(screen.getByRole('alert').textContent).toBe('Could not close the terminal.')
    const closeAnyway = screen.getByRole('button', { name: 'Close anyway' })
    expect(document.activeElement).toBe(closeAnyway)
    await act(async () => {
      pressEnterOnActive()
    })
    expect(onCloseAnyway).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('focuses Close terminal on Cmd+W close request and keeps Escape working', async () => {
    renderTerminalPane()
    act(() => {
      requestClosePane('term-1')
    })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close terminal' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(closeTerminal).not.toHaveBeenCalled()
    expect(closePane).not.toHaveBeenCalled()

    act(() => {
      requestClosePane('term-1')
    })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close terminal' }))
    await act(async () => {
      pressEnterOnActive()
    })
    expect(closeTerminal).toHaveBeenCalledWith(KEY)
    expect(closePane).toHaveBeenCalledTimes(1)
  })
})
