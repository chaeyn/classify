// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerView } from '../../shared/jobs'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantStore } from './store'
import { WorkerList } from './WorkerRows'

const state = { subagents: {} }
const store = {
  getState: () => state,
  subscribe: () => () => undefined,
} as unknown as AssistantStore
const environment = { store } as unknown as AssistantEnvironment

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('WorkerList elapsed label', () => {
  it('advances the label without rendering the row', () => {
    let titleReads = 0
    const worker = {
      id: 'worker-1',
      kind: 'local-agent',
      status: 'running',
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:05.000Z',
      stale: false,
      capabilities: [],
      where: { kind: 'node', label: 'this computer' },
      get title() {
        titleReads += 1
        return 'Fix login'
      },
    } as unknown as WorkerView
    const { container } = render(
      <AssistantContext.Provider value={environment}>
        <WorkerList agentId="chief" workers={[worker]} label="Workers" time="elapsed" />
      </AssistantContext.Provider>,
    )
    expect(container.textContent).toContain('10s')
    titleReads = 0
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(container.textContent).toContain('11s')
    expect(titleReads).toBe(0)
  })
})
