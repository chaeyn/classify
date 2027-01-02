// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkerEngineInstallState,
  WorkerModelAccount,
  WorkerModelDefault,
  WorkerStartModels,
  WorkerStartOptions,
  WorkerTaskTables,
  WorkersApi,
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
  accounts: [{ id: 'claude-a', label: 'Claude', signedIn: true }],
  dshAccounts: [
    { id: 'dsh-key', label: 'OpenGateway' },
    { id: 'dsh-key-b', label: 'Backup key' },
  ],
  defaultDevice: 'dev-primary',
  defaultFolder: '~/work',
}

const CHAT = { id: 'deepseek-chat', label: 'DeepSeek Chat' }
const REASONER = { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' }

function emptyTasks(): WorkerTaskTables {
  return {
    default: { model: null },
    fast: { model: null },
    standard: { model: null },
    deep: { model: null },
    visual: { model: null },
  }
}

function ready(
  change: {
    accounts?: readonly WorkerModelAccount[]
    defaults?: readonly WorkerModelDefault[] | null
    tasks?: WorkerTaskTables | null
    folder?: string | null
    settingsFailed?: boolean
    modelsFailed?: string
  } = {},
): WorkerStartModels {
  return {
    models:
      change.modelsFailed === undefined
        ? {
            ok: true,
            accounts: change.accounts ?? [
              { account: 'dsh-key', state: 'fresh', models: [CHAT, REASONER] },
            ],
          }
        : { ok: false, error: change.modelsFailed },
    defaults:
      change.defaults === null
        ? { ok: false, error: 'worker.default.list failed' }
        : { ok: true, defaults: change.defaults ?? [] },
    settings: change.settingsFailed
      ? { ok: false, error: 'settings.get failed' }
      : {
          ok: true,
          folder: change.folder === undefined ? '~/work' : change.folder,
          tasks: change.tasks === undefined ? emptyTasks() : change.tasks,
        },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

async function renderDialog({
  options = baseOptions,
  startModels = vi.fn(async () => ready()),
  dshInstall = vi.fn(async (): Promise<WorkerEngineInstallState> => ({
    state: 'installed',
    version: '0.4.0-rc.2',
  })),
  start = vi.fn(async (): Promise<{ ok: true; worker: WorkerView }> => ({
    ok: true,
    worker: startedWorker,
  })),
  members,
  onOpenChange = vi.fn(),
}: {
  options?: WorkerStartOptions
  startModels?: WorkersApi['startModels']
  dshInstall?: () => Promise<WorkerEngineInstallState>
  start?: WorkersApi['start']
  members?: readonly { id: string; name: string }[]
  onOpenChange?: (open: boolean) => void
} = {}) {
  const startOptions = vi.fn(async () => options)
  const api = {
    startOptions,
    start,
    startModels,
    dshInstall,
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
        <StartWorkerDialog
          agentId="chief"
          agentName="Chief"
          {...(members ? { members } : {})}
          open
          onOpenChange={onOpenChange}
        />
      </AssistantContext.Provider>
    </UiProvider>,
  )
  const dialog = await screen.findByRole('dialog', { name: 'New Worker' })
  return { dialog, start, startModels, onOpenChange }
}

async function chooseDsh(
  dialog: HTMLElement,
  options: WorkerStartOptions = baseOptions,
): Promise<void> {
  const dsh = await within(dialog).findByRole('radio', { name: /DeepSeek Harness/ })
  await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
  fireEvent.click(dsh)
  await waitFor(() => expect(dsh.getAttribute('data-state')).toBe('checked'))
  await waitFor(() =>
    expect(dialog.querySelector('.worker-start-model')?.getAttribute('data-model-state')).not.toBe(
      'loading',
    ),
  )
  expect(options.dshAccounts?.length ?? 0).toBeGreaterThan(0)
}

function fillPrompt(dialog: HTMLElement, prompt = 'Inspect logs'): void {
  fireEvent.change(within(dialog).getByLabelText('Prompt'), { target: { value: prompt } })
}

function startButton(dialog: HTMLElement): HTMLButtonElement {
  return within(dialog).getByRole('button', { name: 'Start Worker' }) as HTMLButtonElement
}

function modelTrigger(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole('button', { name: /^Model/ })
}

async function openModels(dialog: HTMLElement): Promise<HTMLElement> {
  fireEvent.keyDown(modelTrigger(dialog), { key: 'Enter' })
  await act(async () => undefined)
  return screen.getByRole('menu')
}

async function pickModel(dialog: HTMLElement, name: RegExp, query?: string): Promise<void> {
  const menu = await openModels(dialog)
  if (query !== undefined) {
    fireEvent.change(within(menu).getByRole('searchbox', { name: 'Search models' }), {
      target: { value: query },
    })
  }
  fireEvent.click(within(menu).getByRole('menuitemradio', { name }))
  await act(async () => undefined)
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
}

describe('DeepSeek Harness model selection in the New Worker dialog', () => {
  it('lists the chosen account models by name with the id and sends the picked model', async () => {
    const startModels = vi.fn(async () =>
      ready({
        accounts: [
          {
            account: 'dsh-key',
            state: 'fresh',
            models: [CHAT, REASONER],
          },
          {
            account: 'dsh-key-b',
            state: 'fresh',
            models: [{ id: 'other-account-model', label: 'Other account model' }],
          },
        ],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    expect(startModels).toHaveBeenCalledTimes(1)
    fillPrompt(dialog)
    expect(startButton(dialog).disabled).toBe(true)
    expect(within(dialog).getByText('Choose a model.')).toBeTruthy()

    const menu = await openModels(dialog)
    expect(menu.classList.contains('model-picker-menu')).toBe(true)
    const chat = within(menu).getByRole('menuitemradio', {
      name: 'DeepSeek Chat, deepseek-chat',
    })
    expect(chat.querySelector('.menu-item-title')?.getAttribute('title')).toBe('deepseek-chat')
    expect(chat.textContent).toContain('DeepSeek Chat')
    expect(chat.textContent).toContain('deepseek-chat')
    expect(chat.getAttribute('aria-checked')).toBe('false')
    expect(within(menu).queryByRole('menuitemradio', { name: /Other account model/ })).toBeNull()
    fireEvent.click(chat)
    await act(async () => undefined)

    expect(startButton(dialog).disabled).toBe(false)
    fireEvent.click(startButton(dialog))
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

  it('filters hundreds of models and picks one with the keyboard', async () => {
    const models = Array.from({ length: 300 }, (_, index) => {
      const number = String(index).padStart(3, '0')
      return { id: `deepseek/model-${number}`, label: `DeepSeek Model ${number}` }
    })
    const startModels = vi.fn(async () =>
      ready({
        accounts: [{ account: 'dsh-key', state: 'fresh', models }],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    expect(startButton(dialog).disabled).toBe(true)

    const menu = await openModels(dialog)
    const search = within(menu).getByRole('searchbox', { name: 'Search models' })
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: '250' } })
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(1)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const focused = document.activeElement as HTMLElement
    expect(focused.getAttribute('role')).toBe('menuitemradio')
    expect(focused.textContent).toContain('DeepSeek Model 250')
    fireEvent.keyDown(focused, { key: 'Enter' })
    await act(async () => undefined)
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek/model-250',
      }),
    )
  })

  it('starts with a workspace Worker default over the bot default', async () => {
    const startModels = vi.fn(async () =>
      ready({
        defaults: [
          { scope: 'workspace', target: '~/work', model: 'deepseek-reasoner' },
          { scope: 'bot', target: 'chief', model: 'deepseek-chat' },
        ],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    expect(within(dialog).getByText('Worker default: DeepSeek Reasoner')).toBeTruthy()
    expect(modelTrigger(dialog).textContent).toContain('DeepSeek Reasoner')
    fillPrompt(dialog)
    expect(startButton(dialog).disabled).toBe(false)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-reasoner',
      }),
    )
  })

  it('recomputes the default when the folder or bot changes and falls back to the settings folder', async () => {
    const startModels = vi.fn(async () =>
      ready({
        defaults: [
          { scope: 'workspace', target: '~/work', model: 'deepseek-reasoner' },
          { scope: 'bot', target: 'chief', model: 'deepseek-chat' },
          { scope: 'bot', target: 'writer', model: 'deepseek-reasoner' },
        ],
      }),
    )
    const { dialog, start } = await renderDialog({
      startModels,
      members: [
        { id: 'chief', name: 'Chief' },
        { id: 'writer', name: 'Writer' },
      ],
    })
    await chooseDsh(dialog)
    expect(within(dialog).getByText('Worker default: DeepSeek Reasoner')).toBeTruthy()

    const folder = within(dialog).getByLabelText('Folder')
    fireEvent.change(folder, { target: { value: '~/elsewhere' } })
    expect(within(dialog).getByText('Worker default: DeepSeek Chat')).toBeTruthy()
    expect(modelTrigger(dialog).textContent).toContain('DeepSeek Chat')

    fireEvent.change(folder, { target: { value: '' } })
    expect(within(dialog).getByText('Worker default: DeepSeek Reasoner')).toBeTruthy()

    fireEvent.change(folder, { target: { value: '~/elsewhere' } })
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Writer' }))
    expect(within(dialog).getByText('Worker default: DeepSeek Reasoner')).toBeTruthy()

    fillPrompt(dialog)
    expect(startButton(dialog).disabled).toBe(false)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'writer',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/elsewhere',
        account: 'dsh-key',
        model: 'deepseek-reasoner',
      }),
    )
  })

  it('uses a default model even when the default names another engine', async () => {
    const startModels = vi.fn(async () =>
      ready({
        defaults: [{ scope: 'bot', target: 'chief', engine: 'codex', model: 'deepseek-reasoner' }],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    expect(within(dialog).getByText('Worker default: DeepSeek Reasoner')).toBeTruthy()
    fillPrompt(dialog)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-reasoner',
      }),
    )
  })

  it('shows a set task tier with its model and sends the tier name', async () => {
    const tasks = emptyTasks()
    tasks.fast = { model: { model: 'deepseek-reasoner' } }
    const startModels = vi.fn(async () =>
      ready({
        defaults: [{ scope: 'bot', target: 'chief', model: 'fast' }],
        tasks,
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    expect(within(dialog).getByText('Worker default: Fast tier → DeepSeek Reasoner')).toBeTruthy()
    expect(modelTrigger(dialog).textContent).toContain('DeepSeek Reasoner')
    fillPrompt(dialog)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'fast',
      }),
    )
  })

  it('rejects an unset task tier default', async () => {
    const startModels = vi.fn(async () =>
      ready({
        defaults: [{ scope: 'bot', target: 'chief', model: 'fast' }],
      }),
    )
    const { dialog } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    expect(
      within(dialog).getByText('The Fast tier Worker default has no model. Choose a model.'),
    ).toBeTruthy()
    expect(startButton(dialog).disabled).toBe(true)
    expect(modelTrigger(dialog).textContent).toContain('Choose a model')
  })

  it('rejects a tier default pinned to another account when this account does not offer it', async () => {
    const tasks = emptyTasks()
    tasks.fast = { model: { model: 'other-key-model', account: 'other-key' } }
    const startModels = vi.fn(async () =>
      ready({
        defaults: [{ scope: 'bot', target: 'chief', model: 'fast' }],
        tasks,
      }),
    )
    const { dialog } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    expect(
      within(dialog).getByText(
        'This account does not offer the Worker default (Fast tier → other-key-model). Choose a model.',
      ),
    ).toBeTruthy()
    expect(startButton(dialog).disabled).toBe(true)
  })

  it('rejects a default the chosen account does not offer and requires a pick', async () => {
    const startModels = vi.fn(async () =>
      ready({
        defaults: [{ scope: 'bot', target: 'chief', model: 'deepseek-not-offered' }],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    expect(
      within(dialog).getByText(
        'This account does not offer the Worker default (deepseek-not-offered). Choose a model.',
      ),
    ).toBeTruthy()
    expect(startButton(dialog).disabled).toBe(true)

    await pickModel(dialog, /DeepSeek Reasoner/)
    expect(startButton(dialog).disabled).toBe(false)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-reasoner',
      }),
    )
  })

  it('clears a picked model the new account does not offer and keeps one it does', async () => {
    const startModels = vi.fn(async () =>
      ready({
        accounts: [
          { account: 'dsh-key', state: 'fresh', models: [CHAT, REASONER] },
          { account: 'dsh-key-b', state: 'fresh', models: [REASONER] },
        ],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    await pickModel(dialog, /DeepSeek Chat/)
    expect(modelTrigger(dialog).textContent).toContain('DeepSeek Chat')
    expect(startButton(dialog).disabled).toBe(false)

    fireEvent.click(within(dialog).getByRole('radio', { name: 'Backup key' }))
    expect(modelTrigger(dialog).textContent).toContain('Choose a model')
    expect(within(dialog).getByText('Choose a model.')).toBeTruthy()
    expect(startButton(dialog).disabled).toBe(true)

    await pickModel(dialog, /DeepSeek Reasoner/)
    expect(modelTrigger(dialog).textContent).toContain('DeepSeek Reasoner')
    expect(startButton(dialog).disabled).toBe(false)

    fireEvent.click(within(dialog).getByRole('radio', { name: 'OpenGateway' }))
    expect(modelTrigger(dialog).textContent).toContain('DeepSeek Reasoner')
    expect(startButton(dialog).disabled).toBe(false)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        folder: '~/work',
        account: 'dsh-key',
        model: 'deepseek-reasoner',
      }),
    )
  })

  it('never preselects the first model, even when the account has one', async () => {
    const startModels = vi.fn(async () =>
      ready({
        accounts: [{ account: 'dsh-key', state: 'fresh', models: [CHAT] }],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    expect(modelTrigger(dialog).textContent).toContain('Choose a model')
    expect(within(dialog).getByText('Choose a model.')).toBeTruthy()
    expect(startButton(dialog).disabled).toBe(true)

    const menu = await openModels(dialog)
    expect(
      within(menu)
        .getByRole('menuitemradio', { name: 'DeepSeek Chat, deepseek-chat' })
        .getAttribute('aria-checked'),
    ).toBe('false')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /DeepSeek Chat/ }))
    await act(async () => undefined)
    expect(startButton(dialog).disabled).toBe(false)
    fireEvent.click(startButton(dialog))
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

  it('shows an empty account list with a Settings > Models link and blocks Start', async () => {
    const opened: string[] = []
    const unbind = bindSettingsNav((section) => opened.push(section))
    try {
      const startModels = vi.fn(async () =>
        ready({
          accounts: [{ account: 'dsh-key', state: 'fresh', models: [] }],
        }),
      )
      const onOpenChange = vi.fn()
      const { dialog, start } = await renderDialog({ startModels, onOpenChange })
      await chooseDsh(dialog)
      fillPrompt(dialog)
      expect(within(dialog).getByText('No models are listed for this account.')).toBeTruthy()
      expect(startButton(dialog).disabled).toBe(true)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Settings > Models' }))
      expect(opened).toEqual(['account'])
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(start).not.toHaveBeenCalled()
    } finally {
      unbind()
    }
  })

  it('shows the list error or reason when an account has no models', async () => {
    const cases: Array<[WorkerModelAccount, string]> = [
      [
        {
          account: 'dsh-key',
          state: 'failed',
          models: [],
          error: 'the provider returned no models',
        },
        'the provider returned no models',
      ],
      [
        { account: 'dsh-key', state: 'stale', models: [], reason: 'the list is 2 days old' },
        'the list is 2 days old',
      ],
    ]
    for (const [account, expected] of cases) {
      const startModels = vi.fn(async () => ready({ accounts: [account] }))
      const { dialog } = await renderDialog({ startModels })
      await chooseDsh(dialog)
      fillPrompt(dialog)
      expect(within(dialog).getByText(expected)).toBeTruthy()
      expect(within(dialog).getByRole('button', { name: 'Settings > Models' })).toBeTruthy()
      expect(startButton(dialog).disabled).toBe(true)
      cleanup()
      resetWorkspaceState()
    }
  })

  it('keeps stale and refreshing lists with models usable', async () => {
    for (const state of ['stale', 'refreshing'] as const) {
      const startModels = vi.fn(async () =>
        ready({
          accounts: [
            {
              account: 'dsh-key',
              state,
              models: [CHAT, REASONER],
              ...(state === 'stale' ? { reason: 'the list is 2 days old' } : {}),
            },
          ],
        }),
      )
      const { dialog, start } = await renderDialog({ startModels })
      await chooseDsh(dialog)
      fillPrompt(dialog)
      await pickModel(dialog, /DeepSeek Chat/)
      expect(startButton(dialog).disabled).toBe(false)
      fireEvent.click(startButton(dialog))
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
      cleanup()
      resetWorkspaceState()
    }
  })

  it('shows a failed model list and requires Settings > Models', async () => {
    const startModels = vi.fn(async () => ready({ modelsFailed: 'model.list failed' }))
    const { dialog } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    expect(within(dialog).getByText("Couldn't load models: model.list failed")).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Settings > Models' })).toBeTruthy()
    expect(startButton(dialog).disabled).toBe(true)
  })

  it('requires a pick when Worker defaults or settings cannot be read', async () => {
    for (const source of ['defaults', 'settings'] as const) {
      const startModels = vi.fn(async () =>
        ready(source === 'defaults' ? { defaults: null } : { settingsFailed: true }),
      )
      const { dialog, start } = await renderDialog({ startModels })
      await chooseDsh(dialog)
      fillPrompt(dialog)
      expect(
        within(dialog).getByText("Couldn't read the Worker defaults. Choose a model."),
      ).toBeTruthy()
      expect(startButton(dialog).disabled).toBe(true)
      await pickModel(dialog, /DeepSeek Chat/)
      expect(startButton(dialog).disabled).toBe(false)
      fireEvent.click(startButton(dialog))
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
      cleanup()
      resetWorkspaceState()
    }
  })

  it('keeps other engines usable while model data is slow or fails', async () => {
    const slow = deferred<WorkerStartModels>()
    const first = await renderDialog({
      startModels: vi.fn(() => slow.promise),
    })
    await chooseDshSlow(first.dialog)
    expect(within(first.dialog).getByText('Loading models…')).toBeTruthy()
    fireEvent.click(await within(first.dialog).findByRole('radio', { name: /^Claude Code/ }))
    fillPrompt(first.dialog)
    expect(startButton(first.dialog).disabled).toBe(false)
    fireEvent.click(startButton(first.dialog))
    await waitFor(() =>
      expect(first.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
    await act(async () => {
      slow.resolve(ready())
    })
    cleanup()
    resetWorkspaceState()

    const failing = vi.fn(async () => {
      throw new Error('models offline')
    })
    const second = await renderDialog({ startModels: failing })
    await chooseDsh(second.dialog)
    fireEvent.click(await within(second.dialog).findByRole('radio', { name: /^Claude Code/ }))
    fillPrompt(second.dialog)
    expect(startButton(second.dialog).disabled).toBe(false)
    fireEvent.click(startButton(second.dialog))
    await waitFor(() =>
      expect(second.start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
  })

  it('does not load model data or send a model until DeepSeek Harness is selected', async () => {
    const startModels = vi.fn(async () => ready())
    const { dialog, start } = await renderDialog({ startModels })
    expect(
      (await within(dialog).findByRole('radio', { name: /^Claude Code/ })).getAttribute(
        'data-state',
      ),
    ).toBe('checked')
    expect(startModels).not.toHaveBeenCalled()
    fillPrompt(dialog)
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
    expect(startModels).not.toHaveBeenCalled()
  })

  it('does not carry a picked model into another engine or back', async () => {
    const startModels = vi.fn(async () =>
      ready({
        accounts: [{ account: 'dsh-key', state: 'fresh', models: [CHAT, REASONER] }],
      }),
    )
    const { dialog, start } = await renderDialog({ startModels })
    await chooseDsh(dialog)
    fillPrompt(dialog)
    await pickModel(dialog, /DeepSeek Chat/)
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Claude Code/ }))
    expect(within(dialog).queryByRole('button', { name: /^Model/ })).toBeNull()
    fireEvent.click(startButton(dialog))
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith({
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'claude',
        folder: '~/work',
      }),
    )
    expect(within(dialog).queryByRole('button', { name: /^Model/ })).toBeNull()

    fireEvent.click(within(dialog).getByRole('radio', { name: /DeepSeek Harness/ }))
    await waitFor(() => expect(modelTrigger(dialog).textContent).toContain('Choose a model'))
    expect(startButton(dialog).disabled).toBe(true)
  })
})

async function chooseDshSlow(dialog: HTMLElement): Promise<void> {
  const dsh = await within(dialog).findByRole('radio', { name: /DeepSeek Harness/ })
  await waitFor(() => expect(dsh.textContent).toContain('Installed version 0.4.0-rc.2'))
  fireEvent.click(dsh)
  await waitFor(() => expect(dsh.getAttribute('data-state')).toBe('checked'))
  await waitFor(() =>
    expect(dialog.querySelector('.worker-start-model')?.getAttribute('data-model-state')).toBe(
      'loading',
    ),
  )
}
