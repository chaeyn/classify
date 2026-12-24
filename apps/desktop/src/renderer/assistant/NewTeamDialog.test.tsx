// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '../../shared/assistant'
import { AssistantContext } from './context'
import { NewTeamDialog } from './NewTeamDialog'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

type Draft = { name: string; coordinatorId: string; memberIds: string[] }
const createTeamOptimistic = vi.fn(async (_store: unknown, _draft: Draft) => true)
vi.mock('./teamMutations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./teamMutations')>()),
  createTeamOptimistic: (store: unknown, draft: Draft) => createTeamOptimistic(store, draft),
}))

const agent = (id: string): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
})

function open(
  ids: readonly string[],
  initial: { memberIds?: readonly string[]; leaderId?: string | null } = {},
) {
  const store = createAssistantStore({} as never)
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <NewTeamDialog
          agents={ids.map(agent)}
          initialMemberIds={initial.memberIds}
          initialLeaderId={initial.leaderId}
          onClose={() => undefined}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return screen.getByRole('dialog', { name: 'New team' })
}

const box = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement
const create = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Create team' })
const fillName = (dialog: HTMLElement) =>
  fireEvent.change(within(dialog).getByPlaceholderText('Research desk'), {
    target: { value: 'Desk' },
  })

describe('NewTeamDialog', () => {
  afterEach(() => {
    cleanup()
    createTeamOptimistic.mockClear()
  })

  it('opens with nothing selected and no leader', () => {
    const dialog = open(['chief', 'research', 'scout'])
    expect(within(dialog).getByText('Members (0/8)')).toBeTruthy()
    for (const id of ['chief', 'research', 'scout']) {
      expect(box(dialog, id).checked).toBe(false)
      expect(box(dialog, id).disabled).toBe(false)
    }
    expect(within(dialog).queryByText('Leader')).toBeNull()
    fillName(dialog)
    expect(create(dialog).hasAttribute('disabled')).toBe(true)
  })

  it('opens with the given members and leader selected', () => {
    const dialog = open(['chief', 'research', 'scout'], {
      memberIds: ['scout', 'research'],
      leaderId: 'research',
    })
    expect(within(dialog).getByText('Members (2/8)')).toBeTruthy()
    expect(box(dialog, 'research').checked).toBe(true)
    expect(box(dialog, 'scout').checked).toBe(true)
    expect(box(dialog, 'chief').checked).toBe(false)
    expect(
      (within(dialog).getByRole('radio', { name: /research/ }) as HTMLInputElement).checked,
    ).toBe(true)
    fillName(dialog)
    expect(create(dialog).hasAttribute('disabled')).toBe(false)
    fireEvent.click(create(dialog))
    expect(createTeamOptimistic).toHaveBeenCalledTimes(1)
    expect(createTeamOptimistic.mock.calls[0]?.[1]).toEqual({
      name: 'Desk',
      coordinatorId: 'research',
      memberIds: ['scout', 'research'],
    })
  })

  it('enables Create after two bots are picked and makes the first one leader', () => {
    const dialog = open(['chief', 'research', 'scout'])
    fillName(dialog)
    fireEvent.click(box(dialog, 'research'))
    expect(create(dialog).hasAttribute('disabled')).toBe(true)
    fireEvent.click(box(dialog, 'scout'))
    expect(create(dialog).hasAttribute('disabled')).toBe(false)
    expect(within(dialog).getByText('Members (2/8)')).toBeTruthy()
    const leader = within(dialog).getByRole('radio', { name: /research/ }) as HTMLInputElement
    expect(leader.checked).toBe(true)
  })

  it('changes the leader in one tap and sends the chosen coordinator', () => {
    const dialog = open(['chief', 'research', 'scout'])
    fillName(dialog)
    fireEvent.click(box(dialog, 'research'))
    fireEvent.click(box(dialog, 'scout'))
    fireEvent.click(within(dialog).getByRole('radio', { name: /scout/ }))
    fireEvent.click(create(dialog))
    expect(createTeamOptimistic).toHaveBeenCalledTimes(1)
    expect(createTeamOptimistic.mock.calls[0]?.[1]).toEqual({
      name: 'Desk',
      coordinatorId: 'scout',
      memberIds: ['research', 'scout'],
    })
  })

  it('allows seven and eight members and disables the ninth', () => {
    const ids = ['chief', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']
    const dialog = open(ids)
    fillName(dialog)
    for (const id of ids.slice(0, 7)) fireEvent.click(box(dialog, id))
    expect(within(dialog).getByText('Members (7/8)')).toBeTruthy()
    expect(create(dialog).hasAttribute('disabled')).toBe(false)
    expect(box(dialog, 'm7').disabled).toBe(false)
    fireEvent.click(box(dialog, 'm7'))
    expect(within(dialog).getByText('Members (8/8)')).toBeTruthy()
    expect(box(dialog, 'm8').disabled).toBe(true)
    fireEvent.click(create(dialog))
    expect(createTeamOptimistic).toHaveBeenCalledTimes(1)
    expect(createTeamOptimistic.mock.calls[0]?.[1]).toEqual({
      name: 'Desk',
      coordinatorId: 'chief',
      memberIds: ['chief', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'],
    })
  })

  it('lets the leader be unchecked and moves the role to the next picked bot', () => {
    const dialog = open(['chief', 'research', 'scout'])
    fireEvent.click(box(dialog, 'research'))
    fireEvent.click(box(dialog, 'scout'))
    fireEvent.click(box(dialog, 'chief'))
    fireEvent.click(box(dialog, 'research'))
    expect(box(dialog, 'research').checked).toBe(false)
    expect((within(dialog).getByRole('radio', { name: /scout/ }) as HTMLInputElement).checked).toBe(
      true,
    )
    expect(within(dialog).getByText('Members (2/8)')).toBeTruthy()
  })
})
