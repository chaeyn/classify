import * as Switch from '@radix-ui/react-switch'
import { useState } from 'react'
import {
  SERVER_EFFORTS,
  type ServerDefaultsPatch,
  type ServerSettingsSnapshot,
} from '../../shared/server-settings'
import { DEFAULT_CHOICE, thinkingLabel, type Availability } from '../../shared/session-settings'
import { DEVICE_KIND_LABEL, choiceLabel, snapshotChoices } from '../../shared/server-devices'
import { serverLocationAutomaticLabel, serverLocationLabel } from '../runs/format'
import { ChoiceMenu } from './ChatControls'
import { useAssistant } from './context'
import { Group, Row } from './ui'
import { useServerDevices } from './useServerDevices'
import { useServerSettings } from './useServerSettings'
import { useServerFeature } from '../update/useServerFeature'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { formatDateTime, t, useT } from '../i18n'

function availabilityOf(snapshot: ServerSettingsSnapshot, saving: boolean): Availability {
  switch (snapshot.state) {
    case 'loading':
    case 'off':
      return { ok: false, reason: t('system.defaults.loading') }
    case 'offline':
      return { ok: false, reason: t('system.defaults.offline') }
    case 'failed':
      return { ok: false, reason: snapshot.error }
    case 'ready':
      return saving ? { ok: false, reason: t('common.saving') } : { ok: true }
  }
}

export function ServerDefaults() {
  const t = useT()
  const { serverSettings = null, platform } = useAssistant()
  const snapshot = useServerSettings(serverSettings)
  const devices = useServerDevices()
  const handoff = useServerFeature('handoff.answer')
  const handoffHold = useServerFeature('handoff.hold')
  const replySuggest = useServerFeature('conversation.suggestReply')
  const replyStyle = useServerFeature('conversation.suggestReply.reset')
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resetError, setResetError] = useState<string | null>(null)

  if (!serverSettings || snapshot.state === 'off') return null

  const defaults =
    snapshot.state === 'ready' || snapshot.state === 'offline' ? snapshot.defaults : null
  const availability = availabilityOf(snapshot, saving)
  const choices = snapshotChoices(devices)

  const save = async (patch: ServerDefaultsPatch) => {
    setSaving(true)
    setError(null)
    const result = await serverSettings.update(patch)
    setSaving(false)
    if (!result.ok) setError(result.error)
  }

  const resetStyle = async () => {
    setResetting(true)
    setResetError(null)
    const result = await serverSettings.resetReplyStyle()
    setResetting(false)
    if (!result.ok) setResetError(result.error)
  }

  return (
    <Group title={t('system.defaults.title')}>
      <Row label={t('system.defaults.effort')} description={t('system.defaults.effortDescription')}>
        <ChoiceMenu
          name={t('system.defaults.effortName')}
          compact
          text={
            defaults
              ? defaults.effort
                ? thinkingLabel(defaults.effort)
                : t('system.defaults.default')
              : t('common.loading')
          }
          availability={availability}
          items={[
            {
              id: DEFAULT_CHOICE,
              label: t('system.defaults.default'),
              detail: t('system.defaults.defaultDetail'),
            },
            ...SERVER_EFFORTS.map((effort) => ({ id: effort, label: thinkingLabel(effort) })),
          ]}
          value={defaults ? (defaults.effort ?? DEFAULT_CHOICE) : ''}
          align="end"
          side="bottom"
          onSelect={(id) => void save({ effort: id || null })}
        />
      </Row>
      {devices.state !== 'off' && (
        <Row
          label={t('system.defaults.location')}
          description={t('system.defaults.locationDescription')}
        >
          <ChoiceMenu
            name={t('system.defaults.locationName')}
            compact
            icon="computer"
            text={
              defaults
                ? serverLocationLabel(choices, defaults.device, platform)
                : t('common.loading')
            }
            availability={availability}
            items={[
              {
                id: DEFAULT_CHOICE,
                label: serverLocationAutomaticLabel(),
                detail: t('system.defaults.automaticDetail'),
              },
              ...choices.map((choice) => ({
                id: choice.id,
                label: choiceLabel(choice, platform),
                detail: t(DEVICE_KIND_LABEL[choice.kind]),
              })),
            ]}
            value={defaults ? (defaults.device ?? DEFAULT_CHOICE) : ''}
            align="end"
            side="bottom"
            onSelect={(id) => void save({ device: id || null })}
          />
        </Row>
      )}
      <Row label={t('system.defaults.resume')} description={t('system.defaults.resumeDescription')}>
        <Switch.Root
          className="switch"
          checked={defaults?.resume ?? true}
          disabled={!availability.ok}
          onCheckedChange={(resume) => void save({ resume })}
          aria-label={t('system.defaults.resume')}
        >
          <Switch.Thumb className="switch-thumb" />
        </Switch.Root>
      </Row>
      <Row label={t('system.defaults.soul')} description={t('system.defaults.soulDescription')}>
        <ChoiceMenu
          name={t('system.defaults.soulName')}
          icon="settings"
          text={
            defaults
              ? t(
                  defaults.soulApply === 'approve'
                    ? 'system.defaults.soulApprove'
                    : 'system.defaults.soulAuto',
                )
              : t('common.loading')
          }
          availability={availability}
          items={[
            { id: 'auto', label: t('system.defaults.soulAuto') },
            { id: 'approve', label: t('system.defaults.soulApprove') },
          ]}
          value={defaults?.soulApply ?? ''}
          align="end"
          side="bottom"
          onSelect={(id) => void save({ soulApply: id === 'approve' ? 'approve' : 'auto' })}
        />
      </Row>
      {handoff.kind === 'ready' && (
        <Row
          label={t('system.defaults.handoff')}
          description={t('system.defaults.handoffDescription')}
        >
          <ChoiceMenu
            name={t('system.defaults.handoffName')}
            icon="settings"
            text={
              defaults
                ? t(
                    defaults.handoff === 'auto'
                      ? 'system.defaults.handoffAuto'
                      : 'system.defaults.handoffAsk',
                  )
                : t('common.loading')
            }
            availability={availability}
            items={[
              { id: 'ask', label: t('system.defaults.handoffAsk') },
              { id: 'auto', label: t('system.defaults.handoffAuto') },
            ]}
            value={defaults?.handoff ?? ''}
            align="end"
            side="bottom"
            onSelect={(id) => void save({ handoff: id === 'auto' ? 'auto' : 'ask' })}
          />
        </Row>
      )}
      {handoff.kind === 'ready' && handoffHold.kind === 'ready' && (
        <Row
          label={t('system.defaults.handoffSeconds')}
          description={t('system.defaults.handoffSecondsDescription')}
        >
          <ChoiceMenu
            name={t('system.defaults.handoffSeconds')}
            icon="settings"
            text={
              defaults
                ? t('system.defaults.handoffSecondsValue', { seconds: defaults.handoffSeconds })
                : t('common.loading')
            }
            availability={availability}
            items={secondsChoices(defaults?.handoffSeconds).map((seconds) => ({
              id: String(seconds),
              label: t('system.defaults.handoffSecondsValue', { seconds }),
            }))}
            value={defaults ? String(defaults.handoffSeconds) : ''}
            align="end"
            side="bottom"
            onSelect={(id) => void save({ handoffSeconds: Number(id) })}
          />
        </Row>
      )}
      {replySuggest.kind === 'missing' ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <UpdateNeeded missing={replySuggest.missing} />
          </div>
        </div>
      ) : (
        <>
          <Row
            label={t('system.defaults.replySuggest')}
            description={t('system.defaults.replySuggestDescription')}
          >
            <Switch.Root
              className="switch"
              checked={defaults?.replySuggest ?? true}
              disabled={!availability.ok}
              onCheckedChange={(replySuggestEnabled) =>
                void save({ replySuggest: replySuggestEnabled })
              }
              aria-label={t('system.defaults.replySuggest')}
            >
              <Switch.Thumb className="switch-thumb" />
            </Switch.Root>
          </Row>
          {replyStyle.kind === 'missing' ? (
            <div className="settings-row">
              <div className="settings-row-text">
                <UpdateNeeded missing={replyStyle.missing} />
              </div>
            </div>
          ) : replyStyle.kind === 'ready' ? (
            <div className="settings-row reply-style">
              <div className="settings-row-text">
                <span className="settings-row-label">{t('system.defaults.replyStyle')}</span>
                <span className="settings-row-description reply-style-text">
                  {defaults?.replyStyle
                    ? defaults.replyStyle.text
                    : t('system.defaults.replyStyleNotBuilt')}
                </span>
                {defaults?.replyStyle && (
                  <span className="settings-row-description reply-style-built">
                    {t('system.defaults.replyStyleBuilt', {
                      date: formatDateTime(Date.parse(defaults.replyStyle.builtAt), {
                        dateStyle: 'medium',
                      }),
                      count: defaults.replyStyle.fromCount,
                    })}
                  </span>
                )}
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="text-button"
                  disabled={!availability.ok || resetting}
                  onClick={() => void resetStyle()}
                >
                  {resetting ? t('common.loading') : t('system.defaults.replyStyleReset')}
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
      {error && (
        <p className="status-line" data-tone="error" role="alert">
          <span className="status-line-dot" aria-hidden="true" />
          {t('system.defaults.couldntSave', { error })}
        </p>
      )}
      {resetError && (
        <p className="status-line" data-tone="error" role="alert">
          <span className="status-line-dot" aria-hidden="true" />
          {t('system.defaults.couldntReset', { error: resetError })}
        </p>
      )}
    </Group>
  )
}

function secondsChoices(current: number | undefined): number[] {
  const presets = [10, 15, 30, 60, 120]
  return current === undefined || presets.includes(current)
    ? presets
    : [...presets, current].sort((a, b) => a - b)
}
