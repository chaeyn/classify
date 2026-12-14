import { t, type MessageKey } from '../../shared/i18n'
import type { NotificationSettings } from '../../shared/notifications'

export type NoticeKind =
  | 'reply'
  | 'worker-done'
  | 'worker-failed'
  | 'needs-input'
  | 'turn-failed'
  | 'worker'
  | 'approval'
  | 'backup'

export type Notice = {
  kind: NoticeKind
  agentId: string
  title: string
  body: string
  sessionKey: string
}

const WORKER_ENDED_LINE = /^Worker \S+ (?:done|failed|cancelled|needs-input|has made no progress)\b/

export function workerEndNotice(notice: { kind: string; text: string }): boolean {
  if (notice.kind === 'worker') return true
  return (
    (notice.kind === 'failed' || notice.kind === 'input') && WORKER_ENDED_LINE.test(notice.text)
  )
}

export type ShownNotice = {
  agentId: string
  title: string
  body: string
  sessionKey: string
  silent: boolean
}

export function desktopActive(idleSeconds: number, timeoutMinutes: number): boolean {
  return idleSeconds < timeoutMinutes * 60
}

const QUIET_BODY: Record<NoticeKind, MessageKey> = {
  reply: 'workspace.osNotice.reply',
  'worker-done': 'workspace.osNotice.workerDone',
  'worker-failed': 'workspace.osNotice.workerFailed',
  'needs-input': 'workspace.osNotice.needsInput',
  'turn-failed': 'workspace.osNotice.turnFailed',
  worker: 'workspace.osNotice.worker',
  approval: 'workspace.osNotice.approval',
  backup: 'workspace.osNotice.backup',
}

type NoticeContext = {
  settings: NotificationSettings
  focused: boolean
  openKey: string | null
}

export function gateNotice(notice: Notice, context: NoticeContext): ShownNotice | null {
  const { settings, focused, openKey } = context
  if (!settings.enabled) return null
  if (settings.mutedBots.includes(notice.agentId)) return null
  if (settings.mutedTeams.includes(notice.sessionKey)) return null
  if (focused && openKey === notice.sessionKey) return null
  return {
    agentId: notice.agentId,
    title: notice.title,
    body: settings.preview ? notice.body : t(QUIET_BODY[notice.kind]),
    sessionKey: notice.sessionKey,
    silent: !settings.sound,
  }
}
