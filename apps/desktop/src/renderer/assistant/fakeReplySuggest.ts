import type { ReplySuggestion } from '@chaeyn/classify-protocol'
import type { ReplySuggestApi } from '../../shared/reply-suggest'

export type FakeReplySuggestKind = 'short' | 'long'

const TEXTS: Record<FakeReplySuggestKind, { text: string; cuts: number[] }> = {
  short: { text: 'Ship the beta', cuts: [13] },
  long: {
    text: 'Ship the beta without #1901. Make the profile page separate.',
    cuts: [28, 60],
  },
}

export function fakeReplySuggestKind(value: string | null): FakeReplySuggestKind | null {
  return value === 'short' || value === 'long' ? value : null
}

export function createFakeReplySuggestApi(kind: FakeReplySuggestKind): ReplySuggestApi {
  const entry = TEXTS[kind]
  const suggestion: ReplySuggestion = {
    id: `fake-reply-suggestion-${kind}`,
    after: 2,
    text: entry.text,
    cuts: entry.cuts,
    kind: 'instruction',
  }
  return {
    get: () => Promise.resolve({ ok: true, value: suggestion }),
    mark: () => Promise.resolve({ ok: true, value: null }),
  }
}
