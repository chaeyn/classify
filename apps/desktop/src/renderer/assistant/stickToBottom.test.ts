import { describe, expect, it } from 'vitest'
import {
  distanceFromBottom,
  isAtTrueBottom,
  isNearBottom,
  isPastJumpDistance,
  JUMP_DISTANCE_PX,
  jumpDistancePx,
  reduceStick,
  resumesFollowing,
  STICK_THRESHOLD_PX,
  touchScrollsAway,
  trailingUserSendId,
  wheelScrollsAway,
  type StickMetrics,
  type StickState,
} from './stickToBottom'

const following: StickState = { following: true, hasNew: false, unseen: [] }
const paused: StickState = { following: false, hasNew: false, unseen: [] }
const pausedWithNew: StickState = { following: false, hasNew: true, unseen: [] }
const pausedWithUnseen: StickState = { following: false, hasNew: true, unseen: ['a1', 'a2'] }

describe('stickToBottom metrics', () => {
  it('measures distance from the bottom and the near-bottom threshold', () => {
    expect(distanceFromBottom({ scrollTop: 400, scrollHeight: 1000, clientHeight: 500 })).toBe(100)
    expect(isNearBottom({ scrollTop: 404, scrollHeight: 1000, clientHeight: 500 })).toBe(true)
    expect(isAtTrueBottom({ scrollTop: 596, scrollHeight: 1000, clientHeight: 400 })).toBe(true)
    expect(isAtTrueBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })).toBe(false)
    expect(
      isNearBottom({ scrollTop: 400, scrollHeight: 1000, clientHeight: 500 }, STICK_THRESHOLD_PX),
    ).toBe(false)
  })

  it('resumes following only at the true bottom, not inside the near-bottom band', () => {
    const insideBand = { scrollTop: 1550, scrollHeight: 2000, clientHeight: 400 }
    expect(distanceFromBottom(insideBand)).toBe(50)
    expect(isNearBottom(insideBand)).toBe(true)
    expect(resumesFollowing(insideBand)).toBe(false)

    const justOutsideSlop = { scrollTop: 1595, scrollHeight: 2000, clientHeight: 400 }
    expect(distanceFromBottom(justOutsideSlop)).toBe(5)
    expect(resumesFollowing(justOutsideSlop)).toBe(false)

    const atBottom = { scrollTop: 1597, scrollHeight: 2000, clientHeight: 400 }
    expect(distanceFromBottom(atBottom)).toBe(3)
    expect(resumesFollowing(atBottom)).toBe(true)
    expect(resumesFollowing({ scrollTop: 1600, scrollHeight: 2000, clientHeight: 400 })).toBe(true)
  })

  it('treats the jump distance as the larger of 320px and half the scroller', () => {
    expect(JUMP_DISTANCE_PX).toBe(320)
    expect(jumpDistancePx(400)).toBe(320)
    expect(jumpDistancePx(640)).toBe(320)
    expect(jumpDistancePx(1000)).toBe(500)

    const gap = (distance: number, clientHeight: number): StickMetrics => ({
      scrollTop: 0,
      clientHeight,
      scrollHeight: distance + clientHeight,
    })
    expect(isPastJumpDistance(gap(100, 400))).toBe(false)
    expect(isPastJumpDistance(gap(320, 400))).toBe(false)
    expect(isPastJumpDistance(gap(321, 400))).toBe(true)
    expect(isPastJumpDistance(gap(500, 1000))).toBe(false)
    expect(isPastJumpDistance(gap(501, 1000))).toBe(true)
  })

  it('treats wheel up and finger-down as scroll-away intent', () => {
    expect(wheelScrollsAway(-12)).toBe(true)
    expect(wheelScrollsAway(12)).toBe(false)
    expect(touchScrollsAway(8)).toBe(true)
    expect(touchScrollsAway(-8)).toBe(false)
  })
})

describe('reduceStick', () => {
  it('opens following the bottom, or pinned to a NEW divider without follow', () => {
    expect(reduceStick(paused, { type: 'opened', pinToNewDivider: false })).toEqual(following)
    expect(reduceStick(following, { type: 'opened', pinToNewDivider: true })).toEqual(paused)
  })

  it('pauses immediately on user scroll-away and keeps any pending-new flag', () => {
    expect(reduceStick(following, { type: 'user-scroll-away' })).toEqual(paused)
    expect(reduceStick(pausedWithNew, { type: 'user-scroll-away' })).toEqual(pausedWithNew)
  })

  it('resumes and clears pending-new when the viewport is at the bottom', () => {
    expect(reduceStick(pausedWithNew, { type: 'near-bottom-changed', near: true })).toEqual(
      following,
    )
    expect(reduceStick(following, { type: 'near-bottom-changed', near: false })).toEqual(paused)
  })

  it('marks new content only while paused; following ignores growth for the badge', () => {
    expect(reduceStick(following, { type: 'content-grew', newIds: ['a1'] })).toEqual(following)
    expect(reduceStick(paused, { type: 'content-grew', newIds: [] })).toEqual(pausedWithNew)
  })

  it('collects messages that arrive while paused, in order and once each', () => {
    const one = reduceStick(paused, { type: 'content-grew', newIds: ['a1'] })
    const two = reduceStick(one, { type: 'content-grew', newIds: ['a1', 'a2'] })
    expect(two).toEqual(pausedWithUnseen)
    expect(reduceStick(two, { type: 'content-grew', newIds: [] })).toEqual(pausedWithUnseen)
  })

  it('clears the unseen messages on reaching the bottom, Scroll to bottom, send, or reopen', () => {
    expect(reduceStick(pausedWithUnseen, { type: 'near-bottom-changed', near: true })).toEqual(
      following,
    )
    expect(reduceStick(pausedWithUnseen, { type: 'jump-to-latest' })).toEqual(following)
    expect(reduceStick(pausedWithUnseen, { type: 'user-sent' })).toEqual(following)
    expect(reduceStick(pausedWithUnseen, { type: 'opened', pinToNewDivider: true })).toEqual(paused)
  })

  it('keeps the unseen messages while the user keeps reading above', () => {
    expect(reduceStick(pausedWithUnseen, { type: 'user-scroll-away' })).toEqual(pausedWithUnseen)
    expect(reduceStick(pausedWithUnseen, { type: 'near-bottom-changed', near: false })).toEqual(
      pausedWithUnseen,
    )
  })

  it('resumes on Scroll to bottom and on a new user send', () => {
    expect(reduceStick(pausedWithNew, { type: 'jump-to-latest' })).toEqual(following)
    expect(reduceStick(pausedWithNew, { type: 'user-sent' })).toEqual(following)
  })
})

describe('trailingUserSendId', () => {
  it('returns the latest user bubble id, skipping later assistant / system items', () => {
    expect(
      trailingUserSendId([
        { kind: 'bubble', message: { id: 'u1', role: 'user' }, delivery: { state: 'sending' } },
        {
          kind: 'bubble',
          message: { id: 'a1', role: 'assistant' },
          delivery: { state: 'delivered' },
        },
        { kind: 'streaming-run' },
      ]),
    ).toBe('u1')
    expect(trailingUserSendId([{ kind: 'day-stamp' }, { kind: 'streaming-run' }])).toBeNull()
  })

  it('ignores a delivered user bubble that arrives from a queue or another client', () => {
    expect(
      trailingUserSendId([
        { kind: 'bubble', message: { id: 'u1', role: 'user' }, delivery: { state: 'delivered' } },
        {
          kind: 'bubble',
          message: { id: 'a1', role: 'assistant' },
          delivery: { state: 'delivered' },
        },
      ]),
    ).toBeNull()
  })
})
