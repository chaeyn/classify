/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { LOCAL_LOCATION, sessionKey, type RunId, type RunsApi } from '../../shared/runs'
import { createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { AssistantContext, type AssistantEnvironment } from '../assistant/context'
import type { AssistantStore } from '../assistant/store'
import { resetCatalog, startCatalog } from '../artifacts/catalog'
import { setDocumentsApi } from '../artifacts/client'
import { resetDocumentDocuments, retainDocument } from '../artifacts/documents'
import { createDocumentsMemory } from '../artifacts/memory'
import { NewPanePicker } from './NewPanePicker'
import { createPane, findPane, listPanes } from './splitTree'
import {
  getWorkspaceState,
  hydrateWorkspace,
  openNewTab,
  resetWorkspaceState,
} from './workspaceStore'

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  window.localStorage.clear()
  setDocumentsApi(null)
  resetCatalog()
  resetDocumentDocuments()
})

const TERM = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'shell-9' as RunId })

function stubRuns(): RunsApi['openTerminal'] {
  const openTerminal = vi.fn(async () => ({
    ok: true as const,
    terminal: { key: TERM, location: LOCAL_LOCATION, name: 'shell-9', cwd: '~', persistent: true },
  })) as unknown as RunsApi['openTerminal']
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: { runs: { openTerminal, list: vi.fn(async () => null) } },
  })
  return openTerminal
}

function chatAndPicker(): string {
  hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
  const newId = openNewTab()
  if (!newId) throw new Error('expected picker')
  return newId
}

function renderPicker(paneId: string) {
  const store = {
    getState: () => ({ view: null }),
    dispatch: vi.fn(),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const environment: AssistantEnvironment = {
    store,
    platform: 'linux',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: null,
    workspaceLayout: null,
  }
  const view = render(
    <AssistantContext.Provider value={environment}>
      <div data-pane-id={paneId}>
        <NewPanePicker paneId={paneId} />
      </div>
    </AssistantContext.Provider>,
  )
  return { ...view, dispatch: store.dispatch }
}

describe('NewPanePicker', () => {
  it('moves focus with arrow keys between options', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
    const newId = openNewTab()
    expect(newId).toBeTruthy()
    if (!newId) return
    renderPicker(newId)

    const options = screen
      .getAllByRole('button')
      .filter((el) => el.classList.contains('pane-new-option'))
    expect(options).toHaveLength(4)
    expect(screen.queryByRole('button', { name: /^Chat/ })).toBeNull()
    const first = options[0]
    const second = options[1]
    const last = options[3]
    expect(first && second && last).toBeTruthy()
    if (!first || !second || !last) return
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'End' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'Home' })
    expect(document.activeElement).toBe(first)
  })

  it('offers a terminal, a page, a document, and notes, and no Desktop or second chat', () => {
    hydrateWorkspace(createDefaultWorkspaceLayout(createPane('chat', null, 'chat-1')), null)
    const newId = openNewTab()
    expect(newId).toBeTruthy()
    if (!newId) return
    renderPicker(newId)
    expect(screen.getByRole('button', { name: /New terminal/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Open URL/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /New document/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Notes/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Desktop/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Chat/ })).toBeNull()
  })

  it('opens the notes vault in the picker pane', () => {
    const pickerId = chatAndPicker()
    renderPicker(pickerId)
    fireEvent.click(screen.getByRole('button', { name: /^Notes/ }))
    const pane = findPane(getWorkspaceState().tree, pickerId)
    expect(pane?.kind).toBe('artifact')
    expect(pane?.ref).toBe('notes')
  })

  it('opens an empty document in the picker pane and syncs an edit', async () => {
    const memory = createDocumentsMemory()
    setDocumentsApi(memory)
    startCatalog(memory)
    const pickerId = chatAndPicker()
    renderPicker(pickerId)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /New document/ }))
    })
    const pane = findPane(getWorkspaceState().tree, pickerId)
    expect(pane?.kind).toBe('artifact')
    expect(pane?.ref).toMatch(/^doc:document-/)
    const stored = await memory.index()
    expect(stored.documents).toHaveLength(1)
    const created = stored.documents[0]
    expect(created?.kind).toBe('page')
    expect(created?.title).toBe('')
    expect(created?.parent).toBeNull()
    const id = created?.id
    if (!id) throw new Error('expected a document')
    const handle = await retainDocument(id, memory)
    if (!handle) throw new Error('expected an open document')
    handle.doc.transact(() => {
      handle.doc.getText('body').insert(0, 'River')
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const encoded = await memory.state(id)
    if (!encoded) throw new Error('expected stored state')
    const copy = new Y.Doc()
    Y.applyUpdate(copy, encoded)
    expect(copy.getText('body').toString()).toBe('River')
    copy.destroy()
  })

  it('opens a terminal right away in place of the picker without touching the rail', async () => {
    const openTerminal = stubRuns()
    const pickerId = chatAndPicker()
    const { dispatch } = renderPicker(pickerId)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /New terminal/ }))
    })
    expect(openTerminal).toHaveBeenCalledWith({ location: LOCAL_LOCATION, folder: '~' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
    const panes = listPanes(getWorkspaceState().tree)
    expect(panes.map((pane) => pane.kind)).toEqual(['chat', 'terminal'])
    expect(findPane(getWorkspaceState().tree, pickerId)?.ref).toBe(TERM)
  })

  it('reuses the last terminal location and folder', async () => {
    window.localStorage.setItem(
      'maru.last-terminal',
      JSON.stringify({ location: 'ssh:test-box', folder: '/srv/app' }),
    )
    const openTerminal = stubRuns()
    renderPicker(chatAndPicker())
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /New terminal/ }))
    })
    expect(openTerminal).toHaveBeenCalledWith({ location: 'ssh:test-box', folder: '/srv/app' })
  })

  it('closes the picker pane on Escape', () => {
    renderPicker(chatAndPicker())
    fireEvent.keyDown(screen.getByRole('button', { name: /New terminal/ }), { key: 'Escape' })
    expect(listPanes(getWorkspaceState().tree).map((pane) => pane.kind)).toEqual(['chat'])
  })

  it('closes the picker on a click outside its pane but not inside it', () => {
    const pickerId = chatAndPicker()
    renderPicker(pickerId)
    fireEvent.pointerDown(screen.getByRole('list', { name: 'New pane' }))
    expect(findPane(getWorkspaceState().tree, pickerId)?.kind).toBe('new')
    fireEvent.pointerDown(document.body)
    expect(findPane(getWorkspaceState().tree, pickerId)).toBeNull()
  })
})
