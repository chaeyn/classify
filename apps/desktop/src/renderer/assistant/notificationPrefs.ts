import { useSyncExternalStore } from 'react'
import {
  NOTIFICATION_DEFAULTS,
  withBotMuted,
  withTeamMuted,
  type NotificationSettings,
  type NotificationsApi,
} from '../../shared/notifications'

function createMemoryApi(): NotificationsApi {
  let settings = NOTIFICATION_DEFAULTS
  const listeners = new Set<(next: NotificationSettings) => void>()
  return {
    get: async () => settings,
    async save(next) {
      settings = next
      for (const listener of listeners) listener(settings)
      return settings
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

let api: NotificationsApi = createMemoryApi()
let current: NotificationSettings = NOTIFICATION_DEFAULTS
const listeners = new Set<() => void>()

function publish(next: NotificationSettings): void {
  current = next
  for (const listener of listeners) listener()
}

export const notificationSettingsStore = {
  get: (): NotificationSettings => current,
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  start(bridge: NotificationsApi | undefined = window.classify?.notifications): () => void {
    if (bridge) api = bridge
    let live = true
    void api.get().then((settings) => {
      if (live) publish(settings)
    })
    const stop = api.onChange(publish)
    return () => {
      live = false
      stop()
    }
  },
  async save(next: NotificationSettings): Promise<void> {
    publish(next)
    try {
      publish(await api.save(next))
    } catch {
      publish(await api.get())
    }
  },
}

export function useNotificationSettings(): NotificationSettings {
  return useSyncExternalStore(
    notificationSettingsStore.subscribe,
    notificationSettingsStore.get,
    notificationSettingsStore.get,
  )
}

export function setAgentMuted(agentId: string, muted: boolean): Promise<void> {
  return notificationSettingsStore.save(withBotMuted(current, agentId, muted))
}

export function setGroupMuted(sessionKey: string, muted: boolean): Promise<void> {
  return notificationSettingsStore.save(withTeamMuted(current, sessionKey, muted))
}
