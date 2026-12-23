import type { Bot } from '@chaeyn/classify-protocol'
import type { BotAppearanceMap } from '../../shared/bot-appearance'
import { serverBotAppearance } from '../../shared/server-settings'
import type { BotAppearanceStore } from '../bot-appearance/store'
import type { ServerRoster } from './client'

export function overlayBotAppearance(
  map: BotAppearanceMap,
  bots: readonly Bot[],
): BotAppearanceMap {
  let next = map
  for (const bot of bots) {
    const fromBot = serverBotAppearance(bot.appearance)
    if (Object.keys(fromBot).length === 0) continue
    next = { ...next, [bot.id]: { ...next[bot.id], ...fromBot } }
  }
  return next
}

type BotAppearanceDeps = {
  store: BotAppearanceStore
  roster: () => ServerRoster
  onRoster: (listener: (roster: ServerRoster) => void) => () => void
  onAppearance: (listener: (map: BotAppearanceMap) => void) => () => void
}

type BotAppearanceView = {
  store: BotAppearanceStore
  changes(listener: (map: BotAppearanceMap) => void): () => void
}

export function withServerBotAppearance(deps: BotAppearanceDeps): BotAppearanceView {
  const overlay = (map: BotAppearanceMap) => overlayBotAppearance(map, deps.roster().bots)
  return {
    store: {
      load: async () => overlay(await deps.store.load()),
      set: async (agentId, override) => overlay(await deps.store.set(agentId, override)),
    },
    changes(listener) {
      let shown = ''
      const push = (map: BotAppearanceMap) => {
        const text = JSON.stringify(map)
        if (text === shown) return
        shown = text
        listener(map)
      }
      const offAppearance = deps.onAppearance((map) => push(overlay(map)))
      const offRoster = deps.onRoster(() => {
        void deps.store.load().then((map) => push(overlay(map)))
      })
      return () => {
        offAppearance()
        offRoster()
      }
    },
  }
}
