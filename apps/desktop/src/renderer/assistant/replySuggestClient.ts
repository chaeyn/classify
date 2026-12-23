import type { ReplySuggestion, SuggestionEvent } from '@chaeyn/classify-protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReplySuggestApi } from '../../shared/reply-suggest'
import { useServerFeature } from '../update/useServerFeature'
import { isFake } from './demoMode'
import {
  createFakeReplySuggestApi,
  fakeReplySuggestKind,
  type FakeReplySuggestKind,
} from './fakeReplySuggest'

let override: ReplySuggestApi | null = null
let fake: ReplySuggestApi | null = null
let fakeKind: FakeReplySuggestKind | null = null

export function setReplySuggestApi(api: ReplySuggestApi | null): void {
  override = api
}

function fakeOfQuery(): FakeReplySuggestKind | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (!isFake(query.get('fake'))) return null
  return fakeReplySuggestKind(query.get('fakeReplySuggest'))
}

function replySuggestApi(): ReplySuggestApi | null {
  if (override) return override
  const kind = fakeOfQuery()
  if (kind) {
    if (!fake || fakeKind !== kind) {
      fakeKind = kind
      fake = createFakeReplySuggestApi(kind)
    }
    return fake
  }
  return window.classify?.replySuggest ?? null
}

let keyCount = 0

function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  keyCount += 1
  return `reply-suggest-${String(Date.now())}-${String(keyCount)}`
}

type CacheEntry =
  { status: 'pending'; suggestion: null } | { status: 'done'; suggestion: ReplySuggestion | null }

export function useReplySuggestion({
  sessionKey,
  after,
  enabled,
}: {
  sessionKey: string | null
  after: number | null
  enabled: boolean
}): {
  suggestion: ReplySuggestion | null
  mark(event: SuggestionEvent, suggestion: ReplySuggestion): void
} {
  const feature = useServerFeature('conversation.suggestReply')
  const ready = enabled && feature.kind === 'ready'
  const key = sessionKey !== null && after !== null ? `${sessionKey}\u0000${String(after)}` : null
  const cacheRef = useRef(new Map<string, CacheEntry>())
  const [current, setCurrent] = useState<{
    key: string | null
    suggestion: ReplySuggestion | null
  }>({ key: null, suggestion: null })
  const currentKeyRef = useRef<string | null>(key)
  useEffect(() => {
    currentKeyRef.current = key
  }, [key])
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (key === null || sessionKey === null || after === null) return
    const cached = cacheRef.current.get(key)
    if (cached) {
      if (cached.status === 'done') setCurrent({ key, suggestion: cached.suggestion })
      return
    }
    if (!ready) return
    const api = replySuggestApi()
    if (!api) return
    cacheRef.current.set(key, { status: 'pending', suggestion: null })
    void api.get(sessionKey, after).then((result) => {
      const suggestion = result.ok ? result.value : null
      cacheRef.current.set(key, { status: 'done', suggestion })
      if (mountedRef.current && currentKeyRef.current === key) {
        setCurrent({ key, suggestion })
      }
    })
  }, [ready, key, sessionKey, after])

  const markedRef = useRef(new Set<string>())
  const mark = useCallback((event: SuggestionEvent, suggestion: ReplySuggestion) => {
    const id = `${suggestion.id}:${event}`
    if (markedRef.current.has(id)) return
    const api = replySuggestApi()
    if (!api) return
    markedRef.current.add(id)
    void api.mark(suggestion.id, event, newKey())
  }, [])

  const suggestion = key !== null && current.key === key ? current.suggestion : null
  return { suggestion, mark }
}
