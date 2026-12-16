// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Run } from '../../shared/assistant'
import {
  AssistantContext,
  useAssistantState,
  useDraftAssistantState,
  useSteadyAssistantState,
  type AssistantEnvironment,
} from './context'
import { initialState, type AssistantState, type AssistantStore } from './store'

afterEach(cleanup)

function fakeStore() {
  let state: AssistantState = initialState
  const listeners = new Set<() => void>()
  const store = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as AssistantStore
  const set = (next: AssistantState) => {
    state = next
    act(() => {
      for (const listener of listeners) listener()
    })
  }
  return { store, set, get: () => state }
}

function streamed(draft: string): Run {
  return {
    runId: 'run-1',
    sessionKey: 'agent:test:main',
    agentId: 'test',
    state: 'running',
    startedAt: 1,
    endedAt: null,
    progress: null,
    draft,
    error: null,
    steps: [],
  }
}

describe('useDraftAssistantState', () => {
  it('keeps its value while only a draft grows but changes at the empty edges and on run updates', () => {
    const { store, set, get } = fakeStore()
    let seen: AssistantState | null = null
    let renders = 0
    function Drafted() {
      renders += 1
      seen = useDraftAssistantState()
      return null
    }
    render(
      <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
        <Drafted />
      </AssistantContext.Provider>,
    )
    expect(renders).toBe(1)
    const initial = seen

    const started = { ...get(), runs: { 'run-1': streamed('') } }
    set(started)
    expect(seen).toBe(started)
    expect(seen).not.toBe(initial)

    const firstToken = { ...get(), runs: { 'run-1': streamed('H') } }
    set(firstToken)
    expect(seen).toBe(firstToken)

    const grows = { ...get(), runs: { 'run-1': streamed('Hello') } }
    set(grows)
    expect(seen).toBe(firstToken)
    expect(renders).toBe(3)

    const progress = { ...get(), runs: { 'run-1': { ...streamed('Hello'), progress: 'Working' } } }
    set(progress)
    expect(seen).toBe(progress)

    const step = {
      ...get(),
      runs: {
        'run-1': {
          ...streamed('Hello'),
          steps: [
            {
              id: 'step-1',
              tool: 'read',
              title: 'Read plan',
              status: 'running' as const,
              startedAt: 1,
              endedAt: null,
              input: null,
              output: null,
            },
          ],
        },
      },
    }
    set(step)
    expect(seen).toBe(step)

    const status = {
      ...get(),
      runs: { 'run-1': { ...streamed('Hello'), progress: 'Working', statusLine: true as const } },
    }
    set(status)
    expect(seen).toBe(status)

    const final = {
      ...get(),
      runs: { 'run-1': { ...streamed('Hello'), progress: 'Working', state: 'done' as const } },
    }
    set(final)
    expect(seen).toBe(final)

    const emptied = { ...get(), runs: { 'run-1': streamed('') } }
    set(emptied)
    expect(seen).toBe(emptied)
  })
})

describe('useSteadyAssistantState', () => {
  it('keeps its value while only a run changes and follows every other change', () => {
    const { store, set, get } = fakeStore()
    const renders = { steady: 0, whole: 0 }
    let seen: unknown = null
    function Steady() {
      renders.steady += 1
      seen = useSteadyAssistantState()
      return null
    }
    function Whole() {
      renders.whole += 1
      useAssistantState()
      return null
    }
    render(
      <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
        <Steady />
        <Whole />
      </AssistantContext.Provider>,
    )
    expect(renders).toEqual({ steady: 1, whole: 1 })
    const first = seen

    set({ ...get(), runs: { 'run-1': streamed('Here') } })
    set({ ...get(), runs: { 'run-1': streamed('Here is') } })
    expect(renders).toEqual({ steady: 1, whole: 3 })
    expect(seen).toBe(first)

    set({ ...get(), synced: !get().synced })
    expect(renders).toEqual({ steady: 2, whole: 4 })
    expect(seen).toBe(get())
  })
})
