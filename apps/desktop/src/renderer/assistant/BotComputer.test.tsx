// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkerView } from '../../shared/jobs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Run } from '../../shared/assistant'
import {
  BotComputerPreview,
  BotComputerStatus,
  BotComputerTakeover,
  BotStatusMark,
} from './BotComputer'
import { botComputerStore, type BotComputer } from './botComputerModel'
import { UiProvider } from './ui'

const workersApi = {
  takeControl: vi.fn(async () => ({ ok: true as const })),
  release: vi.fn(async () => ({ ok: true as const })),
  steer: vi.fn(async () => ({ ok: true as const })),
}
let runs: Record<string, Run> = {}

vi.mock('./context', async () => {
  const actual = await vi.importActual<typeof import('./context')>('./context')
  const state = () => ({ runs, transcripts: {} })
  return {
    ...actual,
    useAssistant: () => ({ workers: workersApi }),
    useAssistantState: () => state(),
    useAssistantSelector: (select: (current: ReturnType<typeof state>) => unknown) =>
      select(state()),
  }
})

const agent: Agent = {
  id: 'test-bot',
  name: 'Test Bot',
  emoji: null,
  title: null,
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
}

const worker: WorkerView = {
  version: 1,
  id: 'w1',
  title: 'Refactor parser',
  kind: 'local-agent',
  where: { kind: 'node', label: 'test-box' },
  status: 'running',
  startedAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:01:00.000Z',
  progress: 'editing parse.ts',
  source: 'record',
  stale: false,
  capabilities: ['steer', 'takeControl', 'release'],
}

function wrap(node: React.ReactNode) {
  return render(<UiProvider container={document.body}>{node}</UiProvider>)
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  botComputerStore.reset()
  runs = {}
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function runningRun(extra: Partial<Run> = {}): Run {
  return {
    runId: 'run-1',
    sessionKey: 'agent:test-bot:main',
    agentId: agent.id,
    state: 'running',
    startedAt: 1_000,
    endedAt: null,
    progress: null,
    draft: '',
    error: null,
    steps: [],
    ...extra,
  }
}

describe('BotStatusMark', () => {
  it('labels a plain running turn as working and computer work as computer use', () => {
    const view = wrap(<BotStatusMark agent={agent} />)
    expect(document.querySelector('.bot-status-mark')).toBeNull()

    runs = { 'run-1': runningRun() }
    view.rerender(
      <UiProvider container={document.body}>
        <BotStatusMark agent={agent} />
      </UiProvider>,
    )
    const working = document.querySelector('.bot-status-mark')
    expect(working?.getAttribute('data-status')).toBe('working')
    expect(working?.getAttribute('aria-label')).toBe('Working')
    expect(working?.querySelectorAll('.status-mark-bar')).toHaveLength(3)

    runs = {
      'run-1': runningRun({
        steps: [
          {
            id: 'step-browser',
            tool: 'browser',
            title: 'Open page',
            status: 'running',
            startedAt: 1_000,
            endedAt: null,
            input: null,
            output: null,
          },
        ],
      }),
    }
    view.rerender(
      <UiProvider container={document.body}>
        <BotStatusMark agent={agent} />
      </UiProvider>,
    )
    expect(document.querySelector('.bot-status-mark')?.getAttribute('aria-label')).toBe(
      'Computer in use',
    )

    act(() => botComputerStore.reportWorkers('test-bot', [{ ...worker, status: 'waiting' }]))
    const waiting = document.querySelector('.bot-status-mark')
    expect(waiting?.getAttribute('data-status')).toBe('waiting')
    expect(waiting?.getAttribute('aria-label')).toBe('Waiting for you')
    expect(waiting?.querySelectorAll('.status-mark-bar')).toHaveLength(0)
  })
})

describe('BotComputerStatus', () => {
  it('stays hidden until the computer is in use, then opens and closes the preview', () => {
    const view = wrap(<BotComputerStatus agent={agent} />)
    expect(screen.queryByRole('button', { name: /computer/i })).toBeNull()

    act(() => botComputerStore.reportWorkers('test-bot', [worker]))
    view.rerender(
      <UiProvider container={document.body}>
        <BotComputerStatus agent={agent} />
      </UiProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Computer in use · Show preview' }))
    expect(botComputerStore.get().view).toMatchObject({ agentId: 'test-bot', level: 'preview' })

    fireEvent.click(screen.getByRole('button', { name: 'Hide computer' }))
    expect(botComputerStore.get().view).toBeNull()
  })
})

describe('BotComputerTakeover', () => {
  const workerComputer: BotComputer = { source: 'worker', live: true, worker }

  it('returns to the preview on Esc', () => {
    botComputerStore.open('test-bot', 'takeover', { kind: 'worker', workerId: 'w1' })
    wrap(<BotComputerTakeover computer={workerComputer} agentId="test-bot" now={0} />)
    expect(screen.getByRole('dialog', { name: 'Computer: Refactor parser' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(botComputerStore.get().view?.level).toBe('preview')
  })

  it('takes control through the worker API and lets the user type to it', async () => {
    wrap(<BotComputerTakeover computer={workerComputer} agentId="test-bot" now={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }))
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'You have control' })).toBeTruthy(),
    )
    expect(workersApi.takeControl).toHaveBeenCalledWith({ agentId: 'test-bot', workerId: 'w1' })

    fireEvent.change(screen.getByRole('textbox', { name: 'Send input to the worker' }), {
      target: { value: 'run the tests' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(workersApi.steer).toHaveBeenCalledWith({
        agentId: 'test-bot',
        workerId: 'w1',
        text: 'run the tests',
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Release' }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Watching' })).toBeTruthy())
    expect(workersApi.release).toHaveBeenCalledWith({ agentId: 'test-bot', workerId: 'w1' })
  })

  it('stays watching when the worker refuses control', async () => {
    workersApi.takeControl.mockResolvedValueOnce({ ok: false, error: 'Worker not found.' } as never)
    wrap(<BotComputerTakeover computer={workerComputer} agentId="test-bot" now={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }))
    await waitFor(() => expect(screen.getByText('Worker not found.')).toBeTruthy())
    expect(screen.getByRole('status', { name: 'Watching' })).toBeTruthy()
  })

  it('shows a terminal tool frame as watch-only', () => {
    wrap(
      <BotComputerTakeover
        computer={{
          source: 'tool',
          live: true,
          kind: 'terminal',
          what: 'npm test',
          where: 'This computer',
          startedAt: 0,
          url: null,
          imageUrl: null,
          output: '12 passed',
        }}
        agentId="test-bot"
        now={0}
      />,
    )
    expect(screen.getByText('12 passed')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull()
    expect(screen.getByText(/Watching\. Actions still go through your approvals\./)).toBeTruthy()
  })
})

describe('BotComputerPreview', () => {
  it('shows plain activity for a command Worker instead of its Markdown report', () => {
    const commandWorker: WorkerView = {
      ...worker,
      kind: 'command',
      progress: '## Training report\n\n`[██████░░░░░░░░] 47%` step 470/1000\n\n| Metric | Value |',
      activity: 'Training epoch 3',
    }
    wrap(
      <BotComputerPreview
        computer={{ source: 'worker', live: true, worker: commandWorker }}
        agentId="test-bot"
        now={0}
      />,
    )
    expect(document.querySelector('.bot-computer-output')?.textContent).toBe('Training epoch 3')
  })
})
