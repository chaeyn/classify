// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex, Session } from '../../shared/assistant'
import { resetCatalog, startCatalog } from '../artifacts/catalog'
import { setDocumentsApi } from '../artifacts/client'
import { createDocumentsMemory } from '../artifacts/memory'
import { AssistantApp } from './AssistantPanel'
import { botComputerStore } from './botComputerModel'
import { resetPaletteActions } from './paletteActions'
import { getWorkspaceState, resetWorkspaceState } from '../workspace/workspaceStore'
import { isSplit, listPanes } from '../workspace/splitTree'

afterEach(() => {
  cleanup()
  botComputerStore.close()
  resetPaletteActions()
  resetWorkspaceState()
  setDocumentsApi(null)
  resetCatalog()
})

const agent = (id: string, name: string, isDefault = false): Agent => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})

const session = (key: string, agentId: string, title: string, preview: string): Session => ({
  key,
  agentId,
  title,
  preview,
  updatedAt: 1,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    agent('chief', 'Chief of Staff', true),
    agent('research', 'Research'),
    agent('writing', 'Writing'),
  ],
  sessions: [
    session('agent:chief:main', 'chief', 'Weekly plan', 'Plan for Monday'),
    session('agent:research:main', 'research', 'Battery recycling', 'Comparing methods'),
    session('agent:writing:main', 'writing', 'Proposal outline', 'Section 3 draft'),
  ],
  routines: [],
}

function stubApi(extra: Partial<AssistantApi> = {}): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    subscribe: vi.fn(() => () => undefined),
    ...extra,
  }
}

async function renderPanel(api: AssistantApi = stubApi()) {
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  await screen.findByLabelText('Chief of Staff', { selector: '.context-chip' })
}

const press = (key: string) => fireEvent.keyDown(window, { key, ctrlKey: true })
const pressBot = (slot: number) =>
  fireEvent.keyDown(window, {
    key: String(slot),
    code: `Digit${slot}`,
    ctrlKey: true,
    altKey: true,
  })
const optionNames = () => screen.getAllByRole('option').map((option) => option.textContent)

describe('CommandPalette', () => {
  it('opens with Ctrl+K and filters bots and chats as you type', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })

    fireEvent.change(input, { target: { value: 'recycl' } })
    expect(optionNames()).toEqual([expect.stringContaining('Battery recycling')])

    fireEvent.change(input, { target: { value: 'zzz' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('finds message text, shows bot, date and snippet, and opens the message', async () => {
    const searchMessages = vi.fn(async () => ({
      ok: true as const,
      hits: [
        {
          id: 'm-old',
          sessionKey: 'agent:writing:main',
          agentId: 'writing',
          seq: 4,
          timestamp: Date.UTC(2026, 10, 10, 12),
          snippet: 'agreed the «launch» budget',
        },
      ],
    }))
    await renderPanel(stubApi({ searchMessages }))
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'launch bot:writ from:2026-11-01' } })

    const option = await screen.findByRole('option', { name: /agreed the launch budget/u })
    expect(option.textContent).toContain('Writing')
    expect(option.querySelector('mark')?.textContent).toBe('launch')
    expect(searchMessages).toHaveBeenCalledWith({
      query: 'launch',
      agentId: 'writing',
      from: new Date(2026, 10, 1).getTime(),
    })

    fireEvent.click(option)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
    expect(screen.getByLabelText('Writing', { selector: '.context-chip' })).toBeTruthy()
  })

  it('does not search for one character or in the actions-only list', async () => {
    const searchMessages = vi.fn(async () => ({ ok: true as const, hits: [] }))
    await renderPanel(stubApi({ searchMessages }))
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'a' } })
    fireEvent.change(input, { target: { value: '>split' } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(searchMessages).not.toHaveBeenCalled()
  })

  it('opens the highlighted result on Enter and closes', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'writ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
    expect(screen.getByLabelText('Writing', { selector: '.context-chip' })).toBeTruthy()
  })

  it('moves the highlight with the arrow keys', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.getByLabelText('Research', { selector: '.context-chip' })).toBeTruthy()
  })

  it('jumps to agents with Ctrl+Alt+1 through Ctrl+Alt+8 and lists the shortcut', async () => {
    await renderPanel()
    pressBot(3)
    expect(screen.getByLabelText('Writing', { selector: '.context-chip' })).toBeTruthy()

    pressBot(1)
    expect(screen.getByLabelText('Chief of Staff', { selector: '.context-chip' })).toBeTruthy()

    press('k')
    await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    expect(optionNames()[1]).toContain('Ctrl+Alt+2')
  })

  it('closes on Escape', async () => {
    await renderPanel()
    press('k')
    fireEvent.keyDown(
      await screen.findByRole('combobox', { name: 'Search bots, chats, actions' }),
      { key: 'Escape' },
    )
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
  })

  it('lists documents by title and offers New document and Search documents', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([
      { id: 'document-field', title: 'Field report' },
      { id: 'document-empty', title: '' },
    ])
    startCatalog(api)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })

    fireEvent.change(input, { target: { value: 'new document' } })
    expect(
      optionNames().some(
        (name) => name?.includes('New document') && name?.includes('Ctrl+Shift+N'),
      ),
    ).toBe(true)

    fireEvent.change(input, { target: { value: 'search documents' } })
    expect(
      optionNames().some(
        (name) => name?.includes('Search documents') && name?.includes('Ctrl+Alt+F'),
      ),
    ).toBe(true)

    fireEvent.change(input, { target: { value: 'field report' } })
    expect(optionNames().some((name) => name?.includes('Field report'))).toBe(true)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(
      listPanes(getWorkspaceState().tree).some((pane) => pane.ref === 'doc:document-field'),
    ).toBe(true)

    press('k')
    fireEvent.change(screen.getByRole('combobox', { name: 'Search bots, chats, actions' }), {
      target: { value: 'untitled' },
    })
    expect(optionNames().some((name) => name?.includes('Untitled'))).toBe(true)
  })

  it('lists workspace actions, opens New tab, and omits split pane actions', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'split right' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    fireEvent.change(input, { target: { value: 'split down' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    fireEvent.change(input, { target: { value: 'new tab' } })
    expect(optionNames().some((name) => name?.includes('New tab'))).toBe(true)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
    expect(isSplit(getWorkspaceState().tree)).toBe(true)
  })

  it('limits results to actions when the query starts with >', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: '>reset' } })
    const names = optionNames()
    expect(names.some((name) => name?.includes('Reset layout'))).toBe(true)
    expect(names.some((name) => name?.includes('Chief of Staff'))).toBe(false)
  })

  it('opens a nested focus-pane list and focuses a pane', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'focus pane' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('combobox', { name: 'Focus pane…' })).toBeTruthy()
    const nested = screen.getByRole('combobox', { name: 'Focus pane…' })
    fireEvent.keyDown(nested, { key: 'Enter' })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
    expect(listPanes(getWorkspaceState().tree).length).toBeGreaterThan(0)
  })

  it('opens a typed URL in a browser pane from the palette', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'https://example.com' } })
    expect(optionNames().some((name) => name?.includes('Open https://example.com'))).toBe(true)
    const options = screen.getAllByRole('option')
    const urlOption = options.find((option) =>
      option.textContent?.includes('Open https://example.com'),
    )
    expect(urlOption).toBeTruthy()
    if (!urlOption) throw new Error('expected URL option')
    fireEvent.click(urlOption)
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'browser')).toBe(true)
  })

  it('opens Workers for the current bot', async () => {
    await renderPanel()
    press('k')
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'workers' } })
    fireEvent.click(screen.getByRole('option', { name: 'Workers' }))
    expect(await screen.findByRole('heading', { name: 'Workers' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
  })
})
