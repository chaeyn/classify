import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import { usePortalContainer } from './context'
import { useT } from '../i18n'
import { rowName, seenText, waitingDeviceStale, type SidebarUpdateRow } from './sidebar-update'
import { showToast } from './toasts'
import './sidebar-update.css'

export function WaitingDevicesDialog({
  rows,
  onClose,
}: {
  rows: readonly SidebarUpdateRow[]
  onClose(): void
}) {
  const translate = useT()
  const container = usePortalContainer()
  const [removed, setRemoved] = useState<readonly string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [now] = useState(() => Date.now())
  const shown = rows.filter((row) => row.deviceId === undefined || !removed.includes(row.deviceId))

  const remove = async (row: SidebarUpdateRow) => {
    const id = row.deviceId
    const api = window.classify?.serverDevices
    if (id === undefined || !api) return
    setBusy(id)
    const failed = () =>
      showToast(translate('sidebar.update.waiting.removeFailed', { name: row.name ?? '' }))
    try {
      const result = await api.revoke(id)
      if (result.ok) setRemoved((list) => [...list, id])
      else failed()
    } catch {
      failed()
    }
    setBusy(null)
  }

  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog" role="alertdialog">
            <Dialog.Title className="confirm-dialog-title">
              {translate('sidebar.update.waiting.title')}
            </Dialog.Title>
            <Dialog.Description className="confirm-dialog-description">
              {translate('sidebar.update.waiting.text')}
            </Dialog.Description>
            <ul className="sidebar-update-hint sidebar-update-waiting">
              {shown.map((row) => (
                <li key={row.key} className="sidebar-update-hint-row">
                  <span className="sidebar-update-hint-name">{rowName(row, translate)}</span>
                  <span className="sidebar-update-hint-state">
                    {seenText(row) !== null
                      ? translate('sidebar.update.state.offlineSeen', { time: seenText(row) ?? '' })
                      : translate('sidebar.update.waiting.never')}
                  </span>
                  {waitingDeviceStale(row, now) && (
                    <button
                      type="button"
                      className="sidebar-update-hint-retry"
                      disabled={busy !== null}
                      onClick={() => void remove(row)}
                    >
                      {translate('sidebar.update.waiting.remove')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <div className="confirm-dialog-actions">
              <button type="button" className="text-button" onClick={onClose}>
                {translate('sidebar.update.waiting.close')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
