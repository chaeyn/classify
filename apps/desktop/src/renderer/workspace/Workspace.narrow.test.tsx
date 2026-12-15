// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { createPane, resetPaneIds, splitPane } from './splitTree'
import { hydrateWorkspace, focusPane, openPaneAsTab, resetWorkspaceState } from './workspaceStore'

vi.mock('../assistant/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assistant/context')>()),
  useAssistant: () => ({
    store: { dispatch: vi.fn(), getState: () => ({}) },
    platform: 'linux',
  }),
  useAssistantState: () => ({
    view: null,
    rail: { open: false, tab: 'workers' },
    index: {
      server: { kind: 'connected' },
      agents: [],
      sessions: [],
      routines: [],
    },
  }),
  useSteadyAssistantState: () => ({
    view: null,
    rail: { open: false, tab: 'workers' },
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
  PaneBody: ({ pane, concealed }: { pane: { id: string; kind: string }; concealed: boolean }) => (
    <section
      className="workspace-pane"
      data-testid={`pane-${pane.id}`}
      data-kind={pane.kind}
      data-concealed={concealed || undefined}
      aria-hidden={concealed || undefined}
    />
  ),
}))

vi.mock('./PaneSplitHandle', () => ({
  PaneSplitHandle: () => <div role="separator" />,
}))

import { UiProvider } from '../assistant/ui'
import { Workspace } from './Workspace'

function renderWorkspace(overlaySecondary = false) {
  return render(
    <UiProvider container={null}>
      <Workspace onOpenConnection={() => undefined} overlaySecondary={overlaySecondary} />
    </UiProvider>,
  )
}

type ObserverCallback = (entries: { contentRect: { width: number; height: number } }[]) => void

let callbacks: ObserverCallback[] = []

class FakeResizeObserver {
  private readonly callback: ObserverCallback
  constructor(callback: ObserverCallback) {
    this.callback = callback
  }
  observe(): void {
    callbacks.push(this.callback)
  }
  unobserve(): void {}
  disconnect(): void {
    callbacks = callbacks.filter((entry) => entry !== this.callback)
  }
}

function measure(width: number, height: number): void {
  act(() => {
    for (const callback of callbacks) callback([{ contentRect: { width, height } }])
  })
}

function twoPaneRow() {
  const chat = createPane('chat', null, 'chat-1')
  return splitPane(chat, 'chat-1', 'row', createPane('terminal', null, 'term-1'), 'after')
}

beforeEach(() => {
  callbacks = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  resetWorkspaceState()
  resetPaneIds()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  resetWorkspaceState()
  resetPaneIds()
})

describe('Workspace narrow fit', () => {
  it('fills the focused pane when the workspace is narrower than the split needs', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(twoPaneRow()), null, { collapseSidePanes: false })
    renderWorkspace()
    measure(256, 348)

    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-too-small')).toBe('true')
    expect(root.querySelector('[data-pane-id="chat-1"]')?.getAttribute('data-focused')).toBe('true')
    expect(screen.getByTestId('pane-chat-1').getAttribute('data-concealed')).toBeNull()
    expect(screen.getByTestId('pane-term-1').getAttribute('data-concealed')).toBe('true')
  })

  it('keeps the plain split at a laptop width', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(twoPaneRow()), null, { collapseSidePanes: false })
    renderWorkspace()
    measure(1280, 800)

    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-too-small')).toBeNull()
    expect(screen.getByTestId('pane-term-1').getAttribute('data-concealed')).toBeNull()
  })

  it('leaves a single pane unchanged at any measured width', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
    renderWorkspace()
    measure(256, 348)

    expect(screen.getByRole('group', { name: 'Workspace' }).getAttribute('data-too-small')).toBe(
      null,
    )
  })

  it('gives an artifact tab the workspace when it cannot sit beside the chat', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
    openPaneAsTab(createPane('artifact', 'list', 'artifact-1'))
    renderWorkspace()
    measure(256, 348)

    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-too-small')).toBe('true')
    expect(root.querySelector('.workspace-tabs')?.getAttribute('data-focused')).toBe('true')
    expect(screen.getByTestId('pane-chat-1').getAttribute('data-concealed')).toBe('true')
    expect(screen.getByTestId('pane-artifact-1').getAttribute('data-concealed')).toBeNull()
  })

  it('keeps the chat beside an artifact tab at a laptop width', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
    openPaneAsTab(createPane('artifact', 'list', 'artifact-1'))
    renderWorkspace()
    measure(1280, 800)

    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.getAttribute('data-too-small')).toBeNull()
    expect(screen.getByTestId('pane-chat-1').getAttribute('data-concealed')).toBeNull()
    expect(screen.getByTestId('pane-artifact-1').getAttribute('data-concealed')).toBeNull()
  })

  it('follows focus so keys and the palette still reach a hidden pane', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(twoPaneRow()), null, { collapseSidePanes: false })
    renderWorkspace()
    measure(256, 348)

    act(() => {
      focusPane('term-1')
    })

    expect(screen.getByTestId('pane-chat-1').getAttribute('data-concealed')).toBe('true')
    expect(screen.getByTestId('pane-term-1').getAttribute('data-concealed')).toBeNull()
  })

  it('overlays the side area over a chat that keeps its minimum, with a scrim', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(twoPaneRow()), null, { collapseSidePanes: false })
    renderWorkspace(true)
    measure(700, 800)

    act(() => {
      focusPane('term-1')
    })

    const root = screen.getByRole('group', { name: 'Workspace' })
    expect(root.querySelector('.workspace-secondary-overlay')).toBeTruthy()
    expect(root.querySelector('.workspace-secondary-scrim')).toBeTruthy()
    expect(screen.getByTestId('pane-chat-1').getAttribute('data-concealed')).toBeNull()
    expect(screen.getByTestId('pane-term-1').getAttribute('data-concealed')).toBeNull()
    expect(root.getAttribute('data-too-small')).toBeNull()
  })

  it('closes the overlay when the chat takes focus again', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(twoPaneRow()), null, { collapseSidePanes: false })
    renderWorkspace(true)
    measure(700, 800)

    act(() => {
      focusPane('term-1')
    })
    act(() => {
      focusPane('chat-1')
    })

    expect(document.querySelector('.workspace-secondary-overlay')).toBeNull()
    expect(screen.getByTestId('pane-chat-1').getAttribute('data-concealed')).toBeNull()
    expect(screen.queryByTestId('pane-term-1')).toBeNull()
  })

  it('normalizes split sizes so the chat and side area fill the window width', () => {
    const chat = createPane('chat', null, 'chat-1')
    const side = createPane('terminal', null, 'term-1')
    const tree = {
      type: 'split' as const,
      id: 'split-1',
      direction: 'row' as const,
      children: [chat, side],
      sizes: [0.4, 0.3],
    }
    hydrateWorkspace(createDefaultWorkspaceLayout(tree), null, { collapseSidePanes: false })
    renderWorkspace()
    measure(1440, 800)
    const split = document.querySelector<HTMLElement>('.workspace-split')
    const template = split?.style.getPropertyValue('--split-template') ?? ''
    const fractions = [...template.matchAll(/([0-9.]+)fr/g)].map((match) => Number(match[1]))
    expect(fractions).toHaveLength(2)
    expect(fractions.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 5)
    expect(document.querySelector('.workspace-split')?.getAttribute('data-has-chat')).toBe('true')
  })
})
