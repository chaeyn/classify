import { METHODS, parse, type FeatureMissing, type TypesafeState } from '@chaeyn/classify-protocol'

export const TYPESAFE_CHANNELS = {
  get: 'typesafe:get',
  set: 'typesafe:set',
  test: 'typesafe:test',
  remove: 'typesafe:remove',
} as const

export type TypesafeResult =
  | { ok: true; value: TypesafeState }
  | { ok: false; code: 'refused' | 'offline' | 'failed'; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type TypesafeApi = {
  get(): Promise<TypesafeResult>
  set(apiKey: string): Promise<TypesafeResult>
  test(): Promise<TypesafeResult>
  remove(): Promise<TypesafeResult>
}

export function parseTypesafeKey(raw: unknown): string | null {
  const parsed = parse(METHODS['typesafe.set'].params, { apiKey: raw })
  return parsed.ok ? parsed.value.apiKey : null
}
