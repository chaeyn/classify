// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, RunStep } from '../../shared/assistant'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import type { Work } from './timeline'
import { WorkTrace } from './WorkTrace'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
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
    expect(screen.queryByText(/^Working for/)).toBeNull()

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

  it('shows the live elapsed time while awaiting a reply and keeps the summary aria label stable', () => {
    vi.useFakeTimers({ now: START + 5_000 })
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    const line = screen.getByTestId('work-live-thinking')
    expect(line.querySelector('.work-live-duration')?.textContent).toBe('5s')
    expect(screen.queryByRole('button')).toBeNull()

    act(() => vi.advanceTimersByTime(1_000))
    expect(line.querySelector('.work-live-duration')?.textContent).toBe('6s')

    const runningStep = { ...step, status: 'running' as const, endedAt: null }
    rerender(<WorkTrace work={work({ steps: [runningStep] })} compactLive />)
    const toggle = screen.getByRole('button', { name: 'Working' })
    expect(toggle.querySelector('.work-toggle-duration')?.textContent).toBe('6s')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Running a command')
    expect(toggle.querySelector('.work-toggle-duration')?.textContent).toBe('6s')

    act(() => vi.advanceTimersByTime(1_000))
    expect(toggle.querySelector('.work-toggle-duration')?.textContent).toBe('7s')
  })

  it('groups tools without progress notes and keeps the last summary between live tools', () => {
    vi.useFakeTimers({ now: START + 4_000 })
    const waiting = { status: 'Thinking…' }
    const { rerender } = render(<WorkTrace work={work({ ...waiting, steps: [] })} compactLive />)
    expect(screen.getByText('Thinking…')).toBeTruthy()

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
    expect(screen.queryByRole('button', { name: 'Exec ls notes' })).toBeNull()
    fireEvent.click(group)
    expect(screen.getByRole('button', { name: 'Exec ls notes' })).toBeTruthy()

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
    expect(screen.queryByRole('button', { name: 'Exec ls notes' })).toBeNull()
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
    const rawStep = within(secondGroup).getByRole('button', { name: 'Exec ls plans' })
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
    const row = screen.getByRole('button', { name: /Exec ls notes/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('plan.md')).toBeNull()

    fireEvent.click(row)
    expect(screen.getByText('Arguments')).toBeTruthy()
    expect(screen.getByText('Result')).toBeTruthy()
    expect(screen.getByText('ls notes')).toBeTruthy()
    expect(screen.getByText('plan.md')).toBeTruthy()
    expect(document.querySelector('.status-mark')).toBeNull()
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
    expect(screen.getByRole('button', { name: /Exec sleep 25/ })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Check command status' }).getAttribute('aria-description'),
    ).toBe('Completed')
  })

  it('folds a finished trace until it is opened', () => {
    render(<WorkTrace work={work({ state: 'done', endedAt: START + 9000 })} />)
    expect(screen.queryByRole('button', { name: /Exec ls notes/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 9s' }))
    const detail = screen.getByRole('button', { name: /Exec ls notes/ })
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
    const row = screen.getByRole('button', { name: 'printf example' })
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
    expect(line.querySelector('.status-mark')).toBeNull()
    expect(screen.queryByText('Exec ls notes')).toBeNull()
    expect(screen.queryByTestId('work-live-step')).toBeNull()
  })

  it('shares the waiting treatment with a retry status and keeps the spinner before its text', () => {
    const { rerender } = render(<WorkTrace work={work({ steps: [] })} compactLive />)
    const thinking = screen.getByTestId('work-live-thinking')
    expect(thinking.hasAttribute('data-pending')).toBe(true)
    expect(thinking.firstElementChild?.textContent).toBe('Thinking')
    expect(thinking.querySelector('.status-mark')).toBeNull()

    rerender(<WorkTrace work={work({ steps: [], status: 'Retrying 3/3' })} compactLive />)
    const retrying = screen.getByTestId('work-live-step')
    expect(retrying.hasAttribute('data-pending')).toBe(true)
    expect(retrying).toBe(thinking)
    const spinner = retrying.firstElementChild
    expect(spinner?.getAttribute('data-status')).toBe('running')
    expect(spinner?.nextElementSibling?.textContent).toBe('Retrying 3/3')
    expect(retrying.querySelectorAll('.status-mark')).toHaveLength(1)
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
    expect(line.textContent).toContain('Exec ls notes')
    expect(line.closest('[aria-hidden="true"]')).toBeNull()
  })

  it('keeps the same live line when Thinking gives way to a tool and preserves the tool spinner', () => {
    const { rerender } = render(<WorkTrace work={work({ steps: [step] })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const line = screen.getByTestId('work-live-thinking')
    const title = line.querySelector('.step-title')
    expect(title?.textContent).toBe('Thinking')
    expect(line.querySelector('.status-mark')).toBeNull()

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
})
