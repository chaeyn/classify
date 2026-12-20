// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { createPane, listPanes, resetPaneIds, splitPane } from './splitTree'
import {
  dockPaneIntoWorkspace,
  getWorkspaceState,
  hydrateWorkspace,
  resetWorkspaceState,
} from './workspaceStore'

vi.mock('../assistant/context', () => ({
  useAssistant: () => ({
    store: { dispatch: vi.fn(), getState: () => ({}) },
    platform: 'linux',
  }),
  useAssistantState: () => ({
    view: null,
    rail: { open: true, tab: 'workers' },
    index: {
      server: { kind: 'connected' },
      agents: [],
      sessions: [],
      routines: [],
    },
  }),
  useSteadyAssistantState: () => ({
    view: null,
    rail: { open: true, tab: 'workers' },
    index: {
      server: { kind: 'connected' },
      agents: [],
      sessions: [],
      routines: [],
    },
  }),
}))

vi.mock('../assistant/store', () => ({
  openSessionKey: () => null,
  selectAgents: () => [],
}))

vi.mock('./useWorkspaceKeyboard', () => ({
  useWorkspaceKeyboard: () => undefined,
}))

vi.mock('./PaneBodies', () => ({
  PaneBody: ({ pane, focused }: { pane: { id: string; kind: string }; focused: boolean }) => (
    <section
      className="workspace-pane"
      data-testid={`pane-${pane.id}`}
      data-kind={pane.kind}
      data-focused={focused || undefined}
      tabIndex={-1}
    >
      {pane.kind}
    </section>
  ),
}))

vi.mock('./PaneSplitHandle', () => ({
  PaneSplitHandle: () => <div role="separator" />,
}))

import { Workspace } from './Workspace'

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  resetPaneIds()
})

beforeEach(() => {
  resetWorkspaceState()
  resetPaneIds()
})

describe('Workspace pane-count attribute', () => {
  it('marks the default single-pane workspace with data-pane-count=1', () => {
    const tree = createPane('chat', null, 'chat-1')
    hydrateWorkspace(createDefaultWorkspaceLayout(tree), null)
    render(<Workspace onOpenConnection={() => undefined} />)
    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-pane-count')).toBe('1')
    expect(listPanes(getWorkspaceState().tree)).toHaveLength(1)
  })

  it('keeps data-pane-count=1 when a restored split starts collapsed at launch', () => {
    const chat = createPane('chat', null, 'chat-1')
    const tree = splitPane(chat, 'chat-1', 'row', createPane('terminal', null, 'term-1'), 'after')
    hydrateWorkspace(createDefaultWorkspaceLayout(tree), null)
    render(<Workspace onOpenConnection={() => undefined} />)
    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-pane-count')).toBe('1')
    expect(root.getAttribute('data-side-collapsed')).toBe('true')
    expect(screen.queryByTestId('pane-term-1')).toBeNull()
  })

  it('updates data-pane-count when the tree has two or more visible panes', () => {
    const chat = createPane('chat', null, 'chat-1')
    const tree = splitPane(chat, 'chat-1', 'row', createPane('terminal', null, 'term-1'), 'after')
    hydrateWorkspace(createDefaultWorkspaceLayout(tree), null, { collapseSidePanes: false })
    render(<Workspace onOpenConnection={() => undefined} />)
    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-pane-count')).toBe('2')
  })

  it('reflects a split performed after mount', () => {
    const tree = createPane('chat', null, 'chat-1')
    hydrateWorkspace(createDefaultWorkspaceLayout(tree), null)
    render(<Workspace onOpenConnection={() => undefined} />)
    expect(screen.getByRole('group', { name: 'Workspace' }).getAttribute('data-pane-count')).toBe(
      '1',
    )

    act(() => {
      dockPaneIntoWorkspace(createPane('terminal', null, 'term-1'))
    })
    expect(screen.getByRole('group', { name: 'Workspace' }).getAttribute('data-pane-count')).toBe(
      '2',
    )
  })
})
