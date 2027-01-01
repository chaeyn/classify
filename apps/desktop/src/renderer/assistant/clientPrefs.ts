import type { ClientPrefsApi, ClientPrefsSnapshot } from '../../shared/client-prefs'
import {
  followLocalHidden,
  followServerHidden,
  localHiddenBots,
  showCachedHidden,
} from './hiddenBots'
import { followLocalPins, followServerPins, localPinnedBots, showCachedPins } from './pinnedBots'

export function startClientPrefs(api: ClientPrefsApi): () => void {
  let live = true
  const apply = (snapshot: ClientPrefsSnapshot) => {
    if (!live) return
    if (!snapshot.synced) {
      followLocalPins()
      followLocalHidden()
      return
    }
    if (snapshot.cached) {
      showCachedPins(snapshot.pins)
      if (snapshot.hidden === null) followLocalHidden()
      else showCachedHidden(snapshot.hidden)
      return
    }
    followServerPins(snapshot.pins, (pins) => void api.setPins(pins))
    if (snapshot.hidden === null) {
      followLocalHidden()
      return
    }
    followServerHidden(snapshot.hidden, (hidden) => void api.setHidden(hidden))
  }
  const off = api.onChange(apply)
  void api
    .start({ pins: localPinnedBots(), teams: [], hidden: localHiddenBots() })
    .then(apply)
    .catch(() => undefined)
  return () => {
    live = false
    off()
  }
}
