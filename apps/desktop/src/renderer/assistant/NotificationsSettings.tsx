import * as Switch from '@radix-ui/react-switch'
import type { Agent } from '../../shared/assistant'
import { parsePhonePushIdleMinutes, PHONE_PUSH_IDLE_MINUTES } from '../../shared/notifications'
import { useT } from '../i18n'
import { useResolvedAppearance } from './botAppearance'
import { useAssistantState } from './context'
import {
  notificationSettingsStore,
  setAgentMuted,
  useNotificationSettings,
} from './notificationPrefs'
import { selectAgents } from './store'
import { Group, Row } from './ui'

function Toggle({
  label,
  checked,
  disabled = false,
  onChange,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange(checked: boolean): void
}) {
  return (
    <Switch.Root
      className="switch"
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      aria-label={label}
    >
      <Switch.Thumb className="switch-thumb" />
    </Switch.Root>
  )
}

function BotMuteRow({
  agent,
  muted,
  disabled,
}: {
  agent: Agent
  muted: boolean
  disabled: boolean
}) {
  const t = useT()
  const name = useResolvedAppearance(agent.id, agent.name).displayName
  return (
    <Row
      label={name}
      description={muted ? t('notifications.mutedHint') : t('notifications.unmutedHint')}
    >
      <Toggle
        label={t('notifications.muteName', { name })}
        checked={muted}
        disabled={disabled}
        onChange={(next) => void setAgentMuted(agent.id, next)}
      />
    </Row>
  )
}

export function NotificationsSettings() {
  const t = useT()
  const settings = useNotificationSettings()
  const agents = selectAgents(useAssistantState())
  const off = !settings.enabled
  const save = (patch: Partial<typeof settings>) =>
    void notificationSettingsStore.save({ ...settings, ...patch })

  return (
    <>
      <Group title={t('notifications.title')}>
        <Row label={t('notifications.show')} description={t('notifications.showHint')}>
          <Toggle
            label={t('notifications.show')}
            checked={settings.enabled}
            onChange={(enabled) => save({ enabled })}
          />
        </Row>
        <Row label={t('notifications.sound')} description={t('notifications.soundHint')}>
          <Toggle
            label={t('notifications.sound')}
            checked={settings.sound}
            disabled={off}
            onChange={(sound) => save({ sound })}
          />
        </Row>
        <Row label={t('notifications.preview')} description={t('notifications.previewHint')}>
          <Toggle
            label={t('notifications.preview')}
            checked={settings.preview}
            disabled={off}
            onChange={(preview) => save({ preview })}
          />
        </Row>
        <Row
          label={t('notifications.phonePushIdle')}
          description={t('notifications.phonePushIdleHint')}
        >
          <select
            aria-label={t('notifications.phonePushIdle')}
            className="text-input import-field"
            value={String(settings.phonePushIdleMinutes)}
            onChange={(event) => {
              const minutes = parsePhonePushIdleMinutes(Number(event.target.value))
              if (minutes !== null) save({ phonePushIdleMinutes: minutes })
            }}
          >
            {PHONE_PUSH_IDLE_MINUTES.map((minutes) => (
              <option key={minutes} value={minutes}>
                {t('notifications.phonePushIdleOption', { minutes })}
              </option>
            ))}
          </select>
        </Row>
      </Group>
      <Group title={t('notifications.muteBots')}>
        {agents.length === 0 ? (
          <p className="settings-empty">{t('notifications.noBots')}</p>
        ) : (
          agents.map((agent) => (
            <BotMuteRow
              key={agent.id}
              agent={agent}
              muted={settings.mutedBots.includes(agent.id)}
              disabled={off}
            />
          ))
        )}
      </Group>
    </>
  )
}
