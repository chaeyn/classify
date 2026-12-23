/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findPane, findTabGroup, listPanes } from '../workspace/splitTree'
import { getWorkspaceState, openUrlInPane, resetWorkspaceState } from '../workspace/workspaceStore'
import {
  linkOpenTarget,
  openLinkFromGesture,
  openLinkInAside,
  openLinkInBrowserPane,
} from './openLink'

vi.mock('../workspace/focusPaneContent', () => ({
  focusPaneContent: vi.fn(),
}))

describe('linkOpenTarget', () => {
  it('opens chat links in the pane, Aside on shift or Cmd/Ctrl', () => {
    expect(linkOpenTarget({ shiftKey: false, metaKey: false, ctrlKey: false })).toBe('pane')
    expect(linkOpenTarget({ shiftKey: true, metaKey: false, ctrlKey: false })).toBe('aside')
    expect(linkOpenTarget({ shiftKey: false, metaKey: true, ctrlKey: false })).toBe('aside')
    expect(linkOpenTarget({ shiftKey: false, metaKey: false, ctrlKey: true })).toBe('aside')
  })
})

describe('openLinkInBrowserPane / openLinkInAside', () => {
  const openExternal = vi.fn(async () => true)

  beforeEach(() => {
    resetWorkspaceState()
    openExternal.mockClear()
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { browser: { openExternal } },
    })
  })

  afterEach(() => {
    resetWorkspaceState()
    Reflect.deleteProperty(window, 'classify')
  })

  it('opens http(s) links in a browser pane', () => {
    openLinkInBrowserPane('https://example.com/docs')
    const browser = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'browser')
    expect(browser?.ref).toBe('https://example.com/docs')
    expect(getWorkspaceState().focusedPaneId).toBe(browser?.id)
  })

  it('opens a second link as a new tab next to the first page', () => {
    openUrlInPane('https://example.com/')
    const first = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'browser')
    if (!first) throw new Error('expected browser')
    openLinkInBrowserPane('https://example.com/docs')
    const group = findTabGroup(getWorkspaceState().tree, first.id)
    expect(group?.tabs.map((tab) => tab.ref)).toEqual([
      'https://example.com/',
      'https://example.com/docs',
    ])
    expect(findPane(getWorkspaceState().tree, first.id)?.ref).toBe('https://example.com/')
    expect(getWorkspaceState().focusedPaneId).toBe(group?.activeId)
  })

  it('ignores javascript: and file: schemes', () => {
    const before = structuredClone(getWorkspaceState())
    openLinkInBrowserPane('javascript:alert(1)')
    openLinkInBrowserPane('file:///tmp/x')
    expect(getWorkspaceState().tree).toEqual(before.tree)
    openLinkInAside('javascript:alert(1)')
    openLinkInAside('file:///tmp/x')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens http(s) and mailto in Aside through the browser bridge', () => {
    openLinkInAside('https://example.com/')
    openLinkInAside('mailto:test@example.com')
    expect(openExternal.mock.calls).toEqual([['https://example.com/'], ['mailto:test@example.com']])
  })

  it('opens Google sign-in links in Aside on a plain click', () => {
    openLinkFromGesture('https://accounts.google.com/o/oauth2/v2/auth?client_id=test', {
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
    })
    expect(openExternal).toHaveBeenCalledWith(
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=test',
    )
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'browser')).toBe(false)
  })

  it('keeps other hosts in a browser pane', () => {
    openLinkFromGesture('https://accounts.google.com.example/docs', {
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
    })
    expect(openExternal).not.toHaveBeenCalled()
    const browser = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'browser')
    expect(browser?.ref).toBe('https://accounts.google.com.example/docs')
  })

  it('routes shift-click gestures to Aside', () => {
    openLinkFromGesture('https://example.com/', { shiftKey: true, metaKey: false, ctrlKey: false })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/')
  })

  it('routes Cmd-click and Ctrl-click gestures to Aside without opening a browser pane', () => {
    openLinkFromGesture('https://example.com/cmd', {
      shiftKey: false,
      metaKey: true,
      ctrlKey: false,
    })
    openLinkFromGesture('https://example.com/ctrl', {
      shiftKey: false,
      metaKey: false,
      ctrlKey: true,
    })
    expect(openExternal.mock.calls).toEqual([
      ['https://example.com/cmd'],
      ['https://example.com/ctrl'],
    ])
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'browser')).toBe(false)
  })
})
