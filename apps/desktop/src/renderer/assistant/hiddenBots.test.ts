// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearHiddenBot,
  followLocalHidden,
  followServerHidden,
  HIDDEN_BOTS_KEY,
  hideBot,
  isHidden,
  loadHiddenBots,
  resetHiddenBotsCache,
  saveHiddenBots,
  subscribeHiddenBots,
  unhideBot,
} from './hiddenBots'

describe('hiddenBots', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetHiddenBotsCache()
  })

  afterEach(() => {
    window.localStorage.clear()
    resetHiddenBotsCache()
  })

  it('starts empty and persists hide order', () => {
    expect(loadHiddenBots()).toEqual([])
    hideBot('research')
    hideBot('writing')
    expect(loadHiddenBots()).toEqual(['research', 'writing'])
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(
      JSON.stringify(['research', 'writing']),
    )
  })

  it('ignores duplicates and unhides by id', () => {
    hideBot('research')
    hideBot('research')
    expect(loadHiddenBots()).toEqual(['research'])
    expect(isHidden('research')).toBe(true)
    unhideBot('research')
    expect(isHidden('research')).toBe(false)
    clearHiddenBot('missing')
    expect(loadHiddenBots()).toEqual([])
  })

  it('notifies subscribers and recovers from bad storage', () => {
    let ticks = 0
    const stop = subscribeHiddenBots(() => {
      ticks += 1
    })
    saveHiddenBots(['a'])
    expect(ticks).toBe(1)
    stop()
    window.localStorage.setItem(HIDDEN_BOTS_KEY, '{not-json')
    resetHiddenBotsCache()
    expect(loadHiddenBots()).toEqual([])
  })
})

describe('hiddenBots server follow', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetHiddenBotsCache()
  })

  afterEach(() => {
    window.localStorage.clear()
    resetHiddenBotsCache()
  })

  it('writes through the server without touching the local key, then restores local', () => {
    window.localStorage.setItem(HIDDEN_BOTS_KEY, JSON.stringify(['local']))
    const writes: string[][] = []
    followServerHidden(['a', 'b'], (ids) => writes.push(ids))
    expect(loadHiddenBots()).toEqual(['a', 'b'])
    saveHiddenBots(['b', 'a'])
    expect(writes).toEqual([['b', 'a']])
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(JSON.stringify(['local']))
    followLocalHidden()
    expect(loadHiddenBots()).toEqual(['local'])
  })
})
