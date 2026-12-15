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
    handoffSeconds: 30,
    personName: null,
    replySuggest: true,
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
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
