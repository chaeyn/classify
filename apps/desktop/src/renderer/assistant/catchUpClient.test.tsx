// @vitest-environment jsdom
import type { CatchUp } from '@chaeyn/classify-protocol'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatchUpApi } from '../../shared/catch-up'
import { setCatchUpApi, useCatchUp } from './catchUpClient'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantState, AssistantStore } from './store'

const MAIN = 'agent:a:main'

const view = (after: number): CatchUp => ({
  after,
  through: after + 3,
  count: 3,
  source: 'structure',
  done: [],
  decide: [],
})

afterEach(() => setCatchUpApi(null))

function sessionContext(readSeq: number) {
  let state = {
    index: { sessions: [{ key: MAIN, readSeq }] },
  } as unknown as AssistantState
  const listeners = new Set<() => void>()
  const store = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  } as unknown as AssistantStore
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AssistantContext.Provider value={{ store } as unknown as AssistantEnvironment}>
      {children}
    </AssistantContext.Provider>
  )
  return {
    wrapper,
    update(next: number) {
      state = { index: { sessions: [{ key: MAIN, readSeq: next }] } } as unknown as AssistantState
      for (const listener of listeners) listener()
    },
  }
}

describe('useCatchUp', () => {
  it('asks again with the current read position when the person comes back to an open chat', async () => {
    const { wrapper, update } = sessionContext(5)
    let away = 0
    let notify: ((minutes: number) => void) | null = null
    const get = vi.fn(async (_key: string, after: number) => ({
      ok: true as const,
      value: away >= 60 ? view(after) : null,
    }))
    const subscribe = (listener: (minutes: number) => void) => {
      notify = listener
      return () => {
        notify = null
      }
    }
    setCatchUpApi({ get, dismiss: vi.fn() } as unknown as CatchUpApi, () => away, subscribe)
    const { result } = renderHook(
      ({ after }: { after: number | null }) => useCatchUp(MAIN, after),
      { initialProps: { after: null as number | null }, wrapper },
    )
    await act(async () => undefined)
    expect(get).not.toHaveBeenCalled()
    update(6)
    await act(async () => undefined)
    expect(get).not.toHaveBeenCalled()
    away = 95
    await act(async () => {
      notify?.(95)
    })
    expect(get).toHaveBeenCalledWith(MAIN, 6, 95)
    expect(result.current.view?.after).toBe(6)
  })

  it('uses the read position before the window blurred for the return check', async () => {
    const { wrapper, update } = sessionContext(5)
    let away = 0
    let notify: ((minutes: number) => void) | null = null
    const get = vi.fn(async (_key: string, after: number) => ({
      ok: true as const,
      value: view(after),
    }))
    setCatchUpApi(
      { get, dismiss: vi.fn() } as unknown as CatchUpApi,
      () => away,
      (listener) => {
        notify = listener
        return () => {
          notify = null
        }
      },
    )
    renderHook(({ after }: { after: number | null }) => useCatchUp(MAIN, after), {
      initialProps: { after: null as number | null },
      wrapper,
    })
    await act(async () => undefined)
    window.dispatchEvent(new Event('blur'))
    update(8)
    await act(async () => undefined)
    away = 95
    await act(async () => {
      notify?.(95)
    })
    expect(get).toHaveBeenCalledWith(MAIN, 5, 95)
  })

  it('drops the card of an earlier read position when the chat opens at a new one', async () => {
    let away = 95
    const get = vi.fn(async (_key: string, after: number) => ({
      ok: true as const,
      value: after === 10 ? view(10) : null,
    }))
    setCatchUpApi({ get, dismiss: vi.fn() } as unknown as CatchUpApi, () => away)
    const { result, rerender } = renderHook(
      ({ key, after }: { key: string; after: number | null }) => useCatchUp(key, after),
      { initialProps: { key: 'agent:a:main', after: 10 as number | null } },
    )
    await act(async () => undefined)
    expect(result.current.view?.after).toBe(10)
    rerender({ key: 'agent:a:main', after: null })
    expect(result.current.view?.after).toBe(10)
    away = 5
    rerender({ key: 'agent:a:main', after: 14 })
    await act(async () => undefined)
    expect(result.current.view).toBeNull()
    expect(get).toHaveBeenCalledTimes(1)
  })
})
