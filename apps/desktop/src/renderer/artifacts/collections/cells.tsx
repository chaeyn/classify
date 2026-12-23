import { useState, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import { setRowProperty } from './edit'
import type { PropertyDef } from './model'
import { displayText, isReadOnly, presentValue, splitIds } from './model'
import { isRecord } from '@chaeyn/classify-protocol'
import { yToJson } from './yjson'
import { useT } from '../../i18n'
import './collections.css'

function PropertyControl({
  property,
  label,
  value,
  updated,
  invalid = false,
  onChange,
}: {
  property: PropertyDef
  label: string
  value: unknown
  updated: string
  invalid?: boolean
  onChange: (value: unknown) => void
}) {
  useT()
  const readOnly = isReadOnly(property.type)
  const commit = (next: unknown) => {
    if (!readOnly) onChange(next)
  }
  if (property.type === 'checkbox') {
    return (
      <input
        className="collection-input"
        type="checkbox"
        aria-label={label}
        aria-invalid={invalid || undefined}
        checked={value === true}
        disabled={readOnly}
        onChange={(event) => commit(event.target.checked)}
      />
    )
  }
  if (property.type === 'select') {
    return (
      <SelectControl
        label={label}
        property={property}
        value={value}
        invalid={invalid}
        onChange={commit}
      />
    )
  }
  if (property.type === 'multi_select') {
    return (
      <MultiControl
        label={label}
        property={property}
        value={value}
        invalid={invalid}
        onChange={commit}
      />
    )
  }
  if (property.type === 'date') {
    return <DateControl label={label} value={value} invalid={invalid} onChange={commit} />
  }
  if (property.type === 'number') {
    return <NumberControl label={label} value={value} invalid={invalid} onChange={commit} />
  }
  if (readOnly) {
    return (
      <input
        className="collection-input"
        aria-label={label}
        value={displayText(property, value, updated)}
        disabled
        readOnly
      />
    )
  }
  return (
    <input
      className="collection-input"
      type={inputType(property.type)}
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={textValue(property, value)}
      onChange={(event) => commit(parseText(property, event.target.value))}
    />
  )
}

export function RowProperties({
  doc,
  properties,
  updated,
}: {
  doc: Y.Doc
  properties: readonly PropertyDef[]
  updated: string
}) {
  const map = doc.getMap('props')
  const version = useMapVersion(map)
  return (
    <div className="documents-properties" data-props={version}>
      {properties.map((property) => {
        const presented = presentValue(yToJson(map.get(property.id)))
        return (
          <div key={property.id} className="documents-property">
            <span>{property.name}</span>
            <PropertyControl
              property={property}
              label={property.name}
              value={presented.value}
              updated={updated}
              invalid={presented.invalid}
              onChange={(next) => setRowProperty(doc, property.id, next)}
            />
          </div>
        )
      })}
    </div>
  )
}

export function CachedPropertyCell({
  property,
  label,
  value,
  updated,
  onCommit,
}: {
  property: PropertyDef
  label: string
  value: unknown
  updated: string
  onCommit: (value: unknown) => void
}) {
  const presented = presentValue(value)
  const [draft, setDraft] = useState<{ value: unknown } | null>(null)
  const shown = draft && !sameValue(draft.value, presented.value) ? draft.value : presented.value
  return (
    <PropertyControl
      property={property}
      label={label}
      value={shown}
      updated={updated}
      invalid={presented.invalid && draft === null}
      onChange={(next) => {
        setDraft({ value: next })
        onCommit(next)
      }}
    />
  )
}

function SelectControl({
  label,
  property,
  value,
  invalid,
  onChange,
}: {
  label: string
  property: PropertyDef
  value: unknown
  invalid: boolean
  onChange: (value: unknown) => void
}) {
  const current = typeof value === 'string' ? value : ''
  const known = property.options.some((option) => option.id === current)
  return (
    <select
      className="collection-input"
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={current}
      onChange={(event) => onChange(event.target.value === '' ? undefined : event.target.value)}
    >
      <option value="">-</option>
      {current !== '' && !known ? <option value={current}>{current}</option> : null}
      {property.options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </select>
  )
}

function MultiControl({
  label,
  property,
  value,
  invalid,
  onChange,
}: {
  label: string
  property: PropertyDef
  value: unknown
  invalid: boolean
  onChange: (value: unknown) => void
}) {
  const selected = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...selected, id] : selected.filter((item) => item !== id)
    onChange(next)
  }
  return (
    <div
      className="collection-checks"
      role="group"
      aria-label={label}
      data-invalid={invalid ? 'true' : undefined}
    >
      {property.options.map((option) => (
        <label key={option.id} className="collection-check">
          <input
            type="checkbox"
            aria-label={`${label} ${option.name}`}
            checked={selected.includes(option.id)}
            onChange={(event) => toggle(option.id, event.target.checked)}
          />
          <span data-color={option.color}>{option.name}</span>
        </label>
      ))}
    </div>
  )
}

function NumberControl({
  label,
  value,
  invalid,
  onChange,
}: {
  label: string
  value: unknown
  invalid: boolean
  onChange: (value: unknown) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const shown = text ?? numberText(value)
  return (
    <input
      className="collection-input"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={shown}
      onChange={(event) => {
        const next = event.target.value
        setText(next)
        if (next.trim() === '') {
          onChange(undefined)
          return
        }
        const parsed = Number(next)
        if (Number.isFinite(parsed)) onChange(parsed)
      }}
      onBlur={() => setText(null)}
    />
  )
}

function numberText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string') return value
  return ''
}

function DateControl({
  label,
  value,
  invalid,
  onChange,
}: {
  label: string
  value: unknown
  invalid: boolean
  onChange: (value: unknown) => void
}) {
  const t = useT()
  const start = isRecord(value) && typeof value.start === 'string' ? value.start : ''
  const end = isRecord(value) && typeof value.end === 'string' ? value.end : ''
  const commit = (nextStart: string, nextEnd: string) => {
    if (nextStart === '' && nextEnd === '') {
      onChange(undefined)
      return
    }
    onChange(nextEnd === '' ? { start: nextStart } : { start: nextStart, end: nextEnd })
  }
  return (
    <div className="collection-date">
      <input
        className="collection-input"
        type="date"
        aria-label={t('artifacts.date.start', { label })}
        aria-invalid={invalid || undefined}
        value={start}
        onChange={(event) => commit(event.target.value, end)}
      />
      <input
        className="collection-input"
        type="date"
        aria-label={t('artifacts.date.end', { label })}
        value={end}
        onChange={(event) => commit(start, event.target.value)}
      />
    </div>
  )
}

function useMapVersion(map: Y.Map<unknown>): string {
  return useSyncExternalStore(
    (listener) => {
      map.observe(listener)
      return () => map.unobserve(listener)
    },
    () => mapSnapshot(map),
    () => mapSnapshot(map),
  )
}

function mapSnapshot(map: Y.Map<unknown>): string {
  return JSON.stringify([...map.keys()].sort().map((key) => [key, yToJson(map.get(key))]))
}

function textValue(property: PropertyDef, value: unknown): string {
  if (property.type === 'number') {
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
  }
  if (property.type === 'relation' || property.type === 'files') {
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string').join(', ') : ''
  }
  return typeof value === 'string' ? value : ''
}

function parseText(property: PropertyDef, text: string): unknown {
  if (property.type === 'number') {
    if (text.trim() === '') return undefined
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  if (property.type === 'relation' || property.type === 'files') return splitIds(text)
  return text
}

function inputType(type: PropertyDef['type']): 'text' | 'url' | 'email' | 'tel' {
  if (type === 'url') return 'url'
  if (type === 'email') return 'email'
  if (type === 'phone') return 'tel'
  return 'text'
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}
