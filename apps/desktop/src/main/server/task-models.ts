import { randomUUID } from 'node:crypto'
import type {
  Account,
  ChainEntry,
  EventFrame,
  ModelInfo,
  ModelList,
  TaskModels,
  TaskPatch,
} from '@chaeyn/classify-protocol'
import { displayModelName } from '../../shared/chat-default'
import { pickerGroupOf } from '../../shared/provider-rows'
import { accountKindOrder } from '../../shared/subscriptions'
import {
  emptyTaskModels,
  taskProviderIcon,
  type TaskModelChoice,
  type TaskModelsResult,
  type TaskModelsSnapshot,
  type TaskModelsView,
} from '../../shared/task-models'
import type { ServerSettingsSource } from './settings'

export type TaskModelsService = {
  snapshot(): TaskModelsSnapshot
  update(patch: TaskPatch): Promise<TaskModelsResult>
  updateImage(image: ChainEntry | null): Promise<TaskModelsResult>
  onChange(listener: (snapshot: TaskModelsSnapshot) => void): () => void
  stop(): void
}

type TaskModelsServiceDeps = {
  source: ServerSettingsSource
  newId?: () => string
  log?: (message: string) => void
  modelOnly?: () => boolean
}

type Cache = {
  tasks: TaskModels
  accounts: Map<string, Account>
  lists: Map<string, ModelList>
  loaded: boolean
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const USABLE = new Set<Account['status']>(['ok', 'signed-in', 'unknown', 'usage-limit-reached'])

type ChoiceMetadata = Pick<
  TaskModelChoice,
  'pricing' | 'tools' | 'contextWindow' | 'family' | 'description' | 'releasedAt'
>

function choiceMetadata(model: ModelInfo): ChoiceMetadata {
  return {
    ...(model.pricing === undefined ? {} : { pricing: model.pricing }),
    ...(model.tools === undefined ? {} : { tools: model.tools }),
    ...(model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
    ...(model.family === undefined ? {} : { family: model.family }),
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.releasedAt === undefined ? {} : { releasedAt: model.releasedAt }),
  }
}

function mergeChoiceMetadata(target: ChoiceMetadata, model: ModelInfo): void {
  if (model.pricing !== undefined) target.pricing = model.pricing
  if (model.tools !== undefined) target.tools = model.tools
  if (model.contextWindow !== null) target.contextWindow = model.contextWindow
  if (model.family !== undefined) target.family = model.family
  if (model.description !== undefined) target.description = model.description
  if (model.releasedAt !== undefined) target.releasedAt = model.releasedAt
}

function accountChoicesOf(cache: Cache): TaskModelChoice[] {
  const choices: TaskModelChoice[] = []
  for (const account of cache.accounts.values()) {
    if (!USABLE.has(account.status)) continue
    const list = cache.lists.get(account.id)
    if (!list) continue
    for (const model of list.models) {
      choices.push({
        account: account.id,
        model: model.id,
        name: displayModelName(model.name ?? model.label ?? model.id),
        efforts: [...model.efforts],
        images: model.images,
        icon: taskProviderIcon(account),
        accountLabel: account.label,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
        ...choiceMetadata(model),
      })
    }
  }
  choices.sort(
    (left, right) =>
      left.accountLabel.localeCompare(right.accountLabel) ||
      left.name.localeCompare(right.name) ||
      left.model.localeCompare(right.model),
  )
  return choices
}

function choicesOf(cache: Cache): TaskModelChoice[] {
  const accounts = [...cache.accounts.values()].sort(
    (left, right) =>
      accountKindOrder(left) - accountKindOrder(right) ||
      left.label.localeCompare(right.label) ||
      left.id.localeCompare(right.id),
  )
  const byModel = new Map<string, TaskModelChoice>()
  for (const account of accounts) {
    if (!USABLE.has(account.status)) continue
    const list = cache.lists.get(account.id)
    if (!list) continue
    const group = pickerGroupOf(account)
    for (const model of list.models) {
      const existing = byModel.get(model.id)
      if (existing) {
        const known = new Set(existing.efforts)
        for (const effort of model.efforts) {
          if (known.has(effort)) continue
          existing.efforts.push(effort)
        }
        if (model.images) existing.images = true
        if (model.isNew === true) existing.isNew = true
        mergeChoiceMetadata(existing, model)
        continue
      }
      byModel.set(model.id, {
        model: model.id,
        name: displayModelName(model.name ?? model.label ?? model.id),
        efforts: [...model.efforts],
        images: model.images,
        icon: taskProviderIcon(account),
        accountLabel: group.title,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
        ...choiceMetadata(model),
      })
    }
  }
  const choices = [...byModel.values()]
  choices.sort(
    (left, right) =>
      left.accountLabel.localeCompare(right.accountLabel) ||
      left.name.localeCompare(right.name) ||
      left.model.localeCompare(right.model),
  )
  return choices
}

function viewOf(cache: Cache, modelOnly: boolean): TaskModelsView {
  const accountChoices = accountChoicesOf(cache)
  return {
    tasks: cache.tasks,
    choices: modelOnly ? choicesOf(cache) : accountChoices,
    accountChoices,
    accounts: [...cache.accounts.keys()].sort(),
  }
}

export function createTaskModelsService(deps: TaskModelsServiceDeps): TaskModelsService {
  const { source } = deps
  const newKey = deps.newId ?? randomUUID
  const listeners = new Set<(snapshot: TaskModelsSnapshot) => void>()
  const cache: Cache = {
    tasks: emptyTaskModels(),
    accounts: new Map(),
    lists: new Map(),
    loaded: false,
  }
  let error: string | null = null
  let loading = false
  let generation = 0

  const modelOnly = () => deps.modelOnly?.() !== false
  const snapshot = (): TaskModelsSnapshot => {
    if (source.url() === null) return { state: 'off' }
    const view = cache.loaded ? viewOf(cache, modelOnly()) : null
    if (!source.isConnected()) return { state: 'offline', view }
    if (view) return { state: 'ready', view }
    if (error !== null && !loading) return { state: 'failed', error }
    return { state: 'loading' }
  }

  let last = JSON.stringify(snapshot())

  const emit = () => {
    const next = snapshot()
    const text = JSON.stringify(next)
    if (text === last) return
    last = text
    for (const listener of listeners) listener(next)
  }

  const applySettings = (tasks: TaskModels | undefined) => {
    if (tasks) cache.tasks = tasks
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    loading = true
    emit()
    try {
      const [settings, models, accounts] = await Promise.all([
        source.call('settings.get', {}),
        source.call('model.list', {}),
        source.call('account.list', {}),
      ])
      if (run !== generation) return
      loading = false
      cache.loaded = true
      cache.tasks = settings.tasks ?? emptyTaskModels()
      cache.accounts = new Map(accounts.accounts.map((account) => [account.id, account]))
      cache.lists = new Map(models.accounts.map((list) => [list.account, list]))
      error = null
      emit()
    } catch (failure) {
      if (run !== generation) return
      loading = false
      error = errorText(failure)
      deps.log?.(`task models failed: ${error}`)
      emit()
    }
  }

  let connected = false

  const handleStatus = () => {
    if (source.url() === null) {
      generation += 1
      cache.loaded = false
      cache.tasks = emptyTaskModels()
      cache.accounts.clear()
      cache.lists.clear()
      error = null
      connected = false
      emit()
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
    emit()
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'settings') {
      applySettings(frame.data.tasks)
      emit()
      return
    }
    if (frame.event === 'model') {
      cache.lists.set(frame.data.account, frame.data)
      emit()
      return
    }
    if (frame.event === 'account') {
      if (frame.data.change === 'upsert')
        cache.accounts.set(frame.data.account.id, frame.data.account)
      else {
        cache.accounts.delete(frame.data.id)
        cache.lists.delete(frame.data.id)
      }
      emit()
      return
    }
    if (frame.event === 'reset' && source.isConnected()) void hydrate()
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  handleStatus()

  const unavailable = (): TaskModelsResult | null =>
    source.isConnected() ? null : { ok: false, error: 'Classify Server is not connected.' }

  const write = async (run: () => Promise<{ tasks?: TaskModels }>): Promise<TaskModelsResult> => {
    const offline = unavailable()
    if (offline) return offline
    try {
      const settings = await run()
      applySettings(settings.tasks)
      emit()
      return { ok: true }
    } catch (failure) {
      return { ok: false, error: errorText(failure) }
    }
  }

  return {
    snapshot,
    update: (patch) => write(() => source.call('settings.update', { key: newKey(), task: patch })),
    updateImage: (image) => write(() => source.call('settings.update', { key: newKey(), image })),
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      generation += 1
      offEvent()
      offStatus()
      listeners.clear()
    },
  }
}
