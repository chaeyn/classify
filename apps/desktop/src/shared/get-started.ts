import { classifyServerMovedText, type ClassifyServerStatus } from './connection'
import { t } from './i18n'

export const GET_STARTED_FLOW_VERSION = 2

const GET_STARTED_OUTCOMES = ['completed', 'dismissed'] as const

export type GetStartedOutcome = (typeof GET_STARTED_OUTCOMES)[number]

export interface GetStartedPrefs {
  readonly flowVersion: number
  readonly closedAt: number | null
  readonly outcome: GetStartedOutcome | null
}

export const GET_STARTED_OPEN: GetStartedPrefs = {
  flowVersion: GET_STARTED_FLOW_VERSION,
  closedAt: null,
  outcome: null,
}

export const GET_STARTED_UNSEEN: GetStartedPrefs = { flowVersion: 0, closedAt: null, outcome: null }

export function isGetStartedOutcome(value: unknown): value is GetStartedOutcome {
  return GET_STARTED_OUTCOMES.some((outcome) => outcome === value)
}

export function normalizeGetStarted(raw: unknown): GetStartedPrefs {
  if (typeof raw !== 'object' || raw === null) return GET_STARTED_UNSEEN
  const value = raw as Record<string, unknown>
  const outcome = isGetStartedOutcome(value.outcome) ? value.outcome : null
  const closedAt =
    typeof value.closedAt === 'number' && Number.isFinite(value.closedAt) && value.closedAt > 0
      ? value.closedAt
      : null
  if (closedAt === null && outcome === null) {
    return value.flowVersion === GET_STARTED_FLOW_VERSION || value.flowVersion === 1
      ? GET_STARTED_OPEN
      : GET_STARTED_UNSEEN
  }
  return {
    flowVersion: GET_STARTED_FLOW_VERSION,
    closedAt: closedAt ?? 1,
    outcome: outcome ?? 'dismissed',
  }
}

export function firstGetStarted(alreadyPaired: boolean, now: number): GetStartedPrefs {
  return alreadyPaired ? closedGetStarted('completed', now) : GET_STARTED_OPEN
}

export function closedGetStarted(outcome: GetStartedOutcome, now: number): GetStartedPrefs {
  return { flowVersion: GET_STARTED_FLOW_VERSION, closedAt: now, outcome }
}

const GET_STARTED_STEP_IDS = ['language', 'server', 'account', 'bot', 'chat'] as const

export type GetStartedStepId = (typeof GET_STARTED_STEP_IDS)[number]

type GetStartedStepState = 'done' | 'current' | 'waiting'

export interface GetStartedStep {
  readonly id: GetStartedStepId
  readonly state: GetStartedStepState
  readonly title: string
  readonly detail: string
}

export interface GetStartedAccount {
  readonly label: string
  readonly tone: 'ok' | 'warn' | 'muted'
}

interface GetStartedBot {
  readonly id: string
  readonly name: string
  readonly builtIn?: string | null
}

interface GetStartedChatMessage {
  readonly role: string
}

interface GetStartedChat {
  readonly botId: string
  readonly messages: readonly GetStartedChatMessage[]
}

interface GetStartedInput {
  readonly server: ClassifyServerStatus
  readonly accounts: readonly GetStartedAccount[]
  readonly bots: number | readonly GetStartedBot[]
  readonly chat?: GetStartedChat | null
  readonly language?: string
  readonly mac?: boolean
}

function isDesignerBot(bot: GetStartedBot): boolean {
  return bot.builtIn === 'designer' || /^(?:classify|maru)-designer(?:-\d+)?$/.test(bot.id)
}

export function firstGetStartedBot(bots: readonly GetStartedBot[]): GetStartedBot | null {
  return bots.find((bot) => !isDesignerBot(bot)) ?? null
}

function serverDetail(status: ClassifyServerStatus): string {
  switch (status.kind) {
    case 'connected':
      return t('sidebar.getStarted.connected')
    case 'connecting':
      return t('sidebar.getStarted.connecting')
    case 'reconnecting':
      return t('sidebar.getStarted.reconnecting', { reason: status.reason })
    case 'refused':
      return status.reason
    case 'moved':
      return classifyServerMovedText(status.moved)
    case 'off':
      return t('sidebar.getStarted.serverOff')
  }
}

function accountDetail(accounts: readonly GetStartedAccount[]): string {
  const ready = accounts.find((account) => account.tone === 'ok')
  if (ready) return t('sidebar.getStarted.accountReady', { label: ready.label })
  const first = accounts[0]
  if (first) return t('sidebar.getStarted.accountAdded', { label: first.label })
  return t('sidebar.getStarted.accountNone')
}

function hasReplyAfterPerson(messages: readonly GetStartedChatMessage[]): boolean {
  const firstPerson = messages.findIndex((message) => message.role === 'user')
  if (firstPerson < 0) return false
  return messages.slice(firstPerson + 1).some((message) => message.role === 'assistant')
}

export function getStartedSteps(input: GetStartedInput): GetStartedStep[] {
  const botList = typeof input.bots === 'number' ? null : input.bots
  const firstBot = botList === null ? null : firstGetStartedBot(botList)
  const botDone = typeof input.bots === 'number' ? input.bots > 0 : firstBot !== null
  const chat =
    input.chat && (firstBot ? input.chat.botId === firstBot.id : botDone) ? input.chat : null
  const done: Record<GetStartedStepId, boolean> = {
    language: true,
    server: input.server.kind === 'connected',
    account: input.accounts.some((account) => account.tone === 'ok'),
    bot: botDone,
    chat: chat !== null && hasReplyAfterPerson(chat.messages),
  }
  const titles: Record<GetStartedStepId, string> = {
    language: t('sidebar.getStarted.step.language'),
    server: input.mac ? t('sidebar.getStarted.step.mac') : t('sidebar.getStarted.step.server'),
    account: t('sidebar.getStarted.step.account'),
    bot: t('sidebar.getStarted.step.bot'),
    chat: firstBot
      ? t('sidebar.getStarted.step.chat', { name: firstBot.name })
      : t('sidebar.getStarted.step.chatPending'),
  }
  const details: Record<GetStartedStepId, string> = {
    language: input.language ?? t('settings.language'),
    server:
      input.mac && input.server.kind === 'off'
        ? t('sidebar.getStarted.mac.detail')
        : serverDetail(input.server),
    account: accountDetail(input.accounts),
    bot: botDone ? t('sidebar.getStarted.botReady') : t('sidebar.getStarted.botNone'),
    chat: t('sidebar.getStarted.chatDetail'),
  }
  const current = GET_STARTED_STEP_IDS.find((id) => !done[id]) ?? null
  return GET_STARTED_STEP_IDS.map((id) => ({
    id,
    state: done[id] ? 'done' : id === current ? 'current' : 'waiting',
    title: titles[id],
    detail: details[id],
  }))
}

export function getStartedComplete(steps: readonly GetStartedStep[]): boolean {
  return steps.every((step) => step.state === 'done')
}

export function getStartedShown(prefs: GetStartedPrefs | null): boolean {
  return prefs !== null && prefs.closedAt === null
}
