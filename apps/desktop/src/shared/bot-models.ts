import {
  MODEL_APPLY_BOTS_MAX,
  MODEL_APPLY_CONVERSATIONS_MAX,
  type ChainEntry,
  type TaskModels,
  type TaskTierName,
} from '@chaeyn/classify-protocol'
import { isModelRef } from './model-chains'
import type { ModelOption } from './session-settings'

export type BotModelConversation = {
  id: string
  sessionKey: string
  kind: 'main' | 'team' | 'seat'
  model: string | null
  effort: string | null
}

export type BotModelSummary = {
  id: string
  name: string
  tier: TaskTierName | null
  primary: string | null
  effort: string | null
}

export type BotModelsView = {
  botId: string
  botName: string
  chain: ChainEntry[]
  tier: TaskTierName | null
  effort: string | null
  effective: { model: ChainEntry | null; effort: string | null }
  models: ModelOption[]
  accountModels: ModelOption[]
  modelsError: string | null
  modelsNotice: string | null
  tasks: TaskModels
  conversations: BotModelConversation[]
  bots: BotModelSummary[]
}

export type ModelApplyInput =
  | {
      scope: 'bots'
      ids: string[]
      model: string
      effort?: string | null
      keepFallbacks: boolean
      includesNewBotDefault: boolean
    }
  | {
      scope: 'overrides'
      conversations: string[]
      model: string | null
      effort?: string | null
    }
  | {
      scope: 'overrides'
      sessionKeys: string[]
      model: string | null
      effort?: string | null
    }

export type ModelApplyResult =
  | {
      ok: true
      scope: 'bots'
      bots: BotModelSummary[]
      changed: number
      tierCleared: number
    }
  | { ok: true; scope: 'overrides'; changed: number }
  | { ok: false; error: string; unavailable?: true }

export type BotModelsLoad =
  { ok: true; view: BotModelsView } | { ok: false; error: string; unavailable?: true }

export function entryKey(entry: ChainEntry): string {
  return `${entry.account ?? ''}\n${entry.model}`
}

export function tierChain(tasks: TaskModels, tier: TaskTierName): ChainEntry[] {
  const seen = new Set<string>()
  const entries = [...(tasks[tier].model === null ? [] : [tasks[tier].model]), ...tasks[tier].chain]
  const unique: ChainEntry[] = []
  for (const entry of entries) {
    const key = entryKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(entry)
  }
  return unique
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseIds(raw: unknown, max: number): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) return null
  if (raw.some((id) => typeof id !== 'string' || id.trim() === '')) return null
  const ids = raw as string[]
  return new Set(ids).size === ids.length ? ids : null
}

function parseEffort(
  raw: unknown,
): { ok: true; effort: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, effort: undefined }
  if (raw === null) return { ok: true, effort: null }
  if (typeof raw === 'string' && raw.length > 0 && raw.length <= 32) {
    return { ok: true, effort: raw }
  }
  return { ok: false }
}

export function parseModelApplyInput(
  raw: unknown,
): { ok: true; input: ModelApplyInput } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Invalid model change' }
  const effort = parseEffort(raw.effort)
  if (!effort.ok) return { ok: false, error: 'Invalid model change' }
  if (raw.scope === 'bots') {
    const ids = parseIds(raw.ids, MODEL_APPLY_BOTS_MAX)
    if (!ids || !isModelRef(raw.model)) return { ok: false, error: 'Invalid model change' }
    if (typeof raw.keepFallbacks !== 'boolean' || typeof raw.includesNewBotDefault !== 'boolean') {
      return { ok: false, error: 'Invalid model change' }
    }
    return {
      ok: true,
      input: {
        scope: 'bots',
        ids,
        model: raw.model,
        ...(effort.effort === undefined ? {} : { effort: effort.effort }),
        keepFallbacks: raw.keepFallbacks,
        includesNewBotDefault: raw.includesNewBotDefault,
      },
    }
  }
  if (raw.scope === 'overrides') {
    if (raw.model !== null && !isModelRef(raw.model)) {
      return { ok: false, error: 'Invalid model change' }
    }
    const model = raw.model === null ? null : raw.model
    const viaConversations = raw.conversations !== undefined
    const viaSessionKeys = raw.sessionKeys !== undefined
    if (viaConversations === viaSessionKeys) return { ok: false, error: 'Invalid model change' }
    if (viaConversations) {
      const conversations = parseIds(raw.conversations, MODEL_APPLY_CONVERSATIONS_MAX)
      if (!conversations) return { ok: false, error: 'Invalid model change' }
      return {
        ok: true,
        input: {
          scope: 'overrides',
          conversations,
          model,
          ...(effort.effort === undefined ? {} : { effort: effort.effort }),
        },
      }
    }
    const sessionKeys = parseIds(raw.sessionKeys, MODEL_APPLY_CONVERSATIONS_MAX)
    if (!sessionKeys) return { ok: false, error: 'Invalid model change' }
    return {
      ok: true,
      input: {
        scope: 'overrides',
        sessionKeys,
        model,
        ...(effort.effort === undefined ? {} : { effort: effort.effort }),
      },
    }
  }
  return { ok: false, error: 'Invalid model change' }
}
