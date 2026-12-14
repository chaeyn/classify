import { t } from './i18n'

export const PHONE_PUSH_IDLE_MINUTES = [1, 5, 10, 15, 30] as const

export type PhonePushIdleMinutes = (typeof PHONE_PUSH_IDLE_MINUTES)[number]

export function parsePhonePushIdleMinutes(value: unknown): PhonePushIdleMinutes | null {
  return typeof value === 'number' &&
    PHONE_PUSH_IDLE_MINUTES.includes(value as PhonePushIdleMinutes)
    ? (value as PhonePushIdleMinutes)
    : null
}

export type NotificationSettings = {
  readonly enabled: boolean
  readonly sound: boolean
  readonly preview: boolean
  readonly mutedBots: readonly string[]
  readonly mutedTeams: readonly string[]
  readonly phonePushIdleMinutes: PhonePushIdleMinutes
}

export const NOTIFICATION_DEFAULTS: NotificationSettings = {
  enabled: true,
  sound: true,
  preview: true,
  mutedBots: [],
  mutedTeams: [],
  phonePushIdleMinutes: 10,
}

export const NOTIFICATIONS_CHANNELS = {
  get: 'notifications:get',
  save: 'notifications:save',
  changed: 'notifications:changed',
} as const

export interface NotificationsApi {
  get(): Promise<NotificationSettings>
  save(settings: NotificationSettings): Promise<NotificationSettings>
  onChange(listener: (settings: NotificationSettings) => void): () => void
}

const SWITCHES = ['enabled', 'sound', 'preview'] as const

export function parseNotificationSettings(raw: unknown): NotificationSettings | string {
  if (typeof raw !== 'object' || raw === null) return t('notifications.error.missing')
  const value = raw as Record<string, unknown>
  for (const key of SWITCHES) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') {
      return t('notifications.error.switch', { key })
    }
  }
  const mutedBots = parseStringList(value.mutedBots ?? value.mutedAgents, () =>
    t('notifications.error.mutedBots'),
  )
  if (typeof mutedBots === 'string') return mutedBots
  const mutedTeams = parseStringList(value.mutedTeams ?? value.mutedGroups, () =>
    t('notifications.error.mutedTeams'),
  )
  if (typeof mutedTeams === 'string') return mutedTeams
  const phonePushIdleMinutes =
    value.phonePushIdleMinutes === undefined
      ? NOTIFICATION_DEFAULTS.phonePushIdleMinutes
      : parsePhonePushIdleMinutes(value.phonePushIdleMinutes)
  if (phonePushIdleMinutes === null) return t('notifications.error.phonePushIdle')
  return {
    enabled: (value.enabled as boolean | undefined) ?? NOTIFICATION_DEFAULTS.enabled,
    sound: (value.sound as boolean | undefined) ?? NOTIFICATION_DEFAULTS.sound,
    preview: (value.preview as boolean | undefined) ?? NOTIFICATION_DEFAULTS.preview,
    mutedBots,
    mutedTeams,
    phonePushIdleMinutes,
  }
}

function parseStringList(value: unknown, label: () => string): readonly string[] | string {
  const list = value ?? []
  if (
    !Array.isArray(list) ||
    !list.every((id): id is string => typeof id === 'string' && id !== '')
  ) {
    return label()
  }
  return [...new Set(list)]
}

export function withBotMuted(
  settings: NotificationSettings,
  agentId: string,
  muted: boolean,
): NotificationSettings {
  const others = settings.mutedBots.filter((id) => id !== agentId)
  return { ...settings, mutedBots: muted ? [...others, agentId] : others }
}

export function withTeamMuted(
  settings: NotificationSettings,
  sessionKey: string,
  muted: boolean,
): NotificationSettings {
  const others = settings.mutedTeams.filter((key) => key !== sessionKey)
  return { ...settings, mutedTeams: muted ? [...others, sessionKey] : others }
}
