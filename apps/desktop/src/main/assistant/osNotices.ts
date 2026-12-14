import { randomUUID } from 'node:crypto'
import type { ShownNotice } from './notices'

export type OsNotificationOptions = {
  agentId: string
  senderName: string
  title: string
  body: string
  silent: boolean
  id: string
  groupId: string
}

export type OsNotification = {
  on(event: 'show' | 'click' | 'close', listener: () => void): unknown
  show(): void
  close(): void
}

export function createNoticeShower({
  create,
  open,
  newId = randomUUID,
}: {
  create: (options: OsNotificationOptions) => OsNotification
  open: (sessionKey: string) => void
  newId?: () => string
}): (notice: ShownNotice) => void {
  const delivered = new Map<string, Set<OsNotification>>()
  return (notice) => {
    const group = delivered.get(notice.sessionKey) ?? new Set<OsNotification>()
    delivered.set(notice.sessionKey, group)
    const notification = create({
      agentId: notice.agentId,
      senderName: notice.title,
      title: notice.title,
      body: notice.body,
      silent: notice.silent,
      id: newId(),
      groupId: notice.sessionKey,
    })
    const forget = () => {
      group.delete(notification)
      if (group.size === 0 && delivered.get(notice.sessionKey) === group) {
        delivered.delete(notice.sessionKey)
      }
    }
    group.add(notification)
    notification.on('show', () => {
      for (const older of [...group]) if (older !== notification) older.close()
    })
    notification.on('close', forget)
    notification.on('click', () => {
      forget()
      open(notice.sessionKey)
    })
    notification.show()
  }
}
