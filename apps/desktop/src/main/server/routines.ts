import { randomUUID } from 'node:crypto'
import type {
  EventFrame,
  MethodName,
  Params,
  Result,
  Routine as ServerRoutine,
  RoutineRun,
  Schedule,
} from '@chaeyn/classify-protocol'
import {
  mainSessionKey,
  type OpenRoutineResult,
  type Routine,
  type RoutineActionResult,
  type RoutineDraftInput,
  type RoutineEditInput,
  type RoutineScheduleInput,
} from '../../shared/assistant'
import { describeEvery, describeOnce, humanSchedule } from '../../shared/routine-schedule'
import { ClassifyServerCallError } from './client'

type ServerRoutinesDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  changed(): void
  newId?: () => string
  timeZone?: () => string
  log?: (message: string) => void
}

export type ServerRoutines = {
  apply(frame: EventFrame): void
  resume(): void
  routines(): Routine[]
  botOf(id: string): string | null
  name(id: string | null): string
  setEnabled(id: string, enabled: boolean): Promise<RoutineActionResult>
  updateSchedule(id: string, schedule: RoutineScheduleInput): Promise<RoutineActionResult>
  run(id: string): Promise<RoutineActionResult>
  open(id: string): OpenRoutineResult
  create(input: RoutineDraftInput): Promise<RoutineActionResult>
  edit(input: RoutineEditInput): Promise<RoutineActionResult>
  remove(id: string): Promise<RoutineActionResult>
}

const LAST_STATUS: Record<RoutineRun['status'], Routine['lastStatus']> = {
  running: null,
  done: 'ok',
  quiet: 'ok',
  error: 'error',
  skipped: 'skipped',
}

const MINUTE_MS = 60_000

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function describe(schedule: Schedule): string {
  switch (schedule.kind) {
    case 'weekly':
      return humanSchedule([...schedule.days], [...schedule.times], schedule.tz)
    case 'every':
      return describeEvery(schedule.minutes * MINUTE_MS)
    case 'once':
      return describeOnce(Date.parse(schedule.at))
  }
}

function scheduleFields(schedule: Schedule): Partial<Routine> {
  switch (schedule.kind) {
    case 'weekly':
      return {
        scheduleKind: 'cron',
        tz: schedule.tz,
        weekly: { days: [...schedule.days], times: schedule.times.map((time) => ({ ...time })) },
      }
    case 'every':
      return { scheduleKind: 'every', everyMs: schedule.minutes * MINUTE_MS }
    case 'once':
      return { scheduleKind: 'at', atMs: Date.parse(schedule.at) }
  }
}

function toDesktopRoutine(
  routine: ServerRoutine,
  lastStatus: Routine['lastStatus'] = null,
): Routine {
  return {
    id: routine.id,
    name: routine.name,
    agentId: routine.bot,
    enabled: routine.enabled,
    schedule: describe(routine.schedule),
    cronExpr: null,
    tz: null,
    ...scheduleFields(routine.schedule),
    nextRunAt: routine.nextRunAt ? Date.parse(routine.nextRunAt) : null,
    lastStatus,
    sessionKey: mainSessionKey(routine.bot),
    prompt: routine.prompt,
  }
}

function toServerSchedule(
  input: RoutineScheduleInput,
  tz: string,
): { ok: true; schedule: Schedule } | { ok: false; error: string } {
  if (input.kind === 'every') {
    const minutes = input.everyMs / MINUTE_MS
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      return { ok: false, error: 'Pick a whole number of minutes, from one minute to a week.' }
    }
    return { ok: true, schedule: { kind: 'every', minutes } }
  }
  if (input.kind === 'at') {
    return { ok: true, schedule: { kind: 'once', at: new Date(input.atMs).toISOString() } }
  }
  if (input.days.length === 0 || input.times.length === 0) {
    return { ok: false, error: 'Pick at least one day and one time.' }
  }
  return {
    ok: true,
    schedule: { kind: 'weekly', days: [...input.days], times: input.times, tz },
  }
}

export function createServerRoutines(deps: ServerRoutinesDeps): ServerRoutines {
  const newId = deps.newId ?? randomUUID
  const timeZone = deps.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const rows = new Map<string, ServerRoutine>()
  const lastStatus = new Map<string, Routine['lastStatus']>()

  const put = (routine: ServerRoutine) => {
    rows.set(routine.id, routine)
    deps.changed()
  }

  const drop = (id: string) => {
    if (!rows.delete(id)) return
    lastStatus.delete(id)
    deps.changed()
  }

  const load = () => {
    deps.call('routine.list', {}).then(
      (result) => {
        rows.clear()
        for (const routine of result.routines) rows.set(routine.id, routine)
        deps.changed()
      },
      (error: unknown) => deps.log?.(`routine.list failed: ${errorText(error)}`),
    )
  }

  const attempt = async (action: () => Promise<unknown>): Promise<RoutineActionResult> => {
    try {
      await action()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
  }

  const tzOf = (id: string | null): string => {
    const routine = id ? rows.get(id) : undefined
    return routine?.schedule.kind === 'weekly' ? routine.schedule.tz : timeZone()
  }

  const update = (id: string, change: Omit<Params<'routine.update'>, 'id' | 'key'>) =>
    attempt(async () => put(await deps.call('routine.update', { id, key: newId(), ...change })))

  return {
    apply(frame) {
      switch (frame.event) {
        case 'routine':
          if (frame.data.change === 'upsert') put(frame.data.routine)
          else drop(frame.data.id)
          return
        case 'routine.run': {
          const status = LAST_STATUS[frame.data.status]
          if (status === null || !rows.has(frame.data.routine)) return
          lastStatus.set(frame.data.routine, status)
          deps.changed()
          return
        }
        case 'reset':
          load()
          return
        default:
          return
      }
    },
    resume: load,
    routines() {
      return [...rows.values()].map((routine) =>
        toDesktopRoutine(routine, lastStatus.get(routine.id) ?? null),
      )
    },
    botOf: (id) => rows.get(id)?.bot ?? null,
    name(id) {
      return (id ? rows.get(id)?.name : undefined) ?? 'Routine'
    },
    setEnabled(id, enabled) {
      return update(id, { enabled })
    },
    updateSchedule(id, input) {
      const built = toServerSchedule(input, tzOf(id))
      if (!built.ok) return Promise.resolve(built)
      return update(id, { schedule: built.schedule })
    },
    run(id) {
      return attempt(() => deps.call('routine.run', { id, key: newId() }))
    },
    open(id) {
      const routine = rows.get(id)
      if (!routine) return { ok: false, error: 'This routine is no longer on the Classify Server.' }
      return { ok: true, sessionKey: mainSessionKey(routine.bot) }
    },
    create(input) {
      const built = toServerSchedule(input.schedule, timeZone())
      if (!built.ok) return Promise.resolve(built)
      return attempt(async () =>
        put(
          await deps.call('routine.create', {
            id: newId(),
            bot: input.agentId,
            name: input.name,
            prompt: input.prompt,
            schedule: built.schedule,
          }),
        ),
      )
    },
    edit(input) {
      const built = toServerSchedule(input.schedule, tzOf(input.id))
      if (!built.ok) return Promise.resolve(built)
      return update(input.id, { name: input.name, prompt: input.prompt, schedule: built.schedule })
    },
    async remove(id) {
      try {
        await deps.call('routine.delete', { id, key: newId() })
      } catch (error) {
        if (!(error instanceof ClassifyServerCallError && error.code === 'not_found')) {
          return { ok: false, error: errorText(error) }
        }
      }
      drop(id)
      return { ok: true }
    },
  }
}
