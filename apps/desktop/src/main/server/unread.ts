import type { EventFrame, MethodName, Params, Result } from '@chaeyn/classify-protocol'
import { mainSessionKey, type Message } from '../../shared/assistant'
import type { NotificationSettings } from '../../shared/notifications'
import {
  gateNotice,
  workerEndNotice,
  type NoticeKind,
  type ShownNotice,
} from '../assistant/notices'
import type { ServerRoster } from './client'
import { conversationSessionKey } from './roster'

type NoticeFrame = Extract<EventFrame, { event: 'notice' }>

type ServerUnreadDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  roster(): ServerRoster
  isFocused(): boolean
  settings(): NotificationSettings
  show(notice: ShownNotice): void
  owns?: (botId: string) => boolean
  log?: (message: string) => void
}

type ServerUnread = {
  open(sessionKey: string | null): void
  reading(sessionKey: string, atBottom: boolean): void
  focused(): void
  shown(sessionKey: string, messages: readonly Pick<Message, 'seq'>[]): void
  rosterChanged(): void
  apply(frame: EventFrame): void
}

const NOTICE_KINDS: Record<NoticeFrame['data']['kind'], NoticeKind> = {
  reply: 'reply',
  failed: 'turn-failed',
  worker: 'worker',
  input: 'needs-input',
  approval: 'approval',
  backup: 'backup',
}

export function createServerUnread(deps: ServerUnreadDeps): ServerUnread {
  const newest = new Map<string, number>()
  const asked = new Map<string, number>()
  let openKey: string | null = null
  let following = false

  const conversationOf = (sessionKey: string) =>
    deps
      .roster()
      .conversations.find((conversation) => conversationSessionKey(conversation) === sessionKey) ??
    null

  const note = (conversationId: string, seq: number) => {
    if (seq > (newest.get(conversationId) ?? 0)) newest.set(conversationId, seq)
  }

  const markRead = (settle = false) => {
    if (!openKey || !following || !deps.isFocused()) return
    const conversation = conversationOf(openKey)
    if (!conversation || (conversation.unread === 0 && !settle)) return
    const seq = newest.get(conversation.id)
    if (seq === undefined || seq <= conversation.readSeq) return
    if ((asked.get(conversation.id) ?? 0) >= seq) return
    asked.set(conversation.id, seq)
    deps.call('conversation.markRead', { conversation: conversation.id, seq }).catch((error) => {
      if (asked.get(conversation.id) === seq) asked.delete(conversation.id)
      deps.log?.(`mark read failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  const notify = (data: NoticeFrame['data']) => {
    if (workerEndNotice(data)) return
    if (deps.owns && !deps.owns(data.bot)) return
    const { conversations } = deps.roster()
    const conversation = conversations.find((entry) => entry.id === data.conversation)
    const chat =
      conversation?.kind === 'seat'
        ? conversations.find((entry) => entry.id === conversation.team)
        : conversation
    const sessionKey = (chat ? conversationSessionKey(chat) : null) ?? mainSessionKey(data.bot)
    const shown = gateNotice(
      {
        kind: NOTICE_KINDS[data.kind],
        agentId: data.bot,
        title: data.title,
        body: data.text,
        sessionKey,
      },
      { settings: deps.settings(), focused: deps.isFocused(), openKey },
    )
    if (shown) deps.show(shown)
  }

  return {
    open(sessionKey) {
      if (sessionKey !== openKey) {
        markRead(true)
        following = false
      }
      openKey = sessionKey
    },
    reading(sessionKey, atBottom) {
      if (sessionKey !== openKey) return
      if (following && !atBottom) markRead(true)
      following = atBottom
      markRead()
    },
    focused: markRead,
    shown(sessionKey, messages) {
      const conversation = conversationOf(sessionKey)
      if (!conversation) return
      for (const message of messages)
        if (message.seq !== undefined) note(conversation.id, message.seq)
      markRead()
    },
    rosterChanged: markRead,
    apply(frame) {
      if (frame.event === 'notice') {
        notify(frame.data)
        return
      }
      if (frame.event !== 'message' || frame.data.replaced) return
      note(frame.data.conversation, frame.data.seq)
      markRead()
    },
  }
}
