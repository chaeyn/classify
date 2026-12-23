import * as Y from 'yjs'
import type { FilterDef, SortDef, ViewDef } from './model'
import { isRecord } from '@chaeyn/classify-protocol'
import { replaceArray, replaceMap, setMapKey, toShared } from './yjson'

let dragging: string | null = null

export function setDragging(id: string | null): void {
  dragging = id
}

export function draggingRow(): string | null {
  return dragging
}

export function setRowProperty(doc: Y.Doc, key: string, value: unknown): void {
  doc.transact(() => {
    setMapKey(doc.getMap('props'), key, value)
  })
}

export function setViewFilters(
  doc: Y.Doc,
  viewId: string,
  filters: readonly FilterDef[],
  existing: readonly ViewDef[],
): void {
  setViewKey(
    doc,
    viewId,
    'filters',
    filters.map((filter) => filterRecord(filter)),
    existing,
  )
}

export function setViewSorts(
  doc: Y.Doc,
  viewId: string,
  sorts: readonly SortDef[],
  existing: readonly ViewDef[],
): void {
  setViewKey(
    doc,
    viewId,
    'sorts',
    sorts.map((sort) => ({ property: sort.property, direction: sort.direction })),
    existing,
  )
}

export function setViewProperties(
  doc: Y.Doc,
  viewId: string,
  properties: readonly string[],
  existing: readonly ViewDef[],
): void {
  setViewKey(doc, viewId, 'properties', [...properties], existing)
}

export function addView(doc: Y.Doc, view: ViewDef, existing: readonly ViewDef[]): void {
  doc.transact(() => {
    ensureViews(doc, existing)
    doc.getArray('views').push([toShared(viewRecord(view))])
  })
}

export function addProperty(
  doc: Y.Doc,
  id: string,
  definition: Record<string, unknown>,
  existing: Record<string, unknown> | null,
): void {
  doc.transact(() => {
    ensureSchema(doc, existing)
    setMapKey(doc.getMap('schema'), id, definition)
  })
}

export function removeProperty(
  doc: Y.Doc,
  id: string,
  existing: Record<string, unknown> | null,
): void {
  doc.transact(() => {
    ensureSchema(doc, existing)
    const map = doc.getMap('schema')
    if (map.has(id)) map.delete(id)
  })
}

export function addOption(
  doc: Y.Doc,
  propertyId: string,
  option: { id: string; name: string; color: string },
  existing: Record<string, unknown> | null,
): void {
  doc.transact(() => {
    ensureSchema(doc, existing)
    const property = doc.getMap('schema').get(propertyId)
    if (!(property instanceof Y.Map)) return
    const options = property.get('options')
    if (options instanceof Y.Array) options.push([toShared(option)])
    else property.set('options', toShared([option]))
  })
}

function setViewKey(
  doc: Y.Doc,
  viewId: string,
  key: string,
  value: readonly unknown[],
  existing: readonly ViewDef[],
): void {
  doc.transact(() => {
    ensureViews(doc, existing)
    const map = viewMap(doc, viewId)
    if (!map) return
    const current = map.get(key)
    if (current instanceof Y.Array) replaceArray(current, value)
    else map.set(key, toShared([...value]))
  })
}

function ensureViews(doc: Y.Doc, existing: readonly ViewDef[]): void {
  if (doc.share.has('views')) return
  replaceArray(
    doc.getArray('views'),
    existing.map((view) => viewRecord(view)),
  )
}

function ensureSchema(doc: Y.Doc, existing: Record<string, unknown> | null): void {
  if (doc.share.has('schema') || !existing) return
  replaceMap(doc.getMap('schema'), existing)
}

function viewMap(doc: Y.Doc, viewId: string): Y.Map<unknown> | null {
  if (!doc.share.has('views')) return null
  const views = doc.getArray<unknown>('views')
  for (let index = 0; index < views.length; index += 1) {
    const item = views.get(index)
    if (item instanceof Y.Map && item.get('id') === viewId) return item
  }
  return null
}

function viewRecord(view: ViewDef): Record<string, unknown> {
  const record: Record<string, unknown> = { id: view.id, name: view.name, type: view.type }
  if (view.filters.length > 0) record.filters = view.filters.map((filter) => filterRecord(filter))
  if (view.sorts.length > 0) {
    record.sorts = view.sorts.map((sort) => ({
      property: sort.property,
      direction: sort.direction,
    }))
  }
  if (view.properties) record.properties = [...view.properties]
  if (view.group) record.group = view.group
  return record
}

function filterRecord(filter: FilterDef): Record<string, unknown> {
  const record: Record<string, unknown> = { property: filter.property, operator: filter.operator }
  if (filter.value !== undefined) record.value = filter.value
  return record
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}
