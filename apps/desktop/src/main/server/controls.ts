import { randomUUID } from 'node:crypto'
import type {
  Account,
  Bot,
  ChainEntry,
  Conversation,
  MethodName,
  ModelList,
  Params,
  Result,
} from '@chaeyn/maru-protocol'
import { mainSessionKey } from '../../shared/assistant'
import { displayModelName } from '../../shared/chat-default'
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
  if (!account) return 'This account is not on Maru Server.'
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
      modelsError: 'No model accounts on Maru Server. Add one in Settings → Account.',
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

type Aggregate = {
  id: string
  name: string
  provider: string
  group: string
  accountLabel: string
  efforts: Choice[]
  unavailable: string | null
  available: boolean
  order: number
  status?: 'current' | 'legacy'
  isNew?: boolean
}

type GroupOwner = {
  readonly group: string
  readonly provider: string
  readonly accountLabel: string
}

function nativeProvidersOf(id: string): readonly string[] {
  if (id.startsWith('claude-')) return ['claude']
  if (id.startsWith('gemini-')) return ['antigravity']
  if (id.startsWith('grok-')) return ['grok']
  if (id.startsWith('composer-') || id.startsWith('cursor-')) return ['cursor']
  if (id.startsWith('gpt-') || /^o[134](?:-|$)/.test(id)) return ['chatgpt', 'codex']
  return []
}

function groupOwners(ordered: readonly OrderedList[]): Map<string, GroupOwner> {
  const owners = new Map<string, GroupOwner>()
  for (const { account } of ordered) {
    if (account.kind === 'api-key') continue
    const provider = providerOfAccount(account)
    if (owners.has(provider)) continue
    const groupInfo = pickerGroupOf(account)
    owners.set(provider, {
      group: groupInfo.title,
      provider: groupInfo.provider,
      accountLabel: account.label,
    })
  }
  return owners
}

function ownerOf(id: string, owners: ReadonlyMap<string, GroupOwner>): GroupOwner | undefined {
  return nativeProvidersOf(id)
    .map((provider) => owners.get(provider))
    .find((owner) => owner !== undefined)
}

function dedupedModels(ordered: readonly OrderedList[]): ModelOption[] {
  const groups: string[] = []
  const owners = groupOwners(ordered)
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
      const owner = ownerOf(model.id, owners)
      const group = owner?.group ?? accountGroup.title
      const provider = owner?.provider ?? accountGroup.provider
      const accountLabel =
        owner?.accountLabel ?? (account.kind === 'api-key' ? group : account.label)
      const readable = displayModelName(model.name ?? model.label ?? model.id)
      const existing = byModel.get(model.id)
      if (existing) {
        const known = new Set(existing.efforts.map((effort) => effort.id))
        for (const effort of model.efforts) {
          if (known.has(effort)) continue
          existing.efforts.push({ id: effort, label: effort })
        }
        if (reason === null) existing.available = true
        if (group === accountGroup.title) {
          existing.order = order
          existing.name = readable
          existing.unavailable = reason
          if (model.status === undefined) delete existing.status
          else existing.status = model.status
          if (model.isNew === true) existing.isNew = true
          else delete existing.isNew
        }
        continue
      }
      byModel.set(model.id, {
        id: model.id,
        name: readable,
        provider,
        group,
        accountLabel,
        efforts: levels(model.efforts),
        unavailable: reason,
        available: reason === null,
        order,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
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
        short: model.name,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
      })),
  )
}

function advancedModels(ordered: readonly OrderedList[]): ModelOption[] {
  const named = ordered.filter(({ list }) => list.models.length > 0).length > 1
  return ordered.flatMap(({ list, account }) => {
    const group =
      account.label !== providerLabelOf(account)
        ? `${accountKindLabel(account)} · ${account.label}`
        : account.label
    const provider = providerOfAccount(account)
    const catalog = account.kind === 'chatgpt' ? list.models.toReversed() : list.models
    return catalog.map((model) => {
      const readable = displayModelName(model.name ?? model.label ?? model.id)
      return {
        ref: `${list.account}/${model.id}`,
        name: named ? `${readable} · ${account.label}` : readable,
        unavailable: unavailable(account),
        thinkingLevels: levels(model.efforts),
        thinkingDefault: null,
        group,
        ...(provider ? { provider } : {}),
        account: account.label,
        short: readable,
        ...(model.status === undefined ? {} : { status: model.status }),
        ...(model.isNew === true ? { isNew: true } : {}),
      }
    })
  })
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
  const models = advanced ? advancedModels(ordered) : dedupedModels(ordered)
  const primary = modelRef(input.bot.chain[0] ?? null, !advanced)
  const settings: SessionSettings = {
    model: modelRef(input.conversation?.model ?? null, !advanced),
    thinkingLevel: input.conversation?.effort ?? null,
    permissionMode: input.conversation?.permission ?? null,
  }
  return {
    models,
    settings,
    defaults: {
      model: primary,
      thinkingLevel: input.bot.effort,
      thinkingLevels: models.find((option) => option.ref === primary)?.thinkingLevels ?? [],
      permissionMode: input.bot.permission,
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

export function newBotModels(models: readonly ModelOption[], bots: readonly Bot[]): NewBotModels {
  const usable = models.filter((option) => option.unavailable === null)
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
    suggested: inUse ?? (usable.length === 1 ? (usable[0]?.ref ?? null) : null),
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
    if (!bot) throw new Error('This bot is not on the Maru Server.')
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
        const { models } = await view(BLANK_BOT, null, false, advanced)
        return newBotModels(models, deps.roster().bots)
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
      if (!conversation) return { ok: false, error: 'This chat is not on the Maru Server.' }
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
  }
}
