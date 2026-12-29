import type { ChainEntry, TaskPatch } from '@chaeyn/classify-protocol'
import { useState } from 'react'
import { modelIdName } from '../../shared/chat-default'
import { formatModelRef, parseModelRef } from '../../shared/model-chains'
import type { Choice } from '../../shared/session-settings'
import {
  taskChoiceModelOption,
  taskChoiceProvider,
  taskChoiceRef,
  type TaskModelChoice,
} from '../../shared/task-models'
import { useT } from '../i18n'
import { useAssistant } from './context'
import { Icon } from './icons'
import { ModelPicker, modelEffortLabel } from './ModelPicker'
import { useTaskModels } from './useTaskModels'
import './models-settings.css'

function matchingChoice(
  choices: readonly TaskModelChoice[],
  entry: ChainEntry | null,
): TaskModelChoice | undefined {
  if (!entry) return undefined
  const ref = formatModelRef(entry)
  return (
    choices.find((choice) => taskChoiceRef(choice) === ref) ??
    choices.find((choice) => choice.model === entry.model)
  )
}

export function NewBotDefaultCard() {
  const t = useT()
  const { taskModels: api = null } = useAssistant()
  const snapshot = useTaskModels(api)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!api) return null

  const view = snapshot.state === 'ready' ? snapshot.view : null
  const tier = view?.tasks.default ?? null
  const entry = tier?.model ?? null
  const selectedRef = entry ? formatModelRef(entry) : null
  const choices = view?.choices ?? []
  const choice = matchingChoice(choices, entry)
  const options = choices.map(taskChoiceModelOption)
  const selectedOption =
    options.find((option) => option.ref === selectedRef) ??
    (choice ? taskChoiceModelOption(choice) : undefined)
  const currentName =
    selectedOption?.short ??
    selectedOption?.name ??
    choice?.name ??
    (entry ? modelIdName(entry.model) : t('models.task.noModel'))
  const currentProvider =
    selectedOption?.provider ?? (choice ? taskChoiceProvider(choice.icon) : undefined)
  const baseLevels = selectedOption?.thinkingLevels ?? []
  const effortLevels: Choice[] =
    tier?.effort && !baseLevels.some((level) => level.id === tier.effort)
      ? [...baseLevels, { id: tier.effort, label: tier.effort }]
      : baseLevels
  const currentEffortLabel = tier?.effort ? modelEffortLabel(tier.effort) : t('composer.default')

  const save = async (patch: TaskPatch) => {
    if (saving) return
    setSaving(true)
    setError(null)
    const result = await api.update(patch)
    setSaving(false)
    if (!result.ok) setError(t('models.couldNotSave', { error: result.error }))
  }

  const body =
    snapshot.state === 'ready' && tier ? (
      <>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{t('models.newBotDefault.model')}</span>
          </div>
          <div className="settings-row-control">
            <ModelPicker
              models={options}
              current={{
                name: currentName,
                effort: currentEffortLabel,
                ...(tier.effort ? { effortId: tier.effort } : {}),
                ...(currentProvider ? { provider: currentProvider } : {}),
              }}
              selectedRef={selectedRef}
              effort={{
                levels: effortLevels,
                value: tier.effort,
                onPick: (level) => void save({ tier: 'default', effort: level }),
              }}
              saving={saving}
              onPickModel={(ref) => {
                const picked = parseModelRef(ref)
                if (picked) void save({ tier: 'default', model: picked })
              }}
              trigger={
                <button
                  type="button"
                  className="control-chip models-default-trigger"
                  aria-label={t('composer.modelAndEffortWith', {
                    text: `${currentName} ${currentEffortLabel}`,
                  })}
                  disabled={saving}
                >
                  <span className="control-chip-text">{currentName}</span>
                  <span className="models-default-effort" data-effort={tier.effort ?? ''}>
                    {currentEffortLabel}
                  </span>
                  <Icon name="chevronDown" size={12} />
                </button>
              }
              align="end"
              side="bottom"
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{t('models.newBotDefault.effort')}</span>
          </div>
          <div className="settings-row-control">
            {selectedRef === null ? (
              <span className="settings-row-description">
                {t('models.newBotDefault.pickModel')}
              </span>
            ) : effortLevels.length === 0 ? (
              <span className="settings-row-description">{t('models.task.noEffort')}</span>
            ) : (
              <select
                className="text-input models-default-effort-select"
                aria-label={t('models.newBotDefault.effort')}
                value={tier.effort ?? ''}
                disabled={saving}
                onChange={(event) =>
                  void save({
                    tier: 'default',
                    effort: event.target.value === '' ? null : event.target.value,
                  })
                }
              >
                <option value="">{t('composer.default')}</option>
                {effortLevels.map((level) => (
                  <option key={level.id} value={level.id}>
                    {modelEffortLabel(level.id)}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{t('models.newBotDefault.source')}</span>
            <span className="settings-row-description">
              {tier.source === 'auto'
                ? t('models.newBotDefault.automatic')
                : t('models.newBotDefault.manual')}
            </span>
          </div>
          <div className="settings-row-control">
            <button
              type="button"
              className="text-button"
              data-size="sm"
              disabled={saving || tier.source === 'auto'}
              onClick={() => void save({ tier: 'default', reset: true })}
            >
              {t('models.task.reset')}
            </button>
          </div>
        </div>
        {tier.change && <p className="settings-card-note">{tier.change}</p>}
        {error && (
          <p className="settings-card-note" data-tone="danger" role="alert">
            {error}
          </p>
        )}
      </>
    ) : snapshot.state === 'loading' ? (
      <p className="settings-empty" role="status">
        {t('models.newBotDefault.loading')}
      </p>
    ) : snapshot.state === 'failed' ? (
      <p className="settings-card-note" data-tone="danger" role="alert">
        {t('models.newBotDefault.loadError', { error: snapshot.error })}
      </p>
    ) : (
      <p className="settings-empty">{t('models.newBotDefault.offline')}</p>
    )

  return (
    <section
      className="settings-group models-new-bot-default"
      aria-label={t('models.newBotDefault.title')}
    >
      <h4 className="settings-group-title">{t('models.newBotDefault.title')}</h4>
      <div className="settings-card">
        <p className="settings-card-note">{t('models.newBotDefault.description')}</p>
        {body}
      </div>
    </section>
  )
}
