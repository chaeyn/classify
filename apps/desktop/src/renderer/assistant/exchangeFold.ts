import type { Message } from '../../shared/assistant'
import { botDisplayName, isHumanSlug } from '../../shared/botDisplayName'
import type { ConversationItem } from './conversationFeed'
import type { Work } from './timeline'
import { t } from '../i18n'

export type ExchangeWork = {
  key: string
  work: Work
}

export type ExchangeLine = {
  id: string
  sender: string
  text: string
  timestamp: number
  work: readonly ExchangeWork[]
}

export type ExchangeParty = {
  id: string
  name: string
}

export type ExchangeItem = {
  kind: 'exchange'
  key: string
  at: number
  label: string
  parties: readonly ExchangeParty[]
  lines: readonly ExchangeLine[]
}

export type ExchangeNames = {
  selfName: string
  byId: Readonly<Record<string, string>>
}

const HEADER = /^Message from [^\n]+\n([\s\S]*)$/

export function exchangeNames(
  agents: readonly { id: string; name: string }[],
  selfId: string,
): ExchangeNames {
  const byId: Record<string, string> = {}
  for (const agent of agents) {
    const name = agent.name.trim()
    if (name.length > 0) byId[agent.id] = name
  }
  return { selfName: shownName(selfId, byId), byId }
}

function shownName(id: string, byId: Readonly<Record<string, string>>): string {
  return botDisplayName(byId[id], isHumanSlug(id) ? id : undefined)
}

const MIN_FOLDED_LINES = 3

export function foldExchanges(
  items: readonly ConversationItem[],
  names: ExchangeNames,
): ConversationItem[] {
  const groups = new Map<
    string,
    { bots: readonly string[]; members: Message[]; split: boolean; epoch: number }
  >()
  const workBefore = new Map<string, ExchangeWork[]>()
  const keysBefore = new Map<string, string[]>()
  let held: Held = { work: [], keys: [] }
  let epoch = 0
  let newest: string | null = null

  for (const item of items) {
    if (item.kind === 'day-stamp' || item.kind === 'new-divider') continue
    if (item.kind === 'work') {
      held.work.push({ key: item.key, work: item.work })
      held.keys.push(item.key)
      continue
    }
    if (item.kind === 'streaming-run') {
      held.keys.push(item.key)
      continue
    }
    const message = carried(item)
    const id = message?.exchange?.id
    if (!message || !id) {
      held = { work: [], keys: [] }
      epoch += 1
      continue
    }
    const group = groups.get(id)
    if (group) {
      group.members.push(message)
      if (group.epoch !== epoch) group.split = true
    } else {
      groups.set(id, {
        bots: message.exchange?.bots ?? [],
        members: [message],
        split: false,
        epoch,
      })
    }
    workBefore.set(message.id, held.work)
    keysBefore.set(message.id, held.keys)
    const after = item.kind === 'system-event' ? item.work : undefined
    held = { work: after ? [{ key: `${item.key}:work`, work: after }] : [], keys: [] }
    newest = id
  }

  const lineOf = (id: string) => {
    const group = groups.get(id)
    return group ? linesOf(group.members, names, workBefore) : []
  }
  const fold = new Set<string>()
  const dropIds = new Set<string>()
  const absorbed = new Set<string>()
  for (const [id, group] of groups) {
    const count = lineOf(id).length
    if (count === 0) dropIds.add(id)
    else if (
      count >= MIN_FOLDED_LINES &&
      !group.split &&
      !(id === newest && group.epoch === epoch)
    ) {
      fold.add(id)
      for (const member of group.members) {
        for (const key of keysBefore.get(member.id) ?? []) absorbed.add(key)
      }
    }
  }

  const emitted = new Set<string>()
  const out: ConversationItem[] = []
  let pending: ConversationItem[] = []

  const flush = () => {
    out.push(...pending)
    pending = []
  }
  const drop = () => {
    pending = []
  }

  for (const item of items) {
    if (item.kind === 'day-stamp' || item.kind === 'new-divider') {
      pending.push(item)
      continue
    }
    if ((item.kind === 'work' || item.kind === 'streaming-run') && absorbed.has(item.key)) {
      continue
    }
    const message = carried(item)
    const id = message?.exchange?.id
    if (message && id && fold.has(id)) {
      if (!emitted.has(id)) {
        emitted.add(id)
        const group = groups.get(id)
        const lines = lineOf(id)
        const parties = partiesOf(group?.bots ?? [], names.byId)
        flush()
        out.push({
          kind: 'exchange',
          key: `exchange-${id}`,
          at: lines[0]?.timestamp ?? message.timestamp,
          label: disclosure(parties),
          parties,
          lines,
        })
      } else {
        drop()
      }
      continue
    }
    if (message && id && dropIds.has(id)) {
      drop()
      continue
    }
    if (message && id && bodyOf(message).length === 0) continue
    flush()
    out.push(item)
  }
  flush()
  return out
}

type Held = { work: ExchangeWork[]; keys: string[] }

function carried(item: ConversationItem): Message | null {
  if (
    item.kind === 'bubble' ||
    item.kind === 'system-line' ||
    item.kind === 'system-event' ||
    item.kind === 'no-reply'
  ) {
    return item.message
  }
  return null
}

function linesOf(
  members: readonly Message[],
  names: ExchangeNames,
  workBefore: ReadonlyMap<string, readonly ExchangeWork[]>,
): ExchangeLine[] {
  const lines: ExchangeLine[] = []
  for (const message of members) {
    const text = bodyOf(message)
    if (text.length === 0) continue
    lines.push({
      id: message.id,
      sender: senderOf(message, names),
      text,
      timestamp: message.timestamp,
      work: workBefore.get(message.id) ?? [],
    })
  }
  return lines
}

function bodyOf(message: Message): string {
  const match = HEADER.exec(message.text)
  return (match?.[1] ?? message.text).trim()
}

function senderOf(message: Message, names: ExchangeNames): string {
  const session = message.provenance?.sourceSessionKey
  const agentId = session ? /^agent:([^:]+):/.exec(session)?.[1] : undefined
  if (agentId) return shownName(agentId, names.byId)
  if (message.role === 'assistant') return names.selfName
  return names.selfName
}

function partiesOf(
  bots: readonly string[],
  byId: Readonly<Record<string, string>>,
): ExchangeParty[] {
  const parties = bots.slice(0, 2).map((id) => ({ id, name: shownName(id, byId) }))
  return parties.length > 0 ? parties : [{ id: '', name: t('chat.exchange.bots') }]
}

function disclosure(parties: readonly ExchangeParty[]): string {
  const left = parties[0]?.name ?? 'bots'
  const right = parties[1]?.name
  return right === undefined ? left : `${left} ↔ ${right}`
}
