// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerView, WorkersApi, WorkersSnapshot } from '../../shared/jobs'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantStore } from './store'
import { useJobs } from './useJobs'
import { useJobSubtitles } from './useJobSubtitles'

const snapshot: WorkersSnapshot = {
  agentId: 'chief',
  sessionKey: null,
  workers: [],
  gaps: [],
  fetchedAt: 0,
}

function snapshotWith(agentId: string, progress: string): WorkersSnapshot {
  return {
    agentId,
    sessionKey: null,
    workers: [
      {
        id: 'worker-1',
        title: 'Fix login',
        kind: 'local-agent',
        status: 'running',
        progress,
        updatedAt: new Date(0).toISOString(),
      } as WorkerView,
    ],
    gaps: [],
    fetchedAt: 0,
  }
}

let visibility: DocumentVisibilityState = 'visible'

function setVisibility(next: DocumentVisibilityState) {
  visibility = next
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

function setup() {
  const stop = vi.fn()
  const callbacks = new Map<string, (next: WorkersSnapshot) => void>()
  const watch = vi.fn((input: { agentId: string }, callback: (next: WorkersSnapshot) => void) => {
    callbacks.set(input.agentId, callback)
    callback(snapshot)
    return stop
  })
  const list = vi.fn(async () => snapshot)
  const store = {
    getState: () => ({ view: null }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const environment = {
    store,
    workers: { watch, list } as unknown as WorkersApi,
  } as AssistantEnvironment
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AssistantContext.Provider value={environment}>{children}</AssistantContext.Provider>
  )
  return { watch, stop, list, callbacks, wrapper }
}

beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Workers polling and window visibility', () => {
  it('stops the Workers watch while hidden, keeps the last list, and watches again when shown', () => {
    const { watch, stop, wrapper } = setup()
    const { result } = renderHook(() => useJobs('chief', null), { wrapper })
    expect(watch).toHaveBeenCalledTimes(1)
    expect(result.current).toEqual(snapshot)

    setVisibility('hidden')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(result.current).toEqual(snapshot)

    setVisibility('visible')
    expect(watch).toHaveBeenCalledTimes(2)
  })

  it('watches roster subtitles while visible, stops while hidden, and never polls workers.list', () => {
    const { watch, stop, list, wrapper } = setup()
    const agentIds = ['chief', 'research']
    renderHook(() => useJobSubtitles(agentIds), { wrapper })
    expect(watch.mock.calls.map(([input]) => input)).toEqual([
      { agentId: 'chief' },
      { agentId: 'research' },
    ])
    expect(list).not.toHaveBeenCalled()

    setVisibility('hidden')
    expect(stop).toHaveBeenCalledTimes(2)

    setVisibility('visible')
    expect(watch).toHaveBeenCalledTimes(4)
    expect(list).not.toHaveBeenCalled()
  })

  it('keeps the same roster subtitle watches when the agent ids arrive in a new array', () => {
    const { watch, wrapper } = setup()
    const { rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useJobSubtitles(ids),
      { wrapper, initialProps: { ids: ['chief', 'research'] } },
    )
    expect(watch).toHaveBeenCalledTimes(2)
    rerender({ ids: ['chief', 'research'] })
    expect(watch).toHaveBeenCalledTimes(2)
    rerender({ ids: ['chief'] })
    expect(watch).toHaveBeenCalledTimes(3)
  })

  it('keeps the same Map when a watched line does not change', () => {
    const { callbacks, wrapper } = setup()
    const agentIds = ['chief']
    const { result } = renderHook(() => useJobSubtitles(agentIds), { wrapper })
    const first = result.current
    expect(first.get('chief')).toBeUndefined()

    act(() => {
      callbacks.get('chief')?.(snapshotWith('chief', 'Reading'))
    })
    expect(result.current.get('chief')).toBe('Fix login · Reading')
    const second = result.current

    act(() => {
      callbacks.get('chief')?.({ ...snapshotWith('chief', 'Reading'), fetchedAt: 100 })
    })
    expect(result.current).toBe(second)

    act(() => {
      callbacks.get('chief')?.(snapshotWith('chief', 'Editing'))
    })
    expect(result.current.get('chief')).toBe('Fix login · Editing')
    expect(result.current).not.toBe(second)
  })
})
