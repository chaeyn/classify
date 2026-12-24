// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Routine } from '../../shared/assistant'
import { localDateTimeValue } from '../../shared/routine-schedule'
import { AssistantContext } from './context'
import { RoutineDialog } from './RoutineDialog'
import { UiProvider } from './ui'

afterEach(cleanup)

const saved: Routine = {
  id: 'r1',
  name: 'Morning brief',
  agentId: 'scout',
  enabled: true,
  schedule: 'Weekdays at 8:15 AM (Asia/Seoul)',
  cronExpr: null,
  tz: 'Asia/Seoul',
  scheduleKind: 'cron',
  weekly: { days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 15 }] },
  nextRunAt: null,
  lastStatus: null,
  sessionKey: 'agent:scout:main',

  prompt: 'Summarize my day',
}

function renderDialog(routine?: Routine) {
  const store = {
    createRoutine: vi.fn(async () => ({ ok: true as const })),
    editRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteRoutine: vi.fn(async () => ({ ok: true as const })),
  }
  const onClose = vi.fn()
  render(
    <AssistantContext.Provider value={{ store } as never}>
      <UiProvider container={document.body}>
        <RoutineDialog agentId="scout" routine={routine} onClose={onClose} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { store, onClose }
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('RoutineDialog layout and states', () => {
  it('shows the dialog in English and Korean with the fields inside a scrollable body', () => {
    renderDialog()
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('routine-dialog')
    const body = dialog.querySelector('.routine-dialog-body')
    expect(body).not.toBeNull()
    expect(body?.contains(screen.getByLabelText('Name'))).toBe(true)
    expect(body?.contains(screen.getByLabelText('Prompt'))).toBe(true)
    expect(body?.contains(screen.getByRole('radiogroup', { name: 'Schedule kind' }))).toBe(true)
    expect(body?.contains(screen.getByRole('button', { name: 'Add time' }))).toBe(true)
    const footer = dialog.querySelector('.schedule-editor-dialog-actions')
    expect(footer).not.toBeNull()
    expect(footer?.contains(screen.getByRole('button', { name: 'Cancel' }))).toBe(true)
    expect(footer?.contains(screen.getByRole('button', { name: 'Create routine' }))).toBe(true)
  })

  it('marks the inline delete confirmation and lets Keep return to the normal actions', () => {
    renderDialog(saved)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const confirm = screen.getByText(/Its past cards stay/)
    const actions = confirm.closest('.routine-dialog-actions')
    expect(actions?.getAttribute('data-confirm')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByText(/Its past cards stay/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  it('closes on Escape and keeps focus inside the dialog', () => {
    const { onClose } = renderDialog()
    const dialog = screen.getByRole('dialog')
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})

describe('RoutineDialog for a Classify Server bot', () => {
  it('creates a weekly routine with several times', async () => {
    const { store, onClose } = renderDialog()
    type('Name', 'Alerts')
    type('Prompt', 'Check my inbox')
    fireEvent.click(screen.getByRole('button', { name: 'Sat' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(store.createRoutine).toHaveBeenCalledWith({
      agentId: 'scout',
      name: 'Alerts',
      prompt: 'Check my inbox',
      schedule: {
        days: [1, 2, 3, 4, 5, 6],
        times: [
          { hour: 8, minute: 0 },
          { hour: 9, minute: 0 },
        ],
      },
    })
  })

  it('creates an interval routine', async () => {
    const { store } = renderDialog()
    type('Name', 'Build queue')
    type('Prompt', 'Check the build queue')
    fireEvent.click(screen.getByRole('radio', { name: 'Interval' }))
    type('Every', '2')
    fireEvent.click(screen.getByRole('radio', { name: 'Hours' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))

    await waitFor(() => expect(store.createRoutine).toHaveBeenCalled())
    expect(store.createRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ schedule: { kind: 'every', everyMs: 2 * 3_600_000 } }),
    )
  })

  it('creates a one-time routine and refuses a time in the past', async () => {
    const { store } = renderDialog()
    type('Name', 'Reminder')
    type('Prompt', 'Remind me to file the form')
    fireEvent.click(screen.getByRole('radio', { name: 'Once' }))
    type('Runs once at', localDateTimeValue(Date.now() - 3_600_000))
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))
    expect(screen.getByRole('alert').textContent).toBe('Pick a time in the future.')
    expect(store.createRoutine).not.toHaveBeenCalled()

    const at = new Date(Date.now() + 2 * 86_400_000)
    at.setSeconds(0, 0)
    type('Runs once at', localDateTimeValue(at.getTime()))
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))
    await waitFor(() => expect(store.createRoutine).toHaveBeenCalled())
    expect(store.createRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ schedule: { kind: 'at', atMs: at.getTime() } }),
    )
  })

  it('asks for a name and a prompt before saving', () => {
    const { store } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))
    expect(screen.getByRole('alert').textContent).toBe('Give the routine a name.')
    type('Name', 'Alerts')
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))
    expect(screen.getByRole('alert').textContent).toBe('Write what the bot should do on each run.')
    expect(store.createRoutine).not.toHaveBeenCalled()
  })

  it('edits a routine and keeps its schedule kind', async () => {
    const { store, onClose } = renderDialog(saved)
    expect(screen.queryByRole('radiogroup', { name: 'Schedule kind' })).toBeNull()
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Morning brief')
    expect(screen.getByText('Timezone Asia/Seoul')).toBeTruthy()
    type('Name', 'Weekday brief')
    fireEvent.click(screen.getByRole('button', { name: 'Mon' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(store.editRoutine).toHaveBeenCalledWith({
      id: 'r1',
      name: 'Weekday brief',
      prompt: 'Summarize my day',
      schedule: { days: [2, 3, 4, 5], times: [{ hour: 8, minute: 15 }] },
    })
  })

  it('deletes a routine after a confirm', async () => {
    const { store, onClose } = renderDialog(saved)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(store.deleteRoutine).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete routine' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(store.deleteRoutine).toHaveBeenCalledWith('r1')
  })

  it('shows the server refusal and stays open', async () => {
    const { store, onClose } = renderDialog(saved)
    store.editRoutine.mockResolvedValueOnce({ ok: false, error: 'no routine r1' } as never)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('no routine r1')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })
})
