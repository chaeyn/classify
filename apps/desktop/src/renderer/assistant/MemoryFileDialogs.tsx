import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import { useT } from '../i18n'
import { usePortalContainer } from './context'

export function ConfirmDelete({
  title,
  path,
  confirmWord,
  typeText,
  extraCodeAck,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string
  path?: string
  confirmWord: string
  typeText?: string
  extraCodeAck?: boolean
  busy: boolean
  onCancel(): void
  onConfirm(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const [typed, setTyped] = useState('')
  const [codeAck, setCodeAck] = useState(false)
  const ready =
    typed.trim().toLowerCase() === confirmWord.toLowerCase() && (!extraCodeAck || codeAck)
  const [typeBefore, typeAfter] = (typeText ?? t('memory.confirm.type')).split('{word}')
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog memory-confirm-dialog">
            <Dialog.Title className="confirm-dialog-title memory-dialog-name">{title}</Dialog.Title>
            {path && <code className="memory-confirm-path">{path}</code>}
            <Dialog.Description className="confirm-dialog-description">
              {typeBefore}
              <strong className="memory-dialog-name">{confirmWord}</strong>
              {typeAfter}
            </Dialog.Description>
            {extraCodeAck && (
              <label className="memory-confirm-check">
                <input
                  type="checkbox"
                  checked={codeAck}
                  onChange={(event) => setCodeAck(event.target.checked)}
                />
                <span>{t('memory.confirm.codeAck')}</span>
              </label>
            )}
            <input
              className="text-input memory-confirm-input"
              aria-label={t('memory.confirm.typeLabel', { word: confirmWord })}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="confirm-dialog-actions">
              <button type="button" className="text-button" onClick={onCancel} disabled={busy}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="text-button"
                data-variant="danger"
                disabled={!ready || busy}
                onClick={onConfirm}
              >
                {t('common.delete')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
