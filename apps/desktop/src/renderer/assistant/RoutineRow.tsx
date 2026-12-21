import * as Dialog from '@radix-ui/react-dialog'
import * as Switch from '@radix-ui/react-switch'
import { useState } from 'react'
import type { Routine } from '../../shared/assistant'
import { useAssistant, useAssistantState, usePortalContainer } from './context'
import { formatNextRun } from './format'
import { useT, type MessageKey } from '../i18n'
import { Icon } from './icons'
import { RoutineDialog } from './RoutineDialog'
import { selectRoutinePending } from './store'

const LAST_STATUS_LABELS: Record<NonNullable<Routine['lastStatus']>, MessageKey> = {
  ok: 'work.routine.lastOk',
  error: 'work.routine.lastError',
  skipped: 'work.routine.lastSkipped',
}

export function RoutineRow({ routine, now }: { routine: Routine; now: number }) {
  const t = useT()
  const { store } = useAssistant()
  const state = useAssistantState()
  const container = usePortalContainer()
  const [confirming, setConfirming] = useState<'run' | 'delete' | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = selectRoutinePending(state, routine.id)
  const enabled = routine.enabled
  const schedule = routine.schedule

  const toggle = (next: boolean) => {
    if (pending) return
    setError(null)
    void store.setRoutineEnabled(routine.id, next).then((result) => {
      if (!result.ok) setError(result.error)
    })
  }

  const openSession = () => {
    setError(null)
    void store.openRoutineSession(routine.id).then((result) => {
      if (!result.ok) {
        setError(result.error)
        return
      }
      store.dispatch({ type: 'select-session', sessionKey: result.sessionKey })
    })
  }

  const runNow = () => {
    setConfirming(null)
    setError(null)
    void store.runRoutine(routine.id).then((result) => {
      if (!result.ok) setError(result.error)
    })
  }

  const remove = () => {
    if (deleting) return
    setDeleting(true)
    setError(null)
    void store.deleteRoutine(routine.id).then((result) => {
      setDeleting(false)
      setConfirming(null)
      if (!result.ok) setError(result.error)
    })
  }

  const nextLabel = routine.enabled
    ? formatNextRun(routine.nextRunAt, now)
    : t('work.routine.paused')
  const statusLabel = routine.lastStatus
    ? t(LAST_STATUS_LABELS[routine.lastStatus])
    : t('work.routine.noRuns')

  return (
    <li
      className="routine-row"
      data-enabled={enabled ? 'true' : 'false'}
      data-pending={pending || undefined}
    >
      <div className="routine-row-main">
        <button type="button" className="routine-row-open" onClick={openSession}>
          <span className="routine-row-title">{routine.name}</span>
          <span className="routine-row-detail">
            <span className="routine-row-schedule">
              <Icon name="clock" size={12} />
              <span>{schedule}</span>
            </span>
            <span className="routine-row-part">
              <span className="routine-row-sep" aria-hidden="true">
                ·
              </span>
              {nextLabel}
            </span>
            <span className="routine-row-part" data-status={routine.lastStatus ?? 'none'}>
              <span className="routine-row-sep" aria-hidden="true">
                ·
              </span>
              {statusLabel}
            </span>
          </span>
        </button>
        <div className="routine-row-actions">
          <button
            type="button"
            className="text-button routine-row-action"
            data-size="sm"
            data-variant="ghost"
            data-action="edit"
            aria-label={t('work.routine.edit', { name: routine.name })}
            onClick={() => {
              setError(null)
              setEditOpen(true)
            }}
          >
            {t('common.edit')}
          </button>
          {editOpen && routine.agentId && (
            <RoutineDialog
              agentId={routine.agentId}
              routine={routine}
              onClose={() => setEditOpen(false)}
            />
          )}
          <Dialog.Root
            open={confirming === 'run'}
            onOpenChange={(open) => setConfirming(open ? 'run' : null)}
          >
            <Dialog.Trigger asChild>
              <button
                type="button"
                className="text-button routine-row-action"
                data-size="sm"
                data-action="run"
                aria-label={t('work.routine.runNowLabel', { name: routine.name })}
              >
                {t('work.routine.runNow')}
              </button>
            </Dialog.Trigger>
            <Dialog.Portal container={container}>
              <Dialog.Overlay className="scrim" data-align="center" />
              <Dialog.Content className="routine-run-dialog">
                <Dialog.Title className="routine-run-dialog-title">
                  {t('work.routine.runNowTitle', { name: routine.name })}
                </Dialog.Title>
                <Dialog.Description className="routine-run-dialog-description">
                  {t('work.routine.runNowDescription')}
                </Dialog.Description>
                <div className="routine-run-dialog-actions">
                  <Dialog.Close asChild>
                    <button type="button" className="text-button">
                      {t('common.cancel')}
                    </button>
                  </Dialog.Close>
                  <button
                    type="button"
                    className="text-button"
                    data-variant="primary"
                    onClick={runNow}
                  >
                    {t('work.routine.runNow')}
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
          <Dialog.Root
            open={confirming === 'delete'}
            onOpenChange={(open) => setConfirming(open ? 'delete' : null)}
          >
            <Dialog.Trigger asChild>
              <button
                type="button"
                className="text-button routine-row-action routine-delete-button"
                data-size="sm"
                data-variant="ghost"
                data-action="delete"
                aria-label={t('work.routine.deleteLabel', { name: routine.name })}
              >
                {t('common.delete')}
              </button>
            </Dialog.Trigger>
            <Dialog.Portal container={container}>
              <Dialog.Overlay className="scrim" data-align="center">
                <Dialog.Content className="memory-dialog">
                  <Dialog.Title className="memory-dialog-title">
                    {t('work.routine.deleteTitle', { name: routine.name })}
                  </Dialog.Title>
                  <Dialog.Description className="memory-dialog-description">
                    {t('work.routine.deleteDescription')}
                  </Dialog.Description>
                  <div className="memory-dialog-actions">
                    <Dialog.Close asChild>
                      <button type="button" className="text-button" disabled={deleting}>
                        {t('common.cancel')}
                      </button>
                    </Dialog.Close>
                    <button
                      type="button"
                      className="text-button"
                      data-variant="danger"
                      disabled={deleting}
                      onClick={remove}
                    >
                      {t('common.delete')}
                    </button>
                  </div>
                </Dialog.Content>
              </Dialog.Overlay>
            </Dialog.Portal>
          </Dialog.Root>
          <Switch.Root
            className="switch"
            checked={enabled}
            disabled={pending}
            onCheckedChange={toggle}
            aria-label={t('work.routine.enabled', { name: routine.name })}
          >
            <Switch.Thumb className="switch-thumb" />
          </Switch.Root>
        </div>
      </div>
      {error && (
        <p className="routine-row-error" role="alert">
          {error}
        </p>
      )}
    </li>
  )
}
