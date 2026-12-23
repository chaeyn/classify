// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { AssistantContext } from '../assistant/context'
import { createAssistantStore } from '../assistant/store'
import { createPane, createTabGroup, resetPaneIds, splitPane } from './splitTree'
import { useWorkspaceKeyboard } from './useWorkspaceKeyboard'
import { getPaneZoom, hydrateWorkspace, resetWorkspaceState } from './workspaceStore'

const api = new Proxy(
  {},
  { get: (_, name) => (name === 'subscribe' ? () => () => undefined : async () => undefined) },
) as AssistantApi

let windowZoom = 1
const setWindowZoom = vi.fn((factor: number) => {
  windowZoom = factor
})

beforeEach(() => {
  resetWorkspaceState()
  resetPaneIds()
  windowZoom = 1
  setWindowZoom.mockClear()
  localStorage.clear()
  vi.stubGlobal('classify', { zoom: { get: () => windowZoom, set: setWindowZoom } })
  const chat = createPane('chat', null, 'chat-1')
  const tabs = createTabGroup(
    [
      createPane('artifact', 'doc:plan', 'doc-1'),
      createPane('browser', 'https://example.com', 'web-1'),
    ],
    'doc-1',
    'tabs-1',
  )
  hydrateWorkspace(
    {
      ...createDefaultWorkspaceLayout(splitPane(chat, 'chat-1', 'row', tabs)),
      focusedPaneId: 'doc-1',
    },
    null,
  )
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function Harness(): null {
  useWorkspaceKeyboard()
  return null
}

function mount() {
  return render(
    <AssistantContext.Provider
      value={{
        store: createAssistantStore(api),
        platform: 'darwin',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <>
        <div className="workspace">
          <div className="workspace-slot" data-pane-id="chat-1">
            <div className="workspace-slot-host">
              <textarea className="composer-input" />
            </div>
          </div>
          <div className="workspace-tabs" data-tabs-id="tabs-1">
            <div className="workspace-tab-strip" data-tabs-id="tabs-1">
              <div className="workspace-tab" data-tab-id="doc-1" data-active>
                <button type="button" role="tab">
                  Plan
                </button>
              </div>
              <div className="workspace-tab" data-tab-id="web-1">
                <button type="button" role="tab">
                  Web
                </button>
              </div>
            </div>
            <div className="workspace-tabs-body">
              <div className="workspace-slot" data-pane-id="doc-1">
                <div className="workspace-slot-host">
                  <div className="doc-page">Document body</div>
                </div>
              </div>
              <div className="workspace-slot" data-pane-id="web-1" data-tab-hidden>
                <div className="workspace-slot-host">
                  <div className="web-page">
                    <div className="browser-view">
                      <input aria-label="Address" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="sidebar">
            <button type="button">Settings</button>
          </div>
          <div role="dialog">
            <button type="button">Close</button>
          </div>
        </div>
        <Harness />
      </>
      ,
    </AssistantContext.Provider>,
  )
}

function pointerDown(element: Element) {
  element.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
}

function zoomOut() {
  const event = new KeyboardEvent('keydown', {
    key: '-',
    code: 'Minus',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  })
  window.dispatchEvent(event)
  return event
}

describe('workspace zoom keys', () => {
  it('zooms the tab whose content was clicked even when focus fell back to the page body', () => {
    mount()
    const page = document.querySelector('.doc-page') as HTMLElement
    pointerDown(page)
    expect(document.activeElement).toBe(document.body)
    const event = zoomOut()
    expect(getPaneZoom('doc-1')).toBe(0.9)
    expect(getPaneZoom('chat-1')).toBe(1)
    expect(getPaneZoom('web-1')).toBe(1)
    expect(setWindowZoom).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(true)
  })

  it('zooms the pane that holds the focus', () => {
    mount()
    const composer = document.querySelector('.composer-input') as HTMLTextAreaElement
    composer.focus()
    zoomOut()
    expect(getPaneZoom('chat-1')).toBe(0.9)
    expect(getPaneZoom('doc-1')).toBe(1)
    expect(setWindowZoom).not.toHaveBeenCalled()
  })

  it('zooms the tab when its tab control holds the focus or was pressed', () => {
    mount()
    const tab = document.querySelector('.workspace-tab[data-tab-id="doc-1"] button') as HTMLElement
    tab.focus()
    zoomOut()
    expect(getPaneZoom('doc-1')).toBe(0.9)
    expect(setWindowZoom).not.toHaveBeenCalled()
  })

  it('zooms a browser tab through its pane zoom after the pointer was inside it', () => {
    mount()
    const page = document.querySelector('.web-page') as HTMLElement
    pointerDown(page)
    zoomOut()
    expect(getPaneZoom('web-1')).toBe(0.9)
    expect(getPaneZoom('doc-1')).toBe(1)
    expect(getPaneZoom('chat-1')).toBe(1)
    expect(setWindowZoom).not.toHaveBeenCalled()
  })

  it('zooms the whole window from the sidebar or a dialog', () => {
    mount()
    const settings = document.querySelector('.sidebar button') as HTMLElement
    pointerDown(settings)
    settings.focus()
    zoomOut()
    expect(setWindowZoom).toHaveBeenLastCalledWith(0.9)
    expect(getPaneZoom('chat-1')).toBe(1)
    expect(getPaneZoom('doc-1')).toBe(1)

    setWindowZoom.mockClear()
    const close = document.querySelector('[role="dialog"] button') as HTMLElement
    pointerDown(close)
    close.focus()
    zoomOut()
    expect(setWindowZoom).toHaveBeenLastCalledWith(0.8)
    expect(getPaneZoom('chat-1')).toBe(1)
  })

  it('zooms the whole window when nothing is focused and the last click was outside a pane', () => {
    mount()
    const page = document.querySelector('.doc-page') as HTMLElement
    pointerDown(page)
    const sidebar = document.querySelector('.sidebar') as HTMLElement
    pointerDown(sidebar)
    zoomOut()
    expect(setWindowZoom).toHaveBeenLastCalledWith(0.9)
    expect(getPaneZoom('doc-1')).toBe(1)
  })

  it('keeps zooming the whole window when nothing was clicked', () => {
    mount()
    zoomOut()
    expect(setWindowZoom).toHaveBeenLastCalledWith(0.9)
    expect(getPaneZoom('chat-1')).toBe(1)
  })
})
