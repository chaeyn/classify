import {
  chainEntry,
  parse,
  taskPatch,
  type Account,
  type ChainEntry,
  type TaskModels,
  type TaskPatch,
  type TaskTierName,
} from '@chaeyn/maru-protocol'
import { t, type MessageKey } from './i18n'
import { isModelOnlyRef, modelOnlyRef, parseModelRef } from './model-chains'

export const TASK_MODEL_CHANNELS = {
  snapshot: 'task-models:snapshot',
  update: 'task-models:update',
  updateImage: 'task-models:update-image',
  changed: 'task-models:changed',
} as const

function taskRow(
  tier: TaskTierName,
  title: MessageKey,
  description: MessageKey,
): { readonly tier: TaskTierName; readonly title: string; readonly description: string } {
  return {
    tier,
    get title() {
      return t(title)
    },
    get description() {
      return t(description)
    },
  }
}

export const TASK_ROWS: readonly {
  readonly tier: TaskTierName
  readonly title: string
  readonly description: string
}[] = [
  taskRow('default', 'models.defaultModel', 'models.task.default.description'),
  taskRow('fast', 'models.task.fast.title', 'models.task.fast.description'),
  taskRow('standard', 'models.task.standard.title', 'models.task.standard.description'),
  taskRow('deep', 'models.task.deep.title', 'models.task.deep.description'),
  taskRow('visual', 'models.task.visual.title', 'models.task.visual.description'),
]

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
  if (account.provider === 'anthropic') return 'providerClaude'
  if (account.provider === 'openai') return 'providerChatgpt'
  return 'providerApiKey'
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
