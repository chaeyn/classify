// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerStatus } from '../../shared/connection'
import type { JobView, WorkersApi, WorkersGap, WorkersSnapshot } from '../../shared/jobs'
import { AssistantContext, type AssistantEnvironment } from './context'
import { JobsPanel } from './JobsPanel'
import type { AssistantState } from './store'
import { UiProvider } from './ui'

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const build: JobView = {
  version: 1,
  id: 'a',
  title: 'Build',
  kind: 'ci',
  where: { kind: 'cloud', label: 'github' },
  status: 'running',
  startedAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:01:00.000Z',
  source: 'record',
  stale: false,
  capabilities: [],
}

const heartbeat: JobView = {
  ...build,
  id: 'cron:heartbeat:run-1',
  title: 'heartbeat-test',
  kind: 'cron',
  where: { kind: 'node', label: 'this computer' },
  status: 'cancelled',
  source: 'cron',
}

const OFFLINE = 'Not connected.'

function renderPanel(
  workers: JobView[],
  gaps: WorkersGap[] = [],
  {
    server = { kind: 'connected' },
    error,
    dismiss,
    start,
    startOptions,
  }: {
    server?: ClassifyServerStatus
    error?: string
    dismiss?: WorkersApi['dismiss']
    start?: WorkersApi['start']
    startOptions?: WorkersApi['startOptions']
  } = {},
) {
  const snapshot: WorkersSnapshot = {
    agentId: 'chief',
    sessionKey: null,
    workers,
    gaps,
    fetchedAt: 0,
    ...(error ? { error } : {}),
  }
  const watch = vi.fn<WorkersApi['watch']>((_input, callback) => {
    callback(snapshot)
    return () => undefined
  })
  const jobs = {
    watch,
    ...(dismiss ? { dismiss } : {}),
    ...(start ? { start } : {}),
    ...(startOptions ? { startOptions } : {}),
  } as Partial<WorkersApi> as WorkersApi
  const state = {
    view: { kind: 'agent', agentId: 'chief' },
    index: {
      agents: [{ id: 'chief', name: 'Chief' }],
      sessions: [],
      routines: [],
      server,
    },
  } as unknown as AssistantState
  const store = { subscribe: () => () => undefined, getState: () => state }
  const environment = { workers: jobs, store } as unknown as AssistantEnvironment
  return {
    watch,
    ...render(
      <UiProvider container={null}>
        <AssistantContext.Provider value={environment}>
          <JobsPanel state={state} agentId="chief" now={Date.parse('2026-11-17T10:02:00.000Z')} />
        </AssistantContext.Provider>
      </UiProvider>,
    ),
  }
}

describe('JobsPanel', () => {
  it('hides routine runs by default and shows them with the toggle', () => {
    renderPanel([build, heartbeat])
    expect(screen.getByText('Build')).toBeTruthy()
    expect(screen.queryByText('heartbeat-test')).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: 'Show routine runs' }))
    expect(screen.getByText('heartbeat-test')).toBeTruthy()
    expect(screen.getByText('Build')).toBeTruthy()
  })

  it('shows no routine toggle when there are no routine runs', () => {
    renderPanel([build])
    expect(screen.queryByRole('switch', { name: 'Show routine runs' })).toBeNull()
  })

  it('logs worker gaps instead of rendering them', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined)
    const { container } = renderPanel([build], ['workspace-list'])
    expect(container.textContent).not.toContain('workspace-list')
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('workspace-list'))
  })

  it('shows a quiet empty state for a Classify Server bot while the server is offline', () => {
    const { watch } = renderPanel([], [], {
      server: { kind: 'connected' },
      error: OFFLINE,
    })
    expect(screen.getByText('No Workers yet.')).toBeTruthy()
    expect(watch).toHaveBeenCalledWith({ agentId: 'chief' }, expect.any(Function))
  })

  it("lists a server bot's Workers and dismisses a finish it has not seen", () => {
    const running: JobView = {
      ...build,
      id: 'fix',
      title: 'Fix login test',
      kind: 'local-agent',
      where: { kind: 'unknown', label: 'Classify Server' },
      seen: true,
      stopRequested: true,
    }
    const finished: JobView = {
      ...running,
      id: 'docs',
      title: 'Write docs',
      status: 'done',
      seen: false,
      stopRequested: false,
    }
    const read: JobView = { ...finished, id: 'old', title: 'Old docs', seen: true }
    const dismiss = vi.fn<WorkersApi['dismiss']>(async () => ({ ok: true }))
    const { container } = renderPanel([running, finished, read], [], {
      server: { kind: 'connected' },
      dismiss,
    })
    expect(screen.getByText('Fix login test').closest('li')?.textContent).toContain('stopping')
    const rows = [...container.querySelectorAll('.runs-row')]
    expect(rows.map((row) => row.querySelector('button')?.textContent ?? null)).toEqual([
      null,
      'Dismiss',
      null,
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(dismiss).toHaveBeenCalledWith({ agentId: 'chief', workerId: 'docs' })
    expect(screen.getByText('Write docs')).toBeTruthy()
  })

  it('names Classify Server when a server bot has no server connection', () => {
    renderPanel([], [], {
      server: { kind: 'reconnecting', retryInMs: 2000, reason: 'socket closed' },
      error: OFFLINE,
    })
    expect(screen.getByRole('status').textContent).toBe('Classify Server is offline. Reconnecting…')
    expect(screen.queryByText('No Workers yet.')).toBeNull()
  })

  it('shows only the device name on a placed server Worker, with the reason in the tooltip', async () => {
    const placed: JobView = {
      ...build,
      id: 'placed',
      title: 'Deploy release',
      kind: 'local-agent',
      where: { kind: 'node', label: 'GPU box' },
      deviceId: 'dev-gpu',
      deviceName: 'GPU box',
      placement: 'pinned for this job',
      seen: true,
    }
    const start = vi.fn(async () => ({ ok: true as const, worker: placed }))
    const startOptions = vi.fn(async () => ({
      devices: [{ id: 'dev-gpu', name: 'GPU box', kind: 'ssh' as const, self: false }],
      engines: [{ id: 'claude', label: 'Claude Code', status: 'ready' as const }],
      accounts: [],
      defaultDevice: 'dev-gpu',
      defaultFolder: null,
    }))
    renderPanel([placed], [], {
      server: { kind: 'connected' },
      start,
      startOptions,
    })
    expect(screen.getByText('GPU box')).toBeTruthy()
    expect(screen.queryByText('pinned for this job')).toBeNull()
    expect(screen.getByText('GPU box').closest('.worker-device-chip')?.getAttribute('title')).toBe(
      'GPU box · pinned for this job',
    )
    const trigger = screen.getByRole('button', { name: 'New Worker' })
    expect(trigger).toHaveProperty('disabled', false)
    fireEvent.click(trigger)
    expect(await screen.findByRole('dialog', { name: 'New Worker' })).toBeTruthy()
  })

  it('shows no device chip for a Worker on the main device', () => {
    const onMain: JobView = {
      ...build,
      id: 'main',
      title: 'Deploy release',
      kind: 'local-agent',
      where: { kind: 'unknown', label: 'Home server' },
      deviceId: 'dev-primary',
      deviceName: 'Home server',
      placement: 'the main device',
      devicePrimary: true,
      seen: true,
    }
    renderPanel([onMain], [], { server: { kind: 'connected' } })
    expect(screen.getByText('Deploy release')).toBeTruthy()
    expect(screen.queryByText('Home server')).toBeNull()
    expect(screen.queryByText('the main device')).toBeNull()
    expect(document.querySelector('.worker-device-chip')).toBeNull()
  })
})

describe('JobsPanel command Workers', () => {
  it('shows plain activity in live and finished rows instead of the Markdown report', () => {
    const report =
      '## Training report\n\n`[██████░░░░░░░░] 47%` step 470/1000\n\n| Metric | Value |\n| --- | --- |\n| loss | 0.41 |'
    const command: JobView = {
      ...build,
      id: 'train',
      title: 'Train baseline',
      kind: 'command',
      status: 'running',
      progress: report,
      activity: 'Training epoch 3',
      capabilities: ['stop', 'rerun'],
    }
    const finished: JobView = {
      ...command,
      id: 'evaluate',
      title: 'Evaluate baseline',
      status: 'done',
      seen: true,
      capabilities: ['rerun'],
    }
    const { container } = renderPanel([command, finished])
    const rows = [...container.querySelectorAll('.runs-row')]
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.textContent).toContain('Training epoch 3')
      expect(row.textContent).not.toContain('Training report')
      expect(row.textContent).not.toContain('##')
      expect(row.textContent).not.toContain('██')
    }
  })
})
