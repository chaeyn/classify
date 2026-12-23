import type { DocumentRecord } from '@chaeyn/classify-protocol'

type SchemaField = {
  readonly key: string
  readonly label: string
}

export function propertyKey(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
  return slug || 'property'
}

function fieldLabel(key: string, def: unknown): string {
  if (def && typeof def === 'object' && 'name' in def) {
    const name = def.name
    if (typeof name === 'string' && name.trim() !== '') return name
  }
  return key
}

export function schemaFields(parent: DocumentRecord | null | undefined): SchemaField[] | null {
  if (!parent || parent.kind !== 'collection') return null
  const schema = parent.schema
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return null
  return Object.entries(schema).map(([key, def]) => ({ key, label: fieldLabel(key, def) }))
}

export function propertyText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  return JSON.stringify(value)
}
