// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { MemoryApi } from '../../shared/memory'
import { NO_OVERRIDES } from '../../shared/session-settings'
import { AssistantContext } from './context'
import { createFakeMemory } from './fakeMemory'
import { MemorySettings } from './MemorySettings'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

function assistantApi(agent: Partial<Agent> = {}): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({
      index: {
        server: { kind: 'connected' as const },
        agents: [
          {
            id: 'chief',
            name: 'Chief',
            emoji: null,
            title: null,
            isDefault: true,
            status: 'idle' as const,
            unread: 0,
            activity: null,
            ...agent,
          },
        ],
        sessions: [],
        routines: [],
      },
      runs: [],
      subagents: [],
    })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(async () => ({
      models: [],
      settings: NO_OVERRIDES,
      defaults: {
        model: null,
        thinkingLevel: null,
        thinkingLevels: [],
        permissionMode: null,
      },
    })),
    patchSession: vi.fn(async () => ({
      ok: true as const,
      view: {
        models: [],
        settings: NO_OVERRIDES,
        defaults: {
          model: null,
          thinkingLevel: null,
          thinkingLevels: [],
          permissionMode: null,
        },
      },
    })),
    subscribe: vi.fn(() => () => undefined),
  }
}

async function renderMemorySettings(options: { agent?: Partial<Agent>; memory?: MemoryApi } = {}) {
  const store = createAssistantStore(assistantApi(options.agent))
  store.start()
  await act(async () => {
    await Promise.resolve()
  })
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: options.memory ?? createFakeMemory(),
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <MemorySettings />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await act(async () => undefined)
}

async function confirmDialog(word: string) {
  const dialog = await screen.findByRole('dialog')
  const button = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(within(dialog).getByLabelText(new RegExp(`Type ${word}`, 'i')), {
    target: { value: word },
  })
  return { dialog, button }
}

describe('MemorySettings', () => {
  it('shows facts and files in plain words with one bot picker', async () => {
    await renderMemorySettings()
    expect(await screen.findByText('Staging server hostname is test-box.')).toBeTruthy()
    expect(screen.getByText('As of 2030-01-01')).toBeTruthy()
    expect(screen.getByText('Weekly plan draft is due Wednesday.')).toBeTruthy()
    const files = screen.getByRole('region', { name: 'Files' })
    expect(within(files).getByText('Profile')).toBeTruthy()
    expect(within(files).getAllByText('Journal').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /^Bot:/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Memory type:/ })).toBeNull()
    expect(screen.queryByText('Retention')).toBeNull()
    expect(screen.queryByText('Cleanup thresholds')).toBeNull()
    expect(screen.queryByText('History')).toBeNull()
    expect(document.querySelector('select')).toBeNull()
  })

  it('deletes one fact after typed confirmation', async () => {
    const memory = createFakeMemory()
    await renderMemorySettings({ memory })
    const facts = screen.getByRole('region', { name: 'Facts' })
    const row = (await within(facts).findByText('Staging server hostname is test-box.')).closest(
      'li',
    ) as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { button } = await confirmDialog('Delete')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(within(facts).queryByText('Staging server hostname is test-box.')).toBeNull()
    expect(within(facts).getByText('Weekly plan draft is due Wednesday.')).toBeTruthy()
    const file = await memory.read('chief', 'MEMORY.md')
    if ('error' in file) throw new Error(file.error)
    expect(file.content).not.toContain('Staging server hostname is test-box.')
    expect(file.content).toContain('Weekly plan draft is due Wednesday.')
  })

  it('deletes one file after typed confirmation', async () => {
    await renderMemorySettings()
    const files = screen.getByRole('region', { name: 'Files' })
    const row = (await within(files).findByText('Profile')).closest('li') as HTMLElement
    expect(within(row).getByText(/USER\.md/)).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }))
    const { dialog, button } = await confirmDialog('Delete')
    expect(within(dialog).getByText('USER.md', { selector: 'code' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(button)
    })
    expect(within(files).queryByText('Profile')).toBeNull()
    expect(within(files).getAllByText('Journal').length).toBeGreaterThan(0)
  })

  it('deletes all facts after typed confirmation', async () => {
    await renderMemorySettings()
    const facts = screen.getByRole('region', { name: 'Facts' })
    fireEvent.click(within(facts).getByRole('button', { name: 'Delete all' }))
    const { button } = await confirmDialog('Facts')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(await within(facts).findByText('No memory items yet.')).toBeTruthy()
    expect(
      (within(facts).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('deletes all memory files after typed confirmation', async () => {
    await renderMemorySettings()
    const files = screen.getByRole('region', { name: 'Files' })
    fireEvent.click(within(files).getByRole('button', { name: 'Delete all' }))
    const { button } = await confirmDialog('Files')
    await act(async () => {
      fireEvent.click(button)
    })
    expect(await within(files).findByText('No files yet.')).toBeTruthy()
    expect(
      (within(files).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('shows empty states and keeps Delete all off with no memory', async () => {
    await renderMemorySettings({ memory: createFakeMemory('empty') })
    expect(await screen.findByText('No memory items yet.')).toBeTruthy()
    expect(screen.getByText('No files yet.')).toBeTruthy()
    const facts = screen.getByRole('region', { name: 'Facts' })
    const files = screen.getByRole('region', { name: 'Files' })
    expect(
      (within(facts).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (within(files).getByRole('button', { name: 'Delete all' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('hides delete controls and explains why when memory is read-only', async () => {
    const memory = createFakeMemory()
    memory.load = vi.fn(async (agentId) => {
      const snapshot = await createFakeMemory().load(agentId)
      if ('error' in snapshot) return snapshot
      return { ...snapshot, access: { canWrite: false as const, reason: 'Memory is read-only.' } }
    })
    await renderMemorySettings({ memory })
    expect(await screen.findByText('Memory is read-only.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete all' })).toBeNull()
  })
})
