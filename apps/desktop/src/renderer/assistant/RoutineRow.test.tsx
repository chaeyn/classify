// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Routine } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { RoutineRow } from './RoutineRow'
import { UiProvider } from './ui'

const store = vi.hoisted(() => ({
  deleteRoutine: vi.fn(async (_id: string) => ({ ok: true as const })),
  setRoutineEnabled: vi.fn(async (_id: string, _enabled: boolean) => ({ ok: true as const })),
  runRoutine: vi.fn(async (_id: string) => ({ ok: true as const })),
  openRoutineSession: vi.fn(async (_id: string) => ({
    ok: true as const,
    sessionKey: 'agent:test-bot:main',
  })),
  dispatch: vi.fn(),
}))

vi.mock('./context', async () => {
  const actual = await vi.importActual<typeof import('./context')>('./context')
  return {
    ...actual,
    useAssistant: () => ({ store }),
    useAssistantState: () => ({ optimistic: null }),
  }
})

const routine: Routine = {
  id: 'r1',
  name: 'Morning digest',
  agentId: 'test-bot',
  enabled: true,
  schedule: 'Weekdays at 8:15 AM',
  cronExpr: null,
  tz: null,
  nextRunAt: null,
  lastStatus: null,
  sessionKey: null,
}

function renderRow(value: Routine = routine) {
  render(
    <UiProvider container={document.body}>
      <ul>
        <RoutineRow routine={value} now={0} />
      </ul>
    </UiProvider>,
  )
}

beforeEach(() => {
  store.deleteRoutine.mockClear()
  store.setRoutineEnabled.mockClear()
  store.runRoutine.mockClear()
  store.openRoutineSession.mockClear()
  store.dispatch.mockClear()
})

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', [])
})

describe('RoutineRow actions', () => {
  it('uses the shared compact text button style for Edit, Run now, and Delete', () => {
    renderRow()
    const edit = screen.getByRole('button', { name: 'Edit Morning digest' })
    const run = screen.getByRole('button', { name: 'Run Morning digest now' })
    const remove = screen.getByRole('button', { name: 'Delete Morning digest' })
    for (const button of [edit, run, remove]) {
      expect(button.className).toContain('text-button')
      expect(button.className).toContain('routine-row-action')
      expect(button.getAttribute('data-size')).toBe('sm')
      expect(button.getAttribute('data-action')).toBeTruthy()
    }
    expect(edit.getAttribute('data-variant')).toBe('ghost')
    expect(run.getAttribute('data-variant')).toBeNull()
    expect(remove.getAttribute('data-variant')).toBe('ghost')
    expect(remove.className).toContain('routine-delete-button')
  })
})

describe('RoutineRow delete', () => {
  it('shows a text-only Delete action and asks once before deleting', async () => {
    renderRow()
    const deleteButton = screen.getByRole('button', { name: 'Delete Morning digest' })
    expect(deleteButton.textContent).toBe('Delete')
    expect(deleteButton.querySelector('svg, img')).toBeNull()
    expect(deleteButton.className).toContain('routine-delete-button')

    fireEvent.click(deleteButton)
    expect(store.deleteRoutine).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Delete Morning digest?' })).toBeTruthy()
    expect(within(dialog).getByText(/Its past cards stay/)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(store.deleteRoutine).not.toHaveBeenCalled()
    expect(screen.getByText('Morning digest')).toBeTruthy()

    fireEvent.click(deleteButton)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(store.deleteRoutine).toHaveBeenCalledWith('r1'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('keeps the delete confirmation inside the scrim and deletes when confirmed', async () => {
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Morning digest' }))
    const dialog = screen.getByRole('dialog')
    const scrim = document.querySelector('.scrim')
    expect(scrim).not.toBeNull()
    expect(scrim?.contains(dialog)).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(store.deleteRoutine).toHaveBeenCalledWith('r1'))
  })

  it('shows the server refusal and keeps the routine when deletion fails', async () => {
    store.deleteRoutine.mockResolvedValueOnce({
      ok: false as const,
      error: 'missing scope operator.admin',
    } as never)
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Morning digest' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('missing scope operator.admin'),
    )
    expect(screen.getByText('Morning digest')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the edit and delete actions as focusable native buttons in tab order', () => {
    renderRow()
    const editButton = screen.getByRole('button', { name: 'Edit Morning digest' })
    const deleteButton = screen.getByRole('button', { name: 'Delete Morning digest' })
    for (const button of [editButton, deleteButton]) {
      expect(button.tagName).toBe('BUTTON')
      expect((button as HTMLButtonElement).type).toBe('button')
      expect((button as HTMLButtonElement).disabled).toBe(false)
      expect(button.tabIndex).toBe(0)
      button.focus()
      expect(document.activeElement).toBe(button)
    }
    fireEvent.click(deleteButton)
    expect(screen.getByRole('heading', { name: 'Delete Morning digest?' })).toBeTruthy()
  })

  it('shows the delete copy in English and Korean', () => {
    renderRow()
    expect(screen.getByRole('button', { name: 'Delete Morning digest' })).toBeTruthy()
    cleanup()

    setCurrentLanguage('ko', [])
    renderRow()
    const deleteButton = screen.getByRole('button', { name: 'Morning digest 삭제' })
    expect(deleteButton.textContent).toBe('삭제')
    fireEvent.click(deleteButton)
    expect(
      screen.getByRole('heading', { name: 'Morning digest Routine을 삭제할까요?' }),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: '취소' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '삭제' })).toBeTruthy()
  })
})
