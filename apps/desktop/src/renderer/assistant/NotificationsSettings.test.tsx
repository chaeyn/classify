// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import {
  NOTIFICATION_DEFAULTS,
  type NotificationSettings,
  type NotificationsApi,
} from '../../shared/notifications'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantContext } from './context'
import { notificationSettingsStore } from './notificationPrefs'
import { NotificationsSettings } from './NotificationsSettings'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const agent = (id: string, name: string): Agent => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('chief', 'Chief'), agent('research', 'Research')],
  sessions: [],
  routines: [],
}

function fakeNotifications(initial: NotificationSettings) {
  let saved = initial
  const save = vi.fn(async (next: NotificationSettings) => {
    saved = next
    return saved
  })
  const api: NotificationsApi = {
    get: async () => saved,
    save,
    onChange: () => () => undefined,
  }
  return { api, save }
}

let stop = () => {}

beforeEach(() => {
  stop = () => {}
})

afterEach(() => {
  stop()
  cleanup()
  setCurrentLanguage('en')
})

async function renderSettings(initial: NotificationSettings = NOTIFICATION_DEFAULTS) {
  const notifications = fakeNotifications(initial)
  stop = notificationSettingsStore.start(notifications.api)
  const store = createAssistantStore({
    snapshot: async () => ({ index, runs: [], subagents: [] }),
    subscribe: () => () => undefined,
    openSession: async () => [],
    listReactions: async () => ({}),
  } as unknown as AssistantApi)
  store.start()
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'darwin',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <NotificationsSettings />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await act(async () => undefined)
  return notifications
}

const switchNamed = (name: string) => screen.getByRole('switch', { name })

describe('NotificationsSettings', () => {
  it('saves the three switches to the main process', async () => {
    const { save } = await renderSettings()
    expect(switchNamed('Show notifications').getAttribute('aria-checked')).toBe('true')

    fireEvent.click(switchNamed('Show message preview'))
    await act(async () => undefined)
    expect(save).toHaveBeenLastCalledWith({ ...NOTIFICATION_DEFAULTS, preview: false })

    fireEvent.click(switchNamed('Show notifications'))
    await act(async () => undefined)
    expect(save).toHaveBeenLastCalledWith({
      ...NOTIFICATION_DEFAULTS,
      preview: false,
      enabled: false,
    })
    expect(switchNamed('Play a sound').hasAttribute('disabled')).toBe(true)
    expect(switchNamed('Mute Research').hasAttribute('disabled')).toBe(true)
  })

  it('saves how long the computer may be idle before the phone gets pushes', async () => {
    const { save } = await renderSettings()
    const select = screen.getByLabelText('Send to phone after the computer is idle for')
    expect((select as HTMLSelectElement).value).toBe('10')

    fireEvent.change(select, { target: { value: '5' } })
    await act(async () => undefined)
    expect(save).toHaveBeenLastCalledWith({ ...NOTIFICATION_DEFAULTS, phonePushIdleMinutes: 5 })
  })

  it('mutes and unmutes one bot', async () => {
    const { save } = await renderSettings({ ...NOTIFICATION_DEFAULTS, mutedBots: ['chief'] })
    expect(switchNamed('Mute Chief').getAttribute('aria-checked')).toBe('true')
    expect(switchNamed('Mute Research').getAttribute('aria-checked')).toBe('false')

    fireEvent.click(switchNamed('Mute Research'))
    await act(async () => undefined)
    expect(save).toHaveBeenLastCalledWith({
      ...NOTIFICATION_DEFAULTS,
      mutedBots: ['chief', 'research'],
    })

    fireEvent.click(switchNamed('Mute Chief'))
    await act(async () => undefined)
    expect(save).toHaveBeenLastCalledWith({ ...NOTIFICATION_DEFAULTS, mutedBots: ['research'] })
    expect(switchNamed('Mute Chief').getAttribute('aria-checked')).toBe('false')
  })

  it('shows Korean labels when the language is Korean', async () => {
    setCurrentLanguage('ko', ['ko-KR'])
    await renderSettings()
    expect(switchNamed('알림 표시').getAttribute('aria-checked')).toBe('true')
    expect(switchNamed('Research 알림 끄기')).toBeTruthy()
  })
})
