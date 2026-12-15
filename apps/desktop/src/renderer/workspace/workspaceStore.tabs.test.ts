import { beforeEach, describe, expect, it } from 'vitest'
import type { PaneDockTarget, PaneWindowOpenInput, PaneWindowsApi } from '../../shared/pane-windows'
import { LOCAL_LOCATION, sessionKey, type RunId } from '../../shared/runs'
import {
  createDefaultWorkspaceLayout,
  type PaneNode,
  type WorkspaceLayoutApi,
  type WorkspaceLayoutDocument,
  type WorkspaceLayoutPatch,
} from '../../shared/workspace-layout'
import {
  createPane,
  createTabGroup,
  findPane,
  findTabGroup,
  isSplit,
  listPanes,
  listTabGroups,
  resetPaneIds,
  splitPane,
  type LayoutNode,
  type TabsNode,
} from './splitTree'
import {
  closeTabOrPane,
  closeWorkspacePane,
  cycleTab,
  defaultTabGroup,
  detachTab,
  dockPaneIntoWorkspace,
  fillNewPaneAsBrowser,
  flushWorkspaceLayout,
  focusPane,
  getWorkspaceState,
  hydrateWorkspace,
  mergePaneIntoTabs,
  moveTab,
  openNewTab,
  openSessionInPane,
  openUrlInPane,
  resetWorkspaceState,
  selectTab,
  splitFocusedPane,
  startPaneWindows,
  startWorkspacePersistence,
  subscribeCloseRequest,
  consumeCloseRequest,
} from './workspaceStore'

function nth<T>(items: readonly T[], index: number): T {
  const item = index < 0 ? items[items.length + index] : items[index]
  if (item === undefined) throw new Error(`missing item ${index}`)
  return item
}

const termA = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'a' as RunId })
const termB = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'b' as RunId })
const runA = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })

beforeEach(() => {
  resetWorkspaceState()
})

function tabs(): TabsNode {
  const group = defaultTabGroup()
  expect(group).toBeTruthy()
  return group as TabsNode
}

function tabKinds(): string[] {
  return tabs().tabs.map((tab) => `${tab.kind}:${tab.ref ?? ''}`)
}

function paneWindows(): {
  api: PaneWindowsApi
  opened: PaneWindowOpenInput[]
  docked: [string, PaneDockTarget | undefined][]
  dockListener: { current: ((pane: PaneNode, target: PaneDockTarget) => void) | null }
} {
  const opened: PaneWindowOpenInput[] = []
  const docked: [string, PaneDockTarget | undefined][] = []
  const dockListener: { current: ((pane: PaneNode, target: PaneDockTarget) => void) | null } = {
    current: null,
  }
  const api: PaneWindowsApi = {
    open: async (input) => {
      opened.push(input)
    },
    dock: async (id, target) => {
      docked.push([id, target])
    },
    closePane: async () => undefined,
    onDockRequest: (listener) => {
      dockListener.current = listener
      return () => undefined
    },
    onClosedPane: () => () => undefined,
  }
  return { api, opened, docked, dockListener }
}

describe('workspace tabs: opening', () => {
  it('opens the first terminal as a tab group to the right of the chat', () => {
    const chatId = getWorkspaceState().focusedPaneId
    openSessionInPane(termA)
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    expect(tabKinds()).toEqual([`terminal:${termA}`])
    expect(findTabGroup(state.tree, chatId)).toBeNull()
    expect(state.focusedPaneId).toBe(tabs().activeId)
  })

  it('adds later terminals, runs, and links to the same group instead of new panes', () => {
    openSessionInPane(termA)
    focusPane(nth(listPanes(getWorkspaceState().tree), 0).id)
    openSessionInPane(termB)
    openSessionInPane(runA)
    openUrlInPane('https://example.com/')
    expect(listTabGroups(getWorkspaceState().tree)).toHaveLength(1)
    expect(tabKinds()).toEqual([
      `terminal:${termA}`,
      `terminal:${termB}`,
      `run:${runA}`,
      'browser:https://example.com/',
    ])
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(5)
  })

  it('focuses the tab that already shows a session or URL', () => {
    openSessionInPane(termA)
    openUrlInPane('https://example.com/')
    openSessionInPane(termA)
    expect(tabs().activeId).toBe(getWorkspaceState().focusedPaneId)
    expect(findPane(getWorkspaceState().tree, tabs().activeId)?.ref).toBe(termA)
    openUrlInPane('https://example.com/')
    expect(findPane(getWorkspaceState().tree, tabs().activeId)?.ref).toBe('https://example.com/')
    expect(tabs().tabs).toHaveLength(2)
  })

  it('opens a page window.open request as the next tab after its opener', () => {
    openUrlInPane('https://example.com/')
    openSessionInPane(termA)
    const opener = nth(tabs().tabs, 0)
    openUrlInPane('https://example.org/', { fromPaneId: opener.id })
    expect(tabKinds()).toEqual([
      'browser:https://example.com/',
      'browser:https://example.org/',
      `terminal:${termA}`,
    ])
  })

  it('Cmd+T opens a New tab picker in the group and reuses an open picker', () => {
    const first = openNewTab()
    expect(tabKinds()).toEqual(['new:'])
    expect(getWorkspaceState().focusedPaneId).toBe(first)
    expect(openNewTab()).toBe(first)
    expect(tabs().tabs).toHaveLength(1)
  })

  it('a picker choice replaces the picker tab in place', () => {
    const picker = openNewTab() ?? ''
    openSessionInPane(termA, { intoPaneId: picker })
    expect(tabKinds()).toEqual([`terminal:${termA}`])
    expect(nth(tabs().tabs, 0).id).toBe(picker)
  })

  it('an abandoned picker tab closes when focus moves away', () => {
    openSessionInPane(termA)
    openNewTab()
    focusPane(nth(tabs().tabs, 0).id)
    expect(tabKinds()).toEqual([`terminal:${termA}`])
  })

  it('Split right still makes a separate pane, not a tab', () => {
    openSessionInPane(termA)
    const groups = listTabGroups(getWorkspaceState().tree).length
    const picker = splitFocusedPane('row') ?? ''
    expect(findTabGroup(getWorkspaceState().tree, picker)).toBeNull()
    expect(listTabGroups(getWorkspaceState().tree)).toHaveLength(groups)
  })
})

describe('workspace tabs: switching and closing', () => {
  beforeEach(() => {
    openSessionInPane(termA)
    openSessionInPane(termB)
    openUrlInPane('https://example.com/')
  })

  it('selects tabs by position, with 9 meaning the last tab', () => {
    const ids = tabs().tabs.map((tab) => tab.id)
    expect(selectTab(1)).toBe(ids[0])
    expect(tabs().activeId).toBe(ids[0])
    expect(selectTab(9)).toBe(ids[2])
    expect(selectTab(5)).toBeNull()
    expect(getWorkspaceState().focusedPaneId).toBe(ids[2])
  })

  it('selects tabs from the chat pane too', () => {
    const chat = nth(
      listPanes(getWorkspaceState().tree).filter((pane) => pane.kind === 'chat'),
      0,
    )
    focusPane(chat.id)
    const ids = tabs().tabs.map((tab) => tab.id)
    expect(selectTab(2)).toBe(ids[1])
    expect(getWorkspaceState().focusedPaneId).toBe(ids[1])
  })

  it('cycles next and previous with wraparound', () => {
    const ids = tabs().tabs.map((tab) => tab.id)
    expect(cycleTab(1)).toBe(ids[0])
    expect(cycleTab(-1)).toBe(ids[2])
    expect(cycleTab(-1)).toBe(ids[1])
  })

  it('focusing a tab makes it the active tab', () => {
    const first = nth(tabs().tabs, 0).id
    focusPane(first)
    expect(tabs().activeId).toBe(first)
  })

  it('closing the current tab focuses the tab that takes its place', () => {
    const ids = tabs().tabs.map((tab) => tab.id)
    selectTab(2)
    closeWorkspacePane(nth(ids, 1))
    expect(getWorkspaceState().focusedPaneId).toBe(ids[2])
    expect(tabs().activeId).toBe(ids[2])
    closeWorkspacePane(nth(ids, 2))
    expect(getWorkspaceState().focusedPaneId).toBe(ids[0])
  })

  it('closing the last tab removes the group and focuses the chat', () => {
    for (const tab of [...tabs().tabs]) closeWorkspacePane(tab.id)
    const state = getWorkspaceState()
    expect(listTabGroups(state.tree)).toEqual([])
    expect(findPane(state.tree, state.focusedPaneId)?.kind).toBe('chat')
  })

  it('closing a terminal tab asks the pane to confirm instead of closing it', () => {
    const terminal = nth(tabs().tabs, 0)
    const asked: string[] = []
    const stop = subscribeCloseRequest(() => {
      if (consumeCloseRequest(terminal.id)) asked.push(terminal.id)
    })
    closeTabOrPane(terminal.id)
    stop()
    expect(asked).toEqual([terminal.id])
    expect(findPane(getWorkspaceState().tree, terminal.id)).toBeTruthy()
  })

  it('closes a browser tab right away', () => {
    const browser = nth(tabs().tabs, 2)
    closeTabOrPane(browser.id)
    expect(findPane(getWorkspaceState().tree, browser.id)).toBeNull()
  })

  it('reorders tabs', () => {
    const ids = tabs().tabs.map((tab) => tab.id)
    moveTab(nth(ids, 2), 0)
    expect(tabs().tabs.map((tab) => tab.id)).toEqual([ids[2], ids[0], ids[1]])
    expect(getWorkspaceState().focusedPaneId).toBe(ids[2])
  })
})

describe('workspace tabs: detach and merge', () => {
  beforeEach(() => {
    openSessionInPane(termA)
    openUrlInPane('https://example.com/')
  })

  it('detaches a tab into its own pane beside the group', () => {
    const browser = nth(tabs().tabs, 1)
    detachTab(browser.id)
    const state = getWorkspaceState()
    expect(findTabGroup(state.tree, browser.id)).toBeNull()
    expect(findPane(state.tree, browser.id)).toEqual(browser)
    expect(tabKinds()).toEqual([`terminal:${termA}`])
    expect(state.focusedPaneId).toBe(browser.id)
  })

  it('detaches a tab into a pop-out window', () => {
    const { api, opened } = paneWindows()
    const stop = startPaneWindows(api)
    const terminal = nth(tabs().tabs, 0)
    detachTab(terminal.id, { kind: 'window', title: 'a' })
    stop()
    const state = getWorkspaceState()
    expect(findPane(state.tree, terminal.id)).toBeNull()
    expect(state.poppedOutPaneIds).toEqual([terminal.id])
    expect(opened[0]).toMatchObject({ pane: terminal, title: 'a' })
    expect(tabKinds()).toEqual(['browser:https://example.com/'])
    expect(state.focusedPaneId).toBe(tabs().activeId)
  })

  it('merges a split pane back into the group', () => {
    const browser = nth(tabs().tabs, 1)
    detachTab(browser.id)
    mergePaneIntoTabs(browser.id)
    expect(tabKinds()).toEqual([`terminal:${termA}`, 'browser:https://example.com/'])
    expect(tabs().activeId).toBe(browser.id)
  })

  it('turns a side pane into a group and leaves the chat fixed', () => {
    resetWorkspaceState()
    const chat = getWorkspaceState().focusedPaneId
    mergePaneIntoTabs(chat)
    expect(findTabGroup(getWorkspaceState().tree, chat)).toBeNull()
    const browserId = splitFocusedPane('row')
    if (!browserId) throw new Error('expected pane')
    fillNewPaneAsBrowser(browserId)
    mergePaneIntoTabs(browserId)
    expect(findTabGroup(getWorkspaceState().tree, browserId)?.tabs.map((tab) => tab.id)).toEqual([
      browserId,
    ])
  })

  it('asks main to dock a popped-out pane into the tabs', () => {
    const { api, docked } = paneWindows()
    const stop = startPaneWindows(api)
    const terminal = nth(tabs().tabs, 0)
    detachTab(terminal.id, { kind: 'window' })
    mergePaneIntoTabs(terminal.id)
    stop()
    expect(docked).toEqual([[`popout-${terminal.id}`, 'tabs']])
  })

  it('a dock request with the tabs target lands as a tab, a plain dock as a split', () => {
    const { api, dockListener } = paneWindows()
    const stop = startPaneWindows(api)
    const terminal = nth(tabs().tabs, 0)
    detachTab(terminal.id, { kind: 'window' })
    dockListener.current?.(terminal, 'tabs')
    expect(findTabGroup(getWorkspaceState().tree, terminal.id)).toBeTruthy()
    expect(getWorkspaceState().poppedOutPaneIds).toEqual([])

    detachTab(terminal.id, { kind: 'window' })
    dockListener.current?.(terminal, 'split')
    stop()
    expect(findTabGroup(getWorkspaceState().tree, terminal.id)).toBeNull()
    expect(findPane(getWorkspaceState().tree, terminal.id)).toBeTruthy()
  })

  it('docks into a new group when the main window has none', () => {
    resetWorkspaceState()
    const pane = createPane('terminal', termB, 'term-docked')
    dockPaneIntoWorkspace(pane, 'tabs')
    expect(findTabGroup(getWorkspaceState().tree, pane.id)?.tabs).toEqual([pane])
  })
})

describe('workspace tabs: persistence', () => {
  function memoryApi(initial: WorkspaceLayoutDocument): {
    api: WorkspaceLayoutApi
    patches: WorkspaceLayoutPatch[]
  } {
    const patches: WorkspaceLayoutPatch[] = []
    return {
      patches,
      api: {
        get: async () => ({ document: initial, notice: null }),
        set: async (patch) => {
          patches.push(patch)
          return { ...initial, ...patch }
        },
      },
    }
  }

  it('saves tab order and the active tab, and restores them', async () => {
    const { api, patches } = memoryApi(createDefaultWorkspaceLayout())
    await startWorkspacePersistence(api)
    openSessionInPane(termA)
    openUrlInPane('https://example.com/')
    openSessionInPane(runA)
    moveTab(nth(tabs().tabs, 2).id, 0)
    selectTab(2)
    await flushWorkspaceLayout()
    const saved = nth(patches, -1)
    const group = nth(listTabGroups(saved.tree), 0)
    expect(group.tabs.map((tab) => tab.kind)).toEqual(['run', 'terminal', 'browser'])
    expect(group.activeId).toBe(nth(group.tabs, 1).id)
    expect(saved.focusedPaneId).toBe(nth(group.tabs, 1).id)

    resetWorkspaceState()
    hydrateWorkspace(
      { ...createDefaultWorkspaceLayout(saved.tree), focusedPaneId: saved.focusedPaneId },
      null,
    )
    expect(getWorkspaceState().tree).toEqual(saved.tree)
    expect(tabs().activeId).toBe(nth(group.tabs, 1).id)
  })

  it('focusing a restored tab activates it even when the saved active id differs', () => {
    const chat = createPane('chat', null, 'chat-1')
    const term = createPane('terminal', termA, 'term-1')
    const web = createPane('browser', 'https://example.com/', 'web-1')
    const tree: LayoutNode = splitPane(
      chat,
      'chat-1',
      'row',
      createTabGroup([term, web], 'web-1', 'tabs-1'),
    )
    hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'term-1' }, null)
    expect(tabs().activeId).toBe('term-1')
  })

  it('drops a restored picker tab, keeps the rest of the group, and starts collapsed on launch', () => {
    const chat = createPane('chat', null, 'chat-1')
    const term = createPane('terminal', termA, 'term-1')
    const picker = createPane('new', null, 'new-1')
    const tree: LayoutNode = splitPane(
      chat,
      'chat-1',
      'row',
      createTabGroup([term, picker], 'new-1', 'tabs-1'),
    )
    hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'new-1' }, null)
    expect(tabKinds()).toEqual([`terminal:${termA}`])
    expect(tabs().activeId).toBe('term-1')
    expect(getWorkspaceState().sidePaneCollapsed).toBe(true)
    expect(getWorkspaceState().focusedPaneId).toBe('chat-1')
  })

  it('starts collapsed with restored tabs and reveals them on tab shortcuts or opening content', async () => {
    const chat = createPane('chat', 'agent:chief:main', 'chat-1')
    const doc = createPane('artifact', 'doc:plan', 'doc-1')
    const web = createPane('browser', 'https://example.com/', 'web-1')
    const tree: LayoutNode = splitPane(
      chat,
      'chat-1',
      'row',
      createTabGroup([doc, web], 'web-1', 'tabs-1'),
    )
    const { api, patches } = memoryApi({
      ...createDefaultWorkspaceLayout(tree),
      focusedPaneId: 'web-1',
      maximizedPaneId: 'web-1',
    })
    await startWorkspacePersistence(api)

    const initial = getWorkspaceState()
    expect(initial.sidePaneCollapsed).toBe(true)
    expect(initial.focusedPaneId).toBe('chat-1')
    expect(initial.maximizedPaneId).toBeNull()
    expect(tabs().tabs.map((tab) => tab.id)).toEqual(['doc-1', 'web-1'])
    expect(tabs().activeId).toBe('web-1')

    await flushWorkspaceLayout()
    const persistedWhileCollapsed = nth(patches, -1)
    expect(listTabGroups(persistedWhileCollapsed.tree)[0]?.tabs.map((tab) => tab.id)).toEqual([
      'doc-1',
      'web-1',
    ])

    expect(selectTab(1)).toBe('doc-1')
    const expanded = getWorkspaceState()
    expect(expanded.sidePaneCollapsed).toBe(false)
    expect(expanded.focusedPaneId).toBe('doc-1')
    expect(tabs().tabs.map((tab) => tab.id)).toEqual(['doc-1', 'web-1'])
  })

  it('keeps restored tabs when expanding via openUrlInPane, openNewTab, or cycleTab', () => {
    const chat = createPane('chat', 'agent:chief:main', 'chat-1')
    const doc = createPane('artifact', 'doc:plan', 'doc-1')
    const tree: LayoutNode = splitPane(
      chat,
      'chat-1',
      'row',
      createTabGroup([doc], 'doc-1', 'tabs-1'),
    )

    hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'doc-1' }, null)
    expect(getWorkspaceState().sidePaneCollapsed).toBe(true)
    openUrlInPane('https://example.com/guide')
    expect(getWorkspaceState().sidePaneCollapsed).toBe(false)
    expect(tabs().tabs.map((tab) => `${tab.kind}:${tab.ref}`)).toEqual([
      'artifact:doc:plan',
      'browser:https://example.com/guide',
    ])

    hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'doc-1' }, null)
    expect(getWorkspaceState().sidePaneCollapsed).toBe(true)
    expect(cycleTab(1)).toBe('doc-1')
    expect(getWorkspaceState().sidePaneCollapsed).toBe(false)
    expect(getWorkspaceState().focusedPaneId).toBe('doc-1')

    hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'doc-1' }, null)
    expect(getWorkspaceState().sidePaneCollapsed).toBe(true)
    openNewTab()
    expect(getWorkspaceState().sidePaneCollapsed).toBe(false)
    expect(tabs().tabs[0]?.id).toBe('doc-1')
  })

  it('never reuses a restored pane id when it opens another tab', () => {
    const chat = createPane('chat', null, 'chat-1')
    const restored = createPane('terminal', termA, 'pane-2')
    const tree: LayoutNode = splitPane(
      chat,
      'chat-1',
      'row',
      createTabGroup([restored], 'pane-2', 'tabs-4'),
      'after',
    )
    resetPaneIds(1)
    hydrateWorkspace(createDefaultWorkspaceLayout(tree), null, { collapseSidePanes: false })
    const picker = openNewTab()
    const ids = listPanes(getWorkspaceState().tree).map((pane) => pane.id)
    expect(ids).toContain('pane-2')
    expect(ids).toContain(picker)
    expect(new Set(ids).size).toBe(ids.length)
    expect(picker).not.toBe('pane-2')
  })
})
