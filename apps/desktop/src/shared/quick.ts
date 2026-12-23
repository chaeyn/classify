import type { FeatureMissing } from '@chaeyn/classify-protocol'
import type { Message, Run } from './assistant'

export const QUICK_CHANNELS = {
  open: 'quick:open',
  send: 'quick:send',
  stop: 'quick:stop',
  retry: 'quick:retry',
  clear: 'quick:clear',
  continueInMain: 'quick:continue',
  event: 'quick:event',
} as const

export type QuickSession = {
  readonly bot: string
  readonly conversation: string
  readonly expiresAt: string
  readonly messages: readonly Message[]
  readonly run: Run | null
}

export type QuickResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false
      readonly code: 'outdated'
      readonly error: string
      readonly missing: FeatureMissing
    }
  | {
      readonly ok: false
      readonly code: 'offline' | 'not_found' | 'conflict' | 'failed'
      readonly error: string
    }

export type QuickEvent =
  | { readonly type: 'message'; readonly conversation: string; readonly message: Message }
  | { readonly type: 'run'; readonly conversation: string; readonly run: Run }
  | { readonly type: 'cleared'; readonly bot: string; readonly conversation: string }
  | {
      readonly type: 'replace'
      readonly conversation: string
      readonly messages: readonly Message[]
      readonly run: Run | null
    }

export type QuickApi = {
  open(bot: string): Promise<QuickResult<QuickSession>>
  send(
    conversation: string,
    text: string,
  ): Promise<QuickResult<{ readonly message: string; readonly turn: string }>>
  stop(conversation: string): Promise<QuickResult<void>>
  retry(conversation: string, turn: string): Promise<QuickResult<{ readonly turn: string }>>
  clear(bot: string): Promise<QuickResult<void>>
  continueInMain(
    conversation: string,
    message: string,
    id: string,
  ): Promise<QuickResult<{ readonly message: string; readonly turn: string }>>
  subscribe(listener: (event: QuickEvent) => void): () => void
}

export function nonEmptyId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}
