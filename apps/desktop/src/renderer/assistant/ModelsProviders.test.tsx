// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import {
  buildSubscriptionsSnapshot,
  type ServerAccountEntry,
  type SubscriptionsApi,
} from '../../shared/subscriptions'
import { clearUsageRings } from '../../shared/usage-ring-cache'
import { publishUsage } from '../usage/feed'
import { AssistantContext } from './context'
import { createFakeSubscriptions } from './fakeSubscriptions'
import { ModelsProviders } from './ModelsProviders'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const baseIndex: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'chief',
      name: 'Chief',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Main',
      preview: 'Ready',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

function stubAssistantApi(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index: baseIndex, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn(() => () => undefined),
  }
}

async function mount(api = createFakeSubscriptions()) {
  const store = createAssistantStore(stubAssistantApi())
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        subscriptions: api,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <ModelsProviders />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return api
}

function row(text: string): HTMLElement {
  const item = screen.getByText(text).closest('li')
  if (!(item instanceof HTMLElement)) throw new Error(`no row for ${text}`)
  return item
}

async function openMenu(item: HTMLElement, name: string) {
  fireEvent.keyDown(within(item).getByRole('button', { name }), { key: 'Enter' })
  await act(async () => undefined)
}

describe('Models providers', () => {
  afterEach(() => {
    cleanup()
    clearUsageRings()
    publishUsage({ agents: [], checkedAt: '' })
    Reflect.deleteProperty(window, 'classify')
  })

  it('names a single account by provider and qualifies duplicates', async () => {
    await mount()
    expect(await screen.findByText('Subscription · Claude Pro')).toBeTruthy()
    expect(screen.getByText('Subscription · Claude Max')).toBeTruthy()
    expect(screen.getByText('Subscription · alex@example.com')).toBeTruthy()
    expect(screen.getByText('Subscription · team@example.com')).toBeTruthy()
    expect(screen.getByText('API key')).toBeTruthy()
    expect(screen.getByText('Anthropic backup')).toBeTruthy()
    expect(within(row('API key')).getByText('Anthropic backup')).toBeTruthy()
    expect(within(row('Subscription · Claude Pro')).getByText('Claude')).toBeTruthy()
    expect(
      within(row('Subscription · Claude Max')).queryByRole('img', { name: 'No usage reported' }),
    ).toBeNull()
    expect(within(row('Subscription · Claude Max')).getByText('Signed out')).toBeTruthy()
    expect(
      within(row('Subscription · Claude Pro')).queryByRole('img', { name: 'No usage reported' }),
    ).toBeNull()
    expect(within(row('Subscription · Claude Pro')).getByText('Signed in')).toBeTruthy()
    expect(within(row('API key')).queryByRole('img', { name: 'No usage reported' })).toBeNull()
    expect(within(row('API key')).getByText('Unknown')).toBeTruthy()
    const alex = row('Subscription · alex@example.com')
    expect(within(alex).getByText('42%')).toBeTruthy()
    expect(within(alex).getByRole('img', { name: '42% used' })).toBeTruthy()
    expect(
      within(row('Subscription · team@example.com')).getByText('Plan sharing not granted'),
    ).toBeTruthy()
    const grok = screen.getByText('Grok Build').closest('li')
    expect(grok?.querySelector('.models-status')?.getAttribute('title')).toContain('Grok Build')
  })

  it('signs out and signs in again from the row menu', async () => {
    const api = createFakeSubscriptions()
    const signOut = vi.spyOn(api, 'signOut')
    const signIn = vi.spyOn(api, 'signIn')
    await mount(api)
    const alex = () => row('Subscription · alex@example.com')
    await screen.findByText('Subscription · alex@example.com')
    await openMenu(alex(), 'ChatGPT actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }))
    await vi.waitFor(() => {
      expect(within(alex()).getByText('Signed out')).toBeTruthy()
    })
    expect(signOut).toHaveBeenCalled()
    await openMenu(alex(), 'ChatGPT actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign in again' }))
    await vi.waitFor(() => {
      expect(within(alex()).getByText('Signing in…')).toBeTruthy()
    })
    expect(signIn).toHaveBeenCalled()
    const [input] = signIn.mock.calls[0] ?? []
    if (input) await api.cancel(input)
  })

  it('guides a missing Claude Code install, then installs and continues the sign-in from the same row', async () => {
    const api = createFakeSubscriptions({ signIn: 'not-installed' })
    const signIn = vi.spyOn(api, 'signIn')
    await mount(api)
    const claude = () => row('Subscription · Claude Pro')
    await screen.findByText('Subscription · Claude Pro')
    await openMenu(claude(), 'Claude actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }))
    await vi.waitFor(() => expect(within(claude()).getByText('Signed out')).toBeTruthy())
    await openMenu(claude(), 'Claude actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign in again' }))
    await vi.waitFor(() => expect(within(claude()).getByText(/isn't installed on/)).toBeTruthy())
    expect(claude().querySelector('.models-signin-message')?.textContent).toMatch(
      /^Claude Code isn't installed on .+\.$/,
    )
    expect(
      within(claude())
        .getByText(/\/opt\/homebrew\/bin/)
        .closest('details'),
    ).not.toBeNull()
    expect(within(claude()).getByText('Details').closest('details')?.textContent).toContain(
      '~/.local/bin/claude',
    )
    expect(
      within(claude()).getByText('curl -fsSL https://claude.ai/install.sh | bash'),
    ).toBeTruthy()
    expect(within(claude()).getByRole('button', { name: 'Copy command' })).toBeTruthy()
    fireEvent.click(within(claude()).getByRole('button', { name: 'Install' }))
    await vi.waitFor(() => expect(signIn).toHaveBeenCalledTimes(2))
    expect(signIn.mock.calls[1]?.[0]).toMatchObject({ intent: 'install' })
    await api.cancel(signIn.mock.calls[1]?.[0] ?? { serverId: '', accountId: '' })
  })

  it('lists no Qwen Code row, since it only runs as a Worker engine', async () => {
    const api = createFakeSubscriptions()
    await mount(api)
    await screen.findByText('OpenCode')
    expect(screen.queryByText('Qwen Code')).toBeNull()
    expect(document.querySelector(".models-row[data-provider='qwen']")).toBeNull()
  })

  it('gives an OpenCode row one clear terminal step with no status check', async () => {
    const api = createFakeSubscriptions()
    await mount(api)
    await screen.findByText('OpenCode')
    const opencode = () => row('OpenCode')
    await openMenu(opencode(), 'OpenCode actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign in again' }))
    await vi.waitFor(() => expect(opencode().querySelector('.models-signin')).not.toBeNull())
    expect(opencode().querySelector('.models-signin-message')?.textContent).toMatch(
      /^Open a terminal on .+ and run this command\.$/,
    )
    expect(opencode().querySelector('.models-status')?.textContent).not.toBe('Signing in…')
    expect(within(opencode()).getByLabelText(/^Sign-in command for /).textContent).toBe(
      'opencode auth login',
    )
    expect(within(opencode()).getByRole('button', { name: 'Copy command' })).toBeTruthy()
    expect(within(opencode()).queryByRole('button', { name: 'Check again' })).toBeNull()
  })

  it('offers to install OpenCode instead of a sign-in when its CLI is missing', async () => {
    const api = createFakeSubscriptions({ signIn: 'not-installed' })
    await mount(api)
    await screen.findByText('OpenCode')
    const opencode = () => row('OpenCode')
    await openMenu(opencode(), 'OpenCode actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign in again' }))
    await vi.waitFor(() =>
      expect(within(opencode()).getByText('npm install -g opencode-ai')).toBeTruthy(),
    )
    expect(opencode().querySelector('.models-signin-message')?.textContent).toMatch(
      /^OpenCode isn't installed on .+\.$/,
    )
    expect(within(opencode()).getByRole('button', { name: 'Install' })).toBeTruthy()
    expect(opencode().querySelector('.models-status')?.textContent).not.toBe('Signing in…')
  })

  it('renames a Claude subscription from the row menu', async () => {
    const api = createFakeSubscriptions()
    const rename = vi.spyOn(api, 'rename')
    await mount(api)
    await screen.findByText('Subscription · Claude Pro')
    await openMenu(row('Subscription · Claude Pro'), 'Claude actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByRole('textbox', { name: 'Rename Claude' })
    fireEvent.change(input, { target: { value: '  Work plan  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Subscription · Work plan')).toBeTruthy()
    expect(rename).toHaveBeenCalledWith(expect.objectContaining({ label: 'Work plan' }))
    expect(screen.queryByRole('textbox', { name: 'Rename Claude' })).toBeNull()
  })

  it('shows a ChatGPT account as a subscription row like the Claude row, with no Codex row', async () => {
    await mount(createFakeSubscriptions({ set: 'chatgpt-single' }))
    const chatgpt = row((await screen.findByText('ChatGPT')).textContent ?? 'ChatGPT')
    const claude = row('Claude')
    for (const item of [chatgpt, claude]) {
      expect(item.className).toBe('models-row')
      expect(within(item).getByText('Subscription')).toBeTruthy()
      expect(within(item).getByText('Signed in')).toBeTruthy()
      expect(item.querySelector('.models-status')).toBeTruthy()
    }
    expect(within(chatgpt).getByRole('button', { name: 'ChatGPT actions' })).toBeTruthy()
    expect(within(claude).getByRole('button', { name: 'Claude actions' })).toBeTruthy()
    expect(chatgpt.textContent).not.toMatch(/OpenAI|Codex|Step|Workers/)
    expect(screen.queryByText('Codex')).toBeNull()
    expect(document.querySelectorAll('.models-row')).toHaveLength(2)
  })

  it('keeps Codex out of Models and Connect, and signs in with ChatGPT from Connect', async () => {
    const api = createFakeSubscriptions({ set: 'codex-only' })
    const add = vi.spyOn(api, 'add')
    await mount(api)
    await screen.findByText('Claude')
    expect(screen.queryByText('Codex')).toBeNull()
    expect(screen.queryByText('ChatGPT')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '+ Connect' }))
    const search = screen.getByRole('textbox', { name: 'Search providers' })
    fireEvent.change(search, { target: { value: 'codex' } })
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull()
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'ChatGPT' }))
    await vi.waitFor(() => expect(add).toHaveBeenCalled())
    expect(add.mock.calls[0]?.[0]).toMatchObject({ kind: 'chatgpt', label: 'ChatGPT' })
  })

  it('shows why a ChatGPT sign-in failed on its own row and offers to sign in again', async () => {
    const api = createFakeSubscriptions({ set: 'codex-only', signIn: 'chatgpt-failed' })
    const add = vi.spyOn(api, 'add')
    await mount(api)
    await screen.findByText('Claude')
    fireEvent.click(screen.getByRole('button', { name: '+ Connect' }))
    fireEvent.click(screen.getByRole('button', { name: 'ChatGPT' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      'ChatGPT refused to finish the sign-in. Details: HTTP 400 · invalid_grant · the code was already used · the token request was rejected',
    )
    expect(screen.queryByRole('dialog', { name: 'Connect a provider' })).toBeNull()
    const failed = row('ChatGPT sign-in failed')
    expect(failed.dataset.meter).toBe('failed')
    expect(within(failed).getByText('ChatGPT subscription')).toBeTruthy()
    fireEvent.click(within(failed).getByRole('button', { name: 'Sign in again' }))
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2))
    expect(add.mock.calls[1]?.[0]).toEqual(add.mock.calls[0]?.[0])
  })

  it('says a free ChatGPT plan cannot be shared and names the next step', async () => {
    const api = createFakeSubscriptions({ set: 'codex-only', signIn: 'chatgpt-plan' })
    await mount(api)
    await screen.findByText('Claude')
    fireEvent.click(screen.getByRole('button', { name: '+ Connect' }))
    fireEvent.click(screen.getByRole('button', { name: 'ChatGPT' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      "Your ChatGPT plan can't be shared with other apps. Sign in with a Plus or Pro plan, or add an OpenAI API key. Details: HTTP 400 · invalid_grant · the ChatGPT plan cannot be shared",
    )
  })

  it('shows a ChatGPT sign-in failure under the account row', async () => {
    await mount(createFakeSubscriptions({ signIn: 'chatgpt-failed' }))
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((alert) => alert.textContent)).toContain(
      'Classify could not check the sign-in proof from ChatGPT. Details: the ID token audience is not valid',
    )
    const listed = alerts.find((alert) => alert.textContent?.includes('sign-in proof'))
    expect(
      listed?.closest('li')?.querySelector('.models-row, [aria-label="ChatGPT actions"]'),
    ).toBeTruthy()
  })

  it('searches the connect list and lists every group without a label field', async () => {
    await mount()
    fireEvent.click(await screen.findByRole('button', { name: '+ Connect' }))
    const search = screen.getByRole('textbox', { name: 'Search providers' })
    expect(search.getAttribute('placeholder')).toBe('Search providers')
    expect(screen.getByRole('group', { name: 'Subscription' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'API' })).toBeTruthy()
    fireEvent.change(search, { target: { value: 'copilot' } })
    expect(screen.getByRole('button', { name: 'GitHub Copilot' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Claude' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add custom provider' })).toBeTruthy()
  })

  it('swaps to a labeled key form for an API provider, and Cancel or Esc goes back', async () => {
    await mount()
    fireEvent.click(await screen.findByRole('button', { name: '+ Connect' }))
    const panel = screen.getByRole('dialog', { name: 'Connect a provider' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Anthropic' }))
    expect(within(panel).getByRole('heading', { name: 'Anthropic' })).toBeTruthy()
    expect(within(panel).queryByRole('textbox', { name: 'Search providers' })).toBeNull()
    const key = within(panel).getByLabelText('API key')
    expect(key.getAttribute('placeholder')).toBe('Paste your API key')
    expect(document.activeElement).toBe(key)
    expect(within(panel).queryByLabelText('Base URL')).toBeNull()
    expect(within(panel).queryByLabelText('Name')).toBeNull()
    expect(within(panel).getByRole('button', { name: 'Save' })).toBeTruthy()

    fireEvent.click(within(panel).getByRole('button', { name: 'Cancel' }))
    expect(within(panel).getByRole('textbox', { name: 'Search providers' })).toBeTruthy()

    fireEvent.click(within(panel).getByRole('button', { name: 'Anthropic' }))
    fireEvent.keyDown(within(panel).getByLabelText('API key'), { key: 'Escape' })
    const search = within(panel).getByRole('textbox', { name: 'Search providers' })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Connect a provider' })).toBeNull()
  })

  it('closes the connect panel from its close button', async () => {
    await mount()
    fireEvent.click(await screen.findByRole('button', { name: '+ Connect' }))
    const panel = screen.getByRole('dialog', { name: 'Connect a provider' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Connect a provider' })).toBeNull()
  })

  it('saves a custom provider with its name, base URL, and key', async () => {
    const api = createFakeSubscriptions()
    const add = vi.spyOn(api, 'add')
    await mount(api)
    fireEvent.click(await screen.findByRole('button', { name: '+ Connect' }))
    const panel = screen.getByRole('dialog', { name: 'Connect a provider' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Add custom provider' }))
    expect(within(panel).getByRole('heading', { name: 'Custom provider' })).toBeTruthy()
    const url = within(panel).getByLabelText('Base URL')
    expect(url.getAttribute('placeholder')).toBe('https://api.example.com/v1')
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    expect(within(panel).getByText('Enter a base URL.')).toBeTruthy()
    expect(add).not.toHaveBeenCalled()

    fireEvent.change(within(panel).getByLabelText('Name'), { target: { value: 'Lab vLLM' } })
    fireEvent.change(url, { target: { value: 'http://10.0.0.5:8000/v1' } })
    fireEvent.change(within(panel).getByLabelText('API key'), { target: { value: 'sk-test' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Connect a provider' })).toBeNull(),
    )
    expect(add.mock.calls[0]?.[0]).toMatchObject({
      kind: 'api-key',
      provider: 'openai-compatible',
      label: 'Lab vLLM',
      baseUrl: 'http://10.0.0.5:8000/v1',
      apiKey: 'sk-test',
    })
  })

  it('shows each Antigravity account separately with its own identity, ring, and actions', async () => {
    const api = createFakeSubscriptions({ set: 'antigravity-two' })
    const signIn = vi.spyOn(api, 'signIn')
    const cancel = vi.spyOn(api, 'cancel')
    const signOut = vi.spyOn(api, 'signOut')
    const rename = vi.spyOn(api, 'rename')
    const add = vi.spyOn(api, 'add')
    await mount(api)
    await screen.findByText('Subscription · first@example.com')
    const first = row('Subscription · first@example.com')
    const second = row('Subscription · second@example.com')
    expect(within(first).getByText('Antigravity')).toBeTruthy()
    expect(within(second).getByText('Antigravity')).toBeTruthy()
    expect(within(first).getByText('25%')).toBeTruthy()
    expect(within(first).getByRole('img', { name: '25% used' })).toBeTruthy()
    expect(within(second).getByText('62%')).toBeTruthy()
    expect(within(second).getByRole('img', { name: '62% used' })).toBeTruthy()

    await openMenu(second, 'Antigravity actions')
    for (const name of ['Sign in again', 'Sign out', 'Usage', 'Rename', 'Remove']) {
      expect(screen.getByRole('menuitem', { name })).toBeTruthy()
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign in again' }))
    await vi.waitFor(() =>
      expect(signIn).toHaveBeenCalledWith({
        serverId: 'local',
        accountId: 'antigravity-2',
        engine: 'antigravity',
      }),
    )
    expect(
      await within(second).findByRole('textbox', { name: 'Sign-in code for This Mac' }),
    ).toBeTruthy()
    fireEvent.click(within(second).getByRole('button', { name: 'Cancel' }))
    await vi.waitFor(() =>
      expect(cancel).toHaveBeenCalledWith({
        serverId: 'local',
        accountId: 'antigravity-2',
        engine: 'antigravity',
      }),
    )
    await vi.waitFor(() =>
      expect(
        within(second).queryByRole('textbox', { name: 'Sign-in code for This Mac' }),
      ).toBeNull(),
    )

    await openMenu(second, 'Antigravity actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByRole('textbox', { name: 'Rename Antigravity' })
    fireEvent.change(input, { target: { value: 'Work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Subscription · Work')).toBeTruthy()
    expect(rename).toHaveBeenCalledWith({
      serverId: 'local',
      accountId: 'antigravity-2',
      engine: 'antigravity',
      label: 'Work',
    })
    expect(screen.getByText('Subscription · first@example.com')).toBeTruthy()

    await openMenu(row('Subscription · Work'), 'Antigravity actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    await vi.waitFor(() =>
      expect(signOut).toHaveBeenCalledWith({
        serverId: 'local',
        accountId: 'antigravity-2',
        engine: 'antigravity',
        intent: 'remove',
      }),
    )
    await vi.waitFor(() =>
      expect(screen.queryByText('Subscription · second@example.com')).toBeNull(),
    )
    expect(document.querySelectorAll(".models-row[data-provider='antigravity']")).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '+ Connect' }))
    const panel = screen.getByRole('dialog', { name: 'Connect a provider' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Antigravity' }))
    await vi.waitFor(() =>
      expect(add).toHaveBeenCalledWith({
        serverId: 'local',
        kind: 'subscription',
        id: 'antigravity',
        label: 'Antigravity',
        engine: 'antigravity',
      }),
    )
    await vi.waitFor(() =>
      expect(signIn).toHaveBeenLastCalledWith({
        serverId: 'local',
        accountId: 'antigravity',
        engine: 'antigravity',
      }),
    )
  })

  it('shows update guidance instead of adding a second Antigravity account on an old server', async () => {
    Object.defineProperty(window, 'classify', {
      configurable: true,
      writable: true,
      value: {
        connection: {
          classifyServer: {
            get: async () => ({
              reach: { kind: 'address', url: 'ws://127.0.0.1:4777' },
              status: { kind: 'connected', features: ['hello', 'app.version'] },
            }),
            onChange: () => () => undefined,
          },
        },
      },
    })
    const api = createFakeSubscriptions({ set: 'antigravity-two' })
    const add = vi.spyOn(api, 'add')
    await mount(api)
    await screen.findByText('Subscription · first@example.com')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    fireEvent.click(screen.getByRole('button', { name: '+ Connect' }))
    const panel = screen.getByRole('dialog', { name: 'Connect a provider' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Antigravity' }))
    expect(
      await within(panel).findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(add).not.toHaveBeenCalled()
  })

  it('shows ChatGPT usage from the Codex feed on its row and in its Usage menu', async () => {
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
    publishUsage({
      checkedAt: new Date().toISOString(),
      agents: [
        {
          agent: 'codex',
          device: 'MacBook Pro',
          plan: 'Pro',
          limits: [{ name: 'Codex', usedPercent: 1, resetsAt: future, window: 10_080 }],
          unknown: null,
          checkedAt: new Date().toISOString(),
        },
      ],
    })
    await mount(createFakeSubscriptions({ set: 'chatgpt-single' }))
    const chatgpt = row((await screen.findByText('ChatGPT')).textContent ?? 'ChatGPT')
    expect(within(chatgpt).getByText('1%')).toBeTruthy()
    expect(within(chatgpt).getByRole('img', { name: '1% used' })).toBeTruthy()
    await openMenu(chatgpt, 'ChatGPT actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Usage' }))
    const usage = await within(chatgpt).findByRole('list', { name: 'Usage for ChatGPT' })
    expect(usage.textContent).toContain('Weekly limit')
    expect(usage.textContent).toContain('1% used')
    expect(usage.textContent).not.toContain('No usage yet')
  })

  it('shows no usage ring for a ChatGPT account without a usage feed', async () => {
    await mount(createFakeSubscriptions({ set: 'chatgpt-single' }))
    await screen.findByText('ChatGPT')
    const chatgpt = row('ChatGPT')
    expect(within(chatgpt).queryByRole('img', { name: 'No usage reported' })).toBeNull()
    expect(within(chatgpt).queryByRole('img', { name: /% used/ })).toBeNull()
    expect(within(chatgpt).getByText('Signed in')).toBeTruthy()
  })

  it('shows each Claude account email and usage windows on Models rows', async () => {
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'local',
        deviceName: 'This Mac',
        identity: 'alice@example.com',
        account: {
          kind: 'subscription',
          id: 'claude',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          usage: {
            windows: [
              { id: 'five-hour', label: '5-hour limit', usedPercent: 32, resetsAt: future },
              { id: 'seven-day', label: 'Weekly limit', usedPercent: 14, resetsAt: future },
            ],
            updatedAt: new Date().toISOString(),
          },
        },
      },
      {
        serverId: 'local',
        deviceName: 'This Mac',
        identity: 'bob@example.com',
        account: {
          kind: 'subscription',
          id: 'claude-2',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        },
      },
      {
        serverId: 'local',
        deviceName: 'This Mac',
        identity: 'person@example.com',
        account: {
          kind: 'subscription',
          id: 'primary',
          label: 'Antigravity',
          engine: 'antigravity',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        },
      },
    ]
    const snap = buildSubscriptionsSnapshot(
      [{ serverId: 'local', deviceName: 'This Mac', url: 'ws://127.0.0.1:4777', connected: true }],
      entries,
    )
    const api: SubscriptionsApi = {
      snapshot: async () => snap,
      onChange: () => () => undefined,
      signIn: async () => ({ ok: true }),
      signOut: async () => ({ ok: true }),
      test: async () => ({ ok: true }),
      add: async () => ({ ok: true }),
      cancel: async () => ({ ok: true }),
      submitCode: async () => ({ ok: true }),
      submitKey: async () => ({ ok: true }),
      check: async () => ({ ok: true }),
      rename: async () => ({ ok: true }),
    }
    publishUsage({
      checkedAt: new Date().toISOString(),
      agents: [
        {
          agent: 'antigravity',
          device: 'This Mac',
          account: 'person@example.com',
          plan: null,
          limits: [{ name: 'Gemini', usedPercent: 25, resetsAt: future, window: 300 }],
          unknown: null,
          checkedAt: new Date().toISOString(),
        },
      ],
    })
    await mount(api)
    const aliceRow = row(
      (await screen.findByText('Subscription · alice@example.com')).textContent ?? '',
    )
    const bobRow = row('Subscription · bob@example.com')
    const agyRow = row('Antigravity')
    expect(within(aliceRow).getByText('32%')).toBeTruthy()
    expect(within(bobRow).getByText('Signed in as bob@example.com')).toBeTruthy()
    expect(within(agyRow).getByText('Signed in as person@example.com')).toBeTruthy()

    await openMenu(aliceRow, 'Claude actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Usage' }))
    const claudeUsage = await within(aliceRow).findByRole('list', { name: 'Usage for Claude' })
    expect(claudeUsage.textContent).toContain('5-hour limit')
    expect(claudeUsage.textContent).toContain('32% used')
    expect(claudeUsage.textContent).toContain('Weekly limit')

    await openMenu(agyRow, 'Antigravity actions')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Usage' }))
    const agyUsage = await within(agyRow).findByRole('list', { name: 'Usage for Antigravity' })
    expect(agyUsage.textContent).toContain('Gemini')
    expect(agyUsage.textContent).toContain('25% used')
  })
})
