import { describe, expect, it } from 'vitest'
import type { ShownNotice } from './notices'
import { createNoticeShower, type OsNotification, type OsNotificationOptions } from './osNotices'

const DESK = 'agent:chief:desk'
const TEAM = 'team:launch'

type FakeNotification = OsNotification & {
  options: OsNotificationOptions
  closed: boolean
  emit(event: 'show' | 'click' | 'close'): void
}

function harness() {
  const made: FakeNotification[] = []
  const opened: string[] = []
  let next = 0
  const show = createNoticeShower({
    create: (options) => {
      const listeners = new Map<string, (() => void)[]>()
      const notification: FakeNotification = {
        options,
        closed: false,
        on(event, listener) {
          listeners.set(event, [...(listeners.get(event) ?? []), listener])
        },
        show() {},
        close() {
          if (notification.closed) return
          notification.closed = true
          notification.emit('close')
        },
        emit(event) {
          for (const listener of listeners.get(event) ?? []) listener()
        },
      }
      made.push(notification)
      return notification
    },
    open: (sessionKey) => opened.push(sessionKey),
    newId: () => `n${++next}`,
  })
  const at = (index: number): FakeNotification => {
    const notification = made[index]
    if (!notification) throw new Error(`no notification ${index}`)
    return notification
  }
  return { show, made, opened, at }
}

const notice = (sessionKey: string, body = 'Here is the plan'): ShownNotice => ({
  agentId: 'chief',
  title: 'Chief',
  body,
  sessionKey,
  silent: false,
})

describe('createNoticeShower', () => {
  it('gives every notification its own id and groups it by conversation', () => {
    const { show, made } = harness()
    show(notice(DESK, 'first'))
    show(notice(DESK, 'second'))
    expect(made.map((entry) => entry.options)).toEqual([
      {
        agentId: 'chief',
        senderName: 'Chief',
        title: 'Chief',
        body: 'first',
        silent: false,
        id: 'n1',
        groupId: DESK,
      },
      {
        agentId: 'chief',
        senderName: 'Chief',
        title: 'Chief',
        body: 'second',
        silent: false,
        id: 'n2',
        groupId: DESK,
      },
    ])
  })

  it('removes the older notice of a conversation only after the new one is shown', () => {
    const { show, at } = harness()
    show(notice(DESK))
    at(0).emit('show')
    show(notice(DESK))
    expect(at(0).closed).toBe(false)
    at(1).emit('show')
    expect(at(0).closed).toBe(true)
    expect(at(1).closed).toBe(false)
  })

  it('keeps notices of other conversations', () => {
    const { show, at } = harness()
    show(notice(DESK))
    show(notice(TEAM))
    at(1).emit('show')
    expect(at(0).closed).toBe(false)
  })

  it('opens the conversation on click', () => {
    const { show, opened, at } = harness()
    show(notice(TEAM))
    at(0).emit('click')
    expect(opened).toEqual([TEAM])
  })

  it('does not close a notice that was already dismissed', () => {
    const { show, at } = harness()
    show(notice(DESK))
    at(0).emit('close')
    let closes = 0
    at(0).close = () => closes++
    show(notice(DESK))
    at(1).emit('show')
    expect(closes).toBe(0)
  })
})
