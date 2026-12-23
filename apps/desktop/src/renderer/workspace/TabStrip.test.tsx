// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import { LOCAL_LOCATION, sessionKey, type RunId, type RunsListing } from '../../shared/runs'
import { fileArtifactRef } from '../../shared/artifact-ref'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { AssistantContext } from '../assistant/context'
import { createAssistantStore } from '../assistant/store'
import { UiProvider } from '../assistant/ui'
import type { SessionPaneApi } from '../runs/SessionTerminal'
import { PaneBody } from './PaneBodies'
import { setArtifactOpenedName, setArtifactPageTitle } from './artifactTabNames'
import {
  createPane,
  createTabGroup,
  findPane,
  listTabGroups,
  resetPaneIds,
  splitPane,
} from './splitTree'
import { TabStrip } from './TabStrip'
import { useWorkspaceKeyboard } from './useWorkspaceKeyboard'
import {
  getWorkspaceState,
  hydrateWorkspace,
  resetWorkspaceState,
  useWorkspaceState,
} from './workspaceStore'

function nth<T>(items: readonly T[], index: number): T {
  const item = index < 0 ? items[items.length + index] : items[index]
  if (item === undefined) throw new Error(`missing item ${index}`)
  return item
}

const A = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'shell-a' as RunId })
const B = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'shell-b' as RunId })
const C = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'job-c' as RunId })

const LISTING: RunsListing = {
  locations: [{ id: LOCAL_LOCATION, kind: 'local', label: 'This Mac', problem: null }],
  runs: [],
  terminals: [
    { key: A, location: LOCAL_LOCATION, name: 'shell-a', cwd: '~', persistent: true },
    { key: B, location: LOCAL_LOCATION, name: 'shell-b', cwd: '~', persistent: true },
  ],
}

vi.mock('../runs/useRuns', () => ({
  useRuns: () => ({ listing: LISTING, error: false, opening: new Set() }),
  refreshRuns: () => undefined,
  sessionOpened: () => undefined,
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
          setScreenReader: () => undefined,
          status: 'Live',
          canReconnect: false,
          reconnect: () => undefined,
          interactive: true,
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

function Harness() {
  useWorkspaceKeyboard()
  const { tree, focusedPaneId } = useWorkspaceState()
  const group = listTabGroups(tree)[0]
  return (
    <>
      {group ? <TabStrip group={group} focused /> : null}
      {group?.tabs.map((tab) => (
        <PaneBody
          key={tab.id}
          pane={tab}
          focused={tab.id === focusedPaneId}
          maximized={false}
          concealed={tab.id !== group.activeId}
          onOpenConnection={() => undefined}
        />
      ))}
    </>
  )
}

function renderTabs(platform: 'linux' | 'darwin' = 'linux', single = false) {
  const chat = createPane('chat', null, 'chat-1')
  const tree = single
    ? chat
    : splitPane(
        chat,
        'chat-1',
        'row',
        createTabGroup(
          [
            createPane('terminal', A, 'term-a'),
            createPane('terminal', B, 'term-b'),
            createPane('run', C, 'run-c'),
          ],
          'term-b',
          'tabs-1',
        ),
      )
  hydrateWorkspace(
    {
      ...createDefaultWorkspaceLayout(tree),
      focusedPaneId: single ? 'chat-1' : 'term-b',
    },
    null,
    { collapseSidePanes: false },
  )
  return render(
    <AssistantContext.Provider
      value={{
        store: createAssistantStore(api),
        platform,
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <Harness />
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

const openTerminal = vi.fn()
const closeTerminal = vi.fn()

function activeId(): string | undefined {
  return listTabGroups(getWorkspaceState().tree)[0]?.activeId
}

function tabNames(): string[] {
  return screen.getAllByRole('tab').map((tab) => tab.textContent ?? '')
}

beforeEach(() => {
  resetWorkspaceState()
  resetPaneIds()
  openTerminal.mockResolvedValue({
    ok: true,
    terminal: { key: A, location: LOCAL_LOCATION, name: 'shell-a', cwd: '~', persistent: true },
  })
  closeTerminal.mockResolvedValue({ ok: true })
  ;(window as unknown as { classify: unknown }).classify = {
    runs: {
      openTerminal,
      closeTerminal,
      onData: () => () => undefined,
      onRemote: () => () => undefined,
    },
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('an artifact tab', () => {
  const ID = 'e'.repeat(64)
  const URL = `maru-artifact://${ID}/`

  function renderStrip() {
    const tree = createTabGroup(
      [createPane('artifact', fileArtifactRef(URL), 'browser-1')],
      'browser-1',
      'tabs-1',
    )
    hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'browser-1' }, null)
    render(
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
          <TabStrip group={tree} focused />
        </UiProvider>
      </AssistantContext.Provider>,
    )
  }

  it('names itself after the file it was opened from, then after the page title', () => {
    setArtifactOpenedName('browser-1', 'report')
    renderStrip()
    expect(tabNames()).toEqual(['report'])
    act(() => setArtifactPageTitle('browser-1', 'Budget'))
    expect(tabNames()).toEqual(['Budget'])
  })
})

describe('tab strip', () => {
  it('renders a tablist with stable roles and data attributes', () => {
    renderTabs()
    const list = screen.getByRole('tablist', { name: 'Tabs' })
    expect(list.closest('[data-tabs-id]')?.getAttribute('data-tabs-id')).toBe('tabs-1')
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('data-tab-id'))).toEqual([
      'term-a',
      'term-b',
      'run-c',
    ])
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
    expect(tabNames()).toEqual(['shell-a', 'shell-b', 'job-c'])
    expect(screen.getByRole('button', { name: 'New tab' })).toBeTruthy()
  })

  it('switches tabs on click', () => {
    renderTabs()
    fireEvent.click(nth(screen.getAllByRole('tab'), 0))
    expect(activeId()).toBe('term-a')
    expect(nth(screen.getAllByRole('tab'), 0).getAttribute('aria-selected')).toBe('true')
  })

  it('moves between tabs with arrow keys and reorders with Alt+Shift+arrow', () => {
    renderTabs()
    const second = nth(screen.getAllByRole('tab'), 1)
    fireEvent.keyDown(second, { key: 'ArrowRight' })
    expect(activeId()).toBe('run-c')
    fireEvent.keyDown(nth(screen.getAllByRole('tab'), 2), {
      key: 'ArrowLeft',
      altKey: true,
      shiftKey: true,
    })
    expect(nth(listTabGroups(getWorkspaceState().tree), 0).tabs.map((tab) => tab.id)).toEqual([
      'term-a',
      'run-c',
      'term-b',
    ])
  })

  it('switches tabs with Ctrl+1–9 and Ctrl+Tab', () => {
    renderTabs()
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', ctrlKey: true })
    expect(activeId()).toBe('term-a')
    fireEvent.keyDown(window, { key: '9', code: 'Digit9', ctrlKey: true })
    expect(activeId()).toBe('run-c')
    fireEvent.keyDown(window, { key: 'Tab', code: 'Tab', ctrlKey: true })
    expect(activeId()).toBe('term-a')
    fireEvent.keyDown(window, { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })
    expect(activeId()).toBe('run-c')
  })

  it('Ctrl+Shift+W on a terminal tab asks to confirm with Close terminal focused', async () => {
    renderTabs()
    await act(async () => {
      fireEvent.keyDown(window, { key: 'W', code: 'KeyW', ctrlKey: true, shiftKey: true })
    })
    const dialog = await screen.findByRole('dialog', { name: 'Close shell-b?' })
    const confirm = screen.getByRole('button', { name: 'Close terminal' })
    expect(dialog.contains(confirm)).toBe(true)
    expect(document.activeElement).toBe(confirm)
    expect(findPane(getWorkspaceState().tree, 'term-b')).toBeTruthy()

    await act(async () => {
      fireEvent.click(confirm)
    })
    expect(closeTerminal).toHaveBeenCalledWith(B)
    expect(findPane(getWorkspaceState().tree, 'term-b')).toBeNull()
    expect(activeId()).toBe('run-c')
    expect(getWorkspaceState().focusedPaneId).toBe('run-c')
  })

  it('Cancel keeps the terminal tab open', async () => {
    renderTabs()
    await act(async () => {
      fireEvent.keyDown(window, { key: 'W', code: 'KeyW', ctrlKey: true, shiftKey: true })
    })
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(findPane(getWorkspaceState().tree, 'term-b')).toBeTruthy()
    expect(closeTerminal).not.toHaveBeenCalled()
  })

  it('the tab close button on a terminal also asks to confirm', async () => {
    renderTabs()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close shell-a' }))
    })
    expect(await screen.findByRole('dialog', { name: 'Close shell-a?' })).toBeTruthy()
    expect(findPane(getWorkspaceState().tree, 'term-a')).toBeTruthy()
  })

  it('a run tab closes without a confirm', async () => {
    renderTabs()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close job-c' }))
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(findPane(getWorkspaceState().tree, 'run-c')).toBeNull()
  })

  it('offers Move to new pane and Move to window from the tab context menu', async () => {
    renderTabs()
    await act(async () => {
      fireEvent.contextMenu(nth(screen.getAllByRole('tab'), 2))
    })
    expect(await screen.findByRole('menuitem', { name: 'Move to window' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to new pane' }))
    })
    expect(tabNames()).toEqual(['shell-a', 'shell-b'])
    expect(findPane(getWorkspaceState().tree, 'run-c')).toBeTruthy()
  })

  it('offers Move to new pane in the header of a tabbed pane', async () => {
    renderTabs()
    const move = screen.getByRole('button', { name: 'Move pane' })
    await act(async () => {
      fireEvent.pointerDown(move, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to new pane' }))
    })
    expect(tabNames()).toEqual(['shell-a', 'job-c'])
  })

  it('Cmd+T then Cmd+W closes a picker tab on macOS', async () => {
    renderTabs('darwin', true)
    expect(screen.queryByRole('tablist', { name: 'Tabs' })).toBeNull()
    await act(async () => {
      fireEvent.keyDown(window, { key: 't', code: 'KeyT', metaKey: true })
    })
    expect(screen.getByRole('tablist', { name: 'Tabs' })).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(1)
    await act(async () => {
      fireEvent.keyDown(window, { key: 'w', code: 'KeyW', metaKey: true })
    })
    expect(screen.queryByRole('tablist', { name: 'Tabs' })).toBeNull()
    expect(listTabGroups(getWorkspaceState().tree)).toHaveLength(0)
    expect(getWorkspaceState().focusedPaneId).toBe('chat-1')
  })

  it('Cmd+T opens a terminal tab with a visible tab strip and Cmd+W closes it through the dialog', async () => {
    renderTabs('darwin', true)
    await act(async () => {
      fireEvent.keyDown(window, { key: 't', code: 'KeyT', metaKey: true })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /New terminal/ }))
    })
    expect(screen.getByRole('tablist', { name: 'Tabs' })).toBeTruthy()
    expect(tabNames()).toEqual(['shell-a'])
    expect(screen.getByRole('button', { name: 'Close shell-a' })).toBeTruthy()

    await act(async () => {
      fireEvent.keyDown(window, { key: 'w', code: 'KeyW', metaKey: true })
    })
    const dialog = await screen.findByRole('dialog', { name: 'Close shell-a?' })
    const confirm = screen.getByRole('button', { name: 'Close terminal' })
    expect(dialog.contains(confirm)).toBe(true)
    expect(document.activeElement).toBe(confirm)

    await act(async () => {
      fireEvent.click(confirm)
    })
    expect(closeTerminal).toHaveBeenCalledWith(A)
    expect(screen.queryByRole('tablist', { name: 'Tabs' })).toBeNull()
    expect(listTabGroups(getWorkspaceState().tree)).toHaveLength(0)
    expect(getWorkspaceState().focusedPaneId).toBe('chat-1')
  })

  it('shows the tab strip with one tab and with several, and the close button closes a lone terminal tab', async () => {
    renderTabs('darwin', true)
    await act(async () => {
      fireEvent.keyDown(window, { key: 't', code: 'KeyT', metaKey: true })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /New terminal/ }))
    })
    expect(screen.getByRole('tablist', { name: 'Tabs' })).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New tab' }))
    })
    expect(screen.getByRole('tablist', { name: 'Tabs' })).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(2)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close New tab' }))
    })
    expect(screen.getByRole('tablist', { name: 'Tabs' })).toBeTruthy()
    expect(tabNames()).toEqual(['shell-a'])

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close shell-a' }))
    })
    const confirm = await screen.findByRole('button', { name: 'Close terminal' })
    await act(async () => {
      fireEvent.click(confirm)
    })
    expect(closeTerminal).toHaveBeenCalledWith(A)
    expect(screen.queryByRole('tablist', { name: 'Tabs' })).toBeNull()
    expect(getWorkspaceState().focusedPaneId).toBe('chat-1')
  })
})
