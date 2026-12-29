import { TASK_TIERS, type ChainEntry, type TaskTierName } from '@chaeyn/classify-protocol'
import { t } from './i18n'

const AUTO_MODEL_REF = '@auto/'

export function modelOnlyRef(model: string): string {
  return `${AUTO_MODEL_REF}${model}`
}

export function isModelOnlyRef(value: string): boolean {
  return value.startsWith(AUTO_MODEL_REF) && value.length > AUTO_MODEL_REF.length
}

export function formatModelRef(entry: ChainEntry): string {
  return entry.account === undefined ? modelOnlyRef(entry.model) : `${entry.account}/${entry.model}`
}

export function parseModelRef(ref: string): ChainEntry | null {
  if (isModelOnlyRef(ref)) return { model: ref.slice(AUTO_MODEL_REF.length) }
  const slash = ref.indexOf('/')
  if (slash <= 0 || slash === ref.length - 1) return null
  return { account: ref.slice(0, slash), model: ref.slice(slash + 1) }
}

export type ModelChain = {
  agentId: string
  name: string
  primary: string | null
  fallbacks: string[]
}

export type ModelChainsView =
  | {
      ok: true
      chains: ModelChain[]
      readOnlyReason: string | null
    }
  | { ok: false; error: string }

type NewBotModel = {
  ref: string
  name: string
  group?: string
  unavailable: string | null
}

export type NewBotModels = {
  options: NewBotModel[]
  suggested: string | null
}

export const NO_NEW_BOT_MODELS: NewBotModels = { options: [], suggested: null }

export type SaveModelChainInput = {
  agentId: string
  effort?: string | null
} & ({ primary: string; fallbacks: string[] } | { tier: TaskTierName })

export type SaveModelChainResult = { ok: true } | { ok: false; error: string }

export const MAX_FALLBACKS = 8

const MODEL_REF = /^[a-z0-9][a-z0-9._-]{0,63}\/\S{1,200}$/i

export function isModelRef(value: unknown): value is string {
  return typeof value === 'string' && (isModelOnlyRef(value) || MODEL_REF.test(value))
}

export function parseSaveModelChainInput(
  raw: unknown,
): { ok: true; input: SaveModelChainInput } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: t('models.chain.invalid') }
  }
  const { agentId, primary, fallbacks, effort, tier } = raw as Record<string, unknown>
  if (typeof agentId !== 'string' || agentId.trim() === '') {
    return { ok: false, error: t('models.chain.pickBot') }
  }
  if ('tier' in raw) {
    if (typeof tier !== 'string' || !(TASK_TIERS as readonly string[]).includes(tier)) {
      return { ok: false, error: t('models.chain.invalid') }
    }
    if ('primary' in raw || 'fallbacks' in raw) {
      return { ok: false, error: t('models.chain.invalid') }
    }
    const parsedEffort = parseEffort(effort)
    if (!parsedEffort.ok) return parsedEffort
    return {
      ok: true,
      input: {
        agentId,
        tier: tier as TaskTierName,
        ...(parsedEffort.effort === undefined ? {} : { effort: parsedEffort.effort }),
      },
    }
  }
  if (!isModelRef(primary)) return { ok: false, error: t('models.chain.pickPrimary') }
  const parsedEffort = parseEffort(effort)
  if (!parsedEffort.ok) return parsedEffort
  if (!Array.isArray(fallbacks) || !fallbacks.every(isModelRef)) {
    return { ok: false, error: t('models.chain.fallbackRef') }
  }
  if (fallbacks.length > MAX_FALLBACKS) {
    return { ok: false, error: t('models.chain.maxFallbacks', { count: MAX_FALLBACKS }) }
  }
  if (new Set(fallbacks).size !== fallbacks.length || fallbacks.includes(primary)) {
    return { ok: false, error: t('models.chain.duplicate') }
  }
  return {
    ok: true,
    input: {
      agentId,
      primary,
      fallbacks: [...fallbacks],
      ...(parsedEffort.effort === undefined ? {} : { effort: parsedEffort.effort }),
    },
  }
}

function parseEffort(
  effort: unknown,
): { ok: true; effort: string | null | undefined } | { ok: false; error: string } {
  if (effort === undefined) return { ok: true, effort: undefined }
  if (effort === null) return { ok: true, effort: null }
  if (typeof effort === 'string' && effort.length > 0 && effort.length <= 32) {
    return { ok: true, effort }
  }
  return { ok: false, error: t('models.chain.pickEffort') }
}
