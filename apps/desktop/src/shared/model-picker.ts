import { foldModelMenu } from './model-fold'
import type { ControlsView, ModelOption } from './session-settings'

export type ModelPickerScopeChoice<Value extends string> = {
  value: Value
  label: string
  title?: string
}

export type ModelPickerScope<Value extends string> = {
  value: Value
  options: readonly ModelPickerScopeChoice<Value>[]
  onPick(value: Value): void
}

const SEPARATORS = /[\s\-_./·]+/gu

function compact(value: string): string {
  return value.replace(/ /g, '')
}

export function normalizeModelSearch(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(SEPARATORS, ' ').trim()
}

function modelFields(model: ModelOption): string[] {
  const slash = model.ref.lastIndexOf('/')
  const id = slash >= 0 ? model.ref.slice(slash + 1) : model.ref
  return [
    model.name,
    ...(model.short ? [model.short] : []),
    model.ref,
    id,
    ...(model.group ? [model.group] : []),
    ...(model.provider ? [model.provider] : []),
    ...(model.account ? [model.account] : []),
    ...(model.accountIdentity ? [model.accountIdentity] : []),
    ...(typeof model.contextWindow === 'number' && model.contextWindow > 0
      ? [String(model.contextWindow)]
      : []),
    ...model.thinkingLevels.flatMap((level) => [level.id, level.label]),
  ]
}

export function modelMatchesQuery(model: ModelOption, query: string): boolean {
  const normalized = normalizeModelSearch(query)
  if (normalized === '') return true
  const tight = compact(normalized)
  return modelFields(model).some((field) => {
    const value = normalizeModelSearch(field)
    return value.includes(normalized) || compact(value).includes(tight)
  })
}

export function filterModelOptions(models: readonly ModelOption[], query: string): ModelOption[] {
  return models.filter((model) => modelMatchesQuery(model, query))
}

export type ModelPickerRow =
  | { kind: 'model'; model: ModelOption }
  | { kind: 'older'; group: string; count: number; open: boolean }

export function modelPickerRows(
  models: readonly ModelOption[],
  options: {
    query: string
    selected: string | null
    openGroups: ReadonlySet<string>
  },
): ModelPickerRow[] {
  if (normalizeModelSearch(options.query) !== '') {
    return filterModelOptions(models, options.query).map((model) => ({ kind: 'model', model }))
  }
  const rows = foldModelMenu(
    models.map((model) => ({ ...model, id: model.ref })),
    new Set(options.selected ? [options.selected] : []),
    options.openGroups,
  )
  return rows.map((row) => (row.kind === 'older' ? row : { kind: 'model', model: row.model }))
}

export function needsModelSetup(view: ControlsView | null): boolean {
  if (!view) return false
  return view.models.length === 0 || view.models.every((model) => model.unavailable !== null)
}
