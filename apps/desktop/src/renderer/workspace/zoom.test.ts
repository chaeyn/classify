// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { artifactUrl } from '../../shared/artifacts'
import { fileArtifactRef } from '../../shared/artifact-ref'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { createPane, resetPaneIds, splitPane } from './splitTree'
import { getPaneZoom, hydrateWorkspace, resetWorkspaceState } from './workspaceStore'
import { applyZoom, matchZoomKey, restoreWindowZoom, steppedZoom, zoomTarget } from './zoom'

function key(fields: Partial<KeyboardEvent>) {
  return {
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...fields,
  }
}

function slot(paneId: string): HTMLElement {
  const element = document.createElement('div')
  element.className = 'workspace-slot'
  element.dataset['paneId'] = paneId
  const inner = document.createElement('button')
  element.appendChild(inner)
  document.body.appendChild(element)
  return inner
}

let windowZoom = 1
const set = vi.fn((factor: number) => {
  windowZoom = factor
})

beforeEach(() => {
  resetWorkspaceState()
  resetPaneIds()
  windowZoom = 1
  set.mockClear()
  localStorage.clear()
  vi.stubGlobal('classify', { zoom: { get: () => windowZoom, set } })
  const chat = createPane('chat', 'agent:scout:main', 'chat-1')
  const tree = splitPane(
    chat,
    'chat-1',
    'row',
    createPane('browser', 'https://example.com', 'web-1'),
  )
  hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId: 'chat-1' }, null)
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('matchZoomKey', () => {
  it('reads ⌘+, ⌘− and ⌘0 on macOS', () => {
    expect(matchZoomKey(key({ metaKey: true, key: '=' }), 'darwin')).toBe('in')
    expect(matchZoomKey(key({ metaKey: true, shiftKey: true, key: '+' }), 'darwin')).toBe('in')
    expect(matchZoomKey(key({ metaKey: true, key: '-' }), 'darwin')).toBe('out')
    expect(matchZoomKey(key({ metaKey: true, key: '0' }), 'darwin')).toBe('reset')
    expect(matchZoomKey(key({ key: '-' }), 'darwin')).toBeNull()
    expect(matchZoomKey(key({ metaKey: true, altKey: true, key: '-' }), 'darwin')).toBeNull()
    expect(matchZoomKey(key({ metaKey: true, key: 'k' }), 'darwin')).toBeNull()
  })

  it('needs Ctrl+Shift elsewhere', () => {
    expect(matchZoomKey(key({ ctrlKey: true, shiftKey: true, code: 'Equal' }), 'linux')).toBe('in')
    expect(matchZoomKey(key({ ctrlKey: true, shiftKey: true, code: 'Minus' }), 'linux')).toBe('out')
    expect(matchZoomKey(key({ ctrlKey: true, shiftKey: true, code: 'Digit0' }), 'linux')).toBe(
      'reset',
    )
    expect(matchZoomKey(key({ ctrlKey: true, key: '-' }), 'linux')).toBeNull()
  })
})

describe('zoom target', () => {
  it('is the pane that holds the focus, the window otherwise, and never a browser pane', () => {
    expect(zoomTarget(slot('chat-1'))).toEqual({ kind: 'pane', paneId: 'chat-1' })
    expect(zoomTarget(slot('web-1'))).toEqual({ kind: 'browser' })
    expect(zoomTarget(document.body)).toEqual({ kind: 'window' })
    expect(zoomTarget(null)).toEqual({ kind: 'window' })

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const inside = slot('chat-1')
    dialog.appendChild(inside.parentElement as HTMLElement)
    document.body.appendChild(dialog)
    expect(zoomTarget(inside)).toEqual({ kind: 'window' })
  })

  it('falls back to the pane of the last pointerdown when focus is not in a pane', () => {
    expect(zoomTarget(document.body, 'chat-1')).toEqual({ kind: 'pane', paneId: 'chat-1' })
    expect(zoomTarget(null, 'web-1')).toEqual({ kind: 'browser' })
    expect(zoomTarget(slot('chat-1'), 'web-1')).toEqual({ kind: 'pane', paneId: 'chat-1' })
    const sidebar = document.createElement('button')
    document.body.appendChild(sidebar)
    expect(zoomTarget(sidebar, 'chat-1')).toEqual({ kind: 'window' })
    expect(zoomTarget(document.body, 'missing')).toEqual({ kind: 'window' })
    expect(zoomTarget(document.body)).toEqual({ kind: 'window' })
  })

  it('zooms the tab of the tab control that holds the focus', () => {
    const tabs = document.createElement('div')
    tabs.className = 'workspace-tabs'
    tabs.dataset['tabsId'] = 'tabs-1'
    const tab = document.createElement('div')
    tab.className = 'workspace-tab'
    tab.dataset['tabId'] = 'chat-1'
    const button = document.createElement('button')
    tab.appendChild(button)
    tabs.appendChild(tab)
    document.body.appendChild(tabs)
    expect(zoomTarget(button)).toEqual({ kind: 'pane', paneId: 'chat-1' })
  })

  it('leaves page zoom to a file artifact pane and zooms a document pane', () => {
    const file = createPane(
      'artifact',
      fileArtifactRef(artifactUrl('ab'.repeat(32), '/page')),
      'file-1',
    )
    const document = createPane('artifact', 'doc:document-plan', 'doc-1')
    hydrateWorkspace(
      {
        ...createDefaultWorkspaceLayout(splitPane(file, 'file-1', 'row', document)),
        focusedPaneId: 'file-1',
      },
      null,
    )
    expect(zoomTarget(slot('file-1'))).toEqual({ kind: 'browser' })
    expect(applyZoom('in', slot('file-1'))).toBe(false)
    expect(zoomTarget(slot('doc-1'))).toEqual({ kind: 'pane', paneId: 'doc-1' })
    expect(applyZoom('in', slot('doc-1'))).toBe(true)
    expect(getPaneZoom('doc-1')).toBe(1.1)
  })
})

describe('applyZoom', () => {
  it('steps the focused pane in tenths between 50% and 300%, and resets it', () => {
    const focus = slot('chat-1')
    expect(applyZoom('in', focus)).toBe(true)
    expect(applyZoom('in', focus)).toBe(true)
    expect(getPaneZoom('chat-1')).toBe(1.2)
    expect(set).not.toHaveBeenCalled()
    expect(applyZoom('reset', focus)).toBe(true)
    expect(getPaneZoom('chat-1')).toBe(1)
    expect(steppedZoom(0.5, 'out')).toBe(0.5)
    expect(steppedZoom(3, 'in')).toBe(3)
  })

  it('zooms the window when the focus is in no pane, and keeps the size for the next start', () => {
    expect(applyZoom('out', document.body)).toBe(true)
    expect(set).toHaveBeenLastCalledWith(0.9)
    expect(getPaneZoom('chat-1')).toBe(1)

    windowZoom = 1
    restoreWindowZoom()
    expect(set).toHaveBeenLastCalledWith(0.9)
  })

  it('leaves the key to a browser pane', () => {
    expect(applyZoom('in', slot('web-1'))).toBe(false)
    expect(getPaneZoom('web-1')).toBe(1)
    expect(set).not.toHaveBeenCalled()
  })

  it('zooms a pane or browser pane from the pointer fallback when focus fell to body', () => {
    const sidebar = document.createElement('button')
    document.body.appendChild(sidebar)
    expect(applyZoom('in', document.body, 'chat-1')).toBe(true)
    expect(getPaneZoom('chat-1')).toBe(1.1)
    expect(set).not.toHaveBeenCalled()

    expect(applyZoom('out', document.body, 'web-1')).toBe(true)
    expect(getPaneZoom('web-1')).toBe(0.9)
    expect(set).not.toHaveBeenCalled()

    expect(applyZoom('out', sidebar, 'chat-1')).toBe(true)
    expect(set).toHaveBeenLastCalledWith(0.9)
  })
})
