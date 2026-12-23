// @vitest-environment jsdom
import type { ReplySuggestion } from '@chaeyn/classify-protocol'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReplySuggestApi } from '../../shared/reply-suggest'
import { setReplySuggestApi, useReplySuggestion } from './replySuggestClient'

const suggestion: ReplySuggestion = {
  id: 'sug-1',
  after: 2,
  text: 'Ship the beta',
  cuts: [13],
  kind: 'instruction',
}

afterEach(() => {
  cleanup()
  setReplySuggestApi(null)
  Reflect.deleteProperty(window, 'classify')
})

function fakeApi(value: ReplySuggestion | null = suggestion) {
  return {
    get: vi.fn(async (_sessionKey: string, _after: number) => ({ ok: true as const, value })),
    mark: vi.fn(async (_suggestion: string, _event: string, _key: string) => ({
      ok: true as const,
      value: null,
    })),
  } satisfies ReplySuggestApi
}

describe('useReplySuggestion', () => {
  it('asks once for an answer and keeps the suggestion across rerenders', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    const { result, rerender } = renderHook(
      (props: { sessionKey: string | null; after: number | null; enabled: boolean }) =>
        useReplySuggestion(props),
      {
        initialProps: {
          sessionKey: 'agent:chief:main',
          after: 2,
          enabled: true,
        },
      },
    )
    await waitFor(() => expect(result.current.suggestion).toEqual(suggestion))
    expect(api.get).toHaveBeenCalledExactlyOnceWith('agent:chief:main', 2)

    rerender({ sessionKey: 'agent:chief:main', after: 2, enabled: true })
    await act(async () => undefined)
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('does not ask while disabled and asks when enabled', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    const { result, rerender } = renderHook(
      (props: { sessionKey: string | null; after: number | null; enabled: boolean }) =>
        useReplySuggestion(props),
      {
        initialProps: {
          sessionKey: 'agent:chief:main',
          after: 2,
          enabled: false,
        },
      },
    )
    await act(async () => undefined)
    expect(api.get).not.toHaveBeenCalled()
    expect(result.current.suggestion).toBeNull()

    rerender({ sessionKey: 'agent:chief:main', after: 2, enabled: true })
    await waitFor(() => expect(result.current.suggestion).toEqual(suggestion))
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('returns to a cached suggestion without a second call', async () => {
    const api = fakeApi()
    api.get.mockImplementation(async (_sessionKey: string, after: number) => ({
      ok: true as const,
      value: after === 2 ? suggestion : null,
    }))
    setReplySuggestApi(api)
    const { result, rerender } = renderHook(
      (props: { sessionKey: string | null; after: number | null; enabled: boolean }) =>
        useReplySuggestion(props),
      {
        initialProps: {
          sessionKey: 'agent:chief:main',
          after: 2,
          enabled: true,
        },
      },
    )
    await waitFor(() => expect(result.current.suggestion).toEqual(suggestion))

    rerender({ sessionKey: 'agent:chief:study', after: 5, enabled: true })
    await act(async () => undefined)
    expect(result.current.suggestion).toBeNull()
    expect(api.get).toHaveBeenCalledTimes(2)

    rerender({ sessionKey: 'agent:chief:main', after: 2, enabled: true })
    await waitFor(() => expect(result.current.suggestion).toEqual(suggestion))
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('sends each fact once with an idempotency key', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    const { result } = renderHook(
      (props: { sessionKey: string | null; after: number | null; enabled: boolean }) =>
        useReplySuggestion(props),
      {
        initialProps: {
          sessionKey: 'agent:chief:main',
          after: 2,
          enabled: true,
        },
      },
    )
    await waitFor(() => expect(result.current.suggestion).toEqual(suggestion))
    act(() => {
      result.current.mark('shown', suggestion)
      result.current.mark('shown', suggestion)
      result.current.mark('used', suggestion)
    })
    expect(api.mark).toHaveBeenCalledTimes(2)
    expect(api.mark).toHaveBeenNthCalledWith(1, 'sug-1', 'shown', expect.any(String))
    expect(api.mark).toHaveBeenNthCalledWith(2, 'sug-1', 'used', expect.any(String))
  })
})
