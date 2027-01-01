// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientPrefsApi, ClientPrefsSnapshot } from '../../shared/client-prefs'
import { startClientPrefs } from './clientPrefs'
import { loadBotTeams, resetBotTeamsCache } from './teams'
import {
  HIDDEN_BOTS_KEY,
  hideBot,
  loadHiddenBots,
  resetHiddenBotsCache,
  saveHiddenBots,
  subscribeHiddenBots,
} from './hiddenBots'
import {
  loadPinnedBots,
  pinBot,
  PINNED_BOTS_KEY,
  resetPinnedBotsCache,
  subscribePinnedBots,
  unpinBot,
} from './pinnedBots'

function fakeApi(initial: ClientPrefsSnapshot) {
  const listeners = new Set<(snapshot: ClientPrefsSnapshot) => void>()
  const api = {
    start: vi.fn<ClientPrefsApi['start']>(async () => initial),
    setPins: vi.fn<ClientPrefsApi['setPins']>(async () => undefined),
    setTeams: vi.fn<ClientPrefsApi['setTeams']>(async () => undefined),
    setHidden: vi.fn<ClientPrefsApi['setHidden']>(async () => undefined),
    onChange(listener: (snapshot: ClientPrefsSnapshot) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } satisfies ClientPrefsApi
  const push = (snapshot: ClientPrefsSnapshot) => {
    for (const listener of listeners) listener(snapshot)
  }
  return { api, push }
}

function reset() {
  window.localStorage.clear()
  resetPinnedBotsCache()
  resetHiddenBotsCache()
  resetBotTeamsCache()
}

describe('startClientPrefs', () => {
  beforeEach(reset)
  afterEach(reset)

  it('keeps localStorage behaviour while the server is not synced', async () => {
    window.localStorage.setItem(PINNED_BOTS_KEY, JSON.stringify(['main']))
    window.localStorage.setItem(HIDDEN_BOTS_KEY, JSON.stringify(['helper']))
    const { api } = fakeApi({ synced: false, pins: [], teams: [], hidden: null })
    const stop = startClientPrefs(api)
    await vi.waitFor(() => expect(api.start).toHaveBeenCalled())

    expect(api.start).toHaveBeenCalledWith({
      pins: ['main'],
      teams: [],
      hidden: ['helper'],
    })
    pinBot('helper')
    expect(loadPinnedBots()).toEqual(['main', 'helper'])
    expect(window.localStorage.getItem(PINNED_BOTS_KEY)).toBe(JSON.stringify(['main', 'helper']))
    hideBot('research')
    expect(loadHiddenBots()).toEqual(['helper', 'research'])
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(
      JSON.stringify(['helper', 'research']),
    )
    expect(api.setPins).not.toHaveBeenCalled()
    expect(api.setHidden).not.toHaveBeenCalled()
    stop()
  })

  it('follows the server and writes through it without touching local copies', async () => {
    window.localStorage.setItem(PINNED_BOTS_KEY, JSON.stringify(['local']))
    window.localStorage.setItem(HIDDEN_BOTS_KEY, JSON.stringify(['local-hidden']))
    const { api, push } = fakeApi({
      synced: true,
      pins: ['main'],
      teams: [],
      hidden: ['scout'],
    })
    const pinsChanged = vi.fn()
    const hiddenChanged = vi.fn()
    subscribePinnedBots(pinsChanged)
    subscribeHiddenBots(hiddenChanged)
    const stop = startClientPrefs(api)
    await vi.waitFor(() => expect(loadHiddenBots()).toEqual(['scout']))

    expect(loadBotTeams()).toEqual([])
    pinBot('helper')
    expect(loadPinnedBots()).toEqual(['main', 'helper'])
    expect(api.setPins).toHaveBeenLastCalledWith(['main', 'helper'])
    unpinBot('main')
    expect(api.setPins).toHaveBeenLastCalledWith(['helper'])
    expect(window.localStorage.getItem(PINNED_BOTS_KEY)).toBe(JSON.stringify(['local']))
    saveHiddenBots(['scout', 'writing'])
    expect(loadHiddenBots()).toEqual(['scout', 'writing'])
    expect(api.setHidden).toHaveBeenLastCalledWith(['scout', 'writing'])
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(JSON.stringify(['local-hidden']))

    push({ synced: true, pins: ['other'], teams: [], hidden: ['research'] })
    expect(loadPinnedBots()).toEqual(['other'])
    expect(loadHiddenBots()).toEqual(['research'])
    expect(loadBotTeams()).toEqual([])
    expect(pinsChanged).toHaveBeenCalled()
    expect(hiddenChanged).toHaveBeenCalled()

    push({ synced: false, pins: [], teams: [], hidden: null })
    expect(loadPinnedBots()).toEqual(['local'])
    expect(loadHiddenBots()).toEqual(['local-hidden'])
    pinBot('again')
    hideBot('again-hidden')
    expect(window.localStorage.getItem(PINNED_BOTS_KEY)).toBe(JSON.stringify(['local', 'again']))
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(
      JSON.stringify(['local-hidden', 'again-hidden']),
    )
    stop()
  })

  it('shows cached pins and hidden ids read-only until the server syncs', async () => {
    window.localStorage.setItem(PINNED_BOTS_KEY, JSON.stringify(['local']))
    window.localStorage.setItem(HIDDEN_BOTS_KEY, JSON.stringify(['local-hidden']))
    const { api, push } = fakeApi({
      synced: true,
      cached: true,
      pins: ['main'],
      teams: [],
      hidden: ['scout'],
    })
    const stop = startClientPrefs(api)
    await vi.waitFor(() => expect(loadHiddenBots()).toEqual(['scout']))
    expect(loadPinnedBots()).toEqual(['main'])

    pinBot('helper')
    unpinBot('main')
    hideBot('other')
    expect(loadPinnedBots()).toEqual(['main'])
    expect(loadHiddenBots()).toEqual(['scout'])
    expect(api.setPins).not.toHaveBeenCalled()
    expect(api.setHidden).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(PINNED_BOTS_KEY)).toBe(JSON.stringify(['local']))
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(JSON.stringify(['local-hidden']))

    push({ synced: true, pins: ['main', 'helper'], teams: [], hidden: ['scout'] })
    expect(loadPinnedBots()).toEqual(['main', 'helper'])
    pinBot('again')
    expect(api.setPins).toHaveBeenLastCalledWith(['main', 'helper', 'again'])
    stop()
  })

  it('keeps hidden bots local on an old server without hidden sync', async () => {
    window.localStorage.setItem(HIDDEN_BOTS_KEY, JSON.stringify(['local']))
    const { api } = fakeApi({ synced: true, pins: ['main'], teams: [], hidden: null })
    const stop = startClientPrefs(api)
    await vi.waitFor(() => expect(loadPinnedBots()).toEqual(['main']))

    expect(loadHiddenBots()).toEqual(['local'])
    hideBot('other')
    expect(loadHiddenBots()).toEqual(['local', 'other'])
    expect(window.localStorage.getItem(HIDDEN_BOTS_KEY)).toBe(JSON.stringify(['local', 'other']))
    expect(api.setHidden).not.toHaveBeenCalled()
    stop()
  })
})
