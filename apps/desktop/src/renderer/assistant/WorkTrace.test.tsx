// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, RunStep } from '../../shared/assistant'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import type { Work } from './timeline'
import { UiProvider } from './ui'
import { WorkTrace } from './WorkTrace'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (window as { classify?: unknown }).classify
})

const START = new Date(2026, 10, 15, 10, 0, 0).getTime()

const step: RunStep = {
  id: 'call-1',
  tool: 'exec',
  title: 'Exec ls notes',
  status: 'done',
  startedAt: START,
  endedAt: START + 1000,
  input: 'ls notes',
  output: 'plan.md',
}

const idleApi: AssistantApi = {
  snapshot: async () => ({
    index: { agents: [], sessions: [], routines: [] },
    runs: [],
    subagents: [],
  }),
  openSession: async () => [],
  readSession: async () => [],
  send: async () => ({ ok: false, error: 'offline' }),
  abort: async () => undefined,
  controls: () => new Promise<never>(() => undefined),
  patchSession: async () => ({ ok: false as const, error: 'unused' }),
  react: async () => ({ ok: true as const, reactions: [] }),
  listReactions: async () => ({}),
  setRoutineEnabled: async () => ({ ok: false, error: 'offline' }),
  updateRoutineSchedule: async () => ({ ok: false, error: 'offline' }),
  runRoutine: async () => ({ ok: false, error: 'offline' }),
  deleteAgent: async () => ({ ok: false as const, error: 'unavailable' }),
  openRoutineSession: async () => ({ ok: false, error: 'offline' }),
  subscribe: () => () => undefined,
}

function InPanel({ children }: { children: React.ReactNode }) {
  const environment = {
    store: createAssistantStore(idleApi),
    platform: 'linux',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: null,
    workspaceLayout: null,
  }
  return <AssistantContext.Provider value={environment}>{children}</AssistantContext.Provider>
}

const work = (extra: Partial<Work> = {}): Work => ({
  state: 'running',
  startedAt: START,
  endedAt: null,
  steps: [step],
  subagents: [],
  ...extra,
})

describe('WorkTrace', () => {
  it('keeps Google search suggestions visible while a finished trace is folded', () => {
    const html = '<a class="chip" href="https://www.google.com/search?q=lodge">lodge</a>'
    render(
      <WorkTrace
        work={work({
          state: 'done',
          endedAt: START + 4000,
          steps: [{ ...step, tool: 'web_search', suggestions: { html } }],
        })}
      />,
      { wrapper: InPanel },
    )
    expect(screen.getByRole('button', { expanded: false })).toBeTruthy()
    const frame = screen.getByTitle('Google Search suggestions')
    expect(frame.closest('[inert]')).toBeNull()
    expect(frame.getAttribute('srcdoc')).toContain(html)
  })

  it('shows the status of a routine run on the live line instead of its step', () => {
    vi.useFakeTimers({ now: START + 9000 })
    render(
      <WorkTrace
        work={work({ status: 'Writing the briefing', steps: [{ ...step, status: 'running' }] })}
      />,
      { wrapper: InPanel },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    expect(screen.getByTestId('work-live-step').textContent).toContain('Writing the briefing')
    expect(screen.queryByText('Exec ls notes')).toBeNull()
  })

  it('stays open after the run yields while a subagent it started still runs', () => {
    vi.useFakeTimers({ now: START + 9000 })
    const child = {
      sessionKey: 'agent:test:subagent:1',
      parentSessionKey: 'agent:test:main',
      label: 'Price check A',
      model: 'model-a',
      activity: 'Browse the web',
      state: 'running' as const,
      startedAt: START + 1000,
      endedAt: null,
    }
    const { rerender } = render(
      <WorkTrace work={work({ state: 'done', endedAt: START + 5000, subagents: [child] })} />,
      { wrapper: InPanel },
    )
    expect(screen.getByText('Price check A')).toBeTruthy()

    rerender(
      <WorkTrace
        work={work({
          state: 'done',
          endedAt: START + 5000,
          subagents: [{ ...child, state: 'done', endedAt: START + 8000 }],
        })}
      />,
    )
    expect(screen.queryByText('Price check A')).toBeNull()
  })

  it('counts up once a second while the run works, then shows the total', () => {
    vi.useFakeTimers({ now: START + 21_000 })
    const { rerender } = render(<WorkTrace work={work()} />)
    expect(screen.getByText('Working for 21s')).toBeTruthy()

    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByText('Working for 22s')).toBeTruthy()

    rerender(<WorkTrace work={work({ state: 'done', endedAt: START + 21_000 })} />)
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByText('Worked for 21s')).toBeTruthy()
  })

  it('opens on the first details and closes when the work ends', () => {
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} />)
    expect(screen.getByTestId('work-live-thinking')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe(
      'false',
    )

    const progressNotes = [{ id: 'first', text: 'First step started.', at: START }]
    rerender(<WorkTrace work={work({ steps: [], progressNotes })} />)
    expect(screen.getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe(
      'true',
    )
    expect(screen.getByText('First step started.')).toBeTruthy()

    rerender(<WorkTrace work={work({ state: 'done', endedAt: START + 3_000, progressNotes })} />)
    const toggle = screen.getByRole('button', { name: 'Worked for 3s' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('First step started.')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('First step started.')).toBeTruthy()

    rerender(<WorkTrace work={work({ progressNotes })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    rerender(<WorkTrace work={work({ progressNotes: [...progressNotes] })} />)
    expect(screen.getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe(
      'false',
    )
  })

  it('opens the trace for the first tool and resets manual expansion when writing and finishing', () => {
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    expect(screen.getByTestId('work-live-thinking')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()

    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    rerender(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('list', { name: 'Steps' })).toBeTruthy()
    expect(screen.queryByTestId('work-live-step')).toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Running a command')
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()

    const progressNotes = [{ id: 'first', text: 'First step started.', at: START + 1_000 }]
    rerender(<WorkTrace work={work({ steps: [runningStep], progressNotes })} compactLive />)
    expect(screen.getByRole('button', { name: 'First step started.' })).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    const next = {
      ...runningStep,
      id: 'call-2',
      tool: 'read',
      input: '{"path":"plan.md"}',
      startedAt: START + 2_000,
    }
    rerender(<WorkTrace work={work({ steps: [step, next], progressNotes })} compactLive />)
    expect(toggle.getAttribute('aria-label')).toBe('Reading plan.md')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Working')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('list', { name: 'Steps' })).toBeTruthy()
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toMatch(
      /^Working for .+\.\.\.$/,
    )

    rerender(
      <WorkTrace
        work={work({ steps: [step, next], progressNotes, replyStarted: true })}
        compactLive
      />,
    )
    expect(toggle.getAttribute('aria-label')).toMatch(/^Working for /)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('First step started.')).toBeTruthy()

    rerender(
      <WorkTrace
        work={work({ state: 'done', endedAt: START + 3_000, steps: [step, next], progressNotes })}
        compactLive
      />,
    )
    expect(screen.getByRole('button', { name: 'Worked for 3s' })).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('First step started.')).toBeTruthy()
  })

  it('shows the live elapsed time inline while awaiting a reply and keeps the aria label stable', () => {
    vi.useFakeTimers({ now: START + 5_000 })
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    const line = screen.getByTestId('work-live-thinking')
    expect(line.querySelector('.step-title')?.textContent).toBe('Thinking for 5s...')
    expect(line.querySelector('.work-live-duration')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()

    act(() => vi.advanceTimersByTime(1_000))
    expect(line.querySelector('.step-title')?.textContent).toBe('Thinking for 6s...')

    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    rerender(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Working for 6s...')
    expect(toggle.querySelector('.work-toggle-duration')).toBeNull()

    act(() => vi.advanceTimersByTime(1_000))
    expect(toggle.getAttribute('aria-label')).toBe('Working')
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Working for 7s...')
    expect(toggle.querySelector('.work-toggle-duration')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Running a command')
    expect(toggle.querySelector('.work-toggle-duration')?.textContent).toBe('7s')
  })

  it('formats minute-scale inline elapsed labels with for', () => {
    vi.useFakeTimers({ now: START + 61_000 })
    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    const { rerender } = render(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Working for 1m 1s...')

    rerender(<WorkTrace work={work({ steps: [] })} compactLive />)
    expect(screen.getByText('Thinking for 1m 1s...')).toBeTruthy()
  })

  it.each([
    ['no status', undefined],
    ['generic thinking', 'Thinking…'],
    ['trimmed and mixed case', '  tHiNkInG...  '],
  ])('shows the inline thinking duration on the live line (%s)', (_, status) => {
    vi.useFakeTimers({ now: START + 5_000 })
    render(<WorkTrace work={work({ steps: [], status })} compactLive />)
    const line = screen.getByTestId('work-live-thinking')
    expect(line.querySelector('.step-title')?.textContent).toBe('Thinking for 5s...')
    expect(line.querySelector('.work-live-duration')).toBeNull()

    act(() => vi.advanceTimersByTime(1_000))
    expect(line.querySelector('.step-title')?.textContent).toBe('Thinking for 6s...')
    expect(line.querySelector('.work-live-duration')).toBeNull()
  })

  it('keeps a stable Working aria label while the expanded toggle shows Working for the elapsed time', () => {
    vi.useFakeTimers({ now: START + 6_000 })
    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    render(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Working for 6s...')
    expect(toggle.querySelector('.work-toggle-duration')).toBeNull()

    act(() => vi.advanceTimersByTime(1_000))
    expect(toggle.getAttribute('aria-label')).toBe('Working')
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Working for 7s...')
    expect(toggle.querySelector('.work-toggle-duration')).toBeNull()
  })

  it('keeps the duration span for a concrete step summary while collapsed', () => {
    vi.useFakeTimers({ now: START + 6_000 })
    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    render(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Running a command')
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Running a command')
    expect(toggle.querySelector('.work-toggle-duration')?.textContent).toBe('6s')

    act(() => vi.advanceTimersByTime(1_000))
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Running a command')
    expect(toggle.querySelector('.work-toggle-duration')?.textContent).toBe('7s')
  })

  it('shows the inline thinking duration on a collapsed generic thinking toggle', () => {
    vi.useFakeTimers({ now: START + 6_000 })
    const finishedSubagent = {
      sessionKey: 'agent:test:subagent:1',
      parentSessionKey: 'agent:test:main',
      label: 'Price check A',
      model: 'model-a',
      activity: 'Browse the web',
      state: 'done' as const,
      startedAt: START,
      endedAt: START + 1_000,
    }
    render(
      <WorkTrace
        work={work({ status: 'Thinking…', steps: [], subagents: [finishedSubagent] })}
        compactLive
      />,
    )
    const toggle = screen.getByRole('button', { name: 'Thinking' })
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Thinking for 6s...')
    expect(toggle.querySelector('.work-toggle-duration')).toBeNull()
    expect(toggle.getAttribute('aria-label')).toBe('Thinking')

    act(() => vi.advanceTimersByTime(1_000))
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Thinking for 7s...')
    expect(toggle.getAttribute('aria-label')).toBe('Thinking')
  })

  it('keeps Working for and Worked for once the reply starts and finishes', () => {
    vi.useFakeTimers({ now: START + 2_000 })
    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    const { rerender } = render(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    rerender(<WorkTrace work={work({ steps: [runningStep], replyStarted: true })} compactLive />)
    const workingToggle = screen.getByRole('button', { name: 'Working for 2s' })
    expect(workingToggle.querySelector('.work-toggle-label')?.textContent).toBe('Working for 2s')
    expect(screen.queryByText(/^Working for .+\.\.\.$/)).toBeNull()

    rerender(
      <WorkTrace
        work={work({ steps: [runningStep], state: 'done', endedAt: START + 2_000 })}
        compactLive
      />,
    )
    expect(screen.getByRole('button', { name: 'Worked for 2s' })).toBeTruthy()
    expect(screen.queryByText(/^Working for/)).toBeNull()
  })

  it('keeps the separate duration for a concrete live status', () => {
    vi.useFakeTimers({ now: START + 6_000 })
    render(<WorkTrace work={work({ status: 'Writing the briefing', steps: [] })} compactLive />)
    const line = screen.getByTestId('work-live-step')
    expect(line.querySelector('.step-title')?.textContent).toBe('Writing the briefing')
    expect(line.querySelector('.work-live-duration')?.textContent).toBe('6s')
    expect(screen.queryByTestId('work-live-thinking')).toBeNull()
  })

  it('groups tools without progress notes and keeps the last summary between live tools', () => {
    vi.useFakeTimers({ now: START + 4_000 })
    const waiting = { status: 'Thinking…' }
    const { rerender } = render(<WorkTrace work={work({ ...waiting, steps: [] })} compactLive />)
    expect(screen.getByText('Thinking for 4s...')).toBeTruthy()

    const running = { ...step, status: 'running' as const, endedAt: null }
    rerender(<WorkTrace work={work({ ...waiting, steps: [running] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    expect(screen.queryByText('Thinking…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Running a command' })).not.toBe(toggle)
    fireEvent.click(toggle)

    rerender(<WorkTrace work={work(waiting)} compactLive />)
    expect(screen.getByRole('button', { name: 'Command execution' })).toBe(toggle)
    expect(screen.queryByText('Thinking…')).toBeNull()

    const searching: RunStep = {
      ...running,
      id: 'call-search',
      tool: 'search',
      startedAt: START + 3_000,
      input: '{"query":"venue notes"}',
      output: null,
    }
    rerender(<WorkTrace work={work({ ...waiting, steps: [step, searching] })} compactLive />)
    expect(screen.getByRole('button', { name: 'Searching "venue notes"' })).toBe(toggle)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Working')
    const list = screen.getByRole('list', { name: 'Steps' })
    expect(list.children).toHaveLength(1)
    const group = within(list).getByRole('button', { name: 'Searching "venue notes"' })
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Ran a command' })).toBeNull()
    fireEvent.click(group)
    expect(screen.getByRole('button', { name: 'Ran a command' })).toBeTruthy()

    const applied = [step, { ...searching, status: 'done' as const, endedAt: START + 3_500 }]
    rerender(<WorkTrace work={work({ steps: applied, replyStarted: true })} compactLive />)
    expect(screen.getByRole('button', { name: 'Working for 4s' })).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    const resumed = { ...searching, id: 'call-resumed', startedAt: START + 4_000 }
    rerender(<WorkTrace work={work({ steps: [...applied, resumed] })} compactLive />)
    expect(screen.getByRole('button', { name: 'Working' })).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(
      within(screen.getByRole('list', { name: 'Steps' })).getByRole('button', {
        name: 'Searching "venue notes"',
      }),
    ).toBeTruthy()

    rerender(
      <WorkTrace
        work={work({ state: 'done', endedAt: START + 4_500, steps: applied })}
        compactLive
      />,
    )
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
    fireEvent.click(toggle)
    expect(
      screen
        .getByRole('button', { name: 'Search for "venue notes"' })
        .getAttribute('aria-expanded'),
    ).toBe('false')
    expect(screen.queryByRole('button', { name: 'Ran a command' })).toBeNull()
  })

  it('places a report before its matching tool and keeps an open group when steps append', () => {
    const progressNotes = [{ id: 'report', text: 'Checking results.', at: START, seq: 2 }]
    const first = { ...step, seq: 1 }
    const second: RunStep = {
      ...step,
      id: 'call-2',
      title: 'Exec ls plans',
      seq: 2,
      input: 'ls plans',
    }
    const third: RunStep = {
      ...second,
      id: 'call-3',
      tool: 'read',
      status: 'running',
      input: '{"path":"plan.md"}',
      seq: 4,
      endedAt: null,
    }
    const { rerender } = render(<WorkTrace work={work({ steps: [], progressNotes })} compactLive />)
    expect(screen.getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe(
      'true',
    )
    expect(screen.getByText('Checking results.')).toBeTruthy()
    rerender(<WorkTrace work={work({ steps: [first, second], progressNotes })} compactLive />)
    expect(screen.getByRole('button', { name: 'Working' }).getAttribute('aria-expanded')).toBe(
      'true',
    )

    const list = screen.getByRole('list', { name: 'Steps' })
    const [firstGroup, note, secondGroup] = Array.from(list.children)
    if (!(firstGroup instanceof HTMLElement) || !note || !(secondGroup instanceof HTMLElement)) {
      throw new Error('Expected two tool groups with a progress note between them')
    }
    expect(firstGroup.className).toBe('work-step-group')
    expect(note.textContent).toBe('Checking results.')
    expect(secondGroup.className).toBe('work-step-group')
    const firstToggle = within(firstGroup).getByRole('button')
    const secondToggle = within(secondGroup).getByRole('button')
    expect(firstToggle.getAttribute('aria-expanded')).toBe('false')
    expect(secondToggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Exec ls plans')).toBeNull()

    fireEvent.click(secondToggle)
    const rawStep = within(secondGroup).getByRole('button', { name: 'Ran a command' })
    fireEvent.click(rawStep)
    expect(within(secondGroup).getByText('ls plans')).toBeTruthy()
    rerender(
      <WorkTrace work={work({ steps: [first, second, third], progressNotes })} compactLive />,
    )
    expect(list.children[2]).toBe(secondGroup)
    expect(list.children).toHaveLength(3)
    expect(secondToggle.getAttribute('aria-expanded')).toBe('true')
    expect(secondToggle.getAttribute('data-running')).toBe('true')
    expect(secondToggle.textContent).toBe('Reading plan.md')
    expect(within(secondGroup).getByText('ls plans')).toBeTruthy()
    expect(firstToggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows only the single current step in place while running and reveals finished steps when expanded', () => {
    const secondStep: RunStep = {
      id: 'call-2',
      tool: 'read',
      title: 'Read plan.md',
      status: 'running',
      startedAt: START + 1000,
      endedAt: null,
      input: '{"path":"plan.md"}',
      output: null,
    }
    const { rerender } = render(<WorkTrace work={work({ steps: [step, secondStep] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    expect(screen.getByText('Reading plan.md')).toBeTruthy()
    expect(screen.queryByText('Exec ls notes')).toBeNull()
    expect(
      document.querySelector('.work-live-step .status-mark')?.getAttribute('data-status'),
    ).toBe('running')
    expect(document.querySelector('.step-list .status-mark')).toBeNull()

    const thirdStep: RunStep = {
      id: 'call-3',
      tool: 'web_search',
      title: 'Web search benchmarks',
      status: 'running',
      startedAt: START + 2000,
      endedAt: null,
      input: null,
      output: null,
    }
    rerender(
      <WorkTrace
        work={work({
          steps: [step, { ...secondStep, status: 'done', endedAt: START + 2000 }, thirdStep],
        })}
      />,
    )
    expect(screen.getByText('Web search benchmarks')).toBeTruthy()
    expect(screen.queryByText('Reading plan.md')).toBeNull()
    expect(screen.queryByText('Exec ls notes')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const row = screen.getByRole('button', { name: 'Ran a command' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('plan.md')).toBeNull()

    fireEvent.click(row)
    expect(screen.getByText('Command', { selector: '.step-code-caption' })).toBeTruthy()
    expect(screen.getByText('Result')).toBeTruthy()
    expect(screen.getByText('> ls notes')).toBeTruthy()
    expect(screen.getByText('plan.md')).toBeTruthy()
    expect(document.querySelector('.step-list .status-mark')?.getAttribute('data-status')).toBe(
      'running',
    )
    expect(document.querySelector('.work-live-step')).toBeNull()
  })

  it("lists the bot's background exec and its process polls as its own steps", () => {
    const background: RunStep = {
      ...step,
      id: 'call-bg',
      title: 'Exec sleep 25; tail -n 5 install.log',
      input: 'sleep 25; tail -n 5 install.log',
      output: 'Command still running (session p1). Use process to poll.',
    }
    const poll: RunStep = {
      ...step,
      id: 'call-poll',
      tool: 'process',
      title: 'Process poll p1',
      input: '{"action":"poll","sessionId":"p1"}',
      output: 'install done',
      startedAt: START + 30_000,
      endedAt: START + 31_000,
    }
    render(
      <WorkTrace
        work={work({ state: 'done', endedAt: START + 73_000, steps: [background, poll] })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1m 13s' }))
    expect(screen.getByRole('button', { name: 'Ran a command' })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Check command status' }).getAttribute('aria-description'),
    ).toBe('Completed')
  })

  it('folds a finished trace until it is opened', () => {
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9000 })} />)
    expect(screen.queryByRole('button', { name: 'Ran a command' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    const detail = screen.getByRole('button', { name: 'Ran a command' })
    expect(detail.getAttribute('aria-expanded')).toBe('false')
    expect(detail.querySelector('svg.lucide-chevron-right')).toBeTruthy()

    fireEvent.click(detail)
    expect(detail.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('plan.md')).toBeTruthy()
    expect(document.querySelector('.status-mark')).toBeNull()
  })

  it('keeps a failed command title plain and exposes the status and result', () => {
    const failed: RunStep = {
      ...step,
      tool: 'shell',
      status: 'error',
      input: '{"command":"printf example"}',
      output: 'Exit code 1',
    }
    render(<WorkTrace work={work({ steps: [failed] })} />)
    const row = screen.getByRole('button', { name: 'Ran a command' })
    expect(row.getAttribute('aria-description')).toBe('Failed')
    expect(screen.queryByText('Exit code 1')).toBeNull()

    fireEvent.click(row)
    expect(screen.getByText('Exit code 1')).toBeTruthy()
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Exit code 1')).toBeNull()
  })

  it('shows one live search line and hides raw output', () => {
    const searching: RunStep = {
      id: 'call-search',
      tool: 'search',
      title: '1 PNG image data, 640 x 480',
      status: 'running',
      startedAt: START + 2_000,
      endedAt: null,
      input: '{"query":"venue notes"}',
      output: null,
    }
    render(<WorkTrace work={work({ steps: [{ ...step, status: 'done' }, searching] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const live = screen.getByTestId('work-live-step')
    expect(live.textContent).toContain('Searching "venue notes"')
    expect(screen.queryByText(/PNG image data/)).toBeNull()
    expect(screen.queryByText('Exec ls notes')).toBeNull()
    expect(screen.queryByTestId('work-live-thinking')).toBeNull()
    expect(live.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')
  })

  it('shows Thinking while a run is live and no tool is running', () => {
    render(<WorkTrace work={work({ steps: [step] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const line = screen.getByTestId('work-live-thinking')
    expect(line.textContent).toBe('Thinking')
    expect(line.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')
    expect(screen.queryByText('Exec ls notes')).toBeNull()
    expect(screen.queryByTestId('work-live-step')).toBeNull()
  })

  it('shares the waiting treatment with a retry status and keeps the spinner before its text', () => {
    vi.useFakeTimers({ now: START + 5_000 })
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    const thinking = screen.getByTestId('work-live-thinking')
    expect(thinking.hasAttribute('data-pending')).toBe(true)
    expect(thinking.querySelector('.step-title')?.textContent).toBe('Thinking for 5s...')
    expect(thinking.querySelector('.work-live-duration')).toBeNull()
    expect(thinking.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')

    rerender(<WorkTrace work={work({ steps: [], status: 'Retrying 3/3' })} compactLive />)
    const retrying = screen.getByTestId('work-live-step')
    expect(retrying.hasAttribute('data-pending')).toBe(true)
    expect(retrying).toBe(thinking)
    const spinner = retrying.firstElementChild
    expect(spinner?.getAttribute('data-status')).toBe('running')
    expect(spinner?.nextElementSibling?.textContent).toBe('Retrying 3/3')
    expect(retrying.querySelectorAll('.status-mark')).toHaveLength(1)
    expect(retrying.querySelector('.work-live-duration')?.textContent).toBe('5s')
  })

  it('replaces the waiting line with the elapsed time while writing, then freezes it', () => {
    vi.useFakeTimers({ now: START })
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    const line = screen.getByTestId('work-live-thinking')
    const status = line.closest('.work-live-status')
    expect(status?.hasAttribute('aria-hidden')).toBe(false)
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.queryByText(/^Working for/)).toBeNull()

    rerender(<WorkTrace work={work({ steps: [], replyStarted: true })} compactLive />)
    expect(screen.getByTestId('work-live-thinking')).toBe(line)
    expect(status?.hasAttribute('data-dismissed')).toBe(true)
    expect(status?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('button', { name: 'Working for 2s' })).toBeTruthy()
    expect(screen.queryByText(/^Worked for/)).toBeNull()
    act(() => vi.advanceTimersByTime(1_000))
    expect(screen.getByRole('button', { name: 'Working for 3s' })).toBeTruthy()

    rerender(
      <WorkTrace work={work({ steps: [], state: 'done', endedAt: START + 3_000 })} compactLive />,
    )
    const duration = screen.getByRole('button', { name: 'Worked for 3s' })
    expect(duration.hasAttribute('disabled')).toBe(true)
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.getByText('Worked for 3s')).toBeTruthy()
  })

  it('marks the header as writing once reply text streams and clears it on completion', () => {
    const { container, rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    const section = container.querySelector('.work')
    expect(section?.hasAttribute('data-writing')).toBe(false)

    rerender(<WorkTrace work={work({ steps: [], replyStarted: true })} compactLive />)
    expect(section?.hasAttribute('data-writing')).toBe(true)

    rerender(
      <WorkTrace
        work={work({ steps: [], replyStarted: true, state: 'done', endedAt: START + 1_000 })}
        compactLive
      />,
    )
    expect(section?.hasAttribute('data-writing')).toBe(false)
  })

  it('keeps a live tool visible while reply text arrives', () => {
    render(
      <WorkTrace
        work={work({
          replyStarted: true,
          status: 'Writing',
          steps: [{ ...step, status: 'running', endedAt: null }],
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const line = screen.getByTestId('work-live-step')
    expect(line.textContent).toContain('Running a command')
    expect(line.textContent).toContain('ls notes')
    expect(line.closest('[aria-hidden="true"]')).toBeNull()
  })

  it('keeps the same live line when Thinking gives way to a tool and preserves the tool spinner', () => {
    const { rerender } = render(<WorkTrace work={work({ steps: [step] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const line = screen.getByTestId('work-live-thinking')
    const title = line.querySelector('.step-title')
    expect(title?.textContent).toBe('Thinking')
    expect(line.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')

    const searching: RunStep = {
      id: 'call-search',
      tool: 'search',
      title: '1 PNG image data, 640 x 480',
      status: 'running',
      startedAt: START + 2_000,
      endedAt: null,
      input: '{"query":"venue notes"}',
      output: null,
    }
    rerender(<WorkTrace work={work({ steps: [{ ...step, status: 'done' }, searching] })} />)
    const next = screen.getByTestId('work-live-step')
    expect(next).toBe(line)
    expect(next.querySelector('.step-title')).toBe(title)
    expect(next.querySelector('.step-title')?.textContent).toBe('Searching "venue notes"')
    const mark = next.querySelector('.status-mark')
    expect(mark?.getAttribute('data-status')).toBe('running')

    const reading: RunStep = {
      id: 'call-read',
      tool: 'read',
      title: 'Read plan.md',
      status: 'running',
      startedAt: START + 3_000,
      endedAt: null,
      input: '{"path":"plan.md"}',
      output: null,
    }
    rerender(
      <WorkTrace
        work={work({
          steps: [
            { ...step, status: 'done' },
            { ...searching, status: 'done', endedAt: START + 3_000 },
            reading,
          ],
        })}
      />,
    )
    const later = screen.getByTestId('work-live-step')
    expect(later).toBe(line)
    expect(later.querySelector('.step-title')).toBe(title)
    expect(later.querySelector('.step-title')?.textContent).toBe('Reading plan.md')
    expect(later.querySelector('.status-mark')).toBe(mark)
    expect(screen.queryByTestId('work-live-thinking')).toBeNull()
  })

  it('draws the step icon in the summary row while the run is still working', () => {
    vi.useFakeTimers({ now: START + 4_000 })
    render(<WorkTrace work={work({ status: 'Thinking…' })} compactLive />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const toggle = screen.getByRole('button', { name: 'Command execution' })
    expect(toggle.className).toBe('work-toggle')
    expect(toggle.querySelector('.work-toggle-icon svg.icon')).toBeTruthy()
    expect(toggle.querySelector('.work-toggle-label')?.textContent).toBe('Command execution')
  })

  it('shows the last progress note as the collapsed header when no reply follows', () => {
    const progressNotes = [
      { id: 'first', text: 'First step started.', at: START },
      { id: 'last', text: 'Found **two** halls free.', at: START + 2_000 },
    ]
    const finished = work({
      state: 'done',
      endedAt: START + 3_000,
      progressNotes,
      unanswered: true,
    })
    const { rerender } = render(<WorkTrace work={finished} />)
    const toggle = screen.getByRole('button', { name: 'Found two halls free.' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/^Worked for/)).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Worked for 3s')
    expect(screen.getByText('First step started.')).toBeTruthy()

    rerender(<WorkTrace work={{ ...finished, unanswered: undefined }} />)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Worked for 3s')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    rerender(<WorkTrace work={{ ...finished, state: 'error' }} />)
    expect(screen.getByRole('button', { name: /^Failed after/ })).toBeTruthy()
  })

  it('shows the purpose and kind icon on the live line while the running header ticks', () => {
    vi.useFakeTimers({ now: START + 3_000 })
    const running: RunStep = {
      ...step,
      tool: 'shell',
      title: 'Shell',
      status: 'running',
      endedAt: null,
      input: '{"command":"rg venue"}',
      output: null,
      kind: 'shell',
      purpose: 'Check the venue',
    }
    render(<WorkTrace work={work({ steps: [running] })} />)
    expect(screen.getByText('Working for 3s')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const line = screen.getByTestId('work-live-step')
    expect(line.querySelector('svg.lucide-terminal')).toBeTruthy()
    expect(line.querySelector('.step-title')?.textContent).toBe('Check the venue')
    expect(line.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')
    act(() => vi.advanceTimersByTime(1_000))
    expect(screen.getByText('Working for 4s')).toBeTruthy()
  })

  it('summarizes step kinds, keeps reads and edits separate, and toggles the rest', () => {
    const summarized = (
      id: string,
      kind: RunStep['kind'],
      extra: Partial<RunStep> = {},
    ): RunStep => ({
      ...step,
      id,
      kind,
      status: 'done',
      input: null,
      output: null,
      purpose: `Step ${id}`,
      ...extra,
    })
    const steps: RunStep[] = [
      summarized('skill-a', 'skill', { tool: 'Skill', input: '{"skill":"a"}', title: 'Skill' }),
      summarized('skill-b', 'skill', { tool: 'Skill', input: '{"skill":"b"}', title: 'Skill' }),
      summarized('skill-a2', 'skill', { tool: 'Skill', input: '{"skill":"a"}', title: 'Skill' }),
      summarized('web-1', 'web', { tool: 'web_search', title: 'Web' }),
      summarized('cmd-1', 'shell', { tool: 'shell', title: 'Shell' }),
      summarized('cmd-2', 'shell', { tool: 'shell', title: 'Shell' }),
      summarized('read-1', 'read', { tool: 'read', title: 'read' }),
      summarized('read-2', 'read', { tool: 'read', title: 'read' }),
      summarized('read-3', 'read', { tool: 'read', title: 'read' }),
      summarized('edit-1', 'edit', { tool: 'edit', title: 'edit' }),
      summarized('edit-2', 'edit', { tool: 'write', title: 'write' }),
    ]
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    const summary = screen.getByTestId('work-activity')
    expect(within(summary).getAllByRole('listitem')).toHaveLength(3)
    expect(within(summary).getByText('Used 2 skills')).toBeTruthy()
    expect(within(summary).getByText('browsed the web')).toBeTruthy()
    expect(within(summary).getByText('ran 2 commands')).toBeTruthy()
    expect(within(summary).queryByText('read 3 files')).toBeNull()
    expect(within(summary).queryByText('edited 2 files')).toBeNull()
    expect(summary.querySelector('[data-kind="skill"] svg.lucide-sparkles')).toBeTruthy()
    expect(summary.querySelector('[data-kind="shell"] svg.lucide-terminal')).toBeTruthy()
    const more = within(summary).getByRole('button', { name: '+2 more' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(within(summary).getAllByRole('listitem')).toHaveLength(5)
    expect(within(summary).getByText('read 3 files')).toBeTruthy()
    expect(within(summary).getByText('edited 2 files')).toBeTruthy()
    expect(summary.querySelector('[data-kind="read"] svg.lucide-file')).toBeTruthy()
    expect(summary.querySelector('[data-kind="edit"] svg.lucide-code')).toBeTruthy()
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(within(summary).queryByText('read 3 files')).toBeNull()
  })

  it('prefers purpose and never shows a raw command or JSON as the primary label', () => {
    const steps: RunStep[] = [
      {
        ...step,
        id: 'purpose',
        tool: 'shell',
        title: 'artifact-utf8 0',
        status: 'done',
        input: '{"command":"rg venue"}',
        output: 'notes/offsite.md:3',
        kind: 'shell',
        purpose: 'Check the venue',
      },
      {
        ...step,
        id: 'raw',
        tool: 'exec',
        title: 'Exec raw',
        status: 'done',
        input: '{"command":"echo raw"}',
        output: 'raw',
      },
      {
        ...step,
        id: 'json',
        tool: 'custom_tool',
        title: '{"secret":"value"}',
        status: 'done',
        input: '{"secret":"value"}',
        output: null,
        kind: 'other',
      },
    ]
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    expect(screen.getByRole('button', { name: 'Check the venue' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ran a command' })).toBeTruthy()
    expect(screen.getByText('echo raw')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /echo raw/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Tool activity' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /secret/ })).toBeNull()
  })

  it('draws a kind icon per step connected by a timeline rail', () => {
    const kinds = [
      ['shell', 'terminal'],
      ['edit', 'code'],
      ['read', 'file'],
      ['search', 'search'],
      ['web', 'globe'],
      ['screen', 'monitor'],
      ['skill', 'sparkles'],
      ['connector', 'zap'],
      ['worker', 'users'],
      ['memory', 'cpu'],
      ['other', 'file-code'],
    ] as const
    const steps: RunStep[] = kinds.map(([kind]) => ({
      ...step,
      id: kind,
      kind,
      tool: kind,
      title: 'Step',
      status: 'done',
      input: null,
      output: null,
      purpose: `Do ${kind}`,
    }))
    const { container } = render(
      <WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps })} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    const rows = [...container.querySelectorAll<HTMLElement>('.step-list .step')]
    expect(rows).toHaveLength(kinds.length)
    rows.forEach((row, index) => {
      const kind = kinds[index]?.[0] ?? ''
      const icon = kinds[index]?.[1] ?? ''
      expect(row.querySelector(`svg.lucide-${icon}`), kind).toBeTruthy()
      const rail = row.querySelector('.step-rail')
      expect(rail?.getAttribute('aria-hidden'), kind).toBe('true')
    })
  })

  it('exposes Radix state on the trace, group, and step disclosures', () => {
    render(
      <WorkTrace
        compactLive
        work={work({ state: 'done', endedAt: START + 2_000, steps: [step] })}
      />,
    )
    const toggle = screen.getByRole('button', { name: 'Worked for 2s' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('data-state')).toBe('open')
    expect(document.querySelector('.work-body')?.getAttribute('data-state')).toBe('open')

    const group = document.querySelector<HTMLElement>('.work-step-group-toggle')
    if (!group) throw new Error('missing step group toggle')
    fireEvent.click(group)
    expect(group.getAttribute('data-state')).toBe('open')
    expect(document.querySelector('.work-step-group-detail')?.getAttribute('data-state')).toBe(
      'open',
    )

    const row = document.querySelector<HTMLElement>('.step-row')
    if (!row) throw new Error('missing step row')
    fireEvent.click(row)
    expect(row.getAttribute('data-state')).toBe('open')
    expect(row.closest('.step')?.querySelector('.step-detail')?.getAttribute('data-state')).toBe(
      'open',
    )
  })

  it('shows an Error pill on failed rows and a separate Denied pill on denied rows', () => {
    const steps: RunStep[] = [
      {
        ...step,
        id: 'failed',
        tool: 'shell',
        title: 'Shell',
        status: 'error',
        input: '{"command":"false"}',
        output: 'Exit code 1',
        purpose: 'Run the check',
      },
      {
        ...step,
        id: 'denied',
        tool: 'shell',
        title: 'Shell',
        status: 'denied',
        input: '{"command":"rm notes.md"}',
        output: 'Denied by policy',
        purpose: 'Delete the notes',
      },
    ]
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    const failed = screen.getByRole('button', { name: 'Run the check' })
    expect(within(failed).getByText('Error')).toBeTruthy()
    expect(within(failed).getByRole('img', { name: 'Failed' })).toBeTruthy()
    expect(within(failed).queryByText('Denied')).toBeNull()
    expect(failed.getAttribute('aria-description')).toBe('Failed')
    const denied = screen.getByRole('button', { name: 'Delete the notes' })
    expect(within(denied).getByText('Denied')).toBeTruthy()
    expect(within(denied).getByRole('img', { name: 'Denied' })).toBeTruthy()
    expect(within(denied).queryByText('Error')).toBeNull()
    expect(denied.getAttribute('aria-description')).toBe('Denied')
  })

  it('opens inline code and output panels for shell, edit, write, other, and failed steps', () => {
    const steps: RunStep[] = [
      {
        ...step,
        id: 'shell',
        tool: 'shell',
        title: 'Shell',
        status: 'done',
        input: '{"command":"printf ok"}',
        output: 'ok',
        purpose: 'Print ok',
      },
      {
        ...step,
        id: 'edit',
        tool: 'edit',
        title: 'edit',
        status: 'done',
        input: JSON.stringify({
          file_path: 'notes/plan.md',
          old_string: 'old line',
          new_string: 'new line',
        }),
        output: 'patched',
      },
      {
        ...step,
        id: 'write',
        tool: 'write',
        title: 'write',
        status: 'done',
        input: JSON.stringify({ path: 'notes/new.md', content: 'first\nsecond' }),
        output: 'written',
      },
      {
        ...step,
        id: 'other',
        tool: 'custom_tool',
        title: 'custom',
        status: 'done',
        input: JSON.stringify({ city: 'Seoul', days: 3 }),
        output: 'sunny',
        purpose: 'Check weather',
      },
      {
        ...step,
        id: 'failed',
        tool: 'shell',
        title: 'Shell',
        status: 'error',
        input: '{"command":"false"}',
        output: 'Exit code 1',
        purpose: 'Fail check',
      },
    ]
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))

    const shellRow = screen.getByRole('button', { name: 'Print ok' })
    fireEvent.click(shellRow)
    let holder = shellRow.closest<HTMLElement>('.step')
    expect(holder).toBeTruthy()
    expect(within(holder ?? document.body).getByText('> printf ok')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('Command')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('Result')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('ok')).toBeTruthy()

    const editRow = screen.getByRole('button', { name: 'Editing plan.md' })
    fireEvent.click(editRow)
    holder = editRow.closest<HTMLElement>('.step')
    expect(within(holder ?? document.body).getByText('Changes')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('notes/plan.md')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('-old line')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('+new line')).toBeTruthy()

    const writeRow = screen.getByRole('button', { name: 'Writing new.md' })
    fireEvent.click(writeRow)
    holder = writeRow.closest<HTMLElement>('.step')
    expect(within(holder ?? document.body).getByText('+first')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('+second')).toBeTruthy()

    const otherRow = screen.getByRole('button', { name: 'Check weather' })
    fireEvent.click(otherRow)
    holder = otherRow.closest<HTMLElement>('.step')
    const otherCode = holder?.querySelector('.step-code-block')
    expect(otherCode?.textContent).toContain('"city": "Seoul"')
    expect(otherCode?.textContent).toContain('"days": 3')

    const failedRow = screen.getByRole('button', { name: 'Fail check' })
    fireEvent.click(failedRow)
    holder = failedRow.closest<HTMLElement>('.step')
    expect(within(holder ?? document.body).getByText('Error output')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('Exit code 1')).toBeTruthy()
    expect(holder?.querySelector('.step-code-block[data-error]')).toBeTruthy()
  })

  it('shows only the input section while a running step waits for output', () => {
    const running: RunStep = {
      ...step,
      id: 'running',
      tool: 'shell',
      title: 'Shell',
      status: 'running',
      endedAt: null,
      input: '{"command":"sleep 5"}',
      output: 'Shell',
      purpose: 'Wait for the build',
    }
    render(<WorkTrace work={work({ steps: [running] })} />)
    const row = screen.getByRole('button', { name: 'Wait for the build' })
    fireEvent.click(row)
    const holder = row.closest<HTMLElement>('.step')
    expect(within(holder ?? document.body).getByText('> sleep 5')).toBeTruthy()
    expect(within(holder ?? document.body).queryByText('Result')).toBeNull()
    expect(holder?.querySelector('[data-section="output"]')).toBeNull()
  })

  it('renders steps from an old server without kind, purpose, or images', () => {
    const steps: RunStep[] = [
      {
        ...step,
        id: 'old-read',
        tool: 'read',
        title: '1 PNG image data, 640 x 480',
        status: 'done',
        input: '{"path":"notes/offsite.md"}',
        output: 'venue: lakeside',
      },
      {
        ...step,
        id: 'old-shell',
        tool: 'shell',
        title: 'artifact-utf8 0',
        status: 'done',
        input: '{"command":"rg venue"}',
        output: 'notes/offsite.md:3',
      },
    ]
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    expect(screen.getByRole('button', { name: 'Reading offsite.md' })).toBeTruthy()
    const shellRow = screen.getByRole('button', { name: 'Ran a command' })
    expect(shellRow.querySelector('svg.lucide-terminal')).toBeTruthy()
    expect(screen.getByText('rg venue')).toBeTruthy()
    fireEvent.click(shellRow)
    const holder = shellRow.closest<HTMLElement>('.step')
    expect(holder?.querySelector('.step-pill')).toBeNull()
    expect(within(holder ?? document.body).getByText('> rg venue')).toBeTruthy()
    expect(within(holder ?? document.body).getByText('Result')).toBeTruthy()
  })

  it('resolves step image thumbnails lazily and opens the lightbox without toggling the row', async () => {
    const thumbnail = vi.fn(async (path: string) => ({
      ok: true as const,
      url: path.includes('b'.repeat(8))
        ? 'data:image/png;base64,QkJC'
        : 'data:image/png;base64,QUFB',
      width: 84,
      height: 84,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { thumbnail, open: vi.fn(), reveal: vi.fn(), pathForFile: () => null } },
    })
    class FakeIntersectionObserver {
      static instances: FakeIntersectionObserver[] = []
      private element: Element | null = null
      private readonly callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
        FakeIntersectionObserver.instances.push(this)
      }
      observe(element: Element) {
        this.element = element
      }
      disconnect() {}
      unobserve() {}
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
      trigger() {
        if (!this.element) return
        this.callback(
          [{ isIntersecting: true, target: this.element } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        )
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    const firstRef = `media://${'a'.repeat(64)}`
    const secondRef = `media://${'b'.repeat(64)}`
    const shot: RunStep = {
      ...step,
      id: 'shot',
      tool: 'shell',
      title: 'Shell',
      status: 'done',
      input: '{"command":"screencapture"}',
      output: 'ok',
      purpose: 'Capture screen',
      images: [
        { name: 'shot-1.png', mimeType: 'image/png', size: 1_000, ref: firstRef },
        { name: 'shot-2.png', mimeType: 'image/png', size: 2_000, ref: secondRef },
      ],
    }
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps: [shot] })} />, {
      wrapper: ({ children }) => (
        <InPanel>
          <UiProvider container={null}>{children}</UiProvider>
        </InPanel>
      ),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    expect(thumbnail).not.toHaveBeenCalled()
    const observer = FakeIntersectionObserver.instances[0]
    expect(observer).toBeTruthy()
    act(() => observer?.trigger())
    const first = await screen.findByRole('button', { name: 'View image shot-1.png' })
    expect(thumbnail).toHaveBeenCalledTimes(2)
    expect(thumbnail).toHaveBeenCalledWith(firstRef, expect.any(Number))
    expect(thumbnail).toHaveBeenCalledWith(secondRef, expect.any(Number))
    const row = screen.getByRole('button', { name: 'Capture screen' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(first)
    expect(row.getAttribute('aria-expanded')).toBe('false')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('1 / 2')).toBeTruthy()
  })

  it('hides step images that fail to resolve or load', async () => {
    const thumbnail = vi.fn(async (path: string) =>
      path.includes('a'.repeat(8))
        ? { ok: false as const, error: 'missing' }
        : { ok: true as const, url: 'data:image/png;base64,QkJC', width: 84, height: 84 },
    )
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { thumbnail, open: vi.fn(), reveal: vi.fn(), pathForFile: () => null } },
    })
    const shot: RunStep = {
      ...step,
      id: 'shot',
      tool: 'shell',
      title: 'Shell',
      status: 'done',
      input: '{"command":"screencapture"}',
      output: 'ok',
      purpose: 'Capture screen',
      images: [
        {
          name: 'missing.png',
          mimeType: 'image/png',
          size: 1_000,
          ref: `media://${'a'.repeat(64)}`,
        },
        {
          name: 'broken.png',
          mimeType: 'image/png',
          size: 2_000,
          ref: `media://${'b'.repeat(64)}`,
        },
      ],
    }
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9_000, steps: [shot] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    expect(screen.queryByRole('button', { name: 'View image missing.png' })).toBeNull()
    const broken = await screen.findByRole('button', { name: 'View image broken.png' })
    const image = broken.querySelector('img')
    expect(image).toBeTruthy()
    if (image) fireEvent.error(image)
    expect(screen.queryByRole('button', { name: 'View image broken.png' })).toBeNull()
  })
})
