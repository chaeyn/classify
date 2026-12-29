import type { TaskModels, TaskPatch } from '@chaeyn/classify-protocol'
import { formatModelRef } from '../../shared/model-chains'
import {
  emptyTaskModels,
  type TaskModelChoice,
  type TaskModelsApi,
  type TaskModelsResult,
  type TaskModelsSnapshot,
  type TaskModelsView,
} from '../../shared/task-models'

const CHOICES: TaskModelChoice[] = [
  {
    model: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    efforts: ['low', 'medium', 'high'],
    images: true,
    icon: 'providerChatgpt',
    accountLabel: 'ChatGPT',
    status: 'current',
    isNew: true,
    contextWindow: 200000,
    pricing: { input: 2, output: 10 },
    tools: true,
    family: 'gpt',
    description: 'Everyday model for chats and apps.',
    releasedAt: '2026-11-15T00:00:00.000Z',
  },
  {
    model: 'claude-sonnet',
    name: 'Claude Sonnet',
    efforts: ['low', 'medium', 'high'],
    images: true,
    icon: 'providerClaude',
    accountLabel: 'Claude',
    status: 'current',
    contextWindow: 200000,
    pricing: { input: 3, output: 15 },
    tools: true,
    family: 'claude',
    description: 'Balanced model for coding and writing.',
    releasedAt: '2026-10-01T00:00:00.000Z',
  },
  {
    model: 'gemini-4-neon-high',
    name: 'Gemini 4 Neon (High)',
    efforts: ['low', 'medium', 'high'],
    images: true,
    icon: 'providerApiKey',
    accountLabel: 'Antigravity',
    status: 'current',
  },
  {
    model: 'grok-4.7',
    name: 'Grok 4.7',
    efforts: ['low', 'medium', 'high'],
    images: false,
    icon: 'providerApiKey',
    accountLabel: 'Grok Build',
    status: 'current',
  },
]

const ACCOUNTS = ['acct-chatgpt', 'acct-claude']

type FakeTaskModelsVariant = 'ready' | 'manual' | 'offline' | 'failed' | 'loading' | 'off'

function autoDefault(): TaskModels['default'] {
  return {
    model: { model: 'claude-sonnet' },
    effort: 'medium',
    chain: [],
    source: 'auto',
    change: null,
    followChat: true,
  }
}

function initialTasks(variant: FakeTaskModelsVariant): TaskModels {
  const tasks = emptyTaskModels()
  if (variant === 'manual') {
    return {
      ...tasks,
      default: {
        ...autoDefault(),
        model: { model: 'gpt-6.2-sol' },
        effort: 'high',
        source: 'manual',
      },
    }
  }
  return { ...tasks, default: autoDefault() }
}

function closestEffort(model: string): string | null {
  const choice = CHOICES.find((candidate) => candidate.model === model)
  if (!choice || choice.efforts.length === 0) return null
  if (choice.efforts.includes('medium')) return 'medium'
  return choice.efforts[0] ?? null
}

function viewOf(tasks: TaskModels): TaskModelsView {
  return { tasks, choices: CHOICES, accountChoices: CHOICES, accounts: ACCOUNTS }
}

export type FakeTaskModels = {
  api: TaskModelsApi
  currentDefaultRef(): string | null
}

export function createFakeTaskModels(rawVariant?: string | null): FakeTaskModels {
  const variant: FakeTaskModelsVariant = (
    ['ready', 'manual', 'offline', 'failed', 'loading', 'off'] as const
  ).includes(rawVariant as FakeTaskModelsVariant)
    ? (rawVariant as FakeTaskModelsVariant)
    : 'ready'
  let tasks = initialTasks(variant)
  const online = variant === 'ready' || variant === 'manual'
  const listeners = new Set<(snapshot: TaskModelsSnapshot) => void>()
  const snapshot = (): TaskModelsSnapshot => {
    if (variant === 'off') return { state: 'off' }
    if (variant === 'loading') return { state: 'loading' }
    if (variant === 'failed') return { state: 'failed', error: 'Classify Server did not answer.' }
    if (variant === 'offline' || !online) return { state: 'offline', view: viewOf(tasks) }
    return { state: 'ready', view: viewOf(tasks) }
  }
  const emit = () => {
    const next = snapshot()
    for (const listener of listeners) listener(next)
  }
  const update = async (patch: TaskPatch): Promise<TaskModelsResult> => {
    if (!online) return { ok: false, error: 'Classify Server is not connected.' }
    if (patch.tier !== 'default') return { ok: true }
    if (patch.reset === true) {
      tasks = { ...tasks, default: autoDefault() }
      emit()
      return { ok: true }
    }
    let next = tasks.default
    let manual = false
    if (patch.model !== undefined) {
      if (patch.model === null) {
        next = {
          ...next,
          model: null,
          effort: patch.effort === undefined ? null : patch.effort,
        }
      } else {
        next = {
          ...next,
          model: patch.model,
          effort: patch.effort === undefined ? closestEffort(patch.model.model) : patch.effort,
        }
      }
      manual = true
    } else if (patch.effort !== undefined) {
      next = { ...next, effort: patch.effort }
      manual = true
    }
    if (manual) {
      next = { ...next, source: 'manual', change: null }
      tasks = { ...tasks, default: next }
      emit()
    }
    return { ok: true }
  }
  const api: TaskModelsApi = {
    snapshot: async () => snapshot(),
    update,
    updateImage: async () => ({ ok: true }),
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return {
    api,
    currentDefaultRef: () =>
      tasks.default.model === null ? null : formatModelRef(tasks.default.model),
  }
}
