import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import type { StopResult } from '../../shared/runs'
import { useT } from '../i18n'

export function ConfirmAction({
  label,
  busyLabel,
  title,
  description,
  confirmLabel,
  failureReason,
  run,
}: {
  label: string
  busyLabel: string
  title: string
  description: string
  confirmLabel: string
  failureReason: string
  run: () => Promise<StopResult>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  async function confirm() {
    setOpen(false)
    setBusy(true)
    setFailure(null)
    const result = await run().catch(() => ({ ok: false as const, reason: failureReason }))
    setBusy(false)
    if (!result.ok) setFailure(result.reason)
  }

  return (
    <>
      <Dialog.Root open={open} onOpenChange={(next) => setOpen(next && !busy)}>
        <Dialog.Trigger asChild>
          <button
            type="button"
            className="runs-button runs-button-danger"
            aria-disabled={busy || undefined}
          >
            {busy ? busyLabel : label}
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="runs-dialog-overlay" />
          <Dialog.Content className="runs-dialog">
            <Dialog.Title className="runs-dialog-title">{title}</Dialog.Title>
            <Dialog.Description className="runs-dialog-description">
              {description}
            </Dialog.Description>
            <div className="runs-dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="runs-button">
                  {t('common.cancel')}
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="runs-button runs-button-danger"
                onClick={() => void confirm()}
              >
                {confirmLabel}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {failure && (
        <span className="runs-terminal-failure" role="alert">
          {failure}
        </span>
      )}
    </>
  )
}
