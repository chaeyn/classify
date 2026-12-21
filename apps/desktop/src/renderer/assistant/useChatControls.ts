import { useCallback, useEffect, useRef, useState } from 'react'
import {
  controlAccess,
  type ControlAccess,
  type ControlsView,
  type SessionSettings,
  type SettingsPatch,
} from '../../shared/session-settings'
import type { SubscriptionsSnapshot } from '../../shared/subscriptions'
import { t } from '../i18n'
import type { BotConnection } from './connection'
import { useAssistant, useAssistantSelector } from './context'

export type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; view: ControlsView; saving: boolean }

export type MenuStatus = { tone: 'error' | 'notice'; text: string; onRetry?: () => void }

export function modelListStatus(loaded: Loaded, onRetry?: () => void): MenuStatus | null {
  if (loaded.status === 'loading') return null
  const retry = onRetry === undefined ? {} : { onRetry }
  const error = loaded.status === 'failed' ? loaded.error : loaded.view.modelsError
  if (error != null) {
    const detail = errorText(error).trim()
    const fallback = t('models.couldNotLoadModels')
    return {
      tone: 'error',
      text:
        detail.length === 0 || detail === fallback
          ? fallback
          : t('composer.modelsLoadFailed', { error: detail }),
      ...retry,
    }
  }
  if (loaded.status === 'ready' && loaded.view.modelsNotice) {
    return { tone: 'notice', text: loaded.view.modelsNotice, ...retry }
  }
  return null
}

export type ChatControlsModel = {
  loaded: Loaded
  access: ControlAccess
  host: 'Classify Server'
  settings: SessionSettings
  error: string | null
  select(patch: SettingsPatch): void
  reload(refresh?: boolean): void
  revalidate(): void
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

function accountSignature(snapshot: SubscriptionsSnapshot): string {
  return snapshot.entries
    .map(
      (entry) =>
        `${entry.serverId}:${entry.account.id}:${entry.account.label}:${entry.account.status}`,
    )
    .sort()
    .join('\n')
}

export function useChatControls(
  agentId: string | null,
  sessionKey: string | null,
  link: BotConnection,
): ChatControlsModel {
  const { store, subscriptions } = useAssistant()
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [draft, setDraft] = useState<SessionSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestSeq = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const access = controlAccess(link.connected)
  const connected = link.connected
  const pendingCreate = useAssistantSelector(
    (state) =>
      agentId !== null &&
      !state.index.agents.some((agent) => agent.id === agentId) &&
      state.optimistic.placeholders.some((agent) => agent.id === agentId),
  )

  const [attempt, setAttempt] = useState({ count: 0, refresh: false })

  useEffect(() => {
    if (!agentId || !connected || pendingCreate) return
    let live = true
    const seq = ++requestSeq.current
    const target = attempt.refresh
      ? { agentId, sessionKey, refresh: true }
      : { agentId, sessionKey }
    store.controls(target).then(
      (view) => {
        if (live && seq === requestSeq.current) setLoaded({ status: 'ready', view, saving: false })
      },
      (failure: unknown) => {
        if (live && seq === requestSeq.current) {
          setLoaded({ status: 'failed', error: errorText(failure) })
        }
      },
    )
    return () => {
      live = false
    }
  }, [store, agentId, sessionKey, connected, pendingCreate, attempt])

  const reload = (refresh = false) => {
    setError(null)
    setLoaded({ status: 'loading' })
    setAttempt((previous) => ({ count: previous.count + 1, refresh }))
  }

  const refreshQuietly = useCallback(() => {
    if (!mounted.current || !agentId || !connected || pendingCreate) return
    const seq = ++requestSeq.current
    void Promise.resolve()
      .then(() => store.controls({ agentId, sessionKey }))
      .then(
        (view) => {
          if (!mounted.current || seq !== requestSeq.current) return
          setLoaded((current) =>
            current.status === 'ready' && current.saving
              ? current
              : { status: 'ready', view, saving: false },
          )
        },
        () => undefined,
      )
  }, [store, agentId, sessionKey, connected, pendingCreate])

  const revalidate = () => {
    if (loaded.status !== 'ready' || loaded.saving) return
    refreshQuietly()
  }

  useEffect(() => {
    if (!subscriptions || !agentId || !connected || pendingCreate) return
    let live = true
    let last: string | null = null
    void subscriptions
      .snapshot()
      .then((snapshot) => {
        if (live && last === null) last = accountSignature(snapshot)
      })
      .catch(() => undefined)
    const unsubscribe = subscriptions.onChange((snapshot) => {
      if (!live) return
      const next = accountSignature(snapshot)
      if (last !== null && next !== last) refreshQuietly()
      last = next
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [subscriptions, agentId, sessionKey, connected, pendingCreate, refreshQuietly])

  let settings: SessionSettings = { model: null, thinkingLevel: null, permissionMode: null }
  if (loaded.status === 'ready') {
    settings = sessionKey
      ? loaded.view.settings
      : (draft ?? { model: null, thinkingLevel: null, permissionMode: null })
  }

  const select = (patch: SettingsPatch) => {
    if (loaded.status !== 'ready' || loaded.saving) return
    setError(null)
    if (!sessionKey) {
      setDraft({ ...settings, ...patch })
      return
    }
    const previous = loaded.view
    setLoaded({
      status: 'ready',
      view: { ...previous, settings: { ...previous.settings, ...patch } },
      saving: true,
    })
    store.patchSession(sessionKey, patch, previous).then(
      (result) => {
        if (!mounted.current) return
        if (result.ok) {
          requestSeq.current += 1
          setLoaded({ status: 'ready', view: result.view, saving: false })
        } else {
          setLoaded({ status: 'ready', view: previous, saving: false })
          setError(t('composer.chatChangeFailed', { error: result.error }))
          refreshQuietly()
        }
      },
      (failure: unknown) => {
        if (!mounted.current) return
        setLoaded({ status: 'ready', view: previous, saving: false })
        setError(t('composer.chatChangeFailed', { error: errorText(failure) }))
        refreshQuietly()
      },
    )
  }

  return { loaded, access, host: 'Classify Server', settings, error, select, reload, revalidate }
}
