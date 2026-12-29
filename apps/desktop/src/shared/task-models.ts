import {
  chainEntry,
  parse,
  taskPatch,
  type Account,
  type ChainEntry,
  type ModelPricing,
  type TaskModels,
  type TaskPatch,
} from '@chaeyn/classify-protocol'
import { isModelOnlyRef, modelOnlyRef, parseModelRef } from './model-chains'
import type { ModelOption } from './session-settings'

export const TASK_MODEL_CHANNELS = {
  snapshot: 'task-models:snapshot',
  update: 'task-models:update',
  updateImage: 'task-models:update-image',
  changed: 'task-models:changed',
} as const

export type TaskProviderIcon = 'providerClaude' | 'providerChatgpt' | 'providerApiKey'

export type TaskModelChoice = {
  account?: string
  model: string
  name: string
  efforts: string[]
  images: boolean
  icon: TaskProviderIcon
  accountLabel: string
  status?: 'current' | 'legacy'
  isNew?: boolean
  pricing?: ModelPricing | null
  tools?: boolean
  contextWindow?: number | null
  family?: string
  description?: string
  releasedAt?: string
}

export type TaskModelsView = {
  tasks: TaskModels
  choices: TaskModelChoice[]
  accountChoices: TaskModelChoice[]
  accounts: string[]
}

export type TaskModelsSnapshot =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'offline'; view: TaskModelsView | null }
  | { state: 'ready'; view: TaskModelsView }
  | { state: 'failed'; error: string }

export type TaskModelsResult = { ok: true } | { ok: false; error: string }

export type TaskModelsApi = {
  snapshot(): Promise<TaskModelsSnapshot>
  update(patch: TaskPatch): Promise<TaskModelsResult>
  updateImage(image: ChainEntry | null): Promise<TaskModelsResult>
  onChange(listener: (snapshot: TaskModelsSnapshot) => void): () => void
}

export function emptyTaskModels(): TaskModels {
  const tier = (followChat: boolean) => ({
    model: null,
    effort: null,
    chain: [],
    source: 'auto' as const,
    change: null,
    followChat,
  })
  return {
    default: tier(true),
    fast: tier(false),
    standard: tier(false),
    deep: tier(false),
    visual: tier(false),
    imageTool: false,
  }
}

export function taskMenuId(entry: { account?: string; model: string }): string {
  return entry.account ? `${entry.account}\t${entry.model}` : modelOnlyRef(entry.model)
}

export function parseTaskMenuId(id: string): { account?: string; model: string } | null {
  if (isModelOnlyRef(id)) return parseModelRef(id)
  const at = id.indexOf('\t')
  if (at <= 0 || at === id.length - 1) return null
  return { account: id.slice(0, at), model: id.slice(at + 1) }
}

export function taskProviderIcon(account: Account): TaskProviderIcon {
  if (account.kind === 'chatgpt') return 'providerChatgpt'
  if (account.kind === 'subscription') {
    if (account.engine === 'claude') return 'providerClaude'
    if (account.engine === 'codex') return 'providerChatgpt'
    return 'providerApiKey'
  }
  return 'providerApiKey'
}

export function taskChoiceRef(choice: TaskModelChoice): string {
  return choice.account ? `${choice.account}/${choice.model}` : modelOnlyRef(choice.model)
}

export function taskChoiceProvider(icon: TaskProviderIcon): string {
  if (icon === 'providerClaude') return 'claude'
  if (icon === 'providerChatgpt') return 'chatgpt'
  return 'openai-compatible'
}

export function taskChoiceModelOption(choice: TaskModelChoice): ModelOption {
  return {
    ref: taskChoiceRef(choice),
    name: choice.name,
    short: choice.name,
    unavailable: null,
    thinkingLevels: choice.efforts.map((id) => ({ id, label: id })),
    thinkingDefault: null,
    group: choice.accountLabel,
    provider: taskChoiceProvider(choice.icon),
    images: choice.images,
    ...(choice.status === undefined ? {} : { status: choice.status }),
    ...(choice.isNew === true ? { isNew: true } : {}),
    ...(choice.pricing === undefined ? {} : { pricing: choice.pricing }),
    ...(choice.tools === undefined ? {} : { tools: choice.tools }),
    ...(choice.contextWindow === undefined || choice.contextWindow === null
      ? {}
      : { contextWindow: choice.contextWindow }),
    ...(choice.family === undefined ? {} : { family: choice.family }),
    ...(choice.description === undefined ? {} : { description: choice.description }),
    ...(choice.releasedAt === undefined ? {} : { releasedAt: choice.releasedAt }),
  }
}

export function parseTaskPatch(raw: unknown): TaskPatch | null {
  const parsed = parse(taskPatch, raw)
  return parsed.ok ? parsed.value : null
}

export function parseTaskImage(raw: unknown): ChainEntry | null | undefined {
  if (raw === null) return null
  const parsed = parse(chainEntry, raw)
  return parsed.ok ? parsed.value : undefined
}
