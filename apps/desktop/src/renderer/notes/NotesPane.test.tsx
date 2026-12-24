/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ArtifactPaneContent } from '../artifacts/ArtifactPane'
import { findPane } from '../workspace/splitTree'
import { resetWorkspaceState, useWorkspaceState } from '../workspace/workspaceStore'
import { openNotes, setVaultApi } from './client'
import { createMemoryVault, type MemoryVault } from './memory'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'

let vault: MemoryVault

function NotesTab({ paneId }: { paneId: string }) {
  const pane = findPane(useWorkspaceState().tree, paneId)
  return pane ? <ArtifactPaneContent pane={pane} /> : null
}

function renderNotes(path: string | null = null) {
  const paneId = openNotes(path)
  return render(<NotesTab paneId={paneId} />)
}

beforeEach(() => {
  resetWorkspaceState()
  vault = createMemoryVault()
  setVaultApi(vault)
})

afterEach(() => {
  cleanup()
  setVaultApi(null)
  delete (window as { classify?: unknown }).classify
})

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
}

describe('Notes pane', () => {
  it('lists the vault and opens a note from the tree', async () => {
    renderNotes()
    expect(screen.getByText('Pick a note to read it.')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Plan' }))
    expect(await screen.findByRole('heading', { name: 'Plan' })).toBeTruthy()
    expect(screen.getByText(/Ship the notes panel this week/)).toBeTruthy()
  })

  it('shows a note a bot wrote once the window is focused again', async () => {
    renderNotes()
    await screen.findByRole('button', { name: 'Plan' })
    vault.touch('Fresh.md', 'Written by a bot.')
    fireEvent.focus(window)
    expect(await screen.findByRole('button', { name: 'Fresh' })).toBeTruthy()
  })

  it('opens a folder and a note inside it', async () => {
    renderNotes()
    fireEvent.click(await screen.findByRole('button', { name: 'People' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Test Person' }))
    expect(await screen.findByRole('heading', { name: 'Test Person' })).toBeTruthy()
  })

  it('follows a wiki link and a backlink', async () => {
    renderNotes('Plan.md')
    await screen.findByRole('heading', { name: 'Plan' })
    fireEvent.click(
      await within(screen.getByRole('article')).findByRole('button', { name: 'Daily' }),
    )
    expect(await screen.findByRole('heading', { name: 'Daily' })).toBeTruthy()
    const backlinks = screen.getByRole('region', { name: 'Backlinks' })
    fireEvent.click(within(backlinks).getByRole('button', { name: /Plan/ }))
    expect(await screen.findByRole('heading', { name: 'Plan' })).toBeTruthy()
  })

  it('saves an edit with the version it read', async () => {
    renderNotes('Daily.md')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Edit Daily'), {
      target: { value: 'Shipped.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved.')).toBeTruthy()
    const saved = await vault.read('Daily.md')
    expect(saved.ok && saved.value.body).toBe('Shipped.')
  })

  it('refuses a stale save, keeps the draft, and reloads the newer note', async () => {
    renderNotes('Daily.md')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    vault.touch('Daily.md', 'Changed in another app.')
    fireEvent.change(screen.getByLabelText('Edit Daily'), { target: { value: 'My edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('This note changed after you opened it')
    expect((screen.getByLabelText('Edit Daily') as HTMLTextAreaElement).value).toBe('My edit')
    const stored = await vault.read('Daily.md')
    expect(stored.ok && stored.value.body).toBe('Changed in another app.')
    fireEvent.click(within(alert).getByRole('button', { name: 'Reload note' }))
    expect(await screen.findByText('Changed in another app.')).toBeTruthy()
  })

  it('searches the vault', async () => {
    renderNotes()
    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'reviewer' } })
    fireEvent.click(await screen.findByRole('button', { name: /Test Person/ }))
    expect(await screen.findByRole('heading', { name: 'Test Person' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'nothing-here' } })
    expect(await screen.findByText('No notes match.')).toBeTruthy()
  })

  it('shows the update notice, not the raw error, against a server without notes', async () => {
    const outdated = {
      ok: false,
      code: 'outdated',
      error: 'This needs a newer Classify Server. Update Classify Server.',
      missing: { side: 'server', feature: 'vault.call' },
    } as const
    setVaultApi({ ...vault, list: async () => outdated, read: async () => outdated })
    renderNotes('Plan.md')
    expect(
      await screen.findAllByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: 'Plan' })).toBeNull()
    expect(screen.queryByText(/unknown method/)).toBeNull()
    expect(screen.queryByText(/Couldn’t read the vault/)).toBeNull()
  })

  it('shows the update notice without asking a server that does not list notes', async () => {
    connectedTo(['hello', 'app.version', 'bot.list'])
    const asked: string[] = []
    setVaultApi({
      ...vault,
      list: async (folder) => {
        asked.push(folder)
        return vault.list(folder)
      },
    })
    renderNotes()
    expect(
      await screen.findAllByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toHaveLength(1)
    expect(asked).toEqual([])
  })

  it('opens the vault when the server lists notes', async () => {
    connectedTo(['hello', 'app.version', 'vault.call'])
    renderNotes()
    expect(await screen.findByRole('button', { name: 'Plan' })).toBeTruthy()
  })
})
