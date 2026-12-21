import * as RadioGroup from '@radix-ui/react-radio-group'
import { useId, useState } from 'react'
import type { Routine } from '../../shared/assistant'
import { buildScheduleInput, initialDraft, type ScheduleDraft } from './scheduleDraft'
import {
  routineEditorFor,
  WEEKDAY_CHIPS,
  type ClockTime,
  type IntervalUnit,
  type RoutineEditor,
  type RoutineScheduleDraft,
} from '../../shared/routine-schedule'
import { useAssistant } from './context'
import { Icon } from './icons'
import { useT, type MessageKey } from '../i18n'

function toggleDay(days: number[], day: number): number[] {
  return days.includes(day)
    ? days.filter((value) => value !== day)
    : [...days, day].sort((a, b) => a - b)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function parsePart(raw: string, max: number): number | null {
  if (!/^\d{1,2}$/.test(raw)) return null
  const value = Number(raw)
  return value <= max ? value : null
}

function TimePart({
  value,
  max,
  label,
  disabled,
  onChange,
}: {
  value: number
  max: number
  label: string
  disabled?: boolean
  onChange(value: number): void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? pad2(value)
  return (
    <input
      className="time-field-part"
      role="spinbutton"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      inputMode="numeric"
      disabled={disabled}
      value={shown}
      onFocus={(event) => {
        setDraft(pad2(value))
        event.currentTarget.select()
      }}
      onBlur={() => {
        if (draft !== null) {
          const parsed = parsePart(draft, max)
          if (parsed !== null) onChange(parsed)
        }
        setDraft(null)
      }}
      onChange={(event) => {
        const raw = event.target.value.replace(/\D/g, '').slice(0, 2)
        setDraft(raw)
        const parsed = parsePart(raw, max)
        if (parsed !== null) onChange(parsed)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        const delta = event.key === 'ArrowUp' ? 1 : -1
        const next = (value + delta + max + 1) % (max + 1)
        setDraft(pad2(next))
        onChange(next)
      }}
    />
  )
}

function TimeField({
  time,
  label,
  disabled,
  onChange,
}: {
  time: ClockTime
  label: string
  disabled?: boolean
  onChange(time: ClockTime): void
}) {
  const t = useT()
  return (
    <div className="time-field" role="group" aria-label={label}>
      <Icon name="clock" size={14} />
      <TimePart
        value={time.hour}
        max={23}
        label={t('work.schedule.hour', { label })}
        disabled={disabled}
        onChange={(hour) => onChange({ ...time, hour })}
      />
      <span className="time-field-colon" aria-hidden="true">
        :
      </span>
      <TimePart
        value={time.minute}
        max={59}
        label={t('work.schedule.minute', { label })}
        disabled={disabled}
        onChange={(minute) => onChange({ ...time, minute })}
      />
    </div>
  )
}

function WeeklyFields({
  draft,
  allowMultiple,
  disabled,
  onChange,
}: {
  draft: RoutineScheduleDraft
  allowMultiple: boolean
  disabled?: boolean
  onChange(draft: RoutineScheduleDraft): void
}) {
  const t = useT()
  const setTime = (index: number, next: ClockTime) => {
    onChange({ ...draft, times: draft.times.map((time, i) => (i === index ? next : time)) })
  }
  const addTime = () => {
    const last = draft.times[draft.times.length - 1]
    const next: ClockTime = last
      ? { hour: Math.min(23, last.hour + 1), minute: last.minute }
      : { hour: 9, minute: 0 }
    onChange({ ...draft, times: [...draft.times, next] })
  }
  const removeTime = (index: number) => {
    if (draft.times.length <= 1) return
    onChange({ ...draft, times: draft.times.filter((_, i) => i !== index) })
  }

  return (
    <div className="schedule-editor">
      <div className="schedule-day-chips" role="group" aria-label={t('work.schedule.daysOfWeek')}>
        {WEEKDAY_CHIPS.map((chip) => {
          const pressed = draft.days.includes(chip.day)
          return (
            <button
              key={chip.day}
              type="button"
              className="schedule-day-chip"
              aria-pressed={pressed}
              disabled={disabled}
              onClick={() => onChange({ ...draft, days: toggleDay(draft.days, chip.day) })}
            >
              {t(chip.labelKey)}
            </button>
          )
        })}
      </div>
      <ul className="schedule-times">
        {draft.times.map((time, index) => (
          <li key={index} className="schedule-time-row">
            <TimeField
              time={time}
              label={
                draft.times.length > 1
                  ? t('work.schedule.timeNumber', { number: index + 1 })
                  : t('work.schedule.time')
              }
              disabled={disabled}
              onChange={(next) => setTime(index, next)}
            />
            {allowMultiple && draft.times.length > 1 && (
              <button
                type="button"
                className="icon-button schedule-time-remove"
                aria-label={t('work.schedule.removeTime', { number: index + 1 })}
                disabled={disabled}
                onClick={() => removeTime(index)}
              >
                <Icon name="close" size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {allowMultiple && (
        <button
          type="button"
          className="text-button schedule-add-time"
          data-size="sm"
          data-variant="ghost"
          disabled={disabled}
          onClick={addTime}
        >
          <Icon name="plus" size={14} />
          {t('work.schedule.addTimeButton')}
        </button>
      )}
      <p className="schedule-tz">{t('work.schedule.timezone', { tz: draft.tz })}</p>
    </div>
  )
}

const UNITS: { id: IntervalUnit; labelKey: MessageKey }[] = [
  { id: 'minutes', labelKey: 'work.schedule.unit.minutes' },
  { id: 'hours', labelKey: 'work.schedule.unit.hours' },
]

function IntervalFields({
  amount,
  unit,
  disabled,
  onChange,
}: {
  amount: string
  unit: IntervalUnit
  disabled?: boolean
  onChange(next: { amount: string; unit: IntervalUnit }): void
}) {
  const t = useT()
  const id = useId()
  return (
    <div className="schedule-editor">
      <div className="schedule-interval">
        <label className="schedule-field-label" htmlFor={id}>
          {t('work.schedule.every')}
        </label>
        <input
          id={id}
          className="edit-agent-input schedule-interval-amount"
          inputMode="numeric"
          disabled={disabled}
          value={amount}
          onChange={(event) =>
            onChange({ amount: event.target.value.replace(/\D/g, '').slice(0, 4), unit })
          }
        />
        <RadioGroup.Root
          className="segmented"
          aria-label={t('work.schedule.intervalUnit')}
          orientation="horizontal"
          value={unit}
          disabled={disabled}
          onValueChange={(value) => {
            const next = UNITS.find((candidate) => candidate.id === value)
            if (next) onChange({ amount, unit: next.id })
          }}
        >
          {UNITS.map((candidate) => (
            <RadioGroup.Item key={candidate.id} value={candidate.id} className="segment">
              {t(candidate.labelKey)}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      </div>
    </div>
  )
}

function OnceFields({
  value,
  disabled,
  onChange,
}: {
  value: string
  disabled?: boolean
  onChange(value: string): void
}) {
  const t = useT()
  const id = useId()
  return (
    <div className="schedule-editor">
      <div className="schedule-interval">
        <label className="schedule-field-label" htmlFor={id}>
          {t('work.schedule.runsOnceAt')}
        </label>
        <input
          id={id}
          type="datetime-local"
          className="edit-agent-input schedule-once-input"
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      <p className="schedule-tz">{t('work.schedule.localTimeZone')}</p>
    </div>
  )
}

export function ScheduleFields({
  editor,
  draft,
  disabled,
  onChange,
}: {
  editor: RoutineEditor
  draft: ScheduleDraft
  disabled?: boolean
  onChange(draft: ScheduleDraft): void
}) {
  switch (editor.kind) {
    case 'weekly':
      return (
        <WeeklyFields
          draft={draft.weekly}
          allowMultiple
          disabled={disabled}
          onChange={(weekly) => onChange({ ...draft, weekly })}
        />
      )
    case 'interval':
      return (
        <IntervalFields
          amount={draft.amount}
          unit={draft.unit}
          disabled={disabled}
          onChange={(next) => onChange({ ...draft, ...next })}
        />
      )
    case 'once':
      return (
        <OnceFields
          value={draft.at}
          disabled={disabled}
          onChange={(at) => onChange({ ...draft, at })}
        />
      )
    case 'readonly':
      return <p className="schedule-editor-note">{editor.reason}</p>
  }
}

export function ScheduleEditorInline({
  routine,
  onError,
}: {
  routine: Routine
  onError?(error: string): void
}) {
  const t = useT()
  const { store } = useAssistant()
  const editor = routineEditorFor(routine)
  const [draft, setDraft] = useState(() => initialDraft(routine, editor))
  const [optimistic, setOptimistic] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = optimistic ?? routine.schedule

  const save = () => {
    const built = buildScheduleInput(editor, draft, Date.now())
    if (!built.ok) {
      setError(built.error)
      return
    }
    setSaving(true)
    setError(null)
    setOptimistic(built.schedule)
    void store.updateRoutineSchedule(routine.id, built.input).then((result) => {
      setSaving(false)
      setOptimistic(null)
      if (!result.ok) {
        setError(result.error)
        onError?.(result.error)
      }
    })
  }

  return (
    <div className="briefing-schedule-card" data-editor={editor.kind}>
      <div className="briefing-schedule-card-header">
        <h5 className="briefing-schedule-card-title">{routine.name}</h5>
        <p className="briefing-schedule-card-label">{label}</p>
      </div>
      <ScheduleFields
        editor={editor}
        draft={draft}
        disabled={saving}
        onChange={(next) => {
          setDraft(next)
          setError(null)
        }}
      />
      {error && (
        <p className="schedule-editor-error" role="alert">
          {error}
        </p>
      )}
      {editor.kind !== 'readonly' && (
        <div className="briefing-schedule-card-actions">
          <button
            type="button"
            className="text-button"
            data-variant="primary"
            disabled={saving}
            onClick={save}
          >
            {saving ? t('common.saving') : t('work.schedule.save')}
          </button>
        </div>
      )}
    </div>
  )
}
