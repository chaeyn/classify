// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerView } from '../../shared/jobs'
import { AssistantContext, type AssistantEnvironment } from './context'
import { initialState, type AssistantState, type AssistantStore } from './store'
import { WorkerDock, WorkerList } from './WorkerRows'

const engineCalls = vi.hoisted(() => ({ count: 0 }))

vi.mock('./workerView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workerView')>()
  return {
    ...actual,
    workerEngineLabel: (...args: Parameters<typeof actual.workerEngineLabel>) => {
      engineCalls.count += 1
      return actual.workerEngineLabel(...args)
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('WorkerList time label', () => {
  const store = {
    getState: () => ({ subagents: {} }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore

  const renderList = (worker: WorkerView) =>
    render(
      <AssistantContext.Provider value={{ store } as unknown as AssistantEnvironment}>
        <WorkerList agentId="chief" workers={[worker]} label="Workers" />
      </AssistantContext.Provider>,
    )

  it('advances a live Worker elapsed label without rendering the row', () => {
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
    const { container } = renderList(worker)
    expect(container.textContent).toContain('10s')
    titleReads = 0
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(container.textContent).toContain('11s')
    expect(titleReads).toBe(0)
  })

  it('keeps the dock scroll position when its list closes and reopens', () => {
    const { getByRole, queryByRole } = render(
      <AssistantContext.Provider value={{ store } as unknown as AssistantEnvironment}>
        <WorkerDock
          agentId="chief"
          dock={{ kind: 'live', running: [], finished: [] }}
          onSeen={vi.fn()}
        />
      </AssistantContext.Provider>,
    )
    const list = getByRole('list')
    const button = getByRole('button')
    list.scrollTop = 351
    fireEvent.scroll(list)
    fireEvent.click(button)
    expect(queryByRole('list')).toBeNull()
    fireEvent.click(button)
    expect(getByRole('list').scrollTop).toBe(351)
  })

  it('keeps the distinguishing segments of a long worker title together', () => {
    const title = 'Desktop / Notifications / Keyboard navigation'
    const { container } = renderList({
      id: 'long',
      status: 'running',
      kind: 'local-agent',
      capabilities: [],
      title,
    } as unknown as WorkerView)
    const heading = container.querySelector('.worker-row-title')
    expect(heading?.getAttribute('title')).toBe(title)
    expect(heading?.textContent).toBe(title)
    expect(heading?.querySelector('.compact-title > span:last-child')?.textContent).toBe(
      'Notifications / Keyboard navigation',
    )
  })

  it('shows relative time for a finished Worker', () => {
    const worker = {
      id: 'worker-2',
      kind: 'local-agent',
      status: 'done',
      startedAt: '2025-12-31T23:50:10.000Z',
      updatedAt: '2025-12-31T23:55:10.000Z',
      stale: false,
      capabilities: [],
      where: { kind: 'node', label: 'this computer' },
      title: 'Fix login',
    } as unknown as WorkerView
    const { container } = renderList(worker)
    expect(container.textContent).toContain('5m ago')
    expect(container.textContent).not.toContain('10m')
  })
})

const SESSION = 'worker:job-1'

function fakeStore(state: AssistantState) {
  let current = state
  const listeners = new Set<() => void>()
  const store = {
    getState: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as AssistantStore
  return {
    store,
    set(next: AssistantState) {
      current = next
      act(() => {
        for (const listener of listeners) listener()
      })
    },
  }
}

describe('WorkerList', () => {
  it('does not render a row for another chat token', () => {
    const worker = {
      version: 1,
      id: 'job-1',
      title: 'Fix login test',
      kind: 'local-agent',
      where: { kind: 'node', label: 'this computer' },
      status: 'running',
      startedAt: new Date(Date.now() - 55_000).toISOString(),
      updatedAt: new Date(Date.now() - 1_000).toISOString(),
      source: 'record',
      stale: false,
      capabilities: [],
      agentId: 'chief',
      engine: 'claude',
      control: { kind: 'session', sessionKey: SESSION },
    } as WorkerView
    const state: AssistantState = {
      ...initialState,
      subagents: {
        [SESSION]: {
          sessionKey: SESSION,
          parentSessionKey: 'agent:chief:main',
          label: 'Worker',
          model: 'Model A',
          activity: null,
          state: 'running',
          startedAt: 1,
          endedAt: null,
        },
      },
    }
    const fake = fakeStore(state)
    render(
      <AssistantContext.Provider value={{ store: fake.store } as AssistantEnvironment}>
        <WorkerList agentId="chief" workers={[worker]} label="Workers" />
      </AssistantContext.Provider>,
    )
    expect(engineCalls.count).toBeGreaterThan(0)
    engineCalls.count = 0

    fake.set({
      ...state,
      runs: {
        'other-run': {
          runId: 'other-run',
          sessionKey: 'agent:other:main',
          agentId: 'other',
          state: 'running',
          startedAt: 1,
          endedAt: null,
          progress: null,
          draft: 'A token from another chat',
          error: null,
          steps: [],
        },
      },
    })
    expect(engineCalls.count).toBe(0)

    const subagent = state.subagents[SESSION]
    if (!subagent) throw new Error('missing subagent')
    fake.set({
      ...state,
      subagents: {
        [SESSION]: { ...subagent, model: 'Model B' },
      },
    })
    expect(engineCalls.count).toBeGreaterThan(0)
  })
})

describe('WorkerList command Worker rows', () => {
  const store = {
    getState: () => ({ subagents: {} }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore

  const renderList = (worker: WorkerView) =>
    render(
      <AssistantContext.Provider value={{ store } as unknown as AssistantEnvironment}>
        <WorkerList agentId="chief" workers={[worker]} label="Workers" />
      </AssistantContext.Provider>,
    )

  const report = [
    '## Training report',
    '',
    '`[██████░░░░░░░░] 47%` step 470/1000',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    '| loss | 0.41 |',
    '',
    '- [x] Load data',
    '- [ ] Train',
  ].join('\n')

  const commandWorker = (fields: Partial<WorkerView> = {}) =>
    ({
      version: 1,
      id: 'train',
      title: 'Train baseline',
      kind: 'command',
      where: { kind: 'node', label: 'GPU box' },
      status: 'running',
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:05.000Z',
      source: 'record',
      stale: false,
      capabilities: ['stop', 'rerun'],
      progress: report,
      activity: 'Training epoch 3',
      ...fields,
    }) as WorkerView

  it('shows one-line activity for a live or finished command Worker instead of Markdown', () => {
    for (const status of ['running', 'done', 'failed'] as const) {
      const { container, unmount } = renderList(commandWorker({ status }))
      const row = container.querySelector('.worker-row')
      expect(row?.textContent).toContain('Training epoch 3')
      expect(row?.textContent).not.toContain('Training report')
      expect(row?.textContent).not.toContain('##')
      expect(row?.textContent).not.toContain('██')
      unmount()
    }
  })

  it('falls back to the first plain line of a report when activity is missing', () => {
    const { container } = renderList(commandWorker({ status: 'done', activity: undefined }))
    const row = container.querySelector('.worker-row')
    expect(row?.textContent).toContain('Training report')
    expect(row?.textContent).not.toContain('##')
    expect(row?.textContent).not.toContain('██')
  })
})
