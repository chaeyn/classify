import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReplySuggestion, SuggestionEvent } from '../protocol';
import { markSuggestion, suggestReply } from './store';

type CacheEntry =
  | { readonly status: 'pending'; readonly suggestion: null }
  | { readonly status: 'done'; readonly suggestion: ReplySuggestion | null };

export function useReplySuggestion({
  conversation,
  after,
  enabled,
}: {
  conversation: string | null;
  after: number | null;
  enabled: boolean;
}): {
  suggestion: ReplySuggestion | null;
  mark(event: SuggestionEvent, suggestion: ReplySuggestion): void;
} {
  const key = conversation !== null && after !== null ? `${conversation}\u0000${after}` : null;
  const cacheRef = useRef(new Map<string, CacheEntry>());
  const [current, setCurrent] = useState<{ key: string | null; suggestion: ReplySuggestion | null }>({
    key: null,
    suggestion: null,
  });
  const currentKeyRef = useRef<string | null>(key);
  useEffect(() => {
    currentKeyRef.current = key;
  }, [key]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (key === null || conversation === null || after === null) return;
    const cached = cacheRef.current.get(key);
    if (cached) {
      if (cached.status === 'done') setCurrent({ key, suggestion: cached.suggestion });
      return;
    }
    if (!enabled) return;
    cacheRef.current.set(key, { status: 'pending', suggestion: null });
    void suggestReply(conversation, after).then((suggestion) => {
      cacheRef.current.set(key, { status: 'done', suggestion });
      if (mountedRef.current && currentKeyRef.current === key) {
        setCurrent({ key, suggestion });
      }
    });
  }, [enabled, key, conversation, after]);

  const markedRef = useRef(new Set<string>());
  const mark = useCallback((event: SuggestionEvent, suggestion: ReplySuggestion) => {
    const id = `${suggestion.id}:${event}`;
    if (markedRef.current.has(id)) return;
    markedRef.current.add(id);
    void markSuggestion(suggestion.id, event).catch(() => {});
  }, []);

  const suggestion = key !== null && current.key === key ? current.suggestion : null;
  return { suggestion, mark };
}
