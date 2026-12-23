// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_LOCATION,
  sessionKey,
  type RunId,
  type RunsListing,
  type SessionKey,
  type TerminalSummary,
} from '../../shared/runs'
import { refreshRuns, resetRunsForTests, sessionOpened, useRuns } from './useRuns'

const keyOf = (id: string): SessionKey =>
  sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: id as RunId })

function listing(...ids: string[]): RunsListing {
  const terminals: TerminalSummary[] = ids.map((id) => ({
    key: keyOf(id),
    location: LOCAL_LOCATION,
    name: id,
    cwd: '~',
    persistent: true,
  }))
  return {
    locations: [{ id: LOCAL_LOCATION, kind: 'local', label: 'This Mac', problem: null }],
    runs: [],
    terminals,
  }
}

let calls: { resolve: (value: RunsListing) => void }[] = []

async function answer(index: number, value: RunsListing): Promise<void> {
  await act(async () => {
    calls[index]?.resolve(value)
    await Promise.resolve()
  })
}

beforeEach(() => {
  resetRunsForTests()
  calls = []
  Object.assign(window, {
    classify: {
      runs: {
        list: vi.fn(
          () =>
            new Promise<RunsListing>((resolve) => {
              calls.push({ resolve })
            }),
        ),
        onChanged: () => () => undefined,
      },
    },
  })
})

afterEach(() => {
  resetRunsForTests()
})

describe('useRuns', () => {
  it('reads the list again when a refresh comes in while a poll is out', async () => {
    const { result } = renderHook(() => useRuns())
    expect(calls).toHaveLength(1)
    act(() => refreshRuns())
    expect(calls).toHaveLength(1)
    await answer(0, listing())
    expect(calls).toHaveLength(2)
    await answer(1, listing('t1'))
    expect(result.current.listing?.terminals.map((t) => t.name)).toEqual(['t1'])
  })

  it('keeps a just-opened session as opening until a listing read after it arrives', async () => {
    const { result } = renderHook(() => useRuns())
    await answer(0, listing())
    expect(calls).toHaveLength(1)

    act(() => refreshRuns())
    expect(calls).toHaveLength(2)
    act(() => sessionOpened(keyOf('fresh')))
    expect(result.current.opening.has(keyOf('fresh'))).toBe(true)

    await answer(1, listing())
    expect(result.current.opening.has(keyOf('fresh'))).toBe(true)
    expect(calls).toHaveLength(3)

    await answer(2, listing())
    expect(result.current.opening.size).toBe(0)
  })

  it('polls right away when a session opens with no poll out', async () => {
    const { result } = renderHook(() => useRuns())
    await answer(0, listing())
    act(() => sessionOpened(keyOf('fresh')))
    expect(result.current.opening.has(keyOf('fresh'))).toBe(true)
    expect(calls).toHaveLength(2)
    await answer(1, listing('fresh'))
    expect(result.current.opening.size).toBe(0)
    expect(result.current.listing?.terminals.map((t) => t.name)).toEqual(['fresh'])
  })
})
