// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Routine } from '../../shared/assistant'
import { AssistantContext } from './context'
import { ScheduleEditorInline } from './ScheduleEditor'
import { UiProvider } from './ui'

afterEach(cleanup)

const base: Routine = {
  id: 'r',
  name: 'Job',
  agentId: 'chief',
  enabled: true,
  schedule: 'Weekdays at 7:30 AM (Asia/Seoul)',
  cronExpr: '30 7 * * 1-5',
  tz: 'Asia/Seoul',
  nextRunAt: null,
  lastStatus: null,
  sessionKey: null,
}

function renderEditor(routine: Routine) {
  const updateRoutineSchedule = vi.fn(async () => ({ ok: true as const }))
  render(
    <AssistantContext.Provider value={{ store: { updateRoutineSchedule } } as never}>
      <UiProvider container={null}>
        <ScheduleEditorInline routine={routine} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return updateRoutineSchedule
}

const save = () => screen.queryByRole('button', { name: 'Save schedule' })
const clickSave = () => fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
const dayChips = () => screen.queryByRole('group', { name: 'Days of the week' })

describe('ScheduleEditorInline picks the editor from the schedule kind', () => {
  it('shows weekday chips and a time for a weekly cron', () => {
    renderEditor(base)
    expect(dayChips()).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Time' })).toBeTruthy()
    expect(save()).toBeTruthy()
  })

  it('shows an interval field, not weekday chips, for an "every" job and saves it as every', async () => {
    const update = renderEditor({
      ...base,
      name: 'Check the build queue',
      schedule: 'Every 30 minutes',
      cronExpr: null,
      tz: null,
      scheduleKind: 'every',
      everyMs: 30 * 60_000,
    })
    expect(dayChips()).toBeNull()
    const amount = screen.getByLabelText('Every') as HTMLInputElement
    expect(amount.value).toBe('30')
    fireEvent.change(amount, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Hours' }))
    await act(async () => {
      clickSave()
    })
    expect(update).toHaveBeenCalledWith('r', { kind: 'every', everyMs: 2 * 3_600_000 })
  })

  it('shows a date and time for a one-shot job', async () => {
    const atMs = Date.now() + 86_400_000
    const update = renderEditor({
      ...base,
      schedule: 'Once at …',
      cronExpr: null,
      tz: null,
      scheduleKind: 'at',
      atMs,
    })
    expect(dayChips()).toBeNull()
    const input = screen.getByLabelText('Runs once at') as HTMLInputElement
    expect(input.type).toBe('datetime-local')
    await act(async () => {
      clickSave()
    })
    expect(update).toHaveBeenCalledWith('r', {
      kind: 'at',
      atMs: Math.floor(atMs / 60_000) * 60_000,
    })
  })

  it('hides editing for a system job such as the heartbeat', () => {
    renderEditor({
      ...base,
      name: 'Heartbeat',
      schedule: 'Every 30 minutes',
      cronExpr: null,
      tz: null,
      scheduleKind: 'every',
      everyMs: 30 * 60_000,
      system: true,
    })
    expect(dayChips()).toBeNull()
    expect(save()).toBeNull()
    expect(screen.getByText(/System job. Classify cannot change its schedule./)).toBeTruthy()
  })
})
