import { isRecord } from '@chaeyn/classify-protocol'
import * as Y from 'yjs'

export function toShared(value: unknown): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (Array.isArray(value)) {
    const array = new Y.Array<unknown>()
    if (value.length > 0) array.push(value.map((item) => toShared(item)))
    return array
  }
  if (isRecord(value)) {
    const map = new Y.Map<unknown>()
    for (const [key, item] of Object.entries(value)) map.set(key, toShared(item))
    return map
  }
  return null
}

export function yToJson(value: unknown): unknown {
  if (value instanceof Y.Map) {
    const out: Record<string, unknown> = {}
    value.forEach((item: unknown, key: string) => {
      out[key] = yToJson(item)
    })
    return out
  }
  if (value instanceof Y.Array) {
    const out: unknown[] = []
    value.forEach((item: unknown) => {
      out.push(yToJson(item))
    })
    return out
  }
  if (value instanceof Y.Text) return value.toJSON()
  return value
}

export function readMap(doc: Y.Doc, name: string): unknown {
  if (!doc.share.has(name)) return null
  return yToJson(doc.getMap(name))
}

export function readArray(doc: Y.Doc, name: string): unknown {
  if (!doc.share.has(name)) return null
  return yToJson(doc.getArray(name))
}

export function replaceMap(map: Y.Map<unknown>, props: Record<string, unknown>): void {
  for (const key of [...map.keys()]) map.delete(key)
  for (const [key, item] of Object.entries(props)) map.set(key, toShared(item))
}

export function replaceArray(array: Y.Array<unknown>, items: readonly unknown[]): void {
  if (array.length > 0) array.delete(0, array.length)
  if (items.length === 0) return
  array.push(items.map((item) => toShared(item)))
}

export function setMapKey(map: Y.Map<unknown>, key: string, value: unknown): void {
  if (value === undefined) {
    if (map.has(key)) map.delete(key)
    return
  }
  map.set(key, toShared(value))
}
