import { isBriefingSession, type Message, type Routine, type Session } from '../../shared/assistant'
import { routineRuns, type BriefingFeedItem, type BriefingRun } from './briefingFeed'
import type { SystemEvent } from './sysEvents'
import { formatStamp, needsDayStamp, type ModelChange, type TimelineItem } from './timeline'
import { t } from '../i18n'

export type LocalSystemEvent = {
  id: string
  agentId: string
  at: number
  event: SystemEvent
  modelChange?: true | ModelChange
  beforeMessageIds?: readonly string[]
}

export type ConversationItem = TimelineItem | BriefingFeedItem

function itemTimestamp(item: ConversationItem): number | null {
  switch (item.kind) {
    case 'bubble':
    case 'system-line':
    case 'connect-card':
    case 'draft-card':
    case 'choice-card':
    case 'design-card':
    case 'run-card':
    case 'secret-card':
    case 'system-event':
    case 'no-reply':
      return item.message.timestamp
    case 'work':
      return item.work.startedAt
    case 'streaming-run':
      return item.run.startedAt
    case 'run-error':
    case 'routine-quiet':
      return item.at
    case 'exchange':
      return item.at
    case 'briefing-card':
      return item.run.at
    case 'handoff-card':
    case 'voice-call-recap':
      return item.message.timestamp
    case 'day-stamp':
    case 'new-divider':
    case 'typing':
    case 'typing-group':
      return null
  }
}

export function routineRunsFromSession(input: {
  messages: readonly Message[]
  routines: readonly Routine[]
  sessionTitle: string | null
}): BriefingRun[] {
  return routineRuns({
    entries: input.messages.map((message) => ({ message, delivery: { state: 'delivered' } })),
    routines: input.routines,
    sessionTitle: input.sessionTitle,
  })
}

export function agentRoutineSessions(sessions: readonly Session[], agentId: string): Session[] {
  return sessions
    .filter((session) => session.agentId === agentId && isBriefingSession(session.key))
    .sort((a, b) => a.updatedAt - b.updatedAt)
}

function runItem(run: BriefingRun): BriefingFeedItem {
  return { kind: 'briefing-card', key: `card-${run.id}`, run }
}

function localEventItem(local: LocalSystemEvent): TimelineItem {
  const { event } = local
  const isSettingsLine = event.kind === 'settings' && !event.rawText
  const message: Message = {
    id: local.id,
    role: 'system',
    text: isSettingsLine ? event.label : event.rawText,
    timestamp: local.at,
    attachments: [],
    error: false,
    tool: null,
  }
  return isSettingsLine
    ? { kind: 'system-line', key: local.id, message, modelChange: local.modelChange }
    : { kind: 'system-event', key: local.id, message, event }
}

export function mergeConversationFeed(input: {
  mainItems: TimelineItem[]
  routineRuns: readonly BriefingRun[]
  localEvents: readonly LocalSystemEvent[]
  now: number
  atHistoryStart?: boolean
}): ConversationItem[] {
  const extras: { at: number; item: ConversationItem }[] = input.routineRuns.map((run) => ({
    at: run.at,
    item: runItem(run),
  }))
  const beforeMessages = new Map<string, TimelineItem>()
  for (const local of input.localEvents) {
    const item = localEventItem(local)
    if (local.beforeMessageIds) {
      for (const id of local.beforeMessageIds) beforeMessages.set(id, item)
    } else {
      extras.push({ at: local.at, item })
    }
  }
  extras.sort((a, b) => a.at - b.at || a.item.key.localeCompare(b.item.key))

  const items: ConversationItem[] = []
  let previousAt: number | undefined
  let extraIndex = 0
  let firstMainMessage = true

  const pushStamp = (at: number, key: string, skipStamp = false) => {
    if (!skipStamp && needsDayStamp(previousAt, at)) {
      items.push({
        kind: 'day-stamp',
        key: `stamp-merge-${key}`,
        label: formatStamp(at, input.now),
      })
    }
    previousAt = Math.max(previousAt ?? at, at)
  }

  const flushExtrasThrough = (throughAt: number) => {
    while (extraIndex < extras.length) {
      const next = extras[extraIndex]
      if (!next || next.at > throughAt) break
      pushStamp(next.at, next.item.key)
      items.push(next.item)
      extraIndex += 1
    }
  }

  for (const item of input.mainItems) {
    if (item.kind === 'day-stamp') continue
    if (item.kind === 'new-divider') {
      items.push(item)
      continue
    }
    if (item.kind === 'streaming-run') {
      flushExtrasThrough(Number.POSITIVE_INFINITY)
      items.push(item)
      continue
    }
    const at = itemTimestamp(item)
    if (at === null) {
      items.push(item)
      continue
    }
    flushExtrasThrough(at)
    if (item.kind !== 'work') {
      const botSpeaksFirst =
        firstMainMessage &&
        item.kind === 'bubble' &&
        item.message.role === 'assistant' &&
        item.message.serverTurnId !== undefined &&
        !item.message.failure &&
        !item.message.progressNote &&
        (input.atHistoryStart === true || item.message.seq === 1)
      pushStamp(at, item.key, botSpeaksFirst)
      firstMainMessage = false
    }
    if (item.kind === 'bubble' && item.message.role === 'user') {
      const notice = beforeMessages.get(item.message.id)
      if (notice) items.push(notice)
    }
    items.push(item)
  }
  flushExtrasThrough(Number.POSITIVE_INFINITY)
  return items
}

export function diffRoutineEvents(
  previous: readonly Routine[],
  next: readonly Routine[],
  at: number,
  idPrefix: string,
): LocalSystemEvent[] {
  const prevById = new Map(previous.map((routine) => [routine.id, routine]))
  const nextById = new Map(next.map((routine) => [routine.id, routine]))
  const events: LocalSystemEvent[] = []
  let n = 0
  const push = (agentId: string | null, label: string, rawText: string) => {
    if (!agentId) return
    events.push({
      id: `${idPrefix}-routine-${String(++n)}`,
      agentId,
      at,
      event: { kind: 'routine-lifecycle', label, rawText },
    })
  }

  for (const [id, routine] of nextById) {
    const prior = prevById.get(id)
    if (!prior) {
      push(
        routine.agentId,
        t('chat.routine.createdLabel', { name: routine.name }),
        t('chat.routine.createdText', { name: routine.name }),
      )
      continue
    }
    if (prior.enabled !== routine.enabled) {
      push(
        routine.agentId,
        routine.enabled
          ? t('chat.routine.enabledLabel', { name: routine.name })
          : t('chat.routine.disabledLabel', { name: routine.name }),
        routine.enabled
          ? t('chat.routine.enabledText', { name: routine.name })
          : t('chat.routine.disabledText', { name: routine.name }),
      )
    }
    if (prior.schedule !== routine.schedule || prior.cronExpr !== routine.cronExpr) {
      push(
        routine.agentId,
        t('chat.routine.changedLabel', { name: routine.name }),
        t('chat.routine.scheduleText', { name: routine.name, schedule: routine.schedule }),
      )
    } else if (prior.name !== routine.name) {
      push(
        routine.agentId,
        t('chat.routine.changedLabel', { name: routine.name }),
        t('chat.routine.renamedText', { from: prior.name, name: routine.name }),
      )
    }
  }
  for (const [id, routine] of prevById) {
    if (nextById.has(id)) continue
    push(
      routine.agentId,
      t('chat.routine.deletedLabel', { name: routine.name }),
      t('chat.routine.deletedText', { name: routine.name }),
    )
  }
  return events
}

export type SettingsChangeNotice = {
  agentId: string
  label: string
  rawText: string
  modelChange?: true | ModelChange
}

export function settingsChangeEvent(
  notice: SettingsChangeNotice,
  at: number,
  id: string,
): LocalSystemEvent {
  return {
    id,
    agentId: notice.agentId,
    at,
    event: { kind: 'settings', label: notice.label, rawText: notice.rawText },
    modelChange: notice.modelChange,
  }
}
