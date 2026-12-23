import { FILTER_OPERATORS, isRecord, stableJson } from '@chaeyn/classify-protocol'
import { t } from '../../i18n'

export const PROPERTY_TYPES = [
  'text',
  'number',
  'select',
  'multi_select',
  'date',
  'checkbox',
  'url',
  'email',
  'phone',
  'relation',
  'files',
  'created',
  'updated',
  'snapshot',
] as const

export type PropertyType = (typeof PROPERTY_TYPES)[number]
export type FilterOperator = (typeof FILTER_OPERATORS)[number]

export const ROW_HEIGHT = 40

type OptionDef = {
  readonly id: string
  readonly name: string
  readonly color: string
}

export type PropertyDef = {
  readonly id: string
  readonly type: PropertyType
  readonly name: string
  readonly options: readonly OptionDef[]
  readonly origin: string | null
}

export type FilterDef = {
  readonly property: string
  readonly operator: FilterOperator
  readonly value?: unknown
}

export type SortDef = {
  readonly property: string
  readonly direction: 'asc' | 'desc'
}

export type ViewDef = {
  readonly id: string
  readonly name: string
  readonly type: 'table' | 'board' | 'list'
  readonly filters: readonly FilterDef[]
  readonly sorts: readonly SortDef[]
  readonly properties: readonly string[] | null
  readonly group: string | null
}

export type CollectionRow = {
  readonly id: string
  readonly title: string
  readonly position: string
  readonly props: unknown
  readonly updated: string
}

type BoardColumn = {
  readonly id: string
  readonly name: string
  readonly value: string | null
  readonly rows: readonly CollectionRow[]
}

const CONTAINS_TEXT = new Set<PropertyType>(['text', 'url', 'email', 'phone'])
const EMPTY_TEXT = new Set<PropertyType>(['text', 'url', 'email', 'phone', 'select'])
const LIST_TYPES = new Set<PropertyType>(['multi_select', 'relation', 'files'])
const ORDER_TYPES = new Set<PropertyType>([
  'number',
  'date',
  'text',
  'url',
  'email',
  'phone',
  'snapshot',
  'created',
  'updated',
])

function isPropertyType(value: unknown): value is PropertyType {
  return typeof value === 'string' && (PROPERTY_TYPES as readonly string[]).includes(value)
}

export function isReadOnly(type: PropertyType): boolean {
  return type === 'created' || type === 'updated' || type === 'snapshot'
}

function propertyId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, '_$1')
    .slice(0, 64)
  return slug || 'property'
}

export function freshId(name: string, taken: readonly string[]): string {
  const base = propertyId(name)
  if (!taken.includes(base)) return base
  let index = 2
  while (taken.includes(`${base}_${String(index)}`)) index += 1
  return `${base}_${String(index)}`
}

export function parseSchema(raw: unknown): PropertyDef[] {
  if (!isRecord(raw)) return []
  const properties: PropertyDef[] = []
  for (const [id, value] of Object.entries(raw)) {
    const property = parseProperty(id, value)
    if (property) properties.push(property)
  }
  return properties
}

export function parseViews(raw: unknown): ViewDef[] {
  if (!Array.isArray(raw)) return []
  const views: ViewDef[] = []
  for (const item of raw) {
    const view = parseView(item)
    if (view) views.push(view)
  }
  return views
}

export function operatorsFor(type: PropertyType): FilterOperator[] {
  return FILTER_OPERATORS.filter((operator) => supports(type, operator))
}

export function visibleProperties(
  properties: readonly PropertyDef[],
  view: ViewDef | null,
): PropertyDef[] {
  if (!view || view.properties === null) return [...properties]
  const byId = new Map(properties.map((property) => [property.id, property]))
  const listed: PropertyDef[] = []
  for (const id of view.properties) {
    const property = byId.get(id)
    if (property) listed.push(property)
  }
  return listed
}

export function queryRows(
  rows: readonly CollectionRow[],
  properties: readonly PropertyDef[],
  view: ViewDef | null,
): CollectionRow[] {
  const filters = view?.filters ?? []
  const matched = rows.filter((row) =>
    filters.every((filter) => matchesFilter(properties, row, filter)),
  )
  return sortRows(matched, properties, view?.sorts ?? [])
}

export function boardColumns(property: PropertyDef, rows: readonly CollectionRow[]): BoardColumn[] {
  const columns = new Map<string, CollectionRow[]>()
  for (const option of property.options) columns.set(option.id, [])
  const none: CollectionRow[] = []
  for (const row of rows) {
    const value = rawProp(row.props, property.id)
    const list = typeof value === 'string' ? columns.get(value) : undefined
    if (list) list.push(row)
    else none.push(row)
  }
  const grouped: BoardColumn[] = property.options.map((option) => ({
    id: option.id,
    name: option.name,
    value: option.id,
    rows: columns.get(option.id) ?? [],
  }))
  grouped.push({ id: 'none', name: t('artifacts.board.none'), value: null, rows: none })
  return grouped
}

export function visibleRange(
  scrollTop: number,
  viewport: number,
  count: number,
  rowHeight = ROW_HEIGHT,
  overscan = 6,
): { start: number; end: number } {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 }
  const height = viewport > 0 ? viewport : rowHeight
  const raw = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const over = Math.max(0, overscan)
  const start = Math.max(0, Math.min(raw, count - 1) - over)
  const visible = Math.ceil(height / rowHeight) + over * 2
  return { start, end: Math.min(count, start + visible) }
}

export function propsFromFilters(
  properties: readonly PropertyDef[],
  filters: readonly FilterDef[],
): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  for (const filter of filters) {
    if (filter.operator !== 'eq' || filter.value === undefined) continue
    const property = properties.find((item) => item.id === filter.property)
    if (!property || isReadOnly(property.type)) continue
    const stored = storedFromFilter(property, filter.value)
    if (stored !== undefined) props[property.id] = stored
  }
  return props
}

export function presentValue(value: unknown): { invalid: boolean; value: unknown } {
  if (isRecord(value) && value.invalid === true && Object.hasOwn(value, 'value')) {
    return { invalid: true, value: value.value }
  }
  return { invalid: false, value }
}

export function displayText(property: PropertyDef, value: unknown, updated: string): string {
  if (property.type === 'updated') return updated
  if (property.type === 'created') return ''
  if (property.type === 'snapshot') return snapshotText(value)
  const raw = presentValue(value).value
  if (property.type === 'checkbox') {
    return raw === true ? t('common.yes') : raw === false ? t('common.no') : ''
  }
  if (property.type === 'select') {
    if (typeof raw !== 'string' || raw === '') return ''
    return property.options.find((option) => option.id === raw)?.name ?? raw
  }
  if (property.type === 'multi_select') {
    if (!Array.isArray(raw)) return ''
    return raw
      .map((id) =>
        typeof id === 'string'
          ? (property.options.find((option) => option.id === id)?.name ?? id)
          : '',
      )
      .filter((name) => name !== '')
      .join(', ')
  }
  if (property.type === 'date') {
    if (!isRecord(raw) || typeof raw.start !== 'string') return ''
    return typeof raw.end === 'string' && raw.end !== '' ? `${raw.start} - ${raw.end}` : raw.start
  }
  if (Array.isArray(raw)) return raw.filter((item) => typeof item === 'string').join(', ')
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  return ''
}

export function splitIds(value: string): string[] {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

function parseProperty(id: string, value: unknown): PropertyDef | null {
  if (!isRecord(value) || !isPropertyType(value.type)) return null
  const origin = typeof value.origin === 'string' && value.origin.length > 0 ? value.origin : null
  return {
    id,
    type: value.type,
    name: typeof value.name === 'string' && value.name.trim() !== '' ? value.name : id,
    options: parseOptions(value.options),
    origin,
  }
}

function parseOptions(value: unknown): OptionDef[] {
  if (!Array.isArray(value)) return []
  const options: OptionDef[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) continue
    if (options.some((option) => option.id === item.id)) continue
    options.push({
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name : item.id,
      color: typeof item.color === 'string' ? item.color : 'gray',
    })
  }
  return options
}

function parseView(value: unknown): ViewDef | null {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length === 0) return null
  if (typeof value.name !== 'string' || value.name.length === 0) return null
  if (value.type !== 'table' && value.type !== 'board' && value.type !== 'list') return null
  return {
    id: value.id,
    name: value.name,
    type: value.type,
    filters: parseFilters(value.filters),
    sorts: parseSorts(value.sorts),
    properties: parseProperties(value.properties),
    group: typeof value.group === 'string' && value.group.length > 0 ? value.group : null,
  }
}

function parseProperties(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function parseFilters(value: unknown): FilterDef[] {
  if (!Array.isArray(value)) return []
  const filters: FilterDef[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.property !== 'string' || typeof item.operator !== 'string') {
      continue
    }
    if (!isOperator(item.operator)) continue
    if (!Object.hasOwn(item, 'value')) {
      filters.push({ property: item.property, operator: item.operator })
      continue
    }
    filters.push({ property: item.property, operator: item.operator, value: item.value })
  }
  return filters
}

function parseSorts(value: unknown): SortDef[] {
  if (!Array.isArray(value)) return []
  const sorts: SortDef[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.property !== 'string') continue
    if (item.direction !== 'asc' && item.direction !== 'desc') continue
    sorts.push({ property: item.property, direction: item.direction })
  }
  return sorts
}

function isOperator(value: string): value is FilterOperator {
  return (FILTER_OPERATORS as readonly string[]).includes(value)
}

function supports(type: PropertyType, operator: FilterOperator): boolean {
  if (
    operator === 'eq' ||
    operator === 'ne' ||
    operator === 'is_empty' ||
    operator === 'is_not_empty'
  ) {
    return true
  }
  if (operator === 'contains') return CONTAINS_TEXT.has(type) || LIST_TYPES.has(type)
  return ORDER_TYPES.has(type)
}

function matchesFilter(
  properties: readonly PropertyDef[],
  row: CollectionRow,
  filter: FilterDef,
): boolean {
  const property = properties.find((item) => item.id === filter.property)
  if (!property || !supports(property.type, filter.operator)) return true
  if (filter.operator === 'is_empty') return isEmpty(property, row)
  if (filter.operator === 'is_not_empty') return !isEmpty(property, row)
  if (filter.value === undefined) return true
  if (filter.operator === 'contains') return contains(property, row, filter.value)
  const left = compareValue(property, row)
  const right = bind(property, filter.operator, filter.value)
  if (right === undefined) return true
  if (filter.operator === 'eq') return left !== null && left === right
  if (filter.operator === 'ne') return left === null || left !== right
  if (left === null) return false
  const order = compareScalar(left, right)
  if (filter.operator === 'gt') return order > 0
  if (filter.operator === 'gte') return order >= 0
  if (filter.operator === 'lt') return order < 0
  return order <= 0
}

function sortRows(
  rows: readonly CollectionRow[],
  properties: readonly PropertyDef[],
  sorts: readonly SortDef[],
): CollectionRow[] {
  return [...rows].sort((left, right) => compareRows(left, right, properties, sorts))
}

function compareScalar(left: string | number, right: string | number): number {
  if (typeof left === 'number' && typeof right === 'number') {
    if (left === right) return 0
    return left < right ? -1 : 1
  }
  const a = String(left)
  const b = String(right)
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function compareRows(
  left: CollectionRow,
  right: CollectionRow,
  properties: readonly PropertyDef[],
  sorts: readonly SortDef[],
): number {
  for (const sort of sorts) {
    const property = properties.find((item) => item.id === sort.property)
    if (!property) continue
    const a = sortKey(property, left)
    const b = sortKey(property, right)
    if (a.empty !== b.empty) return a.empty ? -1 : 1
    if (a.empty) continue
    const order = compareScalar(a.value, b.value)
    if (order !== 0) return sort.direction === 'desc' ? -order : order
  }
  if (left.position < right.position) return -1
  if (left.position > right.position) return 1
  if (left.id < right.id) return -1
  if (left.id > right.id) return 1
  return 0
}

function sortKey(
  property: PropertyDef,
  row: CollectionRow,
): { empty: true; value: 0 } | { empty: false; value: string | number } {
  if (property.type === 'select') {
    const raw = rawProp(row.props, property.id)
    if (typeof raw !== 'string') return { empty: true, value: 0 }
    const index = property.options.findIndex((option) => option.id === raw)
    if (index < 0) return { empty: true, value: 0 }
    return { empty: false, value: index }
  }
  const value = compareValue(property, row)
  if (value === null) return { empty: true, value: 0 }
  return { empty: false, value }
}

function compareValue(property: PropertyDef, row: CollectionRow): string | number | null {
  if (property.type === 'created') return null
  if (property.type === 'updated') return row.updated
  const raw = rawProp(row.props, property.id)
  if (raw === null) return null
  if (property.type === 'date') {
    return isRecord(raw) && typeof raw.start === 'string' ? raw.start : null
  }
  if (property.type === 'snapshot') {
    if (isRecord(raw) && Object.hasOwn(raw, 'value')) return extracted(raw.value)
    return extracted(raw)
  }
  if (property.type === 'select') return typeof raw === 'string' ? raw : null
  return extracted(raw)
}

function extracted(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  return stableJson(value)
}

function bind(
  property: PropertyDef,
  operator: FilterOperator,
  value: unknown,
): string | number | undefined {
  if (property.type === 'checkbox') {
    if (typeof value !== 'boolean') return undefined
    return value ? 1 : 0
  }
  if (property.type === 'number' || (property.type === 'snapshot' && operator !== 'contains')) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (property.type === 'snapshot' && typeof value === 'string') return value
    return undefined
  }
  if (property.type === 'date') {
    if (typeof value === 'string') return value
    if (isRecord(value) && typeof value.start === 'string') return value.start
    return undefined
  }
  if (LIST_TYPES.has(property.type)) {
    if (operator === 'contains') return typeof value === 'string' ? value : undefined
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return undefined
    return stableJson(value)
  }
  if (typeof value !== 'string') return undefined
  return value
}

function contains(property: PropertyDef, row: CollectionRow, value: unknown): boolean {
  if (typeof value !== 'string') return false
  if (LIST_TYPES.has(property.type)) {
    const raw = rawProp(row.props, property.id)
    return Array.isArray(raw) && raw.some((item) => item === value)
  }
  const left = compareValue(property, row)
  return typeof left === 'string' && left.includes(value)
}

function isEmpty(property: PropertyDef, row: CollectionRow): boolean {
  if (property.type === 'created' || property.type === 'updated') return false
  const raw = rawProp(row.props, property.id)
  if (EMPTY_TEXT.has(property.type)) return raw === null || raw === ''
  if (LIST_TYPES.has(property.type)) {
    return raw === null || (Array.isArray(raw) && raw.length === 0)
  }
  if (property.type === 'date') {
    return !(isRecord(raw) && typeof raw.start === 'string' && raw.start !== '')
  }
  return raw === null
}

function rawProp(props: unknown, id: string): unknown {
  if (!isRecord(props) || !Object.hasOwn(props, id)) return null
  const value = props[id]
  return value === undefined ? null : value
}

function storedFromFilter(property: PropertyDef, value: unknown): unknown {
  if (property.type === 'checkbox') return typeof value === 'boolean' ? value : undefined
  if (property.type === 'number') {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  if (property.type === 'date') {
    if (typeof value === 'string') return { start: value }
    if (isRecord(value) && typeof value.start === 'string') {
      return typeof value.end === 'string'
        ? { start: value.start, end: value.end }
        : { start: value.start }
    }
    return undefined
  }
  if (LIST_TYPES.has(property.type)) {
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value
    return undefined
  }
  if (typeof value === 'string') return value
  return undefined
}

function snapshotText(value: unknown): string {
  const raw = isRecord(value) && Object.hasOwn(value, 'value') ? value.value : value
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  if (raw === null || raw === undefined) return ''
  return stableJson(raw)
}
