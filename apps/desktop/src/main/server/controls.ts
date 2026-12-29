import { randomUUID } from 'node:crypto'
import type {
  Account,
  Bot,
  ChainEntry,
  Conversation,
  MethodName,
  ModelInfo,
  ModelList,
  Params,
  Result,
} from '@chaeyn/classify-protocol'
import { mainSessionKey } from '../../shared/assistant'
import { displayModelName, MANIFEST_DEFAULT_CHAT, modelIdName } from '../../shared/chat-default'
import {
  NO_NEW_BOT_MODELS,
  formatModelRef,
  modelOnlyRef,
  parseModelRef,
  type ModelChain,
  type NewBotModels,
  type SaveModelChainInput,
  type SaveModelChainResult,
} from '../../shared/model-chains'
import type {
  BotModelPatch,
  Choice,
  ControlsTarget,
  ControlsView,
  ModelOption,
  PatchResult,
  SessionSettings,
  SettingsPatch,
} from '../../shared/session-settings'
import { pickerGroupOf } from '../../shared/provider-rows'
import {
  accountKindLabel,
  accountKindOrder,
  providerLabelOf,
  providerOfAccount,
} from '../../shared/subscriptions'
import { seatSessionKey, teamSessionKey } from '../../shared/teams'
import type { ServerRoster } from './client'

type ServerControlsDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  roster(): ServerRoster
  newId?: () => string
  modelOnly?: () => boolean
}

export type ServerControls = {
  controls(target: ControlsTarget): Promise<ControlsView>
  patch(sessionKey: string, patch: SettingsPatch): Promise<PatchResult>
  updateBot(target: ControlsTarget, patch: BotModelPatch): Promise<PatchResult>
  chains(): ModelChain[]
  newBotModels(): Promise<NewBotModels>
  saveChain(input: SaveModelChainInput): Promise<SaveModelChainResult>
}

const READY_STATUSES = new Set<Account['status']>(['ok', 'unknown', 'signed-in'])

const STATUS_TEXT: Partial<Record<Account['status'], string>> = {
  'needs-sign-in': 'needs sign-in',
  'signed-out': 'signed out',
  unusable: 'cannot be used',
  'plan-sharing-not-granted': 'plan sharing is not granted',
  'usage-limit-reached': 'usage limit reached',
}

function modelRef(entry: ChainEntry | null, automatic = false): string | null {
  if (!entry) return null
  if (automatic) return modelOnlyRef(entry.model)
  return formatModelRef(entry)
}

export { parseModelRef }

function levels(efforts: readonly string[]): Choice[] {
  return efforts.map((id) => ({ id, label: id }))
}

function unavailable(account: Account | undefined): string | null {
  if (!account) return 'This account is not on Classify Server.'
  if (READY_STATUSES.has(account.status)) return null
  return `${account.label}: ${STATUS_TEXT[account.status] ?? account.status}`
}

function listNotes(lists: readonly ModelList[], accounts: ReadonlyMap<string, Account>) {
  const name = (list: ModelList) => accounts.get(list.account)?.label ?? list.account
  const failed = lists.filter((list) => list.state === 'failed')
  const usable = lists.filter((list) => list.state !== 'failed' || list.models.length > 0)
  const errors = failed.map((list) => `${name(list)}: ${list.error}`)
  if (lists.length === 0) {
    return {
      modelsError: 'No model accounts on Classify Server. Add one in Settings → Account.',
      modelsNotice: null,
    }
  }
  if (usable.length === 0) return { modelsError: errors.join(' '), modelsNotice: null }
  const notes = [
    ...errors.map((error) => `Couldn’t load ${error}`),
    ...lists.flatMap((list) =>
      list.state === 'stale' ? [`${name(list)} may be out of date: ${list.reason}`] : [],
    ),
    ...lists.flatMap((list) =>
      list.state === 'refreshing' ? [`Updating the ${name(list)} list…`] : [],
    ),
  ]
  return { modelsError: null, modelsNotice: notes.length > 0 ? notes.join(' ') : null }
}

type OrderedList = { list: ModelList; index: number; account: Account }

type ModelMetadataFields = Pick<
  ModelOption,
  'pricing' | 'tools' | 'contextWindow' | 'images' | 'family' | 'description' | 'releasedAt'
>

function modelMetadata(model: ModelInfo): ModelMetadataFields {
  return {
    ...(model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
    ...(model.images ? { images: true } : {}),
    ...(model.pricing === undefined ? {} : { pricing: model.pricing }),
    ...(model.tools === undefined ? {} : { tools: model.tools }),
    ...(model.family === undefined ? {} : { family: model.family }),
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.releasedAt === undefined ? {} : { releasedAt: model.releasedAt }),
  }
}

function mergeModelMetadata(target: ModelMetadataFields, model: ModelInfo): void {
  if (model.contextWindow !== null) target.contextWindow = model.contextWindow
  if (model.images) target.images = true
  if (model.pricing !== undefined) target.pricing = model.pricing
  if (model.tools !== undefined) target.tools = model.tools
  if (model.family !== undefined) target.family = model.family
  if (model.description !== undefined) target.description = model.description
  if (model.releasedAt !== undefined) target.releasedAt = model.releasedAt
}

type Aggregate = ModelMetadataFields & {
  id: string
  name: string
  provider: string
  group: string
  accountLabel: string
  accountIdentity: string | null
  efforts: Choice[]
  unavailable: string | null
  available: boolean
  order: number
  rank: number
  status?: 'current' | 'legacy'
  isNew?: boolean
}

function nativeProvidersOf(id: string): readonly string[] {
  if (id.startsWith('claude-')) return ['claude']
  if (id.startsWith('gemini-')) return ['antigravity']
  if (id.startsWith('grok-')) return ['grok']
  if (id.startsWith('composer-') || id.startsWith('cursor-')) return ['cursor']
  if (id.startsWith('gpt-') || /^o[134](?:-|$)/.test(id)) return ['chatgpt', 'codex']
  return []
}

function nativeRank(account: Account, id: string): number {
  const provider =
    account.kind === 'api-key'
      ? account.provider === 'anthropic' && account.baseUrl === null
        ? 'claude'
        : null
      : providerOfAccount(account)
  if (provider === null) return Number.POSITIVE_INFINITY
  const rank = nativeProvidersOf(id).indexOf(provider)
  return rank < 0 ? Number.POSITIVE_INFINITY : rank
}

function dedupedModels(ordered: readonly OrderedList[]): ModelOption[] {
  const groups: string[] = []
  const byModel = new Map<string, Aggregate>()
  let seq = 0
  for (const { list, account } of ordered) {
    const accountGroup = pickerGroupOf(account)
    if (!groups.includes(accountGroup.title)) groups.push(accountGroup.title)
    const reason = unavailable(account)
    const catalog = account.kind === 'chatgpt' ? list.models.toReversed() : list.models
    for (const model of catalog) {
      const order = seq
      seq += 1
      const rank = nativeRank(account, model.id)
      const group = accountGroup.title
      const provider = accountGroup.provider
      const accountLabel = account.kind === 'api-key' ? group : account.label
      const accountIdentity = account.identity ?? null
      const readable = displayModelName(model.name ?? model.label ?? model.id)
      const existing = byModel.get(model.id)
      if (existing) {
        const known = new Set(existing.efforts.map((effort) => effort.id))
        for (const effort of model.efforts) {
          if (known.has(effort)) continue
          existing.efforts.push({ id: effort, label: effort })
        }
        mergeModelMetadata(existing, model)
        if (reason === null) existing.available = true
        if (rank < existing.rank) {
          existing.rank = rank
          existing.group = group
          existing.provider = provider
          existing.accountLabel = accountLabel
          existing.accountIdentity = accountIdentity
          existing.order = order
          existing.name = readable
          existing.unavailable = reason
          if (model.status === undefined) delete existing.status
          else existing.status = model.status
          if (model.isNew === true) existing.isNew = true
          else delete existing.isNew
        } else if (existing.group === group) {
          existing.order = order
          existing.name = readable
        }
        continue
      }
      byModel.set(model.id, {
        id: model.id,
        name: readable,
        provider,
        group,
        accountLabel,
        accountIdentity,
        efforts: levels(model.efforts),
        unavailable: reason,
        available: reason === null,
        order,
        rank,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
        ...modelMetadata(model),
      })
    }
  }
  return groups.flatMap((group) =>
    [...byModel.values()]
      .filter((model) => model.group === group)
      .sort((left, right) => left.order - right.order)
      .map((model) => ({
        ref: modelOnlyRef(model.id),
        name: model.name,
        unavailable: model.available ? null : model.unavailable,
        thinkingLevels: model.efforts,
        thinkingDefault: null,
        group: model.group,
        provider: model.provider,
        account: model.accountLabel,
        ...(model.accountIdentity === null ? {} : { accountIdentity: model.accountIdentity }),
        short: model.name,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
        ...(model.pricing === undefined ? {} : { pricing: model.pricing }),
        ...(model.tools === undefined ? {} : { tools: model.tools }),
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
        ...(model.images === undefined ? {} : { images: model.images }),
        ...(model.family === undefined ? {} : { family: model.family }),
        ...(model.description === undefined ? {} : { description: model.description }),
        ...(model.releasedAt === undefined ? {} : { releasedAt: model.releasedAt }),
      })),
  )
}

function duplicateAccountLabels(ordered: readonly OrderedList[]): ReadonlySet<string> {
  const counts = new Map<string, number>()
  for (const { account } of ordered) {
    counts.set(account.label, (counts.get(account.label) ?? 0) + 1)
  }
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([label]) => label))
}

function accountLabelFor(account: Account, duplicates: ReadonlySet<string>): string {
  if (!duplicates.has(account.label)) return account.label
  return `${account.label} (${account.identity ?? account.id})`
}

function advancedGroupTitle(account: Account, label: string): string {
  return account.label !== providerLabelOf(account)
    ? `${accountKindLabel(account)} · ${label}`
    : label
}

function advancedModels(ordered: readonly OrderedList[]): ModelOption[] {
  const named = ordered.filter(({ list }) => list.models.length > 0).length > 1
  const duplicates = duplicateAccountLabels(ordered)
  return ordered.flatMap(({ list, account }) => {
    const accountLabel = accountLabelFor(account, duplicates)
    const group = advancedGroupTitle(account, accountLabel)
    const provider = providerOfAccount(account)
    const catalog = account.kind === 'chatgpt' ? list.models.toReversed() : list.models
    return catalog.map((model) => {
      const readable = displayModelName(model.name ?? model.label ?? model.id)
      return {
        ref: `${list.account}/${model.id}`,
        name: named ? `${readable} · ${accountLabel}` : readable,
        unavailable: unavailable(account),
        thinkingLevels: levels(model.efforts),
        thinkingDefault: null,
        group,
        ...(provider ? { provider } : {}),
        account: accountLabel,
        ...(account.identity ? { accountIdentity: account.identity } : {}),
        short: readable,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
        ...modelMetadata(model),
      }
    })
  })
}

function currentModelOption(input: {
  entry: ChainEntry
  ref: string
  account: Account | undefined
  advanced: boolean
}): ModelOption {
  const { entry, ref, account, advanced } = input
  const name = displayModelName(modelIdName(entry.model))
  const groupInfo = account ? pickerGroupOf(account) : null
  const group = account
    ? advanced
      ? advancedGroupTitle(account, account.label)
      : (groupInfo?.title ?? account.label)
    : undefined
  const provider = account
    ? advanced
      ? providerOfAccount(account)
      : groupInfo?.provider
    : undefined
  const label = account
    ? advanced
      ? account.label
      : account.kind === 'api-key'
        ? (groupInfo?.title ?? account.label)
        : account.label
    : undefined
  const efforts: Choice[] =
    entry.model === MANIFEST_DEFAULT_CHAT.slug
      ? MANIFEST_DEFAULT_CHAT.efforts.map((id) => ({ id, label: id }))
      : []
  return {
    ref,
    name,
    unavailable: entry.account === undefined ? null : unavailable(account),
    thinkingLevels: efforts,
    thinkingDefault: null,
    ...(group === undefined ? {} : { group }),
    ...(provider === undefined ? {} : { provider }),
    ...(label === undefined ? {} : { account: label }),
    ...(account?.identity ? { accountIdentity: account.identity } : {}),
    short: name,
  }
}

function withCurrentModel(models: ModelOption[], option: ModelOption): ModelOption[] {
  if (option.group === undefined) return [...models, option]
  const last = models.findLastIndex((candidate) => candidate.group === option.group)
  if (last < 0) return [...models, option]
  return [...models.slice(0, last + 1), option, ...models.slice(last + 1)]
}

function serverControlsView(input: {
  bot: Bot
  conversation: Conversation | null
  lists: readonly ModelList[]
  accounts: readonly Account[]
  advanced?: boolean
}): ControlsView {
  const accounts = new Map(input.accounts.map((account) => [account.id, account]))
  const existing = input.lists.filter((list) => accounts.has(list.account))
  const ordered = existing
    .map((list, index) => ({ list, index, account: accounts.get(list.account) as Account }))
    .sort((a, b) => accountKindOrder(a.account) - accountKindOrder(b.account) || a.index - b.index)
  const advanced = input.advanced === true
  const primary = modelRef(input.bot.chain[0] ?? null, !advanced)
  const settings: SessionSettings = {
    model: modelRef(input.conversation?.model ?? null, !advanced),
    thinkingLevel: input.conversation?.effort ?? null,
    permissionMode: input.conversation?.permission ?? null,
  }
  const current: [ChainEntry | null, string | null][] = [
    [input.bot.chain[0] ?? null, primary],
    [input.conversation?.model ?? null, settings.model],
  ]
  let models = advanced ? advancedModels(ordered) : dedupedModels(ordered)
  for (const [entry, ref] of current) {
    if (!entry || !ref || models.some((option) => option.ref === ref)) continue
    const account = entry.account === undefined ? undefined : accounts.get(entry.account)
    models = withCurrentModel(models, currentModelOption({ entry, ref, account, advanced }))
  }
  return {
    models,
    settings,
    defaults: {
      model: primary,
      thinkingLevel: input.bot.effort,
      thinkingLevels: models.find((option) => option.ref === primary)?.thinkingLevels ?? [],
      permissionMode: input.bot.permission,
      tier: input.bot.tier ?? null,
    },
    ...listNotes(existing, accounts),
  }
}

const BLANK_BOT: Bot = {
  id: 'new-bot',
  name: 'New bot',
  appearance: {},
  orchestrator: false,
  chain: [],
  effort: null,
  permission: null,
  allowlist: [],
  device: null,
  createdAt: new Date(0).toISOString(),
}

export function newBotModels(
  models: readonly ModelOption[],
  bots: readonly Bot[],
  defaultPrimary: ChainEntry | null = null,
): NewBotModels {
  const usable = models.filter((option) => option.unavailable === null)
  const preferred = defaultPrimary === null ? null : formatModelRef(defaultPrimary)
  const fromDefault =
    preferred !== null && usable.some((option) => option.ref === preferred) ? preferred : null
  const inUse = [...bots]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((bot) => {
      const entry = bot.chain[0]
      if (!entry) return null
      const automatic = modelOnlyRef(entry.model)
      if (usable.some((option) => option.ref === automatic)) return automatic
      const pinned = formatModelRef(entry)
      return pinned !== null && usable.some((option) => option.ref === pinned) ? pinned : null
    })
    .find((ref) => ref !== null)
  return {
    options: models.map(({ ref, name, group, unavailable }) => ({
      ref,
      name,
      ...(group === undefined ? {} : { group }),
      unavailable,
    })),
    suggested: fromDefault ?? inUse ?? (usable.length === 1 ? (usable[0]?.ref ?? null) : null),
  }
}

function serverChain(bot: Bot): ModelChain {
  const [primary, ...fallbacks] = bot.chain
  return {
    agentId: bot.id,
    name: bot.name,
    primary: modelRef(primary ?? null),
    fallbacks: fallbacks.map((entry) => formatModelRef(entry)),
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createServerControls(deps: ServerControlsDeps): ServerControls {
  const newId = deps.newId ?? randomUUID

  const keyOf = (conversation: Conversation): string | null => {
    if (conversation.kind === 'main') return mainSessionKey(conversation.bot)
    if (conversation.kind === 'team') return teamSessionKey(conversation.bot, conversation.id)
    if (conversation.kind === 'seat' && conversation.team) {
      return seatSessionKey(conversation.bot, conversation.team)
    }
    return null
  }
  const conversationOf = (sessionKey: string): Conversation | null =>
    deps.roster().conversations.find((conversation) => keyOf(conversation) === sessionKey) ?? null
  const botOf = (id: string): Bot => {
    const bot = deps.roster().bots.find((candidate) => candidate.id === id)
    if (!bot) throw new Error('This bot is not on the Classify Server.')
    return bot
  }

  const view = async (
    bot: Bot,
    conversation: Conversation | null,
    refresh = false,
    advanced = false,
  ) => {
    if (refresh) await deps.call('model.refresh', { key: newId() })
    const [lists, accounts] = await Promise.all([
      deps.call('model.list', {}),
      deps.call('account.list', {}),
    ])
    return serverControlsView({
      bot,
      conversation,
      lists: lists.accounts,
      accounts: accounts.accounts,
      advanced,
    })
  }

  return {
    controls(target) {
      const advanced = target.advanced === true || deps.modelOnly?.() === false
      if (target.agentId === null) {
        return view(BLANK_BOT, null, target.refresh === true, advanced)
      }
      const bot = botOf(target.agentId)
      const conversation = conversationOf(target.sessionKey ?? mainSessionKey(bot.id))
      return view(bot, conversation, target.refresh === true, advanced)
    },
    chains: () => deps.roster().bots.map(serverChain),
    async newBotModels() {
      try {
        const advanced = deps.modelOnly?.() === false
        const [{ models }, settings] = await Promise.all([
          view(BLANK_BOT, null, false, advanced),
          deps.call('settings.get', {}),
        ])
        return newBotModels(models, deps.roster().bots, settings.tasks?.default.model ?? null)
      } catch {
        return NO_NEW_BOT_MODELS
      }
    },
    async saveChain(input) {
      const chain = [input.primary, ...input.fallbacks].map(parseModelRef)
      if (chain.some((entry) => entry === null)) {
        return { ok: false, error: 'Each model must be an account/model reference' }
      }
      try {
        await deps.call('bot.update', {
          id: input.agentId,
          key: newId(),
          chain: chain.flatMap((entry) => (entry ? [entry] : [])),
          ...(input.effort === undefined ? {} : { effort: input.effort }),
        })
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async patch(sessionKey, patch) {
      const conversation = conversationOf(sessionKey)
      if (!conversation) return { ok: false, error: 'This chat is not on the Classify Server.' }
      const model =
        patch.model === undefined ? undefined : patch.model ? parseModelRef(patch.model) : null
      if (patch.model && !model) return { ok: false, error: 'Choose a model from the list.' }
      try {
        const updated = await deps.call('conversation.settings', {
          conversation: conversation.id,
          key: newId(),
          ...(model === undefined ? {} : { model }),
          ...(patch.thinkingLevel === undefined ? {} : { effort: patch.thinkingLevel }),
          ...(patch.permissionMode === undefined ? {} : { permission: patch.permissionMode }),
          ...(patch.replySuggest === undefined ? {} : { replySuggest: patch.replySuggest }),
          ...(patch.permissionMode === 'full' ? { confirm: 'full-access' as const } : {}),
        })
        return { ok: true, view: await view(botOf(updated.bot), updated) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async updateBot(target, patch) {
      if (target.agentId === null) {
        return { ok: false, error: 'This bot is not on the Classify Server.' }
      }
      try {
        const bot = botOf(target.agentId)
        let chain: ChainEntry[] | undefined
        if (patch.model !== undefined) {
          const entry = parseModelRef(patch.model)
          if (!entry) return { ok: false, error: 'Choose a model from the list.' }
          const duplicate = (existing: ChainEntry) =>
            existing.model === entry.model && (existing.account ?? null) === (entry.account ?? null)
          chain = [entry, ...bot.chain.slice(1).filter((existing) => !duplicate(existing))]
        }
        const updated = await deps.call('bot.update', {
          id: bot.id,
          key: newId(),
          ...(chain === undefined ? {} : { chain }),
          ...(patch.thinkingLevel === undefined ? {} : { effort: patch.thinkingLevel }),
        })
        const conversation = conversationOf(target.sessionKey ?? mainSessionKey(updated.id))
        const advanced = target.advanced === true || deps.modelOnly?.() === false
        return { ok: true, view: await view(updated, conversation, false, advanced) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
  }
}
