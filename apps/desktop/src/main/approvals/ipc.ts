import { randomUUID } from 'node:crypto'
import { isPlainObject } from '@chaeyn/classify-protocol'
import { ipcMain, Notification, type BrowserWindow } from 'electron'
import {
  APPROVALS_CHANNELS,
  type ApprovalRequest,
  type ApprovalsSnapshot,
} from '../../shared/approvals'
import type { DockBadge } from '../dock-badge'
import { notificationBody } from './notificationBody'
import { createServerApprovalsService, type ServerApprovalsSource } from '../server/approvals'
import type { DesktopNotificationFactory } from '../notifications/communication'
import type { OsNotification, OsNotificationOptions } from '../assistant/osNotices'

type ApprovalNotifications = {
  create: DesktopNotificationFactory
  senderName: (agentId: string) => string
  newId?: () => string
}

export function startApprovals(
  mainWindow: () => BrowserWindow | null,
  dockBadge: DockBadge,
  source: ServerApprovalsSource,
  sessionKeyOf?: (conversationId: string) => string | null,
  notifications?: ApprovalNotifications,
): () => void {
  const shown = new Set<OsNotification>()
  const create: DesktopNotificationFactory =
    notifications?.create ?? ((options: OsNotificationOptions) => new Notification(options))
  const senderName = notifications?.senderName ?? ((agentId: string) => agentId)
  const newId = notifications?.newId ?? randomUUID
  const notify = (request: ApprovalRequest) => {
    const window = mainWindow()
    if (!Notification.isSupported() || window?.isFocused()) return
    const agentId = request.agentId
    const notification = create({
      agentId: agentId ?? '',
      senderName: agentId ? senderName(agentId) : 'Classify',
      title: 'Approval needed',
      body: notificationBody(request),
      silent: false,
      id: newId(),
      groupId: request.sessionKey ?? agentId ?? 'approval',
    })
    shown.add(notification)
    notification.on('click', () => {
      shown.delete(notification)
      window?.show()
      window?.focus()
    })
    notification.on('close', () => shown.delete(notification))
    notification.show()
  }
  const service = createServerApprovalsService({
    source,
    sessionKeyOf,
    notify,
    log: (message) => console.error(`approvals: ${message}`),
  })
  const snapshot = (): ApprovalsSnapshot => {
    const { state, pending } = service.snapshot()
    return { state, pending }
  }
  const publish = () => {
    const next = snapshot()
    mainWindow()?.webContents.send(APPROVALS_CHANNELS.changed, next)
    dockBadge.set('approvals', next.pending.length)
  }
  const offChange = service.onChange(publish)
  publish()

  ipcMain.handle(APPROVALS_CHANNELS.snapshot, snapshot)
  ipcMain.handle(APPROVALS_CHANNELS.resolve, (event, id: unknown, decision: unknown) => {
    if (event.sender !== mainWindow()?.webContents) {
      return { ok: false, reason: 'failed', message: 'Unknown sender.' }
    }
    if (
      typeof id !== 'string' ||
      (decision !== 'allow-once' &&
        decision !== 'deny' &&
        decision !== 'send' &&
        decision !== 'discard')
    ) {
      return { ok: false, reason: 'failed', message: 'Unknown decision.' }
    }
    return service.resolve(id, decision)
  })
  ipcMain.handle(APPROVALS_CHANNELS.edit, (event, id: unknown, arguments_: unknown) => {
    if (event.sender !== mainWindow()?.webContents) {
      return { ok: false, reason: 'failed', message: 'Unknown sender.' }
    }
    if (typeof id !== 'string' || !isPlainObject(arguments_)) {
      return { ok: false, reason: 'invalid_params', message: 'Unknown edit.' }
    }
    return service.edit(id, arguments_)
  })

  return () => {
    offChange()
    service.stop()
    ipcMain.removeHandler(APPROVALS_CHANNELS.snapshot)
    ipcMain.removeHandler(APPROVALS_CHANNELS.resolve)
    ipcMain.removeHandler(APPROVALS_CHANNELS.edit)
  }
}
