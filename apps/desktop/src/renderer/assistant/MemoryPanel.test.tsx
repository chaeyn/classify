// @vitest-environment jsdom
import { useEffect, useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import type { MemoryApi, MemorySnapshot } from '../../shared/memory'
import { AssistantContext } from './context'
import { createFakeMemory } from './fakeMemory'
import { MemoryPanel } from './MemoryPanel'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

afterEach(cleanup)

const now = Date.now()

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'chief',
      name: 'Chief',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Weekly plan',
      preview: '',
      updatedAt: now,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

function stubAssistant(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn(() => () => undefined),
  }
}

function MemoryHarness({ memory }: { memory: MemoryApi }) {
  const [store] = useState(() => createAssistantStore(stubAssistant()))
  useEffect(() => store.start(), [store])
  return (
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <MemoryPanel />
      </UiProvider>
    </AssistantContext.Provider>
  )
}

async function renderWithMemory(memory: MemoryApi) {
  render(<MemoryHarness memory={memory} />)
  await screen.findByRole('heading', { name: /USER\.md/ })
}

describe('MemoryPanel', () => {
  it('shows profile and notes for the selected agent', async () => {
    await renderWithMemory(createFakeMemory())
    expect(await screen.findByRole('heading', { name: /USER\.md/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /MEMORY\.md/ })).toBeTruthy()
    expect(screen.getByText(/Call the user Test Person/)).toBeTruthy()
    expect(screen.getByText(/test-box/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Recent journal/ })).toBeTruthy()
  })

  it('edits MEMORY.md, confirms save, and keeps the new text', async () => {
    const memory = createFakeMemory()
    const save = vi.spyOn(memory, 'save')
    await renderWithMemory(memory)

    const notes = (await screen.findByRole('heading', { name: /MEMORY\.md/ })).closest(
      'section',
    ) as HTMLElement
    fireEvent.click(within(notes).getByRole('button', { name: 'Edit' }))
    const editor = within(notes).getByRole('textbox', { name: 'Edit MEMORY.md' })
    fireEvent.change(editor, { target: { value: '- Staging host is test-box. (2030-01-12)\n' } })
    fireEvent.click(within(notes).getByRole('button', { name: 'Save' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          agentId: 'chief',
          name: 'MEMORY.md',
          content: '- Staging host is test-box. (2030-01-12)\n',
        }),
      ),
    )
    expect(await within(notes).findByText('Saved.')).toBeTruthy()
  })

  it('shows a read-only reason when the server scope cannot write', async () => {
    const loaded = await createFakeMemory().load('chief')
    if ('error' in loaded) throw new Error(loaded.error)
    const reason =
      'Read-only: the server granted operator.write, but saving agent files needs operator.admin.'
    const snapshot: MemorySnapshot = {
      ...loaded,
      access: { canWrite: false, reason },
    }
    const memory: MemoryApi = {
      ...createFakeMemory(),
      load: vi.fn(async () => snapshot),
      save: vi.fn(async () => ({ ok: false as const, code: 'forbidden' as const, reason })),
    }
    await renderWithMemory(memory)
    expect(await screen.findByText(/saving agent files needs operator\.admin/i)).toBeTruthy()
    const notes = screen
      .getByRole('heading', { name: /MEMORY\.md/ })
      .closest('section') as HTMLElement
    expect(
      (within(notes).getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('reloads the file when Classify Server reports a conflict', async () => {
    const loaded = await createFakeMemory().load('chief')
    if ('error' in loaded) throw new Error(loaded.error)
    const memory: MemoryApi = {
      ...createFakeMemory(),
      load: vi.fn(async () => loaded),
      save: vi.fn(async () => ({
        ok: false as const,
        code: 'conflict' as const,
        file: {
          ...loaded.notes,
          content: '- Staging host is test-box. (2030-01-15)\n',
          hash: 'c'.repeat(64),
        },
      })),
    }
    await renderWithMemory(memory)

    const notes = (await screen.findByRole('heading', { name: /MEMORY\.md/ })).closest(
      'section',
    ) as HTMLElement
    fireEvent.click(within(notes).getByRole('button', { name: 'Edit' }))
    fireEvent.change(within(notes).getByRole('textbox', { name: 'Edit MEMORY.md' }), {
      target: { value: '- local draft\n' },
    })
    fireEvent.click(within(notes).getByRole('button', { name: 'Save' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await within(notes).findByText(/Changed on Classify Server/)).toBeTruthy()
    expect(within(notes).getByText(/2030-01-15/)).toBeTruthy()
  })
})
