import { HANDOFF_SECONDS_DEFAULT } from '@chaeyn/classify-protocol'
import type {
  ServerDefaults,
  ServerSettingsApi,
  ServerSettingsSnapshot,
} from '../../shared/server-settings'

export function createFakeServerSettings(): ServerSettingsApi {
  let defaults: ServerDefaults = {
    permission: 'full',
    effort: null,
    device: null,
    resume: true,
    soulApply: 'auto',
    handoff: 'ask',
    handoffSeconds: HANDOFF_SECONDS_DEFAULT,
    personName: null,
    replySuggest: true,
    replyStyle: {
      text: 'Short, casual Korean. Often says ㄱㄱ.',
      builtAt: '2026-01-02T03:04:05.000Z',
      fromCount: 54,
    },
  }
  const listeners = new Set<(snapshot: ServerSettingsSnapshot) => void>()
  const snapshot = (): ServerSettingsSnapshot => ({ state: 'ready', defaults })
  return {
    snapshot: () => Promise.resolve(snapshot()),
    update(patch) {
      defaults = { ...defaults, ...patch }
      for (const listener of listeners) listener(snapshot())
      return Promise.resolve({ ok: true })
    },
    updateBot: () => Promise.resolve({ ok: true }),
    readProfile: () => Promise.resolve({ ok: true, profile: { text: '', modifiedAt: null } }),
    writeProfile: (input) =>
      Promise.resolve({ ok: true, profile: { text: input.text, modifiedAt: null } }),
    resetReplyStyle() {
      defaults = { ...defaults, replyStyle: null }
      for (const listener of listeners) listener(snapshot())
      return Promise.resolve({ ok: true })
    },
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
