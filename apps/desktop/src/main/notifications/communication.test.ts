import { describe, expect, it, vi } from 'vitest'
import type { OsNotification, OsNotificationOptions } from '../assistant/osNotices'
import {
  communicationPayload,
  createDesktopNotificationFactory,
  createNativeNotifier,
  createNativeOsNotification,
  loadNativeNotifier,
  type NativeAddon,
} from './communication'

const DESK = 'agent:chief:main'

const options = (overrides: Partial<OsNotificationOptions> = {}): OsNotificationOptions => ({
  agentId: 'chief',
  senderName: 'Chief',
  title: 'Chief',
  body: 'Here is the plan',
  silent: false,
  id: 'n1',
  groupId: DESK,
  ...overrides,
})

type FakeOsNotification = OsNotification & {
  shown: boolean
  closed: boolean
  emit(event: 'show' | 'click' | 'close'): void
}

function fakeOs(): FakeOsNotification {
  const listeners = new Map<string, (() => void)[]>()
  const notification: FakeOsNotification = {
    shown: false,
    closed: false,
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    show() {
      notification.shown = true
    },
    close() {
      notification.closed = true
      notification.emit('close')
    },
    emit(event) {
      for (const listener of listeners.get(event) ?? []) listener()
    },
  }
  return notification
}

function fakeAddon(overrides: Partial<NativeAddon> = {}): NativeAddon & {
  posted: unknown[]
  click: (id: string) => void
} {
  let click: (id: string) => void = () => undefined
  return {
    posted: [],
    click: (id) => click(id),
    isSupported: () => true,
    hasEntitlement: () => true,
    setClickHandler: (handler) => {
      click = handler
    },
    post(payload) {
      this.posted.push(payload)
      return true
    },
    remove: () => undefined,
    ...overrides,
  }
}

describe('communicationPayload', () => {
  it('carries the sender name, title, body, thread and avatar file', () => {
    expect(communicationPayload(options(), '/tmp/chief.png')).toEqual({
      id: 'n1',
      threadId: DESK,
      senderName: 'Chief',
      title: 'Chief',
      body: 'Here is the plan',
      silent: false,
      avatarPath: '/tmp/chief.png',
    })
  })
})

describe('loadNativeNotifier', () => {
  it('does not load the addon off macOS', () => {
    const load = vi.fn(() => fakeAddon())
    expect(loadNativeNotifier({ platform: 'linux', load })).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it('falls back when the addon is missing', () => {
    const load = vi.fn(() => {
      throw new Error('Cannot find module')
    })
    expect(loadNativeNotifier({ platform: 'darwin', load })).toBeNull()
  })

  it('falls back on an older macOS without communication notifications', () => {
    const addon = fakeAddon({ isSupported: () => false })
    expect(loadNativeNotifier({ platform: 'darwin', load: () => addon })).toBeNull()
  })

  it('falls back when the entitlement is missing', () => {
    const addon = fakeAddon({ hasEntitlement: () => false })
    expect(loadNativeNotifier({ platform: 'darwin', load: () => addon })).toBeNull()
  })

  it('posts through the addon when macOS and the entitlement allow it', () => {
    const addon = fakeAddon()
    const notifier = loadNativeNotifier({ platform: 'darwin', load: () => addon })
    expect(notifier).not.toBeNull()
    const payload = communicationPayload(options(), '/tmp/chief.png')
    expect(notifier?.post(payload)).toBe(true)
    expect(addon.posted).toEqual([payload])
  })
})

describe('createNativeNotifier', () => {
  it('routes a native click to the listeners', () => {
    const addon = fakeAddon()
    const notifier = createNativeNotifier(addon)
    const clicks: string[] = []
    const off = notifier.onClick((id) => clicks.push(id))
    addon.click('n1')
    off()
    addon.click('n2')
    expect(clicks).toEqual(['n1'])
  })

  it('reports a click listener that throws instead of letting it escape the native callback', () => {
    const addon = fakeAddon()
    const report = vi.fn()
    const notifier = createNativeNotifier(addon, report)
    notifier.onClick(() => {
      throw new Error('window closed')
    })
    expect(() => addon.click('n1')).not.toThrow()
    expect(report).toHaveBeenCalledWith('notifications click', expect.any(Error))
  })
})

describe('createDesktopNotificationFactory', () => {
  it('uses the native notification with the cached avatar for a bot', () => {
    const addon = fakeAddon()
    const native = createNativeNotifier(addon)
    const fallback = vi.fn(() => fakeOs())
    const create = createDesktopNotificationFactory({
      native,
      avatarPath: (agentId) => (agentId === 'chief' ? '/tmp/chief.png' : null),
      fallback,
    })
    create(options()).show()
    expect(fallback).not.toHaveBeenCalled()
    expect(addon.posted).toEqual([
      expect.objectContaining({ senderName: 'Chief', avatarPath: '/tmp/chief.png' }),
    ])
  })

  it('falls back to the Electron notification when the bot has no cached avatar', () => {
    const addon = fakeAddon()
    const electron = fakeOs()
    const create = createDesktopNotificationFactory({
      native: createNativeNotifier(addon),
      avatarPath: () => null,
      fallback: () => electron,
    })
    create(options()).show()
    expect(addon.posted).toEqual([])
    expect(electron.shown).toBe(true)
  })

  it('falls back to the Electron notification when the native notifier is unavailable', () => {
    const electron = fakeOs()
    const create = createDesktopNotificationFactory({
      native: null,
      avatarPath: () => '/tmp/chief.png',
      fallback: () => electron,
    })
    create(options()).show()
    expect(electron.shown).toBe(true)
  })
})

describe('createNativeOsNotification', () => {
  it('falls back when the addon refuses the post', () => {
    const addon = fakeAddon({ post: () => false })
    const electron = fakeOs()
    const notification = createNativeOsNotification(options(), {
      native: createNativeNotifier(addon),
      avatarPath: '/tmp/chief.png',
      fallback: () => electron,
    })
    const shown = vi.fn()
    notification.on('show', shown)
    notification.show()
    expect(electron.shown).toBe(true)
    electron.emit('show')
    expect(shown).toHaveBeenCalledTimes(1)
  })

  it('opens the conversation when the native notification is clicked', () => {
    const addon = fakeAddon()
    const notification = createNativeOsNotification(options(), {
      native: createNativeNotifier(addon),
      avatarPath: '/tmp/chief.png',
      fallback: () => fakeOs(),
    })
    const clicked = vi.fn()
    notification.on('click', clicked)
    addon.click('n1')
    expect(clicked).toHaveBeenCalledTimes(1)
  })
})
