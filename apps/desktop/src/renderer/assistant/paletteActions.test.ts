// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  listPaletteActions,
  recentPaletteActionIds,
  registerPaletteAction,
  rememberPaletteAction,
  resetPaletteActions,
} from './paletteActions'
import { bindFeedbackNav } from './settingsNav'
import type { PaneWindowsApi } from '../../shared/pane-windows'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { createPane, isSplit } from '../workspace/splitTree'
import {
  getWorkspaceState,
  hydrateWorkspace,
  resetWorkspaceState,
  startPaneWindows,
} from '../workspace/workspaceStore'

afterEach(() => {
  resetPaletteActions()
  resetWorkspaceState()
})

describe('paletteActions registry', () => {
  it('registers builtin workspace, open, and settings actions', () => {
    const ids = listPaletteActions().map((action) => action.id)
    expect(ids).toContain('workspace:new-tab')
    expect(ids).toContain('workspace:reopen-closed-tab')
    expect(ids).toContain('workspace:reset-layout')
    expect(ids).toContain('open:new-terminal')
    expect(ids).toContain('open:url')
    expect(ids).toContain('settings:clear-browsing-history')
    expect(ids).not.toContain('open:new-topic')
    expect(listPaletteActions().some((action) => action.title === 'New topic')).toBe(false)
  })

  it('opens feedback from the Open group', () => {
    const opened = vi.fn()
    const unbind = bindFeedbackNav(opened)
    const action = listPaletteActions().find((entry) => entry.id === 'open:feedback')
    expect(action?.title).toBe('Send feedback')
    expect(action?.group).toBe('open')
    action?.run?.({
      platform: 'linux',
      store: { getState: () => ({ view: null }), dispatch: vi.fn() } as never,
      openSettings: vi.fn(),
      browserHistoryClear: null,
    })
    unbind()
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('lists New document and Search documents with their chords', () => {
    const created = listPaletteActions().find((entry) => entry.id === 'open:new-document')
    const search = listPaletteActions().find((entry) => entry.id === 'open:search-documents')
    expect(created?.title).toBe('New document')
    expect(search?.title).toBe('Search documents')
    expect(created?.group).toBe('open')
    expect(search?.group).toBe('open')
    expect(created?.shortcut?.('darwin')).toBe('⌘⇧N')
    expect(created?.shortcut?.('linux')).toBe('Ctrl+Shift+N')
    expect(created?.shortcut?.('win32')).toBe('Ctrl+Shift+N')
    expect(search?.shortcut?.('darwin')).toBe('⌘⇧F')
    expect(search?.shortcut?.('linux')).toBe('Ctrl+Alt+F')
    expect(search?.shortcut?.('win32')).toBe('Ctrl+Alt+F')
  })

  it('lists New tab with the platform shortcut and opens a picker pane', () => {
    const action = listPaletteActions().find((entry) => entry.id === 'workspace:new-tab')
    expect(action?.shortcut?.('darwin')).toBe('⌘T')
    expect(action?.shortcut?.('linux')).toBe('Ctrl+T')
    const reopen = listPaletteActions().find((entry) => entry.id === 'workspace:reopen-closed-tab')
    expect(reopen?.title).toBe('Reopen closed tab')
    expect(reopen?.shortcut?.('darwin')).toBe('⌘⇧T')
    expect(reopen?.shortcut?.('linux')).toBe('Ctrl+Shift+T')
    expect(reopen?.disabled?.({ platform: 'linux' } as never)).toBe(true)
    action?.run?.({
      platform: 'linux',
      store: { getState: () => ({ view: null }), dispatch: vi.fn() } as never,
      openSettings: vi.fn(),
      browserHistoryClear: null,
    })
    const tree = getWorkspaceState().tree
    expect(isSplit(tree)).toBe(true)
    if (isSplit(tree)) expect(tree.direction).toBe('row')
  })

  it('disables close, maximize, pop out, and move while the chat is focused', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
    const ctx = {
      platform: 'linux',
      store: { getState: () => ({ view: null }), dispatch: vi.fn() } as never,
      openSettings: vi.fn(),
      browserHistoryClear: null,
    }
    for (const id of [
      'workspace:close',
      'workspace:maximize',
      'workspace:pop-out',
      'workspace:move-pane',
      'workspace:move-to-tabs',
    ]) {
      const action = listPaletteActions().find((entry) => entry.id === id)
      expect(action?.disabled?.(ctx)).toBe(true)
    }
  })

  it('lets later features add an action by id', () => {
    registerPaletteAction({
      id: 'open:custom',
      group: 'open',
      title: 'Custom open',
      icon: 'plus',
      run: () => undefined,
    })
    expect(listPaletteActions().some((action) => action.id === 'open:custom')).toBe(true)
  })

  it('remembers recent action ids newest first and capped at five', () => {
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) rememberPaletteAction(id)
    expect(recentPaletteActionIds()).toEqual(['f', 'e', 'd', 'c', 'b'])
    rememberPaletteAction('c')
    expect(recentPaletteActionIds()[0]).toBe('c')
  })

  it('does not register split pane actions', () => {
    const actions = listPaletteActions()
    expect(actions.some((entry) => entry.id === 'workspace:split-right')).toBe(false)
    expect(actions.some((entry) => entry.id === 'workspace:split-down')).toBe(false)
    expect(
      actions.some((entry) => entry.title === 'Split right' || entry.title === 'Split down'),
    ).toBe(false)
  })

  it('disables dock back when nothing is popped out', () => {
    const action = listPaletteActions().find((entry) => entry.id === 'workspace:dock-back')
    expect(
      action?.disabled?.({
        platform: 'linux',
        store: { getState: () => ({ view: null }), dispatch: vi.fn() } as never,
        openSettings: vi.fn(),
        browserHistoryClear: null,
      }),
    ).toBe(true)
  })

  it('docks every popped-out pane from the palette action', () => {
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
    const docked: string[] = []
    const api: PaneWindowsApi = {
      open: async () => undefined,
      dock: async (id) => {
        docked.push(id)
      },
      closePane: async () => undefined,
      onDockRequest: () => () => undefined,
      onClosedPane: () => () => undefined,
    }
    const stop = startPaneWindows(api)
    const action = listPaletteActions().find((entry) => entry.id === 'workspace:dock-back')
    expect(
      action?.disabled?.({
        platform: 'linux',
        store: { getState: () => ({ view: null }), dispatch: vi.fn() } as never,
        openSettings: vi.fn(),
        browserHistoryClear: null,
      }),
    ).toBe(false)
    action?.run?.({
      platform: 'linux',
      store: { getState: () => ({ view: null }), dispatch: vi.fn() } as never,
      openSettings: vi.fn(),
      browserHistoryClear: null,
    })
    stop()
    expect(docked).toEqual(['popout-term-1'])
  })
})
