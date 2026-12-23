import type { FeatureMissing, Soul, SoulChange } from '@chaeyn/classify-protocol'

export const SOUL_CHANNELS = {
  get: 'soul:get',
  revert: 'soul:revert',
  resolve: 'soul:resolve',
} as const

export type SoulView = { soul: Soul; changes: readonly SoulChange[] }

export type SoulDecision = 'approve' | 'deny'

export type SoulResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'conflict' | 'not_found' | 'offline' | 'failed'; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type SoulApi = {
  get(bot: string): Promise<SoulResult<SoulView>>
  revert(bot: string, change: string): Promise<SoulResult<SoulChange>>
  resolve(bot: string, change: string, decision: SoulDecision): Promise<SoulResult<SoulChange>>
}

export function parseSoulTarget(
  bot: unknown,
  change: unknown,
): { bot: string; change: string } | null {
  const valid = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 200
  return valid(bot) && valid(change) ? { bot, change } : null
}
