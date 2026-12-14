// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex, Session } from '../../shared/assistant'
import { artifactUrl, ARTIFACT_MARKDOWN_PATH, ARTIFACT_PAGE_PATH } from '../../shared/artifacts'
import { fileArtifactRef } from '../../shared/artifact-ref'
import type { ArtifactListQuery, ListedArtifact } from '../../shared/artifactList'
import { AssistantApp } from '../assistant/AssistantPanel'
import { resetPaletteActions } from '../assistant/paletteActions'
import { UiProvider } from '../assistant/ui'
import { listPanes } from '../workspace/splitTree'
import { getWorkspaceState, resetWorkspaceState } from '../workspace/workspaceStore'
import { resetCatalog, startCatalog } from './catalog'
import { ChatArtifactsMenu } from './ChatArtifactsMenu'
import { setDocumentsApi } from './client'
import { createDocumentsMemory } from './memory'
import {
  filterListedArtifacts,
  installArtifactListSource,
  PREVIEW_ARTIFACTS,
  resetArtifactListClient,
  type ArtifactListSource,
} from './listClient'
import { artifactPaletteRows } from './openArtifact'
import { resetDocumentDocuments } from './documents'

const HTML_ID = 'a'.repeat(64)
const NOTES_ID = 'b'.repeat(64)

const html: ListedArtifact = {
  media: HTML_ID,
  name: 'weekly-report.html',
  type: 'text/html',
  size: 20,
  conversation: 'conv-weekly',
  message: 'msg-report',
  sender: { kind: 'bot', id: 'chief' },
  time: '2026-11-20T15:04:05.000Z',
  conversationTitle: 'Weekly plan',
  sessionKey: 'agent:chief:main',
}

const notes: ListedArtifact = {
  media: NOTES_ID,
  name: 'notes.md',
  type: 'text/markdown',
  size: 8,
  conversation: 'conv-battery',
  message: 'msg-notes',
  sender: { kind: 'user' },
  time: '2026-11-12T15:04:05.000Z',
  conversationTitle: 'Battery recycling',
  sessionKey: 'agent:research:main',
}

const rows = [html, notes]

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  resetArtifactListClient()
  resetPaletteActions()
  resetWorkspaceState()
  setDocumentsApi(null)
  resetCatalog()
  resetDocumentDocuments()
  vi.restoreAllMocks()
})

function source(list: ArtifactListSource['list'], support: ArtifactListSource['support']): void {
  installArtifactListSource({ support, list })
}

function renderMenu(sessionKey: string | null = 'agent:chief:main') {
  render(
    <UiProvider container={document.body}>
      <ChatArtifactsMenu sessionKey={sessionKey} />
    </UiProvider>,
  )
}

describe('artifact lists', () => {
  it('filters a conversation and a typed query', () => {
    expect(
      filterListedArtifacts(rows, { sessionKey: 'agent:chief:main' }).map((entry) => entry.name),
    ).toEqual(['weekly-report.html'])
    expect(artifactPaletteRows(rows, 'battery').map((row) => row.title)).toEqual(['notes.md'])
    const composed = '계획.html'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    expect(
      artifactPaletteRows([{ ...html, name: decomposed }], composed).map((row) => row.title),
    ).toEqual([composed])
    expect(
      filterListedArtifacts(PREVIEW_ARTIFACTS, { sessionKey: 'agent:chief:main' }),
    ).toHaveLength(2)
  })

  it('opens the chosen artifact from the conversation menu and hides the other chat', async () => {
    const seen: ArtifactListQuery[] = []
    source(
      async (query) => {
        seen.push(query)
        return { ok: true, page: { artifacts: filterListedArtifacts(rows, query), more: false } }
      },
      async () => 'yes',
    )
    renderMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'Artifacts' }))
    expect(await screen.findByRole('button', { name: /weekly-report\.html/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /notes\.md/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /weekly-report\.html/ }))
    expect(seen).toEqual([{ sessionKey: 'agent:chief:main' }])
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'artifact')
    expect(pane?.ref).toBe(fileArtifactRef(artifactUrl(HTML_ID, ARTIFACT_PAGE_PATH)))
  })

  it('hides both entries when the server has no method and does not ask again', async () => {
    vi.useFakeTimers()
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '))
    })
    let calls = 0
    source(
      async () => ({ ok: false, missing: true }),
      async () => {
        calls += 1
        throw new Error('unknown_method')
      },
    )
    renderMenu()
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('button', { name: 'Artifacts' })).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(calls).toBe(2)
    expect(errors.join('\n')).not.toMatch(/unknown_method|artifact\.list/)
  })

  it('shows this conversation’s document and hides another conversation and the trash', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([
      {
        id: 'document-weekly',
        title: 'Weekly brief',
        conversation: 'conv-weekly',
        updated: '2026-11-21T00:00:00.000Z',
      },
      { id: 'document-other', title: 'Other plan', conversation: 'conv-battery' },
      { id: 'document-own', title: 'Personal page', conversation: null },
      {
        id: 'document-gone',
        title: 'Gone brief',
        conversation: 'conv-weekly',
        trashed: true,
      },
    ])
    startCatalog(api)
    await new Promise((resolve) => setTimeout(resolve, 0))
    source(
      async (query) => ({
        ok: true,
        page: {
          artifacts: filterListedArtifacts(rows, query),
          more: false,
          conversationId: query.sessionKey === 'agent:chief:main' ? 'conv-weekly' : undefined,
        },
      }),
      async () => 'yes',
    )
    renderMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'Artifacts' }))
    expect(await screen.findByRole('button', { name: /Weekly brief/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /weekly-report\.html/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Other plan/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Personal page/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Gone brief/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Weekly brief/ }))
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'artifact')
    expect(pane?.ref).toBe('doc:document-weekly')
  })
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

const session = (key: string, agentId: string, title: string): Session => ({
  key,
  agentId,
  title,
  preview: '',
  updatedAt: 1,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('chief', 'Chief', true)],
  sessions: [session('agent:chief:main', 'chief', 'Weekly plan')],
  routines: [],
}

function stubApi(): AssistantApi {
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
  }
}

describe('command palette artifacts', () => {
  it('lists artifacts as you type and opens the chosen one', async () => {
    source(
      async () => ({ ok: true, page: { artifacts: rows, more: false } }),
      async () => 'yes',
    )
    render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    await screen.findByLabelText('Chief', { selector: '.context-chip' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'artifact' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('option', { name: /weekly-report\.html/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /notes\.md/ })).toBeTruthy()
    const nested = screen.getByRole('combobox', { name: 'Open artifact…' })
    fireEvent.change(nested, { target: { value: 'notes' } })
    expect(screen.queryByRole('option', { name: /weekly-report\.html/ })).toBeNull()
    fireEvent.keyDown(nested, { key: 'Enter' })
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'artifact')
    expect(pane?.ref).toBe(fileArtifactRef(artifactUrl(NOTES_ID, ARTIFACT_MARKDOWN_PATH)))
  })

  it('shows no palette entry when the server has no method', async () => {
    let calls = 0
    source(
      async () => ({ ok: false, missing: true }),
      async () => {
        calls += 1
        return 'no'
      },
    )
    render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    await screen.findByLabelText('Chief', { selector: '.context-chip' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'artifact' } })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('option', { name: /Open artifact/ })).toBeNull()
    expect(calls).toBe(1)
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    fireEvent.change(screen.getByRole('combobox', { name: 'Search bots, chats, actions' }), {
      target: { value: 'artifact' },
    })
    expect(calls).toBe(1)
  })

  it('lists a document beside a file, filters by title, and opens the document', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([
      { id: 'document-plan', title: 'Field report', updated: '2026-11-22T00:00:00.000Z' },
      { id: 'document-gone', title: 'Old report', trashed: true },
    ])
    startCatalog(api)
    await new Promise((resolve) => setTimeout(resolve, 0))
    source(
      async () => ({ ok: true, page: { artifacts: rows, more: false } }),
      async () => 'yes',
    )
    render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    await screen.findByLabelText('Chief', { selector: '.context-chip' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = await screen.findByRole('combobox', { name: 'Search bots, chats, actions' })
    fireEvent.change(input, { target: { value: 'artifact' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('option', { name: /weekly-report\.html/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /Field report/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Old report/ })).toBeNull()
    const nested = screen.getByRole('combobox', { name: 'Open artifact…' })
    fireEvent.change(nested, { target: { value: 'field' } })
    expect(screen.queryByRole('option', { name: /weekly-report\.html/ })).toBeNull()
    fireEvent.keyDown(nested, { key: 'Enter' })
    const pane = listPanes(getWorkspaceState().tree).find((item) => item.kind === 'artifact')
    expect(pane?.ref).toBe('doc:document-plan')
  })
})
