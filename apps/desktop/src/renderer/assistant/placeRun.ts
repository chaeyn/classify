import type { MessageKey } from '../i18n'
import {
  placeStages,
  type PlaceEvent,
  type PlaceOutcome,
  type PlaceStage,
  type ServerPlace,
} from '../../shared/setup'

type StageState = 'waiting' | 'running' | 'done' | 'failed'

interface StageRow {
  readonly stage: PlaceStage
  readonly state: StageState
  readonly line: string | null
}

export interface PlaceRun {
  readonly rows: readonly StageRow[]
  readonly notes: readonly string[]
  readonly result: 'running' | 'connected' | 'failed' | 'cancelled'
}

export const STAGE_STATES: Record<PlaceRun['rows'][number]['state'], MessageKey> = {
  waiting: 'sidebar.place.state.waiting',
  running: 'sidebar.place.state.running',
  done: 'sidebar.place.state.done',
  failed: 'sidebar.place.state.failed',
}

export const STAGE_LABELS: Record<PlaceStage, MessageKey> = {
  check: 'sidebar.place.stage.check',
  install: 'sidebar.place.stage.install',
  start: 'sidebar.place.stage.start',
  connect: 'sidebar.place.stage.connect',
}

export function startPlaceRun(
  place: ServerPlace,
  from: PlaceStage,
  last: PlaceRun | null,
): PlaceRun {
  const stages = placeStages(place)
  const at = stages.indexOf(from)
  return {
    rows: stages.map((stage, index) => {
      const kept = last?.rows.find((row) => row.stage === stage)
      return index < at && kept ? kept : { stage, state: 'waiting', line: null }
    }),
    notes: at > 0 ? (last?.notes ?? []) : [],
    result: 'running',
  }
}

function updateRow(run: PlaceRun, stage: PlaceStage, change: Partial<StageRow>): PlaceRun {
  return {
    ...run,
    rows: run.rows.map((row) => (row.stage === stage ? { ...row, ...change } : row)),
  }
}

export function applyPlaceEvent(run: PlaceRun, event: PlaceEvent): PlaceRun {
  switch (event.kind) {
    case 'stage': {
      const done = run.rows.map((row) =>
        row.state === 'running' ? { ...row, state: 'done' as const } : row,
      )
      return updateRow({ ...run, rows: done }, event.stage, { state: 'running' })
    }
    case 'line':
      return updateRow(run, event.stage, { line: event.line })
    case 'note':
      return run.notes.includes(event.text) ? run : { ...run, notes: [...run.notes, event.text] }
  }
}

export function finishPlaceRun(run: PlaceRun, outcome: PlaceOutcome): PlaceRun {
  if (outcome.kind === 'failed') {
    return {
      ...updateRow(run, outcome.stage, { state: 'failed', line: outcome.reason }),
      result: 'failed',
    }
  }
  if (outcome.kind === 'cancelled') return { ...run, result: 'cancelled' }
  return {
    ...run,
    rows: run.rows.map((row) => ({ ...row, state: 'done' })),
    result: 'connected',
  }
}

export function failedStage(run: PlaceRun): PlaceStage | null {
  return run.rows.find((row) => row.state === 'failed')?.stage ?? null
}
