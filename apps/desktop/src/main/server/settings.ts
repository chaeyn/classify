import { randomUUID } from 'node:crypto'
import { HANDOFF_SECONDS_DEFAULT, type EventFrame, type Settings } from '@chaeyn/classify-protocol'
import {
  serverBotAppearanceParams,
  type ServerBotEdit,
  type ServerDefaults,
  type ServerDefaultsPatch,
  type ServerProfileResult,
  type ServerProfileWrite,
  type ServerSettingsResult,
  type ServerSettingsSnapshot,
} from '../../shared/server-settings'
import type { ServerAccountSource } from './accounts'

export type ServerSettingsSource = Pick<
  ServerAccountSource,
  'url' | 'isConnected' | 'call' | 'onEvent' | 'onStatusChange'
>

export type ServerSettingsService = {
  snapshot(): ServerSettingsSnapshot
  update(patch: ServerDefaultsPatch): Promise<ServerSettingsResult>
  updateBot(edit: ServerBotEdit): Promise<ServerSettingsResult>
  readProfile(): Promise<ServerProfileResult>
  writeProfile(input: ServerProfileWrite): Promise<ServerProfileResult>
  resetReplyStyle(): Promise<ServerSettingsResult>
  onChange(listener: (snapshot: ServerSettingsSnapshot) => void): () => void
  stop(): void
}

type ServerSettingsServiceDeps = {
  source: ServerSettingsSource
  newId?: () => string
  log?: (message: string) => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type DefaultsSource = Pick<
  Settings,
  | 'permission'
  | 'effort'
  | 'device'
  | 'resume'
  | 'soulApply'
  | 'handoff'
  | 'personName'
  | 'replySuggest'
  | 'replyStyle'
>

function toDefaults(settings: DefaultsSource): ServerDefaults {
  return {
    permission: settings.permission,
    effort: settings.effort,
    device: settings.device,
    resume: settings.resume !== false,
    soulApply: settings.soulApply ?? 'auto',
    handoff: settings.handoff?.default ?? 'ask',
    handoffSeconds: settings.handoff?.afterSeconds ?? HANDOFF_SECONDS_DEFAULT,
    ...(settings.personName === undefined ? {} : { personName: settings.personName }),
    replySuggest: settings.replySuggest !== false,
    replyStyle: settings.replyStyle ?? null,
  }
}

export function createServerSettingsService(
  deps: ServerSettingsServiceDeps,
): ServerSettingsService {
  const { source } = deps
  const newKey = deps.newId ?? randomUUID
  const listeners = new Set<(snapshot: ServerSettingsSnapshot) => void>()
  let defaults: ServerDefaults | null = null
  let error: string | null = null
  let loading = false
  let generation = 0

  const snapshot = (): ServerSettingsSnapshot => {
    if (source.url() === null) return { state: 'off' }
    if (!source.isConnected()) return { state: 'offline', defaults }
    if (defaults) return { state: 'ready', defaults }
    if (error !== null && !loading) return { state: 'failed', error }
    return { state: 'loading' }
  }

  let last = JSON.stringify(snapshot())

  const emit = () => {
    const next = snapshot()
    const text = JSON.stringify(next)
    if (text === last) return
    last = text
    for (const listener of listeners) listener(next)
  }

  const replace = (settings: DefaultsSource) => {
    defaults = toDefaults(settings)
    error = null
    emit()
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    loading = true
    emit()
    try {
      const settings = await source.call('settings.get', {})
      if (run !== generation) return
      loading = false
      replace(settings)
    } catch (failure) {
      if (run !== generation) return
      loading = false
      error = errorText(failure)
      deps.log?.(`settings.get failed: ${error}`)
      emit()
    }
  }

  let connected = false

  const handleStatus = () => {
    if (source.url() === null) {
      generation += 1
      defaults = null
      error = null
      connected = false
      emit()
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
    emit()
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'settings') replace(frame.data)
    else if (frame.event === 'reset' && source.isConnected()) void hydrate()
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  handleStatus()

  const unavailable = (): ServerSettingsResult | null =>
    source.isConnected() ? null : { ok: false, error: 'Classify Server is not connected.' }

  const profileCall = async (
    run: () => Promise<{ text: string; modifiedAt: string | null }>,
  ): Promise<ServerProfileResult> => {
    const offline = unavailable()
    if (offline && !offline.ok) return offline
    try {
      const { text, modifiedAt } = await run()
      return { ok: true, profile: { text, modifiedAt } }
    } catch (failure) {
      return { ok: false, error: errorText(failure) }
    }
  }

  return {
    snapshot,
    async update(patch) {
      const offline = unavailable()
      if (offline) return offline
      try {
        const { handoff, handoffSeconds, ...rest } = patch
        const settings = await source.call('settings.update', {
          key: newKey(),
          ...rest,
          ...(handoff || handoffSeconds
            ? {
                handoff: {
                  ...(handoff ? { default: handoff } : {}),
                  ...(handoffSeconds ? { afterSeconds: handoffSeconds } : {}),
                },
              }
            : {}),
          ...(patch.permission === 'full' ? { confirm: 'full-access' as const } : {}),
        })
        replace(settings)
        return { ok: true }
      } catch (failure) {
        return { ok: false, error: errorText(failure) }
      }
    },
    async updateBot(edit) {
      const offline = unavailable()
      if (offline) return offline
      try {
        await source.call('bot.update', {
          id: edit.id,
          key: newKey(),
          name: edit.name,
          appearance: serverBotAppearanceParams(edit),
        })
        return { ok: true }
      } catch (failure) {
        return { ok: false, error: errorText(failure) }
      }
    },
    readProfile: () => profileCall(() => source.call('profile.read', {})),
    writeProfile: (input) =>
      profileCall(() =>
        source.call('profile.write', {
          text: input.text,
          key: newKey(),
          ...(input.baseModifiedAt === null ? {} : { baseModifiedAt: input.baseModifiedAt }),
        }),
      ),
    async resetReplyStyle() {
      const offline = unavailable()
      if (offline) return offline
      try {
        await source.call('conversation.suggestReply.reset', { key: newKey() })
        const settings = await source.call('settings.get', {})
        replace(settings)
        return { ok: true }
      } catch (failure) {
        return { ok: false, error: errorText(failure) }
      }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      generation += 1
      offEvent()
      offStatus()
      listeners.clear()
    },
  }
}
