// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../shared/assistant'
import { AssistantContext, useDraftAssistantState, type AssistantEnvironment } from './context'
import { initialState, selectTimeline, type AssistantState, type AssistantStore } from './store'
import { Thread, type ThreadItem } from './Thread'
import { UiProvider } from './ui'

const bubbleRenders = vi.hoisted(() => ({ count: 0 }))
const timelineBuilds = vi.hoisted(() => ({ count: 0 }))

vi.mock('./timeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./timeline')>()
  return {
    ...actual,
    buildTimeline: (...args: Parameters<typeof actual.buildTimeline>) => {
      timelineBuilds.count += 1
      return actual.buildTimeline(...args)
    },
  }
})

vi.mock('./botAppearance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./botAppearance')>()
  return {
    ...actual,
    useResolvedAppearance: (id: string, name: string) => {
      if (id === '') bubbleRenders.count += 1
      return actual.useResolvedAppearance(id, name)
    },
  }
})

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0)

function environment(): AssistantEnvironment & { replaceAgents(): void } {
  let state = {
    index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  } as unknown as AssistantState
  const listeners = new Set<() => void>()
  const store = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as AssistantStore
  return {
    store,
    replaceAgents() {
      state = { ...state, index: { ...state.index, agents: [...state.index.agents] } }
      for (const listener of listeners) listener()
    },
  } as AssistantEnvironment & { replaceAgents(): void }
}

function bubble(id: string, role: Message['role'], text: string): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: { id, role, text, timestamp: NOW, attachments: [], error: false, tool: null },
    delivery: { state: 'delivered' },
  }
}

function streaming(draft: string): ThreadItem {
  return {
    kind: 'streaming-run',
    key: 'stream',
    run: {
      runId: 'run-1',
      sessionKey: 'agent:test:main',
      agentId: 'test',
      state: 'running',
      startedAt: NOW,
      endedAt: null,
      progress: 'Writing…',
      draft,
      error: null,
      steps: [],
    },
  }
}

beforeEach(() => {
  bubbleRenders.count = 0
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.scrollTo = vi.fn()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Thread while a reply streams', () => {
  it('does not re-render the delivered bubbles for each streamed token', () => {
    const env = environment()
    const history = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Hi')]
    const tree = (draft: string) => (
      <AssistantContext.Provider value={env}>
        <UiProvider container={null}>
          <Thread
            items={[...history.map((item) => ({ ...item })), streaming(draft)]}
            label="Conversation"
          />
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree('One'))
    const afterMount = bubbleRenders.count
    expect(afterMount).toBeGreaterThan(0)

    for (const draft of ['One two', 'One two three', 'One two three four']) {
      act(() => {
        view.rerender(tree(draft))
      })
    }

    expect(bubbleRenders.count).toBe(afterMount)
  })

  it('rebuilds the timeline only at the draft edges and renders no finished row for each token', () => {
    const session = {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Main',
      preview: '',
      updatedAt: NOW,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: true,
      briefing: false,
    }
    const base: AssistantState = {
      ...initialState,
      index: {
        ...initialState.index,
        agents: [
          {
            id: 'chief',
            name: 'Chief',
            emoji: null,
            title: null,
            isDefault: true,
            status: 'working',
            unread: 0,
            activity: null,
          },
        ],
        sessions: [session],
      },
      view: {
        kind: 'agent',
        agentId: 'chief',
        session: { kind: 'existing', key: session.key, unread: { kind: 'none' } },
      },
      transcripts: {
        [session.key]: {
          status: 'ready',
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              text: 'Hi',
              timestamp: NOW,
              attachments: [],
              error: false,
              tool: null,
            },
          ],
        },
      },
      runs: {
        'run-1': {
          runId: 'run-1',
          sessionKey: session.key,
          agentId: 'chief',
          state: 'running',
          startedAt: NOW,
          endedAt: null,
          progress: null,
          draft: '',
          error: null,
          steps: [],
        },
      },
      streaming: { [session.key]: 'run-1' },
    }
    let state = base
    const listeners = new Set<() => void>()
    const store = {
      getState: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    } as unknown as AssistantStore
    const setDraft = (draft: string) => {
      const run = state.runs['run-1']
      if (!run) throw new Error('missing run')
      state = {
        ...state,
        runs: { 'run-1': { ...run, draft } },
      }
      act(() => {
        for (const listener of listeners) listener()
      })
    }
    function Probe() {
      const current = useDraftAssistantState()
      return <Thread items={selectTimeline(current, NOW)} label="Conversation" />
    }
    render(
      <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
        <UiProvider container={null}>
          <Probe />
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const builds = timelineBuilds.count
    const bubbles = bubbleRenders.count
    expect(builds).toBeGreaterThan(0)
    expect(bubbles).toBeGreaterThan(0)

    act(() => setDraft('One'))
    expect(timelineBuilds.count).toBe(builds + 1)
    expect(bubbleRenders.count).toBe(bubbles)

    act(() => setDraft('One two'))
    expect(timelineBuilds.count).toBe(builds + 1)
    expect(bubbleRenders.count).toBe(bubbles)

    act(() => setDraft('One two three'))
    expect(timelineBuilds.count).toBe(builds + 1)
    expect(bubbleRenders.count).toBe(bubbles)
  })

  it('re-renders only the bubbles whose place changes when the reply lands', () => {
    const env = environment()
    const history = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Hi')]
    const tree = (items: ThreadItem[]) => (
      <AssistantContext.Provider value={env}>
        <UiProvider container={null}>
          <Thread
            items={items.map((item) => ({ ...item }))}
            label="Conversation"
            mentionMembers={[{ id: 'test', name: 'Test', displayName: 'Test' }]}
          />
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree([...history, streaming('One two')]))
    const afterMount = bubbleRenders.count

    act(() => {
      env.replaceAgents()
    })
    expect(bubbleRenders.count).toBe(afterMount)

    act(() => {
      view.rerender(tree([...history, bubble('a2', 'assistant', 'One two')]))
    })
    expect(bubbleRenders.count).toBe(afterMount + 2)
  })
})
