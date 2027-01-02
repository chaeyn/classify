// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkersApi,
  WorkerEngineInstallState,
  WorkerStartModels,
  WorkerStartOptions,
  WorkerTaskTables,
  WorkerView,
} from '../../shared/jobs'
import { AssistantContext, type AssistantEnvironment } from './context'
import { bindSettingsNav } from './settingsNav'
import { StartWorkerDialog } from './StartWorkerDialog'
import { resetWorkspaceState } from '../workspace/workspaceStore'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  resetToasts()
})

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.restoreAllMocks()
})

const startedWorker: WorkerView = {
  version: 1,
  id: 'started-dsh',
  title: 'Inspect logs',
  kind: 'local-agent',
  where: { kind: 'unknown', label: 'Home server' },
  status: 'running',
  startedAt: '2027-01-02T00:00:00.000Z',
  updatedAt: '2027-01-02T00:00:00.000Z',
  instruction: 'Inspect logs',
  engine: 'dsh',
  source: 'record',
  stale: false,
  capabilities: ['steer', 'stop'],
}

const baseOptions: WorkerStartOptions = {
  devices: [
    { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
    { id: 'dev-gpu', name: 'GPU box', kind: 'ssh', self: false },
  ],
  engines: [
    { id: 'claude', label: 'Claude Code', status: 'ready' },
    { id: 'dsh', label: 'DeepSeek Harness', status: 'ready' },
  ],
  accounts: [
    { id: 'claude-a', label: 'Claude', signedIn: true },
    { id: 'claude-b', label: 'Claude 2', signedIn: true },
  ],
  dshAccounts: [{ id: 'dsh-key', label: 'OpenGateway' }],
  defaultDevice: 'dev-primary',
  defaultFolder: '~/work',
}

const emptyTasks: WorkerTaskTables = {
  default: { model: null },
  fast: { model: null },
  standard: { model: null },
  deep: { model: null },
  visual: { model: null },
}

const defaultStartModels: WorkerStartModels = {
  models: {
    ok: true,
    accounts: [
      {
        account: 'dsh-key',
        state: 'fresh',
        models: [{ id: 'deepseek-chat', label: 'DeepSeek Chat' }],
      },
    ],
  },
  defaults: {
    ok: true,
    defaults: [{ scope: 'workspace', target: '~/work', model: 'deepseek-chat' }],
  },
  settings: { ok: true, folder: '~/work', tasks: emptyTasks },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function renderDialog({
  options = baseOptions,
  dshInstall,
  startModels = vi.fn(async () => defaultStartModels),
  start = vi.fn(async (): Promise<{ ok: true; worker: WorkerView }> => ({
    ok: true,
    worker: startedWorker,
  })),
  onOpenChange = vi.fn(),
}: {
  options?: WorkerStartOptions
  dshInstall?: () => Promise<WorkerEngineInstallState>
  startModels?: WorkersApi['startModels']
  start?: WorkersApi['start']
  onOpenChange?: (open: boolean) => void
} = {}) {
  const startOptions = vi.fn(async () => options)
  const api = {
    startOptions,
    start,
    startModels,
    ...(dshInstall ? { dshInstall } : {}),
  } as unknown as WorkersApi
  const environment: AssistantEnvironment = {
    store: {} as AssistantEnvironment['store'],
    platform: 'linux',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: api,
    workspaceLayout: null,
  }
  render(
    <UiProvider container={document.body}>
      <AssistantContext.Provider value={environment}>
        <StartWorkerDialog agentId="chief" agentName="Chief" open onOpenChange={onOpenChange} />
      </AssistantContext.Provider>
    </UiProvider>,
  )
  const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
  return { dialog, start, startOptions, startModels, onOpenChange }
}

async function engineChoice(dialog: HTMLElement, name: RegExp): Promise<HTMLElement> {
  return within(dialog).findByRole('radio', { name })
}

describe('DeepSeek Harness in the New Worker dialog', () => {
  it('renders no DeepSeek Harness engine and makes no extra check on an old server', async () => {
    const dshInstall = vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' }))
    const { dialog, start, startModels } = await renderDialog({
      options: {
        devices: baseOptions.devices,
        engines: [
          { id: 'claude', label: 'Claude Code', status: 'ready' },
          { id: 'codex', label: 'Codex', status: 'signed-out', reason: 'Signed out' },
        ],
        accounts: baseOptions.accounts,
        defaultDevice: 'dev-primary',
        defaultFolder: '~/work',
      },
      dshInstall,
    })
    const claude = await engineChoice(dialog, /^Claude Code/)
    expect(claude.getAttribute('data-state')).toBe('checked')
    expect(within(dialog).queryByRole('radio', { name: /DeepSeek Harness/ })).toBeNull()
    expect(dshInstall).not.toHaveBeenCalled()
    expect(startModels).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
  })

  it('shows the engine, its installed version, and its only API-key account with no Claude subscriptions', async () => {
    const installed = vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' }))
    const { dialog, start } = await renderDialog({ dshInstall: installed })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
    expect(installed).toHaveBeenCalledTimes(1)

    fireEvent.click(dsh)
    expect(dsh.getAttribute('data-state')).toBe('checked')
    expect(within(dialog).queryByRole('radiogroup', { name: 'Claude account' })).toBeNull()
    expect(within(dialog).queryByText(/Signed out/)).toBeNull()
    expect(within(dialog).queryByText(/Sign in/i)).toBeNull()
    const accounts = within(dialog).getByRole('radiogroup', { name: 'API key account' })
    expect(within(accounts).getAllByRole('radio')).toHaveLength(1)
    const account = within(accounts).getByRole('radio', { name: 'OpenGateway' })
    expect(account.getAttribute('data-state')).toBe('checked')

    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-chat',
      }),
    )
  })

  it('limits devices to the main device and explains why', async () => {
    const { dialog, start } = await renderDialog({
      dshInstall: vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' })),
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
    fireEvent.click(within(dialog).getByRole('radio', { name: /GPU box/ }))
    expect(
      within(dialog)
        .getByRole('radio', { name: /GPU box/ })
        .getAttribute('data-state'),
    ).toBe('checked')

    fireEvent.click(dsh)
    const gpu = within(dialog).getByRole('radio', { name: /GPU box/ })
    expect(gpu).toHaveProperty('disabled', true)
    expect(within(dialog).getByRole('radio', { name: /Home server/ })).toHaveProperty(
      'disabled',
      false,
    )
    expect(
      within(dialog)
        .getByRole('radio', { name: /Automatic/ })
        .getAttribute('data-state'),
    ).toBe('checked')
    expect(
      within(dialog).getByText('DeepSeek Harness runs only on the main device for now.'),
    ).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('radio', { name: /Home server/ }))
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        device: 'dev-primary',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-chat',
      }),
    )
  })

  it('shows the install command and Node requirement when dsh is missing, with no Install button', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const { dialog, start } = await renderDialog({
      dshInstall: vi.fn(async () => ({ state: 'missing' as const })),
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Not found on the main device'))
    expect(dsh).toHaveProperty('disabled', true)
    expect(dsh.getAttribute('aria-describedby')).toBeTruthy()

    expect(
      within(dialog).getByText(
        'DeepSeek Harness was not found on the main device. Install it with:',
      ),
    ).toBeTruthy()
    expect(within(dialog).getByText('npm install -g @deepseek-ai/dsh@0.4.0-rc.2')).toBeTruthy()
    expect(within(dialog).getByText('Requires Node.js ^24.22.3 || >=26.13.1.')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: /install/i })).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy command' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        'npm install -g @deepseek-ai/dsh@0.4.0-rc.2',
      ),
    )
    expect(within(dialog).getByRole('button', { name: 'Copied' })).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
  })

  it('shows a reported version, lets the server judge it, and shows the launch error as sent', async () => {
    const serverError =
      'DeepSeek Harness 0.4.0-rc.1 is installed, but Classify needs 0.4.0-rc.2. Install it with npm install -g @deepseek-ai/dsh@0.4.0-rc.2.'
    const start = vi.fn(async () => ({ ok: false as const, error: serverError }))
    const { dialog } = await renderDialog({
      dshInstall: vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.1' })),
      start,
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.1'))
    expect(dsh).toHaveProperty('disabled', false)
    fireEvent.click(dsh)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))

    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(serverError))
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ engine: 'dsh', account: 'dsh-key', model: 'deepseek-chat' }),
    )
  })

  it('treats a failed install check as unknown and still allows a start', async () => {
    const { dialog, start } = await renderDialog({
      dshInstall: vi.fn(async () => {
        throw new Error('agent.list failed')
      }),
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Install state unknown'))
    expect(dsh).toHaveProperty('disabled', false)
    fireEvent.click(dsh)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ engine: 'dsh', account: 'dsh-key', model: 'deepseek-chat' }),
      ),
    )
  })

  it('treats an absent install check as unknown and allows a start', async () => {
    const { dialog, start } = await renderDialog()
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Install state unknown'))
    expect(dsh).toHaveProperty('disabled', false)
    fireEvent.click(dsh)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ engine: 'dsh', account: 'dsh-key', model: 'deepseek-chat' }),
      ),
    )
  })

  it('keeps other engines usable while the dsh install check is slow', async () => {
    const slow = deferred<WorkerEngineInstallState>()
    const { dialog, start, startModels } = await renderDialog({
      dshInstall: () => slow.promise,
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    expect(dsh.textContent).toContain('Checking the install…')
    expect(dsh).toHaveProperty('disabled', true)
    const claude = await engineChoice(dialog, /^Claude Code/)
    expect(claude).toHaveProperty('disabled', false)
    expect(claude.getAttribute('data-state')).toBe('checked')

    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
    expect(startModels).not.toHaveBeenCalled()
    slow.resolve({ state: 'installed', version: '0.4.0-rc.2' })
  })

  it('says an API-key account is needed and points to Models when none is usable', async () => {
    const opened: string[] = []
    const onOpenChange = vi.fn()
    const unbind = bindSettingsNav((section) => opened.push(section))
    try {
      const { dialog, start } = await renderDialog({
        options: { ...baseOptions, dshAccounts: [] },
        dshInstall: vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' })),
        onOpenChange,
      })
      const dsh = await engineChoice(dialog, /DeepSeek Harness/)
      await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
      fireEvent.click(dsh)
      expect(within(dialog).getByText('DeepSeek Harness needs an API key account.')).toBeTruthy()
      expect(within(dialog).queryByRole('radiogroup', { name: 'Claude account' })).toBeNull()
      fireEvent.change(within(dialog).getByLabelText('Prompt'), {
        target: { value: 'Inspect logs' },
      })
      expect(within(dialog).getByRole('button', { name: 'Start Worker' })).toHaveProperty(
        'disabled',
        true,
      )
      fireEvent.click(within(dialog).getByRole('button', { name: 'Settings > Models' }))
      expect(opened).toEqual(['account'])
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(start).not.toHaveBeenCalled()
    } finally {
      unbind()
    }
  })

  it('never carries a Claude account into dsh or a dsh account into Claude', async () => {
    const { dialog, start } = await renderDialog({
      options: {
        ...baseOptions,
        dshAccounts: [
          { id: 'key-a', label: 'Key A' },
          { id: 'key-b', label: 'Key B' },
        ],
      },
      dshInstall: vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' })),
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
    fireEvent.click(within(dialog).getByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(dsh)
    const accounts = within(dialog).getByRole('radiogroup', { name: 'API key account' })
    expect(within(accounts).getByRole('radio', { name: 'Key A' }).getAttribute('data-state')).toBe(
      'checked',
    )
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'key-a',
        model: 'deepseek-chat',
      }),
    )

    cleanup()
    resetWorkspaceState()
    const second = await renderDialog({
      options: {
        ...baseOptions,
        dshAccounts: [
          { id: 'key-a', label: 'Key A' },
          { id: 'key-b', label: 'Key B' },
        ],
      },
      dshInstall: vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' })),
    })
    const dshAgain = await engineChoice(second.dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dshAgain.textContent).toContain('Installed version 0.4.0-rc.2'))
    fireEvent.click(dshAgain)
    fireEvent.click(within(second.dialog).getByRole('radio', { name: 'Key B' }))
    fireEvent.click(within(second.dialog).getByRole('radio', { name: /Claude Code/ }))
    expect(within(second.dialog).getByRole('radiogroup', { name: 'Claude account' })).toBeTruthy()
    fireEvent.change(within(second.dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(second.dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(second.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
  })

  it('uses the shared pstack note and opt-out for dsh', async () => {
    const { dialog, start } = await renderDialog({
      options: {
        ...baseOptions,
        pstack: {
          engines: ['claude', 'claude-code', 'claude-sdk', 'dsh'],
          primaryOnly: true,
          version: '0.15.51',
        },
      },
      dshInstall: vi.fn(async () => ({ state: 'installed' as const, version: '0.4.0-rc.2' })),
    })
    const dsh = await engineChoice(dialog, /DeepSeek Harness/)
    await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
    expect(dsh.textContent).toContain(
      'Loads pstack 0.15.51 and prepends /pstack:poteto-mode by default',
    )
    fireEvent.click(dsh)
    const toggle = within(dialog).getByRole('checkbox', {
      name: 'Load pstack and poteto-mode',
    }) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    fireEvent.change(within(dialog).getByLabelText('Prompt'), {
      target: { value: 'Inspect logs' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start Worker' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-chat',
        withoutPstack: true,
      }),
    )
  })
})
