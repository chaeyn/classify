// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerStatus } from '../../shared/connection'
import { getStartedSteps, type GetStartedAccount } from '../../shared/get-started'
import type { MacServerApi, MacServerStatus } from '../../shared/mac-server'
import type { SetupPlaceApi } from '../../shared/setup'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import { languageStore, useT } from '../i18n'
import { createFakePlace, type FakePlaceMode } from './fakePlace'
import { createFakeSubscriptions } from './fakeSubscriptions'
import { GetStarted } from './GetStarted'
import { UiProvider } from './ui'

function renderSteps(
  status: ClassifyServerStatus,
  accounts: GetStartedAccount[] = [],
  bots = 0,
  placeApi: SetupPlaceApi | null = null,
) {
  const handlers = {
    onOpenConnection: vi.fn(),
    onOpenAccount: vi.fn(),
    onNewBot: vi.fn(),
    onSkip: vi.fn(),
  }
  render(
    <UiProvider container={document.body}>
      <GetStarted
        steps={getStartedSteps({ server: status, accounts, bots })}
        status={status}
        placeApi={placeApi}
        {...handlers}
      />
    </UiProvider>,
  )
  return handlers
}

beforeEach(() => {
  languageStore.set('system')
  window.localStorage.clear()
})

describe('GetStarted', () => {
  afterEach(cleanup)

  it('switches the first step to Korean and keeps the current step and typed input', () => {
    function Harness() {
      useT()
      return (
        <GetStarted
          steps={getStartedSteps({ server: { kind: 'off' }, accounts: [], bots: 0 })}
          status={{ kind: 'off' }}
          placeApi={null}
          onOpenConnection={vi.fn()}
          onOpenAccount={vi.fn()}
          onNewBot={vi.fn()}
          onSkip={vi.fn()}
          namePrompt={<input aria-label="What should your bots call you?" />}
        />
      )
    }
    render(
      <UiProvider container={document.body}>
        <Harness />
      </UiProvider>,
    )
    const name = screen.getByRole('textbox', { name: 'What should your bots call you?' })
    fireEvent.change(name, { target: { value: 'Test Person' } })
    const serverStep = () => screen.getAllByRole('listitem')[1] ?? null
    expect(screen.getByRole('heading', { name: 'Get started' })).toBeTruthy()
    expect(serverStep()?.getAttribute('aria-current')).toBe('step')

    fireEvent.click(screen.getByRole('radio', { name: '한국어' }))

    expect(screen.getByRole('heading', { name: '시작하기' })).toBeTruthy()
    expect(serverStep()?.textContent).toContain('Classify를 둘 곳 고르기')
    expect(serverStep()?.getAttribute('aria-current')).toBe('step')
    expect(screen.getByRole('textbox', { name: 'What should your bots call you?' })).toBe(name)
    expect((name as HTMLInputElement).value).toBe('Test Person')
    expect(languageStore.get()).toBe('ko')
    expect(screen.getByRole('radio', { name: '한국어' }).getAttribute('aria-checked')).toBe('true')
  })

  it('offers three places on the server step only', () => {
    const handlers = renderSteps({ kind: 'off' })

    expect(screen.getByRole('heading', { name: 'Get started' })).toBeTruthy()
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(5)
    expect(items[0]?.getAttribute('data-state')).toBe('done')
    expect(items[1]?.getAttribute('aria-current')).toBe('step')
    expect(items[2]?.getAttribute('data-state')).toBe('waiting')
    expect(screen.queryByRole('button', { name: 'Connect an account' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create your first bot' })).toBeNull()

    expect(items[1]?.textContent).toContain('Choose where Classify lives')
    const cards = within(screen.getByRole('group', { name: 'Where Classify lives' }))
    expect(cards.getAllByRole('button').map((card) => card.getAttribute('data-choice'))).toEqual([
      'local',
      'ssh',
      'address',
    ])
    fireEvent.click(cards.getAllByRole('button')[0] as HTMLElement)
    expect(handlers.onOpenConnection).toHaveBeenCalledTimes(1)
  })

  it('points at Connection settings while the server connects', () => {
    renderSteps({ kind: 'connecting' })
    expect(screen.queryByRole('group', { name: 'Where Classify lives' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Connection settings' })).toBeTruthy()
  })

  it('ticks the server step and asks for an account next', () => {
    const handlers = renderSteps({ kind: 'connected' })
    const items = screen.getAllByRole('listitem')
    expect(items[1]?.getAttribute('data-state')).toBe('done')
    expect(items[1]?.textContent).toContain('Done')
    fireEvent.click(screen.getByRole('button', { name: 'Connect an account' }))
    expect(handlers.onOpenAccount).toHaveBeenCalledTimes(1)
  })

  it('ends on the first bot and can be skipped', () => {
    const handlers = renderSteps({ kind: 'connected' }, [{ label: 'Claude', tone: 'ok' }])
    fireEvent.click(screen.getByRole('button', { name: 'Create your first bot' }))
    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))
    expect(handlers.onNewBot).toHaveBeenCalledTimes(1)
    expect(handlers.onSkip).toHaveBeenCalledTimes(1)
  })
})

function pick(name: RegExp, mode: FakePlaceMode = 'connected') {
  const api = createFakePlace(mode)
  const spy = vi.spyOn(api, 'placeServer')
  renderSteps({ kind: 'off' }, [], 0, api)
  fireEvent.click(screen.getByRole('button', { name }))
  return { api, spy, dialog: within(screen.getByRole('dialog')) }
}

describe('Choose where Maru lives', () => {
  afterEach(cleanup)

  it('finishes each choice with a fake target', async () => {
    const local = pick(/^This computer/)
    fireEvent.click(local.dialog.getByRole('button', { name: 'Install and connect' }))
    expect(await local.dialog.findByRole('status')).toBeTruthy()
    expect(local.spy).toHaveBeenCalledWith({ kind: 'local' }, 'check')
    fireEvent.click(local.dialog.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    cleanup()

    const ssh = pick(/^Another computer/)
    const start = ssh.dialog.getByRole('button', { name: 'Install and connect' })
    expect(start.hasAttribute('disabled')).toBe(true)
    fireEvent.change(ssh.dialog.getByLabelText('ssh host'), { target: { value: ' test-box ' } })
    fireEvent.click(start)
    expect(await ssh.dialog.findByRole('status')).toBeTruthy()
    expect(ssh.spy).toHaveBeenCalledWith({ kind: 'ssh', host: 'test-box' }, 'check')
    expect(ssh.dialog.getByRole('note').textContent).toContain('enable-linger')
    cleanup()

    const address = pick(/^A computer that already runs Classify/)
    fireEvent.change(address.dialog.getByLabelText('Classify Server address'), {
      target: { value: 'wss://classify.example.com' },
    })
    fireEvent.change(address.dialog.getByLabelText('Pairing code'), {
      target: { value: 'test-code' },
    })
    fireEvent.click(address.dialog.getByRole('button', { name: 'Pair' }))
    expect(await address.dialog.findByRole('status')).toBeTruthy()
    expect(address.dialog.getAllByRole('listitem')).toHaveLength(2)
  })

  it('shows a failed stage, tries again from it, and goes back to the cards', async () => {
    const t = pick(/^This computer/, 'fail')
    fireEvent.click(t.dialog.getByRole('button', { name: 'Install and connect' }))
    expect((await t.dialog.findByRole('alert')).textContent).toMatch(/needs Node 24/)
    fireEvent.click(t.dialog.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(t.spy).toHaveBeenLastCalledWith({ kind: 'local' }, 'install'))
    await t.dialog.findByRole('alert')
    fireEvent.click(t.dialog.getByRole('button', { name: 'Choose another place' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('group', { name: 'Where Classify lives' })).toBeTruthy()
  })
})

describe('GetStarted chat step', () => {
  afterEach(cleanup)

  it('opens the first bot from the chat step', () => {
    const onOpenBot = vi.fn()
    render(
      <UiProvider container={document.body}>
        <GetStarted
          steps={getStartedSteps({
            server: { kind: 'connected' },
            accounts: [{ label: 'Claude', tone: 'ok' }],
            bots: [{ id: 'bot-1', name: 'Test Bot' }],
          })}
          status={{ kind: 'connected' }}
          placeApi={null}
          onOpenConnection={vi.fn()}
          onOpenAccount={vi.fn()}
          onNewBot={vi.fn()}
          onSkip={vi.fn()}
          onOpenBot={onOpenBot}
          chatBotName="Test Bot"
        />
      </UiProvider>,
    )
    const chat = screen.getAllByRole('listitem')[4] as HTMLElement
    expect(chat.getAttribute('data-state')).toBe('current')
    expect(chat.textContent).toContain('Say hello to Test Bot')
    fireEvent.click(within(chat).getByRole('button', { name: 'Open Test Bot' }))
    expect(onOpenBot).toHaveBeenCalledTimes(1)
  })
})

describe('GetStarted account step', () => {
  afterEach(cleanup)

  async function renderAccount(overrides: Partial<SubscriptionsApi> = {}) {
    const base = createFakeSubscriptions({ empty: true })
    const api: SubscriptionsApi = { ...base, ...overrides }
    const snapshot = await base.snapshot()
    const handlers = {
      onOpenConnection: vi.fn(),
      onOpenAccount: vi.fn(),
      onNewBot: vi.fn(),
      onSkip: vi.fn(),
    }
    render(
      <UiProvider container={document.body}>
        <GetStarted
          steps={getStartedSteps({ server: { kind: 'connected' }, accounts: [], bots: 0 })}
          status={{ kind: 'connected' }}
          placeApi={null}
          accountConnect={{ api, snapshot }}
          {...handlers}
        />
      </UiProvider>,
    )
    return { api, handlers }
  }

  it('opens the provider list inside the account step and never opens Settings', async () => {
    const api: Partial<SubscriptionsApi> = {
      add: vi.fn(async () => ({ ok: true as const })),
      test: vi.fn(async () => ({ ok: false as const, error: 'That key was refused.' })),
    }
    const { handlers } = await renderAccount(api)
    fireEvent.click(screen.getByRole('button', { name: 'Connect an account' }))
    const step = screen.getAllByRole('listitem')[2] as HTMLElement
    expect(within(step).getByRole('dialog', { name: 'Connect a provider' })).toBeTruthy()

    fireEvent.click(within(step).getByRole('button', { name: 'Anthropic' }))
    fireEvent.change(within(step).getByLabelText('API key'), {
      target: { value: 'sk-test-0000' },
    })
    fireEvent.click(within(step).getByRole('button', { name: 'Save' }))

    expect(await within(step).findByText('That key was refused.')).toBeTruthy()
    expect(api.test).toHaveBeenCalledWith({
      serverId: 'local',
      accountId: expect.any(String),
    })
    expect(handlers.onOpenAccount).not.toHaveBeenCalled()
  })

  it('closes the inline list after a key is saved and tested', async () => {
    const api: Partial<SubscriptionsApi> = {
      add: vi.fn(async () => ({ ok: true as const })),
      test: vi.fn(async () => ({ ok: true as const })),
    }
    await renderAccount(api)
    fireEvent.click(screen.getByRole('button', { name: 'Connect an account' }))
    const step = screen.getAllByRole('listitem')[2] as HTMLElement
    fireEvent.click(within(step).getByRole('button', { name: 'Anthropic' }))
    fireEvent.change(within(step).getByLabelText('API key'), {
      target: { value: 'sk-test-0000' },
    })
    fireEvent.click(within(step).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Connect a provider' })).toBeNull(),
    )
  })
})

describe('GetStarted on a Mac that runs Classify Server', () => {
  afterEach(cleanup)

  function renderMac(mac: MacServerStatus, status: ClassifyServerStatus = { kind: 'off' }) {
    const macApi: MacServerApi = {
      view: vi.fn(),
      retry: vi.fn(async () => undefined),
      setRun: vi.fn(async () => ({ ok: true }) as const),
      linkCli: vi.fn(),
      addToPath: vi.fn(),
      rejoin: vi.fn(),
      onChange: vi.fn(() => () => undefined),
    }
    const placeApi = createFakePlace('connected')
    render(
      <UiProvider container={document.body}>
        <GetStarted
          steps={getStartedSteps({
            server: status,
            accounts: [],
            bots: 0,
            mac: mac.kind !== 'off' && mac.kind !== 'unsupported',
          })}
          status={status}
          placeApi={placeApi}
          mac={mac}
          macApi={macApi}
          onOpenConnection={vi.fn()}
          onOpenAccount={vi.fn()}
          onNewBot={vi.fn()}
          onSkip={vi.fn()}
        />
      </UiProvider>,
    )
    return macApi
  }

  const rows = () =>
    within(screen.getByRole('list', { name: 'Setup steps' }))
      .getAllByRole('listitem')
      .map((row) => `${row.getAttribute('data-state')}: ${row.textContent ?? ''}`)

  it('shows the setup rows instead of the place cards while it installs', () => {
    renderMac({ kind: 'working', step: 'copy', version: '0.4.0' })
    expect(screen.getAllByRole('listitem')[1]?.textContent).toContain(
      'Setting up Classify on this Mac',
    )
    expect(rows()).toEqual([
      'running: Install Classify Server, running',
      'waiting: Start Classify Server, waiting',
      'waiting: Connect this app, waiting',
    ])
    expect(screen.queryByRole('group', { name: 'Where Classify lives' })).toBeNull()
  })

  it('shows the reason of a failed step and runs the plan again on Try again', () => {
    const macApi = renderMac({
      kind: 'failed',
      step: 'start',
      reason: 'classify service install failed: launchctl bootstrap returned 5.',
    })
    expect(rows().slice(0, 2)).toEqual([
      'done: Install Classify Server, done',
      'failed: !Start Classify Server, failedclassify service install failed: launchctl bootstrap returned 5.',
    ])
    expect(screen.getByRole('alert').textContent).toContain('launchctl bootstrap returned 5.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(macApi.retry).toHaveBeenCalledTimes(1)
  })

  it('says how many Workers an update waits for', () => {
    renderMac({ kind: 'waiting', version: '0.4.0', workers: 2 })
    expect(rows()[0]).toBe(
      'running: Update Classify Server, runningWaiting for 2 Workers to finish.',
    )
  })

  it('opens the ssh and address cards for a main device on another computer', () => {
    renderMac({ kind: 'working', step: 'connect', version: '0.4.0' })
    fireEvent.click(screen.getByRole('button', { name: 'Use a main device on another computer' }))
    const cards = within(screen.getByRole('group', { name: 'Another main device' }))
    expect(cards.getAllByRole('button').map((card) => card.getAttribute('data-choice'))).toEqual([
      'ssh',
      'address',
    ])
    fireEvent.click(cards.getAllByRole('button')[0] as HTMLElement)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('shows the three cards with the switch off, and This computer turns it back on', () => {
    const macApi = renderMac({ kind: 'off' })
    expect(screen.getAllByRole('listitem')[1]?.textContent).toContain('Choose where Classify lives')
    const cards = within(screen.getByRole('group', { name: 'Where Classify lives' }))
    fireEvent.click(cards.getAllByRole('button')[0] as HTMLElement)
    expect(macApi.setRun).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('GetStarted Designer entry', () => {
  afterEach(cleanup)

  it('offers Design my bots beside Create your first bot and calls it', () => {
    const onDesignBots = vi.fn()
    render(
      <UiProvider container={document.body}>
        <GetStarted
          steps={getStartedSteps({
            server: { kind: 'connected' },
            accounts: [{ label: 'Test', tone: 'ok' }],
            bots: 0,
          })}
          status={{ kind: 'connected' }}
          placeApi={null}
          onOpenConnection={vi.fn()}
          onOpenAccount={vi.fn()}
          onNewBot={vi.fn()}
          onDesignBots={onDesignBots}
          onSkip={vi.fn()}
        />
      </UiProvider>,
    )
    const design = screen.getByRole('button', { name: 'Design my bots' })
    expect(screen.getByRole('button', { name: 'Create your first bot' })).toBeTruthy()
    fireEvent.click(design)
    expect(onDesignBots).toHaveBeenCalledTimes(1)
  })
})
