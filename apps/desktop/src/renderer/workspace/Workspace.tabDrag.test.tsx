// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import {
  createPane,
  createTabGroup,
  findPane,
  isSplit,
  listTabGroups,
  resetPaneIds,
  splitPane,
  type LayoutNode,
} from './splitTree'
import * as store from './workspaceStore'

vi.mock('./workspaceStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workspaceStore')>()
  return {
    ...actual,
    moveTab: vi.fn(actual.moveTab),
    detachTab: vi.fn(actual.detachTab),
    mergePaneIntoTabs: vi.fn(actual.mergePaneIntoTabs),
    requestDockBack: vi.fn(),
  }
})

vi.mock('../assistant/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assistant/context')>()),
  useAssistant: () => ({
    store: { dispatch: vi.fn(), getState: () => ({}) },
    platform: 'linux',
  }),
  useAssistantState: () => ({
    view: null,
    rail: { open: true, tab: 'workers' },
    index: { server: { kind: 'connected' }, agents: [], sessions: [], routines: [] },
  }),
  useSteadyAssistantState: () => ({
    view: null,
    rail: { open: true, tab: 'workers' },
    index: { server: { kind: 'connected' }, agents: [], sessions: [], routines: [] },
  }),
}))

vi.mock('../assistant/store', () => ({
  openSessionKey: () => null,
  selectAgents: () => [],
}))

vi.mock('../runs/useRuns', () => ({
  useRuns: () => ({ listing: null, error: false, opening: new Set() }),
}))

vi.mock('./useWorkspaceKeyboard', () => ({
  useWorkspaceKeyboard: () => undefined,
}))

vi.mock('./PaneSplitHandle', () => ({
  PaneSplitHandle: () => <div role="separator" />,
}))

vi.mock('./PaneBodies', async () => {
  const { PaneHeader } = await import('./PaneHeader')
  const { usePaneChrome } = await import('./paneChrome')
  function PaneBody({
    pane,
    focused,
    pointerPassthrough,
  }: {
    pane: { id: string; kind: 'chat' | 'terminal' | 'run' | 'browser' | 'new' }
    focused: boolean
    pointerPassthrough?: boolean
  }) {
    const title = `${pane.kind} ${pane.id}`
    const chrome = usePaneChrome(pane as never, title)
    return (
      <section
        className="workspace-pane"
        data-testid={`pane-${pane.id}`}
        data-passthrough={pointerPassthrough || undefined}
        data-in-tabs={chrome.inTabs || undefined}
      >
        {pane.kind === 'chat' ? null : (
          <PaneHeader
            kind={pane.kind}
            title={title}
            focused={focused}
            maximized={false}
            moveActions={chrome.moveActions}
            inTabs={chrome.inTabs}
            tabSlot={chrome.slot}
            onTitlePointerDown={chrome.onTitlePointerDown}
            onMaximize={() => undefined}
            onClose={() => undefined}
          />
        )}
      </section>
    )
  }
  return { PaneBody }
})

import { UiProvider } from '../assistant/ui'
import { Workspace } from './Workspace'

function renderWorkspace() {
  return render(
    <UiProvider container={null}>
      <Workspace onOpenConnection={() => undefined} />
    </UiProvider>,
  )
}

const STRIP_HEIGHT = 30
const TAB_WIDTH = 100
const GROUP = { left: 400, width: 400, height: 300 }

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }
}

function groupTop(groupId: string): number {
  return groupId === 'tabs-2' ? GROUP.height + STRIP_HEIGHT : 0
}

function layoutRect(element: HTMLElement): DOMRect {
  const strip = element.closest<HTMLElement>('.workspace-tab-strip')
  if (element.classList.contains('workspace-tab') && strip) {
    const index = [...strip.querySelectorAll('.workspace-tab[data-tab-id]')].indexOf(element)
    return rect(
      GROUP.left + 4 + index * TAB_WIDTH,
      groupTop(strip.dataset.tabsId ?? '') + 3,
      TAB_WIDTH,
      24,
    )
  }
  if (element.classList.contains('workspace-tab-strip')) {
    return rect(GROUP.left, groupTop(element.dataset.tabsId ?? ''), GROUP.width, STRIP_HEIGHT)
  }
  if (element.classList.contains('workspace-tab-list') && strip) {
    return rect(GROUP.left, groupTop(strip.dataset.tabsId ?? ''), GROUP.width - 60, STRIP_HEIGHT)
  }
  if (element.classList.contains('workspace-tabs-body')) {
    const groupId = element.closest<HTMLElement>('.workspace-tabs')?.dataset.tabsId ?? ''
    return rect(GROUP.left, groupTop(groupId) + STRIP_HEIGHT, GROUP.width, GROUP.height)
  }
  return rect(0, 0, 0, 0)
}

function tabCenter(index: number, groupId = 'tabs-1') {
  return {
    x: GROUP.left + 4 + index * TAB_WIDTH + TAB_WIDTH / 2,
    y: groupTop(groupId) + STRIP_HEIGHT / 2,
  }
}

function hydrate(tree: LayoutNode, focusedPaneId: string) {
  store.hydrateWorkspace({ ...createDefaultWorkspaceLayout(tree), focusedPaneId }, null, {
    collapseSidePanes: false,
  })
}

function oneGroup() {
  const group = createTabGroup(
    [
      createPane('terminal', null, 'term-a'),
      createPane('browser', 'https://example.com', 'web-b'),
      createPane('run', null, 'run-c'),
    ],
    'term-a',
    'tabs-1',
  )
  hydrate(splitPane(createPane('chat', null, 'chat-1'), 'chat-1', 'row', group), 'term-a')
}

function twoGroups() {
  const first = createTabGroup(
    [createPane('terminal', null, 'term-a'), createPane('browser', 'https://example.com', 'web-b')],
    'term-a',
    'tabs-1',
  )
  const second = createTabGroup([createPane('run', null, 'run-d')], 'run-d', 'tabs-2')
  hydrate(splitPane(first, 'tabs-1', 'column', second), 'term-a')
}

function groupOrder(index = 0): string[] {
  return listTabGroups(store.getWorkspaceState().tree)[index]?.tabs.map((tab) => tab.id) ?? []
}

function tabButton(id: string): HTMLElement {
  const button = document.querySelector<HTMLElement>(`[role='tab'][data-tab-id='${id}']`)
  if (!button) throw new Error(`no tab ${id}`)
  return button
}

function press(element: HTMLElement, point: { x: number; y: number }) {
  fireEvent.pointerDown(element, { button: 0, pointerId: 1, clientX: point.x, clientY: point.y })
}

function moveTo(point: { x: number; y: number }) {
  act(() => {
    fireEvent.pointerMove(window, { pointerId: 1, clientX: point.x, clientY: point.y })
  })
}

function release(point: { x: number; y: number }) {
  act(() => {
    fireEvent.pointerUp(window, { pointerId: 1, clientX: point.x, clientY: point.y })
  })
}

function drag(element: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  press(element, from)
  moveTo({ x: from.x + 10, y: from.y })
  moveTo(to)
}

beforeEach(() => {
  store.resetWorkspaceState()
  resetPaneIds()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return layoutRect(this)
  })
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.mocked(store.moveTab).mockClear()
  vi.mocked(store.detachTab).mockClear()
  vi.mocked(store.mergePaneIntoTabs).mockClear()
  vi.mocked(store.requestDockBack).mockClear()
})

describe('tab strip drag', () => {
  it('reorders within the strip with an insertion marker and a ghost', () => {
    oneGroup()
    renderWorkspace()
    drag(tabButton('term-a'), tabCenter(0), { x: tabCenter(2).x + 30, y: tabCenter(2).y })

    const workspace = screen.getByRole('group', { name: 'Workspace' })
    expect(workspace.getAttribute('data-tab-dragging')).toBe('tab')
    expect(document.querySelector('.workspace-tab-insert')).not.toBeNull()
    expect(document.querySelector('.workspace-tab-ghost')?.textContent).toContain('Terminal')
    expect(screen.getByTestId('pane-web-b').getAttribute('data-passthrough')).toBe('true')
    expect(tabButton('term-a').closest('.workspace-tab')?.hasAttribute('data-dragging')).toBe(true)

    release({ x: tabCenter(2).x + 30, y: tabCenter(2).y })
    expect(store.moveTab).toHaveBeenCalledWith('term-a', 2)
    expect(groupOrder()).toEqual(['web-b', 'run-c', 'term-a'])
    expect(document.querySelector('.workspace-drag-layer')).toBeNull()
    expect(workspace.hasAttribute('data-tab-dragging')).toBe(false)
    expect(screen.getByTestId('pane-web-b').hasAttribute('data-passthrough')).toBe(false)
  })

  it('keeps a click under the drag threshold as a tab switch', () => {
    oneGroup()
    renderWorkspace()
    const target = tabButton('run-c')
    press(target, tabCenter(2))
    moveTo({ x: tabCenter(2).x + 2, y: tabCenter(2).y })
    release({ x: tabCenter(2).x + 2, y: tabCenter(2).y })
    fireEvent.click(target)
    expect(store.moveTab).not.toHaveBeenCalled()
    expect(listTabGroups(store.getWorkspaceState().tree)[0]?.activeId).toBe('run-c')
  })

  it('moves a tab onto another group strip', () => {
    twoGroups()
    renderWorkspace()
    drag(tabButton('web-b'), tabCenter(1), {
      x: tabCenter(0, 'tabs-2').x - 30,
      y: tabCenter(0, 'tabs-2').y,
    })
    release({ x: tabCenter(0, 'tabs-2').x - 30, y: tabCenter(0, 'tabs-2').y })
    expect(store.moveTab).toHaveBeenCalledWith('web-b', 0, 'tabs-2')
    expect(groupOrder(0)).toEqual(['term-a'])
    expect(groupOrder(1)).toEqual(['web-b', 'run-d'])
  })

  it('detaches a tab to a split when dropped on a pane edge', () => {
    oneGroup()
    renderWorkspace()
    const edge = { x: GROUP.left + GROUP.width - 10, y: STRIP_HEIGHT + GROUP.height / 2 }
    drag(tabButton('web-b'), tabCenter(1), edge)

    const indicator = document.querySelector<HTMLElement>('.workspace-drop-edge')
    expect(indicator?.style.left).toBe(`${GROUP.left + GROUP.width / 2}px`)
    expect(indicator?.style.width).toBe(`${GROUP.width / 2}px`)

    release(edge)
    expect(store.detachTab).toHaveBeenCalledWith('web-b', {
      kind: 'pane',
      direction: 'row',
      side: 'after',
    })
    expect(groupOrder()).toEqual(['term-a', 'run-c'])
    const tree = store.getWorkspaceState().tree
    expect(isSplit(tree) && tree.children.some((child) => child.id === 'web-b')).toBe(true)
  })

  it('detaches a tab to a window when dropped outside the window', () => {
    oneGroup()
    renderWorkspace()
    drag(tabButton('run-c'), tabCenter(2), { x: 1200, y: 100 })
    expect(document.querySelector('.workspace-tab-ghost')?.getAttribute('data-target')).toBe(
      'window',
    )
    expect(document.querySelector('.workspace-tab-ghost-hint')?.textContent).toBe('New window')
    release({ x: 1200, y: 100 })
    expect(vi.mocked(store.detachTab).mock.calls).toEqual([
      ['run-c', { kind: 'window', title: 'Run' }],
    ])
  })

  it('merges a dragged pane header into the strip at the marker', () => {
    const group = createTabGroup(
      [
        createPane('terminal', null, 'term-a'),
        createPane('browser', 'https://example.com', 'web-b'),
        createPane('run', null, 'run-c'),
      ],
      'term-a',
      'tabs-1',
    )
    const side = splitPane(
      createPane('browser', 'https://example.com/side', 'web-side'),
      'web-side',
      'row',
      group,
    )
    hydrate(splitPane(createPane('chat', null, 'chat-1'), 'chat-1', 'row', side), 'web-side')
    renderWorkspace()
    const header = screen
      .getByTestId('pane-web-side')
      .querySelector<HTMLElement>('.pane-header-main')
    if (!header) throw new Error('no header')
    drag(header, { x: 100, y: 15 }, { x: tabCenter(1).x - 30, y: tabCenter(1).y })
    expect(document.querySelector('.workspace-tab-insert')).not.toBeNull()
    release({ x: tabCenter(1).x - 30, y: tabCenter(1).y })
    expect(store.mergePaneIntoTabs).toHaveBeenCalledWith('web-side', 'tabs-1')
    expect(store.moveTab).toHaveBeenCalledWith('web-side', 1, 'tabs-1')
    expect(groupOrder()).toEqual(['term-a', 'web-side', 'web-b', 'run-c'])
    expect(findPane(store.getWorkspaceState().tree, 'chat-1')?.kind).toBe('chat')
  })

  it('cancels a drag with Escape', () => {
    oneGroup()
    renderWorkspace()
    const edge = { x: GROUP.left + 10, y: STRIP_HEIGHT + GROUP.height / 2 }
    drag(tabButton('web-b'), tabCenter(1), edge)
    expect(document.querySelector('.workspace-drop-edge')).not.toBeNull()
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    expect(document.querySelector('.workspace-drag-layer')).toBeNull()
    release(edge)
    fireEvent.click(tabButton('web-b'))
    expect(store.detachTab).not.toHaveBeenCalled()
    expect(store.moveTab).not.toHaveBeenCalled()
    expect(groupOrder()).toEqual(['term-a', 'web-b', 'run-c'])
  })

  it('docks a pop-out window dropped on a strip into that group', () => {
    twoGroups()
    renderWorkspace()
    const strip = document.querySelector<HTMLElement>(".workspace-tab-strip[data-tabs-id='tabs-2']")
    if (!strip) throw new Error('no strip')
    const dataTransfer = {
      types: ['application/x-classify-pane-window'],
      getData: (type: string) => (type === 'application/x-classify-pane-window' ? 'win-1' : ''),
      dropEffect: 'none',
    }
    const point = tabCenter(0, 'tabs-2')
    const over = createEvent.dragOver(strip, { dataTransfer })
    Object.defineProperties(over, { clientX: { value: point.x }, clientY: { value: point.y } })
    fireEvent(strip, over)
    expect(strip.hasAttribute('data-drop-target')).toBe(true)
    fireEvent.drop(strip, { dataTransfer, clientX: point.x, clientY: point.y })
    expect(store.getWorkspaceState().focusedPaneId).toBe('run-d')
    expect(store.requestDockBack).toHaveBeenCalledWith('win-1', 'tabs')
    expect(strip.hasAttribute('data-drop-target')).toBe(false)
  })

  it('merges the active tab header into the strip as one row', () => {
    oneGroup()
    renderWorkspace()
    const strip = document.querySelector<HTMLElement>(".workspace-tab-strip[data-tabs-id='tabs-1']")
    expect(strip?.querySelector('.pane-header-merged')).not.toBeNull()
    expect(strip?.querySelector("button[aria-label='Move pane']")).not.toBeNull()
    expect(screen.getByTestId('pane-term-a').querySelector('header')).toBeNull()
    expect(screen.getByTestId('pane-chat-1').querySelector('header.pane-header')).toBeNull()
  })

  it('maximizes a tab together with its group, so the strip with Restore pane stays', () => {
    oneGroup()
    renderWorkspace()
    const group = () =>
      document.querySelector<HTMLElement>(".workspace-tabs[data-tabs-id='tabs-1']")
    expect(group()?.hasAttribute('data-maximized')).toBe(false)

    act(() => store.setMaximizedPane('term-a'))
    expect(group()?.hasAttribute('data-maximized')).toBe(true)
    expect(group()?.querySelector('.workspace-tab-strip')).not.toBeNull()
    expect(
      group()
        ?.querySelector(".workspace-slot[data-pane-id='term-a']")
        ?.hasAttribute('data-maximized'),
    ).toBe(true)
    expect(
      document
        .querySelector(".workspace-slot[data-pane-id='chat-1']")
        ?.hasAttribute('data-concealed'),
    ).toBe(true)

    act(() => store.setMaximizedPane(null))
    expect(group()?.hasAttribute('data-maximized')).toBe(false)
  })
})
