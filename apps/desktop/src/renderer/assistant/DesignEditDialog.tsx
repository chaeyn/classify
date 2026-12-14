import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState } from 'react'
import { NO_NEW_BOT_MODELS, parseModelRef, type NewBotModels } from '../../shared/model-chains'
import type { DesignOverrides, DesignProposal } from '../../shared/assistant'
import { humanSchedule } from '../../shared/routine-schedule'
import { useT } from '../i18n'
import { useAssistant, usePortalContainer } from './context'

export function DesignEditDialog({
  proposal,
  onClose,
  onSubmit,
}: {
  proposal: DesignProposal
  onClose(): void
  onSubmit(overrides: DesignOverrides): void
}) {
  const t = useT()
  const { store } = useAssistant()
  const container = usePortalContainer()
  const [name, setName] = useState(proposal.name)
  const [job, setJob] = useState(proposal.job)
  const [notDo, setNotDo] = useState(proposal.notDo.join('\n'))
  const [connectors, setConnectors] = useState<readonly string[]>(proposal.connectors)
  const [withRoutine, setWithRoutine] = useState(proposal.routine !== null)
  const [models, setModels] = useState<NewBotModels>(NO_NEW_BOT_MODELS)
  const [model, setModel] = useState('')

  useEffect(() => {
    let live = true
    void store.newBotModels().then((next) => {
      if (live) setModels(next)
    })
    return () => {
      live = false
    }
  }, [store])

  const routineText =
    proposal.routine === null
      ? ''
      : proposal.routine.schedule.kind === 'weekly'
        ? humanSchedule(
            proposal.routine.schedule.days,
            proposal.routine.schedule.times,
            proposal.routine.schedule.tz,
          )
        : proposal.routine.name

  const submit = () => {
    const trimmed = name.trim()
    if (trimmed.length === 0) return
    const picked = model === '' ? null : parseModelRef(model)
    onSubmit({
      name: trimmed,
      job: job.trim().length === 0 ? proposal.job : job.trim(),
      notDo: notDo
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .slice(0, 3),
      connectors: [...connectors],
      routine: withRoutine ? proposal.routine : null,
      model: picked,
    })
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="memory-dialog design-edit-dialog" aria-describedby={undefined}>
            <Dialog.Title className="memory-dialog-title">
              {t('chat.design.editTitle')}
            </Dialog.Title>
            <div className="design-edit-fields">
              <label className="design-edit-field">
                <span>{t('chat.design.editName')}</span>
                <input
                  className="text-input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="design-edit-field">
                <span>{t('chat.design.editJob')}</span>
                <textarea
                  className="text-input"
                  rows={3}
                  value={job}
                  onChange={(event) => setJob(event.target.value)}
                />
              </label>
              <label className="design-edit-field">
                <span>{t('chat.design.editNotFor')}</span>
                <textarea
                  className="text-input"
                  rows={2}
                  value={notDo}
                  onChange={(event) => setNotDo(event.target.value)}
                />
              </label>
              {proposal.connectors.length > 0 ? (
                <fieldset className="design-edit-field">
                  <legend>{t('chat.design.editConnectors')}</legend>
                  {proposal.connectors.map((connector) => (
                    <label key={connector} className="design-edit-check">
                      <input
                        type="checkbox"
                        checked={connectors.includes(connector)}
                        onChange={(event) =>
                          setConnectors((current) =>
                            event.target.checked
                              ? [...current, connector]
                              : current.filter((id) => id !== connector),
                          )
                        }
                      />
                      <span>{connector}</span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {proposal.routine !== null ? (
                <label className="design-edit-check">
                  <input
                    type="checkbox"
                    checked={withRoutine}
                    onChange={(event) => setWithRoutine(event.target.checked)}
                  />
                  <span>{t('chat.design.editRoutine', { routine: routineText })}</span>
                </label>
              ) : null}
              {models.options.length > 0 ? (
                <label className="design-edit-field">
                  <span>{t('chat.design.editModel')}</span>
                  <select
                    className="text-input"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                  >
                    <option value="">{t('chat.design.editModelDefault')}</option>
                    {models.options.map((option) => (
                      <option
                        key={option.ref}
                        value={option.ref}
                        disabled={option.unavailable !== null}
                      >
                        {option.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
            <div className="memory-dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="text-button">
                  {t('common.cancel')}
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="text-button"
                data-variant="primary"
                disabled={name.trim().length === 0}
                onClick={submit}
              >
                {t('common.create')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
