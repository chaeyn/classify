import { useEffect, useSyncExternalStore } from 'react'
import { featureMissingText, type TypesafeState } from '@chaeyn/classify-protocol'
import type { TypesafeApi, TypesafeResult } from '../../shared/typesafe'
import { isFake } from '../assistant/demoMode'

type FakeVariant = 'none' | 'set' | 'invalid' | 'outdated'

const CHECKED_AT = '2026-12-07T01:00:00.000Z'

function variantOf(value: string | null): FakeVariant {
  return value === 'set' || value === 'invalid' || value === 'outdated' ? value : 'none'
}

function createFakeTypesafe(variant: FakeVariant): TypesafeApi {
  if (variant === 'outdated') {
    const missing = { side: 'server', feature: 'typesafe.get' } as const
    const outdated = async (): Promise<TypesafeResult> => ({
      ok: false,
      code: 'outdated',
      error: featureMissingText(missing),
      missing,
    })
    return { get: outdated, set: outdated, test: outdated, remove: outdated }
  }
  let state: TypesafeState =
    variant === 'none'
      ? { status: 'none' }
      : variant === 'set'
        ? { status: 'set', last4: '7f3a', checkedAt: CHECKED_AT }
        : { status: 'invalid', last4: '7f3a' }
  const ok = (): TypesafeResult => ({ ok: true, value: state })
  return {
    get: async () => ok(),
    set: async (apiKey) => {
      if (apiKey.includes('wrong')) {
        return {
          ok: false,
          code: 'refused',
          error: 'TypeSafe refused the key: 401 invalid api key. Nothing was saved.',
        }
      }
      state = {
        status: 'set',
        ...(apiKey.length >= 12 ? { last4: apiKey.slice(-4) } : {}),
        checkedAt: new Date().toISOString(),
      }
      return ok()
    },
    test: async () => {
      if (state.status === 'none')
        return { ok: false, code: 'refused', error: 'no TypeSafe key is set' }
      return ok()
    },
    remove: async () => {
      state = { status: 'none' }
      return ok()
    },
  }
}

let fake: TypesafeApi | null = null

export function typesafeApi(): TypesafeApi | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (isFake(query.get('fake'))) {
    return (fake ??= createFakeTypesafe(variantOf(query.get('fakeTypesafe'))))
  }
  return window.classify?.typesafe ?? null
}

type Known = TypesafeState['status'] | null

let known: Known = null
let loading = false
const listeners = new Set<() => void>()

export function noteTypesafe(state: TypesafeState): void {
  if (known === state.status) return
  known = state.status
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTypesafeStatus(enabled: boolean): Known {
  const status = useSyncExternalStore(subscribe, () => known)
  useEffect(() => {
    if (!enabled || known !== null || loading) return
    const api = typesafeApi()
    if (!api) return
    loading = true
    void api.get().then((result) => {
      loading = false
      if (result.ok) noteTypesafe(result.value)
    })
  }, [enabled])
  return status
}
