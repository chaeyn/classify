import { describe, expect, it } from 'vitest'
import {
  NOTIFICATION_DEFAULTS,
  parseNotificationSettings,
  withBotMuted,
  withTeamMuted,
} from './notifications'

describe('parseNotificationSettings', () => {
  it('reads every field and drops repeated muted bots', () => {
    expect(
      parseNotificationSettings({
        enabled: false,
        sound: false,
        preview: false,
        mutedBots: ['chief', 'research', 'chief'],
        mutedTeams: ['agent:chief:group-desk', 'agent:chief:group-desk'],
      }),
    ).toEqual({
      enabled: false,
      sound: false,
      preview: false,
      mutedBots: ['chief', 'research'],
      mutedTeams: ['agent:chief:group-desk'],
      phonePushIdleMinutes: 10,
    })
  })

  it('accepts each offered phone push idle timeout', () => {
    expect(NOTIFICATION_DEFAULTS.phonePushIdleMinutes).toBe(10)
    for (const phonePushIdleMinutes of [1, 5, 10, 15, 30]) {
      expect(parseNotificationSettings({ phonePushIdleMinutes })).toMatchObject({
        phonePushIdleMinutes,
      })
    }
  })

  it('rejects a phone push idle timeout that is not one of the offered values', () => {
    expect(typeof parseNotificationSettings({ phonePushIdleMinutes: 7 })).toBe('string')
    expect(typeof parseNotificationSettings({ phonePushIdleMinutes: '10' })).toBe('string')
  })

  it('fills fields an older file does not have with the defaults', () => {
    expect(parseNotificationSettings({})).toEqual(NOTIFICATION_DEFAULTS)
    expect(parseNotificationSettings({ sound: false })).toEqual({
      ...NOTIFICATION_DEFAULTS,
      sound: false,
    })
  })

  it('rejects values of the wrong type', () => {
    expect(typeof parseNotificationSettings(null)).toBe('string')
    expect(typeof parseNotificationSettings({ enabled: 'yes' })).toBe('string')
    expect(typeof parseNotificationSettings({ mutedBots: 'chief' })).toBe('string')
    expect(typeof parseNotificationSettings({ mutedBots: ['chief', 3] })).toBe('string')
    expect(typeof parseNotificationSettings({ mutedBots: [''] })).toBe('string')
    expect(typeof parseNotificationSettings({ mutedTeams: 'agent:chief:group-desk' })).toBe(
      'string',
    )
  })
})

describe('withBotMuted', () => {
  it('mutes a bot once and unmutes it', () => {
    const muted = withBotMuted(NOTIFICATION_DEFAULTS, 'chief', true)
    expect(muted.mutedBots).toEqual(['chief'])
    expect(withBotMuted(muted, 'chief', true).mutedBots).toEqual(['chief'])
    expect(withBotMuted(muted, 'chief', false).mutedBots).toEqual([])
  })
})

describe('withTeamMuted', () => {
  it('mutes a group once and unmutes it', () => {
    const key = 'agent:chief:group-desk'
    const muted = withTeamMuted(NOTIFICATION_DEFAULTS, key, true)
    expect(muted.mutedTeams).toEqual([key])
    expect(withTeamMuted(muted, key, true).mutedTeams).toEqual([key])
    expect(withTeamMuted(muted, key, false).mutedTeams).toEqual([])
    expect(muted.mutedBots).toEqual([])
  })

  it('reads the muted lists an older version stored under agent and group names', () => {
    const parsed = parseNotificationSettings({ mutedAgents: ['chief'], mutedGroups: ['k'] })
    expect(parsed).toMatchObject({ mutedBots: ['chief'], mutedTeams: ['k'] })
    expect(parsed).not.toHaveProperty('mutedAgents')
  })
})
