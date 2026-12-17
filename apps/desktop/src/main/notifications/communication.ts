import type { OsNotification, OsNotificationOptions } from '../assistant/osNotices'
import {
  errorStack,
  guardNativeCallback,
  type NativeErrorReporter,
} from '../nativeCallback'

export type CommunicationPayload = {
  id: string
  threadId: string
  senderName: string
  title: string
  body: string
  silent: boolean
  avatarPath: string
}

export type NativeAddon = {
  isSupported(): boolean
  hasEntitlement(): boolean
  setClickHandler(handler: (id: string) => void): void
  post(payload: CommunicationPayload): boolean
  remove(id: string): void
}

type NativeNotifier = {
  post(payload: CommunicationPayload): boolean
  remove(id: string): void
  onClick(listener: (id: string) => void): () => void
}

export type DesktopNotificationFactory = (options: OsNotificationOptions) => OsNotification

export function communicationPayload(
  options: OsNotificationOptions,
  avatarPath: string,
): CommunicationPayload {
  return {
    id: options.id,
    threadId: options.groupId,
    senderName: options.senderName,
    title: options.title,
    body: options.body,
    silent: options.silent,
    avatarPath,
  }
}

function isNativeAddon(value: unknown): value is NativeAddon {
  if (typeof value !== 'object' || value === null) return false
  const addon = value as Record<string, unknown>
  return (
    typeof addon['isSupported'] === 'function' &&
    typeof addon['hasEntitlement'] === 'function' &&
    typeof addon['setClickHandler'] === 'function' &&
    typeof addon['post'] === 'function' &&
    typeof addon['remove'] === 'function'
  )
}

export function createNativeNotifier(
  addon: NativeAddon,
  report: NativeErrorReporter = () => undefined,
): NativeNotifier {
  const listeners = new Set<(id: string) => void>()
  addon.setClickHandler(
    guardNativeCallback(
      'notifications click',
      (id: string) => {
        for (const listener of [...listeners]) listener(id)
      },
      report,
    ),
  )
  return {
    post: (payload) => {
      try {
        return addon.post(payload)
      } catch {
        return false
      }
    },
    remove: (id) => {
      try {
        addon.remove(id)
      } catch {
        return
      }
    },
    onClick(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function loadNativeNotifier({
  platform,
  load,
  log = () => undefined,
}: {
  platform: NodeJS.Platform
  load: () => unknown
  log?: (message: string) => void
}): NativeNotifier | null {
  if (platform !== 'darwin') return null
  let addon: NativeAddon
  try {
    const loaded: unknown = load()
    if (!isNativeAddon(loaded)) {
      log('communication notifications addon has an unknown shape; using standard notices')
      return null
    }
    addon = loaded
    if (!addon.isSupported()) {
      log('communication notifications need macOS 11 or later; using standard notices')
      return null
    }
    if (!addon.hasEntitlement()) {
      log('communication notifications entitlement is missing; using standard notices')
      return null
    }
  } catch (error) {
    log(
      `communication notifications addon unavailable: ${
        error instanceof Error ? error.message : String(error)
      }; using standard notices`,
    )
    return null
  }
  try {
    return createNativeNotifier(addon, (label, error) => {
      log(`${label} callback failed: ${errorStack(error)}`)
    })
  } catch (error) {
    log(
      `communication notifications addon failed to start: ${
        error instanceof Error ? error.message : String(error)
      }; using standard notices`,
    )
    return null
  }
}

export function createNativeOsNotification(
  options: OsNotificationOptions,
  {
    native,
    avatarPath,
    fallback,
  }: {
    native: NativeNotifier
    avatarPath: string
    fallback: () => OsNotification
  },
): OsNotification {
  const listeners = new Map<string, Set<() => void>>()
  let fallbackNotification: OsNotification | null = null
  let closed = false
  let closeEmitted = false
  const emit = (event: 'show' | 'click' | 'close') => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener()
  }
  const emitClose = () => {
    if (closeEmitted) return
    closeEmitted = true
    emit('close')
  }
  const off = native.onClick((id) => {
    if (id !== options.id) return
    off()
    emit('click')
  })
  const useFallback = (): OsNotification => {
    if (!fallbackNotification) {
      fallbackNotification = fallback()
      fallbackNotification.on('show', () => emit('show'))
      fallbackNotification.on('click', () => {
        off()
        emit('click')
      })
      fallbackNotification.on('close', () => {
        off()
        emitClose()
      })
    }
    return fallbackNotification
  }
  return {
    on(event, listener) {
      listeners.set(event, new Set([...(listeners.get(event) ?? []), listener]))
      return this
    },
    show() {
      if (closed) return
      if (fallbackNotification) {
        fallbackNotification.show()
        return
      }
      if (native.post(communicationPayload(options, avatarPath))) {
        emit('show')
        return
      }
      useFallback().show()
    },
    close() {
      if (closed) return
      closed = true
      off()
      if (fallbackNotification) fallbackNotification.close()
      else native.remove(options.id)
      emitClose()
    },
  }
}

export function createDesktopNotificationFactory({
  native,
  avatarPath,
  fallback,
}: {
  native: NativeNotifier | null
  avatarPath: (agentId: string) => string | null
  fallback: DesktopNotificationFactory
}): DesktopNotificationFactory {
  return (options) => {
    const avatar = options.agentId ? avatarPath(options.agentId) : null
    if (!native || !avatar) return fallback(options)
    try {
      return createNativeOsNotification(options, {
        native,
        avatarPath: avatar,
        fallback: () => fallback(options),
      })
    } catch {
      return fallback(options)
    }
  }
}
