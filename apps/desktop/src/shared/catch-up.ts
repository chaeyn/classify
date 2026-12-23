import type { CatchUp, FeatureMissing } from '@chaeyn/classify-protocol'

export const CATCH_UP_CHANNELS = {
  get: 'catch-up:get',
  dismiss: 'catch-up:dismiss',
} as const

export type CatchUpResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'offline' | 'failed'; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type CatchUpApi = {
  get(
    sessionKey: string,
    after: number,
    awayMinutes: number,
  ): Promise<CatchUpResult<CatchUp | null>>
  dismiss(sessionKey: string, after: number): Promise<CatchUpResult<null>>
}

export function parseCatchUpTarget(
  sessionKey: unknown,
  after: unknown,
): { sessionKey: string; after: number } | null {
  if (typeof sessionKey !== 'string' || sessionKey.length === 0 || sessionKey.length > 400)
    return null
  return isCount(after) ? { sessionKey, after } : null
}

export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
