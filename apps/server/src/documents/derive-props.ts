import { isRecord, stableJson } from "@chaeyn/classify-protocol";
import type * as Y from "yjs";
import { yjs } from "../lazy/yjs.js";

function toShared(value: unknown): unknown {
  const Y = yjs();
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    const array = new Y.Array<unknown>();
    array.push(value.map((item) => toShared(item)));
    return array;
  }
  if (isRecord(value)) {
    const map = new Y.Map<unknown>();
    for (const [key, item] of Object.entries(value)) map.set(key, toShared(item));
    return map;
  }
  return null;
}

export function yToJson(value: unknown): unknown {
  const Y = yjs();
  if (value instanceof Y.Map) {
    const out: Record<string, unknown> = {};
    value.forEach((item: unknown, key: string) => {
      out[key] = yToJson(item);
    });
    return out;
  }
  if (value instanceof Y.Array) {
    const out: unknown[] = [];
    value.forEach((item: unknown) => {
      out.push(yToJson(item));
    });
    return out;
  }
  if (value instanceof Y.Text) return value.toJSON();
  return value;
}

export function replaceProps(map: Y.Map<unknown>, props: Record<string, unknown>): void {
  for (const key of [...map.keys()]) map.delete(key);
  for (const [key, item] of Object.entries(props)) map.set(key, toShared(item));
}

export function setProp(map: Y.Map<unknown>, key: string, value: unknown): void {
  map.set(key, toShared(value));
}

export function replaceJsonArray(array: Y.Array<unknown>, items: readonly unknown[]): void {
  if (array.length > 0) array.delete(0, array.length);
  if (items.length === 0) return;
  array.push(items.map((item) => toShared(item)));
}

export function deriveProps(map: Y.Map<unknown>): string {
  return stableJson(yToJson(map));
}
