import { describe, expect, it } from 'vitest'
import { NOTIFICATION_DEFAULTS } from '../../shared/notifications'
import { desktopActive, gateNotice, type Notice } from './notices'

const DESK = 'agent:chief:desk'
const GROUP = 'agent:chief:group-desk'

describe('desktopActive', () => {
  it('is active while the computer was used within the timeout', () => {
    expect(desktopActive(0, 10)).toBe(true)
    expect(desktopActive(599, 10)).toBe(true)
    expect(desktopActive(59, 1)).toBe(true)
  })

  it('is inactive once the computer is idle past the timeout', () => {
    expect(desktopActive(600, 10)).toBe(false)
    expect(desktopActive(60, 1)).toBe(false)
    expect(desktopActive(1800, 30)).toBe(false)
  })
})

describe('gateNotice', () => {
  const notice: Notice = {
    kind: 'reply',
    agentId: 'chief',
    title: 'Chief',
    body: 'Here is the plan',
    sessionKey: DESK,
  }
  const context = { settings: NOTIFICATION_DEFAULTS, focused: false, openKey: DESK }

  it('shows a notice while the window is in the background, even for the open chat', () => {
    expect(gateNotice(notice, context)).toEqual({
      agentId: 'chief',
      title: 'Chief',
      body: 'Here is the plan',
      sessionKey: DESK,
      silent: false,
    })
  })

  it('shows a notice for another chat while the window is focused', () => {
    expect(
      gateNotice(notice, { ...context, focused: true, openKey: 'agent:research:main' }),
    ).not.toBeNull()
  })

  it('hides a notice for the chat the user is looking at', () => {
    expect(gateNotice(notice, { ...context, focused: true })).toBeNull()
  })

  it('shows nothing when notifications are off or the bot is muted', () => {
    const off = { ...NOTIFICATION_DEFAULTS, enabled: false }
    const muted = { ...NOTIFICATION_DEFAULTS, mutedBots: ['chief'] }
    expect(gateNotice(notice, { ...context, settings: off })).toBeNull()
    expect(gateNotice(notice, { ...context, settings: muted })).toBeNull()
  })

  it('shows nothing when the chat itself is muted', () => {
    const muted = { ...NOTIFICATION_DEFAULTS, mutedTeams: [DESK] }
    expect(gateNotice(notice, { ...context, settings: muted })).toBeNull()
    expect(
      gateNotice({ ...notice, sessionKey: GROUP }, { ...context, settings: muted }),
    ).not.toBeNull()
  })

  it('hides the preview and the sound when they are off', () => {
    const quiet = { ...NOTIFICATION_DEFAULTS, preview: false, sound: false }
    expect(gateNotice(notice, { ...context, settings: quiet })).toEqual({
      agentId: 'chief',
      title: 'Chief',
      body: 'New message',
      sessionKey: DESK,
      silent: true,
    })
    expect(
      gateNotice(
        { ...notice, kind: 'worker-failed', body: 'Worker failed: pong-check' },
        { ...context, settings: quiet },
      )?.body,
    ).toBe('Worker failed')
  })
})
