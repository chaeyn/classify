import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_LOCATION, sessionKey, sshLocation, type RunId } from '../../shared/runs'
import { artifactUrl } from '../../shared/artifacts'
import { buildTeamSessionKey } from '../../shared/teamModel'
import { fileArtifactRef } from '../../shared/artifact-ref'
import {
  createDefaultWorkspaceLayout,
  type WorkspaceLayoutApi,
  type WorkspaceLayoutDocument,
} from '../../shared/workspace-layout'
import {
  createPane,
  createTabGroup,
  findPane,
  isPane,
  isSplit,
  listPanes,
  listTabGroups,
  splitPane,
} from './splitTree'
import type { PaneWindowsApi } from '../../shared/pane-windows'
import {
  bindChatPane,
  closeWorkspacePane,
  dockPaneIntoWorkspace,
  fillNewPaneAsBrowser,
  fillNewPaneAsChat,
  flushWorkspaceLayout,
  focusNeighborPane,
  focusPane,
  getWorkspaceState,
  hydrateWorkspace,
  markPaneClosedFromPopout,
  moveFocusedPane,
  openArtifactVersion,
  openSessionInPane,
  openUrlInPane,
  replacePaneSession,
  requestPopOut,
  resetLayout,
  resizeWorkspaceSplit,
  resetWorkspaceState,
  revealChatPane,
  splitFocusedPane,
  startPaneWindows,
  startWorkspacePersistence,
  toggleMaximize,
  toggleMaximizeFocused,
  updateBrowserPaneUrl,
} from './workspaceStore'
import { paneAccessibleName, paneTabTitle } from './paneLabel'

beforeEach(() => {
  resetWorkspaceState()
  vi.useRealTimers()
})

describe('workspaceStore', () => {
  it('starts with one chat pane', () => {
    const state = getWorkspaceState()
    expect(listPanes(state.tree)).toHaveLength(1)
    expect(listPanes(state.tree)[0]).toMatchObject({ kind: 'chat' })
  })

  it('hydrates a saved tree collapsed on launch while keeping restored panes', () => {
    const tree = splitPane(
      createPane('chat', 'agent:main:s1', 'chat-1'),
      'chat-1',
      'row',
      createPane('terminal', 'term/local/a', 'term-1'),
      'after',
    )
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(tree),
        focusedPaneId: 'term-1',
        maximizedPaneId: 'chat-1',
      },
      'Workspace layout was reset (not JSON).',
    )
    const state = getWorkspaceState()
    expect(listPanes(state.tree)).toHaveLength(2)
    expect(state.sidePaneCollapsed).toBe(true)
    expect(state.focusedPaneId).toBe('chat-1')
    expect(state.maximizedPaneId).toBeNull()
    expect(state.hydrated).toBe(true)
    expect(state.loadNotice).toContain('reset')
  })

  it('keeps the side pane collapsed across bot switches and expands on artifact or link actions', () => {
    const tree = splitPane(
      createPane('chat', 'agent:chief:main', 'chat-1'),
      'chat-1',
      'row',
      createPane('artifact', 'doc:plan', 'doc-1'),
      'after',
    )
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(tree),
        focusedPaneId: 'doc-1',
        poppedOut: [
          {
            id: 'popout-term-1',
            pane: createPane('terminal', 'term/local/a', 'term-1'),
            bounds: { x: 10, y: 10, width: 400, height: 300 },
            displayId: 1,
          },
        ],
      },
      null,
    )
    expect(getWorkspaceState().sidePaneCollapsed).toBe(true)
    expect(getWorkspaceState().poppedOutPaneIds).toEqual(['term-1'])

    bindChatPane('agent:research:main')
    expect(getWorkspaceState().sidePaneCollapsed).toBe(true)
    expect(findPane(getWorkspaceState().tree, 'chat-1')?.ref).toBe('agent:research:main')
    expect(findPane(getWorkspaceState().tree, 'doc-1')).toBeTruthy()

    const url = artifactUrl('a'.repeat(64))
    openArtifactVersion(url, [], { name: 'brief' })
    expect(getWorkspaceState().sidePaneCollapsed).toBe(false)
    expect(findPane(getWorkspaceState().tree, 'doc-1')).toBeTruthy()
    expect(
      listPanes(getWorkspaceState().tree).some((pane) => pane.ref === fileArtifactRef(url)),
    ).toBe(true)

    bindChatPane('agent:chief:main')
    expect(getWorkspaceState().sidePaneCollapsed).toBe(false)
  })

  it('debounces persistence patches after hydrate', async () => {
    vi.useFakeTimers()
    const saved: { current: WorkspaceLayoutDocument | null } = { current: null }
    const api: WorkspaceLayoutApi = {
      get: async () => ({
        document: createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')),
        notice: null,
      }),
      set: async (patch) => {
        saved.current = {
          ...createDefaultWorkspaceLayout(patch.tree),
          focusedPaneId: patch.focusedPaneId,
          maximizedPaneId: patch.maximizedPaneId,
          poppedOut: patch.poppedOut,
          paneZooms: patch.paneZooms,
        }
        return saved.current
      },
    }
    await startWorkspacePersistence(api)
    openSessionInPane(sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId }))
    expect(saved.current).toBeNull()
    await vi.advanceTimersByTimeAsync(300)
    await flushWorkspaceLayout()
    expect(
      saved.current?.tree && listPanes(saved.current.tree).some((pane) => pane.kind === 'run'),
    ).toBe(true)
  })

  it('splits to the right when opening a run and focuses the new pane', () => {
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    const panes = listPanes(state.tree)
    expect(panes).toHaveLength(2)
    expect(panes.some((pane) => pane.kind === 'run' && pane.ref === key)).toBe(true)
    expect(state.focusedPaneId).toBe(panes.find((pane) => pane.ref === key)?.id)
  })

  it('focuses an existing pane instead of splitting again', () => {
    const key = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 't1' as RunId })
    openSessionInPane(key)
    const first = getWorkspaceState()
    openSessionInPane(key)
    const second = getWorkspaceState()
    expect(listPanes(second.tree)).toHaveLength(listPanes(first.tree).length)
    expect(second.focusedPaneId).toBe(first.focusedPaneId)
  })

  it('can show two terminals at once', () => {
    const a = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'local' as RunId })
    const b = sessionKey({
      kind: 'term',
      location: sshLocation('home-server'),
      id: 'remote' as RunId,
    })
    openSessionInPane(a)
    openSessionInPane(b)
    const panes = listPanes(getWorkspaceState().tree)
    expect(panes.filter((pane) => pane.kind === 'terminal')).toHaveLength(2)
  })

  it('closing a run pane keeps other panes and never leaves an empty tree', () => {
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    const runPane = listPanes(getWorkspaceState().tree).find((pane) => pane.ref === key)
    expect(runPane).toBeTruthy()
    if (!runPane) throw new Error('expected run pane')
    closeWorkspacePane(runPane.id)
    const state = getWorkspaceState()
    expect(listPanes(state.tree).some((pane) => pane.ref === key)).toBe(false)
    expect(listPanes(state.tree).length).toBeGreaterThan(0)
    expect(isPane(state.tree) || isSplit(state.tree)).toBe(true)
  })

  it('toggles maximize on a side pane', () => {
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    const paneId = getWorkspaceState().focusedPaneId
    toggleMaximize(paneId)
    expect(getWorkspaceState().maximizedPaneId).toBe(paneId)
    toggleMaximize(paneId)
    expect(getWorkspaceState().maximizedPaneId).toBeNull()
  })

  it('replaces a pane session in place for New terminal after restore', () => {
    const oldKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'old' as RunId })
    const freshKey = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'fresh' as RunId })
    openSessionInPane(oldKey)
    const paneId = listPanes(getWorkspaceState().tree).find((pane) => pane.ref === oldKey)?.id
    expect(paneId).toBeTruthy()
    if (!paneId) throw new Error('expected terminal pane')
    replacePaneSession(paneId, freshKey)
    const state = getWorkspaceState()
    expect(findPane(state.tree, paneId)).toMatchObject({ kind: 'terminal', ref: freshKey })
    expect(state.focusedPaneId).toBe(paneId)
    expect(listPanes(state.tree).filter((pane) => pane.kind === 'terminal')).toHaveLength(1)
  })
})

describe('workspaceStore keyboard actions', () => {
  it('splits the focused pane right into a new picker and focuses it', () => {
    const chatId = getWorkspaceState().focusedPaneId
    const newId = splitFocusedPane('row')
    expect(newId).toBeTruthy()
    if (!newId) throw new Error('expected new pane id')
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    expect(state.focusedPaneId).toBe(newId)
    expect(findPane(state.tree, newId)?.kind).toBe('new')
    expect(findPane(state.tree, chatId)?.kind).toBe('chat')
  })

  it('opens a pane beside the chat when the chat is split down', () => {
    splitFocusedPane('column')
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    if (!isSplit(state.tree)) throw new Error('expected split')
    expect(state.tree.direction).toBe('row')
    expect(state.tree.children[0]).toMatchObject({ kind: 'chat' })
  })

  it('splits a side pane down into a column and leaves the chat on the left', () => {
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    splitFocusedPane('column')
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    if (!isSplit(state.tree)) throw new Error('expected split')
    expect(state.tree.direction).toBe('row')
    expect(state.tree.children[0]).toMatchObject({ kind: 'chat' })
    expect(state.tree.children[1]).toMatchObject({ type: 'split', direction: 'column' })
  })

  it('does not move the chat out of its place', () => {
    const chatId = getWorkspaceState().focusedPaneId
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    const runId = getWorkspaceState().focusedPaneId
    expect(focusNeighborPane('left')).toBe(chatId)
    expect(getWorkspaceState().focusedPaneId).toBe(chatId)

    expect(moveFocusedPane('right')).toBeNull()
    const after = getWorkspaceState()
    expect(findPane(after.tree, chatId)).toMatchObject({ kind: 'chat' })
    expect(findPane(after.tree, runId)).toMatchObject({ kind: 'run', ref: key })
  })

  it('lands focus on a neighbor after closing the focused pane', () => {
    const chatId = getWorkspaceState().focusedPaneId
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    const runId = getWorkspaceState().focusedPaneId
    closeWorkspacePane(runId)
    expect(getWorkspaceState().focusedPaneId).toBe(chatId)
  })

  it('toggles maximize on the focused pane and keeps maximize when focusing another', () => {
    const key = sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId })
    openSessionInPane(key)
    const runId = getWorkspaceState().focusedPaneId
    toggleMaximizeFocused()
    expect(getWorkspaceState().maximizedPaneId).toBe(runId)
    const chatId = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'chat')?.id
    expect(chatId).toBeTruthy()
    if (!chatId) throw new Error('expected chat pane')
    focusPane(chatId)
    expect(getWorkspaceState().focusedPaneId).toBe(chatId)
    expect(getWorkspaceState().maximizedPaneId).toBeNull()
  })

  it('does not close, maximize, or pop out the chat', () => {
    const chatId = getWorkspaceState().focusedPaneId
    closeWorkspacePane(chatId)
    toggleMaximize(chatId)
    requestPopOut(chatId, 'Chat')
    const state = getWorkspaceState()
    expect(findPane(state.tree, chatId)).toMatchObject({ kind: 'chat' })
    expect(state.maximizedPaneId).toBeNull()
    expect(state.poppedOutPaneIds).toEqual([])
  })

  it('opens a URL in a browser pane split to the right', () => {
    openUrlInPane('https://example.com/docs')
    const state = getWorkspaceState()
    const browser = listPanes(state.tree).find((pane) => pane.kind === 'browser')
    expect(browser).toMatchObject({ kind: 'browser', ref: 'https://example.com/docs' })
    expect(state.focusedPaneId).toBe(browser?.id)
  })

  it('resets the layout to one chat pane', () => {
    openSessionInPane(sessionKey({ kind: 'run', location: LOCAL_LOCATION, id: 'r1' as RunId }))
    toggleMaximizeFocused()
    resetLayout()
    const state = getWorkspaceState()
    expect(listPanes(state.tree)).toHaveLength(1)
    expect(listPanes(state.tree)[0]?.kind).toBe('chat')
    expect(state.maximizedPaneId).toBeNull()
  })
})

describe('New pane picker (#246)', () => {
  const term = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 't1' as RunId })

  function chatOnlyWithSession(): string {
    const chatId = getWorkspaceState().focusedPaneId
    bindChatPane('agent:main:main')
    return chatId
  }

  it('keeps a single chat when a new pane is filled as chat', () => {
    const chatId = chatOnlyWithSession()
    const pickerId = splitFocusedPane('row')
    if (!pickerId) throw new Error('expected picker')
    fillNewPaneAsChat(pickerId)
    const panes = listPanes(getWorkspaceState().tree)
    expect(panes.map((pane) => pane.kind)).toEqual(['chat'])
    expect(panes[0]?.id).toBe(chatId)
    expect(getWorkspaceState().focusedPaneId).toBe(chatId)
  })

  it('opens the picker as the right half next to a lone chat', () => {
    chatOnlyWithSession()
    splitFocusedPane('row')
    const { tree } = getWorkspaceState()
    if (!isSplit(tree)) throw new Error('expected split')
    expect(tree.sizes).toEqual([0.5, 0.5])
    expect(tree.children[1]).toMatchObject({ kind: 'new' })
  })

  it('replaces the picker with the chosen terminal, leaving two half columns', () => {
    const chatId = chatOnlyWithSession()
    const pickerId = splitFocusedPane('row')
    if (!pickerId) throw new Error('expected picker')
    openSessionInPane(term, { intoPaneId: pickerId })
    const { tree, focusedPaneId } = getWorkspaceState()
    if (!isSplit(tree)) throw new Error('expected split')
    expect(tree.children.map((pane) => pane.id)).toEqual([chatId, pickerId])
    expect(tree.sizes).toEqual([0.5, 0.5])
    expect(findPane(tree, pickerId)).toMatchObject({ kind: 'terminal', ref: term })
    expect(focusedPaneId).toBe(pickerId)
  })

  it('keeps the picker focused when the chat binding re-runs with the same session', () => {
    chatOnlyWithSession()
    const pickerId = splitFocusedPane('row')
    bindChatPane('agent:main:main')
    expect(getWorkspaceState().focusedPaneId).toBe(pickerId)
    openSessionInPane(term)
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(2)
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'new')).toBe(false)
  })

  it('fills the requesting picker even after focus moved away and back', () => {
    const chatId = chatOnlyWithSession()
    const pickerId = splitFocusedPane('row')
    if (!pickerId) throw new Error('expected picker')
    focusPane(chatId)
    expect(findPane(getWorkspaceState().tree, pickerId)).toBeNull()
    openSessionInPane(term, { intoPaneId: pickerId })
    const panes = listPanes(getWorkspaceState().tree)
    expect(panes.map((pane) => pane.kind)).toEqual(['chat', 'terminal'])
  })

  it('removes the picker when focus moves to another pane', () => {
    const chatId = chatOnlyWithSession()
    splitFocusedPane('row')
    focusPane(chatId)
    const state = getWorkspaceState()
    expect(listPanes(state.tree)).toHaveLength(1)
    expect(state.focusedPaneId).toBe(chatId)
  })

  it('removes the picker when the sidebar opens another conversation', () => {
    const chatId = chatOnlyWithSession()
    splitFocusedPane('row')
    bindChatPane('agent:main:other')
    const state = getWorkspaceState()
    expect(listPanes(state.tree).map((pane) => pane.kind)).toEqual(['chat'])
    expect(state.focusedPaneId).toBe(chatId)
  })

  it('reuses an open picker on repeated new tab', () => {
    chatOnlyWithSession()
    const first = splitFocusedPane('row')
    const second = splitFocusedPane('row')
    expect(second).toBe(first)
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(2)
  })

  it('splits into thirds when two panes are already open', () => {
    chatOnlyWithSession()
    const pickerId = splitFocusedPane('row')
    openSessionInPane(term, { intoPaneId: pickerId ?? undefined })
    splitFocusedPane('row')
    const { tree } = getWorkspaceState()
    if (!isSplit(tree)) throw new Error('expected split')
    expect(tree.children).toHaveLength(3)
    for (const size of tree.sizes) expect(size).toBeCloseTo(1 / 3)
  })

  it('does not restore a picker from a saved layout', () => {
    const tree = splitPane(
      createPane('chat', 'agent:main:main', 'chat-1'),
      'chat-1',
      'row',
      createPane('new', null, 'new-1'),
      'after',
    )
    hydrateWorkspace(
      { ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'new-1', maximizedPaneId: null },
      null,
    )
    const state = getWorkspaceState()
    expect(listPanes(state.tree).map((pane) => pane.id)).toEqual(['chat-1'])
    expect(state.focusedPaneId).toBe('chat-1')
  })

  it('persists user-resized sizes across a restart', async () => {
    vi.useFakeTimers()
    const saved: { current: WorkspaceLayoutDocument | null } = { current: null }
    const api: WorkspaceLayoutApi = {
      get: async () => ({
        document: createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')),
        notice: null,
      }),
      set: async (patch) => {
        saved.current = {
          ...createDefaultWorkspaceLayout(patch.tree),
          focusedPaneId: patch.focusedPaneId,
          maximizedPaneId: patch.maximizedPaneId,
          poppedOut: patch.poppedOut,
          paneZooms: patch.paneZooms,
        }
        return saved.current
      },
    }
    await startWorkspacePersistence(api)
    openSessionInPane(term)
    const split = getWorkspaceState().tree
    if (!isSplit(split)) throw new Error('expected split')
    resizeWorkspaceSplit(split.id, [0.7, 0.3])
    await vi.advanceTimersByTimeAsync(400)
    if (!saved.current) throw new Error('expected a save')
    resetWorkspaceState()
    hydrateWorkspace(saved.current, null)
    const restored = getWorkspaceState().tree
    if (!isSplit(restored)) throw new Error('expected split')
    expect(restored.sizes[0]).toBeCloseTo(0.7)
    expect(restored.sizes[1]).toBeCloseTo(0.3)
  })

  it('closing the picker returns to the chat alone', () => {
    const chatId = chatOnlyWithSession()
    const pickerId = splitFocusedPane('row')
    if (!pickerId) throw new Error('expected picker')
    closeWorkspacePane(pickerId)
    const state = getWorkspaceState()
    expect(isPane(state.tree) && state.tree.id).toBe(chatId)
    expect(state.focusedPaneId).toBe(chatId)
  })
})

describe('bindChatPane with a side pane', () => {
  const designReview = buildTeamSessionKey('chief', 'design-review')
  const desk = buildTeamSessionKey('chief', 'desk')

  function maximizedSidePane() {
    const chat = createPane('chat', 'agent:chief:main', 'chat-1')
    const side = createPane('artifact', 'doc:plan', 'doc-1')
    const tree = splitPane(chat, 'chat-1', 'row', side, 'after')
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(tree),
        focusedPaneId: 'doc-1',
        maximizedPaneId: 'doc-1',
      },
      null,
      { collapseSidePanes: false },
    )
  }

  it('reveals the chat pane when entering a team', () => {
    maximizedSidePane()
    bindChatPane(designReview)
    const state = getWorkspaceState()
    expect(state.focusedPaneId).toBe('chat-1')
    expect(state.maximizedPaneId).toBeNull()
    expect(findPane(state.tree, 'chat-1')?.ref).toBe(designReview)
    expect(findPane(state.tree, 'doc-1')).toBeTruthy()
  })

  it('reveals the chat pane the same way on re-entry, team switches, and a 1:1 chat', () => {
    maximizedSidePane()
    for (const key of [designReview, desk, designReview, desk, 'agent:research:main']) {
      toggleMaximize('doc-1')
      bindChatPane(key)
      const state = getWorkspaceState()
      expect(state.focusedPaneId).toBe('chat-1')
      expect(state.maximizedPaneId).toBeNull()
      expect(findPane(state.tree, 'chat-1')?.ref).toBe(key)
      expect(findPane(state.tree, 'doc-1')).toBeTruthy()
    }
  })

  it('reveals the chat pane when the selected team is chosen again', () => {
    const chat = createPane('chat', designReview, 'chat-1')
    const side = createPane('artifact', 'doc:plan', 'doc-1')
    const tree = splitPane(chat, 'chat-1', 'row', side, 'after')
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(tree),
        focusedPaneId: 'doc-1',
        maximizedPaneId: 'doc-1',
      },
      null,
      { collapseSidePanes: false },
    )
    revealChatPane()
    const state = getWorkspaceState()
    expect(state.focusedPaneId).toBe('chat-1')
    expect(state.maximizedPaneId).toBeNull()
    expect(findPane(state.tree, 'chat-1')?.ref).toBe(designReview)
    expect(findPane(state.tree, 'doc-1')).toBeTruthy()
  })

  it('keeps a maximized tab group when entering a team', () => {
    const chat = createPane('chat', 'agent:chief:main', 'chat-1')
    const tabs = createTabGroup(
      [
        createPane('artifact', 'doc:plan', 'doc-1'),
        createPane('browser', 'https://example.com', 'web-1'),
      ],
      'doc-1',
      'tabs-1',
    )
    const tree = splitPane(chat, 'chat-1', 'row', tabs, 'after')
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(tree),
        focusedPaneId: 'doc-1',
        maximizedPaneId: 'doc-1',
      },
      null,
      { collapseSidePanes: false },
    )
    bindChatPane(designReview)
    const state = getWorkspaceState()
    expect(state.focusedPaneId).toBe('chat-1')
    expect(state.maximizedPaneId).toBeNull()
    expect(findPane(state.tree, 'chat-1')?.ref).toBe(designReview)
    expect(listTabGroups(state.tree)[0]?.tabs.map((tab) => tab.id)).toEqual(['doc-1', 'web-1'])
  })
})

describe('paneAccessibleName', () => {
  it('includes kind, title, and location for terminals', () => {
    expect(paneAccessibleName('terminal', 'dev', 'test-box')).toBe('Terminal: dev, test-box')
    expect(paneAccessibleName('chat', 'Notes')).toBe('Chat: Notes')
  })
})

describe('openUrlInPane', () => {
  it('splits a browser pane to the right of the focused pane', () => {
    openUrlInPane('https://example.com/docs')
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    const browser = listPanes(state.tree).find((pane) => pane.kind === 'browser')
    expect(browser?.ref).toBe('https://example.com/docs')
    expect(state.focusedPaneId).toBe(browser?.id)
  })

  it('fills a new-pane picker instead of splitting again', () => {
    const newId = splitFocusedPane('row')
    expect(newId).toBeTruthy()
    if (!newId) throw new Error('expected new pane')
    openUrlInPane('example.com')
    const pane = findPane(getWorkspaceState().tree, newId)
    expect(pane).toMatchObject({ kind: 'browser', ref: 'https://example.com/' })
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(2)
  })

  it('opens window.open targets in a new pane beside the source', () => {
    openUrlInPane('https://example.com/')
    const source = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'browser')
    expect(source).toBeTruthy()
    if (!source) throw new Error('expected browser')
    openUrlInPane('https://example.com/popup', { fromPaneId: source.id })
    const browsers = listPanes(getWorkspaceState().tree).filter((pane) => pane.kind === 'browser')
    expect(browsers).toHaveLength(2)
    expect(browsers.some((pane) => pane.ref === 'https://example.com/popup')).toBe(true)
  })

  it('names an artifact tab after the file the card opened', () => {
    const url = artifactUrl('c'.repeat(64))
    openUrlInPane(url, { name: 'report' })
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'artifact')
    expect(pane).toMatchObject({ kind: 'artifact', ref: fileArtifactRef(url) })
    if (!pane) throw new Error('expected artifact pane')
    expect(paneTabTitle(pane)).toBe('report')
    expect(listPanes(getWorkspaceState().tree).some((item) => item.kind === 'browser')).toBe(false)
  })

  it('focuses the file pane on the second open', () => {
    const url = artifactUrl('c'.repeat(64))
    openUrlInPane(url)
    const first = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'artifact')
    if (!first) throw new Error('expected artifact pane')
    const picker = splitFocusedPane('row')
    if (!picker) throw new Error('expected new pane')
    openUrlInPane(url)
    const state = getWorkspaceState()
    expect(state.focusedPaneId).toBe(first.id)
    expect(listPanes(state.tree).filter((item) => item.ref === fileArtifactRef(url))).toHaveLength(
      1,
    )
  })

  it('turns Open URL on a new pane into an empty browser', () => {
    const newId = splitFocusedPane('row')
    expect(newId).toBeTruthy()
    if (!newId) throw new Error('expected new pane')
    fillNewPaneAsBrowser(newId)
    expect(findPane(getWorkspaceState().tree, newId)).toMatchObject({
      kind: 'browser',
      ref: null,
    })
  })
})

describe('openArtifactVersion', () => {
  const one = `maru-artifact://${'1'.repeat(64)}/`
  const three = `maru-artifact://${'3'.repeat(64)}/`

  function filePanes() {
    return listPanes(getWorkspaceState().tree).filter(
      (pane) => pane.kind === 'artifact' && pane.ref?.startsWith('file:'),
    )
  }

  it('shows a sibling version in the pane that already shows another version', () => {
    openArtifactVersion(one, [three])
    const before = listPanes(getWorkspaceState().tree)
    expect(filePanes()).toHaveLength(1)

    openArtifactVersion(three, [one])
    const state = getWorkspaceState()
    const files = listPanes(state.tree).filter((pane) => pane.kind === 'artifact')
    expect(listPanes(state.tree)).toHaveLength(before.length)
    expect(files).toHaveLength(1)
    expect(files[0]?.ref).toBe(fileArtifactRef(three))
    expect(state.focusedPaneId).toBe(files[0]?.id)
  })

  it('focuses a pane that already shows the chosen version', () => {
    openArtifactVersion(one, [three])
    const shown = filePanes()[0]
    if (!shown) throw new Error('expected artifact pane')
    const other = splitFocusedPane('row')
    if (!other) throw new Error('expected new pane')

    openArtifactVersion(one, [three])
    const state = getWorkspaceState()
    expect(state.focusedPaneId).toBe(shown.id)
    expect(filePanes()).toHaveLength(1)
  })

  it('opens a new pane when no version of the artifact is shown', () => {
    openArtifactVersion(one, [three])
    const before = listPanes(getWorkspaceState().tree).length
    const unrelated = `maru-artifact://${'4'.repeat(64)}/`
    openArtifactVersion(unrelated, [])
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(before + 1)
    expect(filePanes().some((pane) => pane.ref === fileArtifactRef(unrelated))).toBe(true)
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'browser')).toBe(false)
  })

  it('reuses a pane whose ref gained a hash or a path', () => {
    openArtifactVersion(one, [three])
    const shown = filePanes()[0]
    if (!shown) throw new Error('expected artifact pane')
    updateBrowserPaneUrl(shown.id, `${one}#result`)
    expect(findPane(getWorkspaceState().tree, shown.id)?.ref).toBe(fileArtifactRef(`${one}#result`))
    const before = listPanes(getWorkspaceState().tree).length

    openArtifactVersion(three, [`${one}#result`])
    const state = getWorkspaceState()
    const files = listPanes(state.tree).filter((pane) => pane.kind === 'artifact')
    expect(listPanes(state.tree)).toHaveLength(before)
    expect(files).toHaveLength(1)
    expect(files[0]?.id).toBe(shown.id)
    expect(files[0]?.ref).toBe(fileArtifactRef(three))
    expect(state.focusedPaneId).toBe(shown.id)
  })

  it('focuses the pane already showing the chosen version after it moved to a path', () => {
    openArtifactVersion(one, [three])
    const shown = filePanes()[0]
    if (!shown) throw new Error('expected artifact pane')
    updateBrowserPaneUrl(shown.id, `${one}page.html`)
    splitFocusedPane('row')

    openArtifactVersion(one, [three])
    const state = getWorkspaceState()
    expect(state.focusedPaneId).toBe(shown.id)
    expect(filePanes()).toHaveLength(1)
  })
})

describe('workspaceStore pop-out and dock', () => {
  it('removes a pane from the tree and opens a pane window', () => {
    const key = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 't1' as RunId })
    openSessionInPane(key)
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.ref === key)
    expect(pane).toBeTruthy()
    if (!pane) throw new Error('expected terminal pane')

    const opened: unknown[] = []
    const api: PaneWindowsApi = {
      open: async (input) => {
        opened.push(input)
      },
      dock: async () => undefined,
      closePane: async () => undefined,
      onDockRequest: () => () => undefined,
      onClosedPane: () => () => undefined,
    }
    const stop = startPaneWindows(api)
    requestPopOut(pane.id, 'dev')
    stop()

    const state = getWorkspaceState()
    expect(listPanes(state.tree).some((item) => item.id === pane.id)).toBe(false)
    expect(state.poppedOutPaneIds).toContain(pane.id)
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({
      pane: { id: pane.id, kind: 'terminal', ref: key },
      title: 'dev',
    })
  })

  it('pops a browser pane out of the tree', () => {
    openUrlInPane('https://example.com/')
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'browser')
    expect(pane).toBeTruthy()
    if (!pane) throw new Error('expected browser pane')

    const opened: unknown[] = []
    const api: PaneWindowsApi = {
      open: async (input) => {
        opened.push(input)
      },
      dock: async () => undefined,
      closePane: async () => undefined,
      onDockRequest: () => () => undefined,
      onClosedPane: () => () => undefined,
    }
    const stop = startPaneWindows(api)
    requestPopOut(pane.id, 'https://example.com/')
    stop()

    const state = getWorkspaceState()
    expect(listPanes(state.tree).some((item) => item.id === pane.id)).toBe(false)
    expect(state.poppedOutPaneIds).toContain(pane.id)
    expect(opened[0]).toMatchObject({
      pane: { id: pane.id, kind: 'browser', ref: 'https://example.com/' },
    })
  })

  it('docks a pane back by splitting the focused pane to the right', () => {
    const chatId = getWorkspaceState().focusedPaneId
    const pane = createPane('terminal', 'term/local/a', 'term-dock')
    dockPaneIntoWorkspace(pane)
    const state = getWorkspaceState()
    expect(findPane(state.tree, pane.id)).toMatchObject({ kind: 'terminal', ref: 'term/local/a' })
    expect(state.focusedPaneId).toBe(pane.id)
    expect(findPane(state.tree, chatId)?.kind).toBe('chat')
    expect(isSplit(state.tree)).toBe(true)
  })

  it('clears popped-out tracking when a pop-out closes the pane', () => {
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')),
        poppedOut: [
          {
            id: 'popout-term-1',
            pane: createPane('terminal', 'term/local/a', 'term-1'),
            bounds: { x: 10, y: 10, width: 400, height: 300 },
            displayId: 1,
          },
        ],
      },
      null,
    )
    expect(getWorkspaceState().poppedOutPaneIds).toEqual(['term-1'])
    markPaneClosedFromPopout('term-1')
    expect(getWorkspaceState().poppedOutPaneIds).toEqual([])
  })

  it('reset layout closes popped-out windows without docking', () => {
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')),
        poppedOut: [
          {
            id: 'popout-term-1',
            pane: createPane('terminal', 'term/local/a', 'term-1'),
            bounds: { x: 10, y: 10, width: 400, height: 300 },
            displayId: 1,
          },
        ],
      },
      null,
    )
    const closed: string[] = []
    const docked: string[] = []
    const api: PaneWindowsApi = {
      open: async () => undefined,
      dock: async (id) => {
        docked.push(id)
      },
      closePane: async (id) => {
        closed.push(id)
      },
      onDockRequest: () => () => undefined,
      onClosedPane: () => () => undefined,
    }
    const stop = startPaneWindows(api)
    resetLayout()
    stop()
    expect(closed).toEqual(['popout-term-1'])
    expect(docked).toEqual([])
    expect(getWorkspaceState().poppedOutPaneIds).toEqual([])
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(1)
  })
})
