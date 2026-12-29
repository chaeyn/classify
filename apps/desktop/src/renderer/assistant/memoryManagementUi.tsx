import * as Dialog from '@radix-ui/react-dialog'
import { useT } from '../i18n'
import { usePortalContainer } from './context'

export function MemoryConfirmDialog({
  title,
  description,
  confirmLabel,
  tone = 'primary',
  busy,
  onCancel,
  onConfirm,
}: {
  title: string
  description: string
  confirmLabel: string
  tone?: 'primary' | 'danger'
  busy: boolean
  onCancel(): void
  onConfirm(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog memory-management-dialog">
            <Dialog.Title className="confirm-dialog-title">{title}</Dialog.Title>
            <Dialog.Description className="confirm-dialog-description">
              {description}
            </Dialog.Description>
            <div className="confirm-dialog-actions">
              <button type="button" className="text-button" onClick={onCancel} disabled={busy}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="text-button"
                data-variant={tone === 'danger' ? 'danger' : 'primary'}
                disabled={busy}
                onClick={onConfirm}
              >
                {confirmLabel}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
