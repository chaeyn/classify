// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import type { Account } from '@chaeyn/maru-protocol'
import type { ChatGptCredential } from '@chaeyn/maru-sign-in'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import {
  createServerAccountsService,
  maruServerAccountSource,
  type ChatGptSignIn,
  type ServerAccountsService,
} from '../../main/server/accounts'
import { createServerControls } from '../../main/server/controls'
import { FakeMaruServer, SONNET, testApiAccount } from '../../main/server/fake-server'
import { createMaruServerService, type MaruServerService } from '../../main/server/service'
import { AssistantContext } from './context'
import { ModelFallbackSettings } from './ModelFallbackSettings'
import { createAssistantStore } from './store'
import { SubscriptionsSettings } from './SubscriptionsSettings'
import { UiProvider } from './ui'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  for (const step of cleanups.splice(0).reverse()) await step()
})

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' })
  return {
    publicKey: String(jwk.x),
    sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

const GPT = { ...SONNET, id: 'gpt-5', label: 'GPT-5', efforts: [] }

async function startServer() {
  const server = await FakeMaruServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  return server
}

async function pair(server: FakeMaruServer): Promise<MaruServerService> {
  let text: string | null = null
  const connection = createMaruServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: identity(),
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  cleanups.push(() => connection.stop())
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(connection.roster().bots).toHaveLength(1))
  return connection
}

function subscriptionsApi(service: ServerAccountsService): SubscriptionsApi {
  return {
    snapshot: async () => service.snapshot(),
    onChange: (listener) => service.onChange(listener),
    signIn: (input) => service.signIn(input),
    signOut: (input) => service.signOut(input),
    test: (input) => service.test(input),
    add: (input) => service.add(input),
    cancel: (input) => service.cancel(input),
    submitCode: (input) => service.submitCode(input),
    submitKey: (input) => service.submitKey(input),
    check: (input) => service.check(input),
    rename: (input) => service.rename(input),
  }
}

function mount(
  children: React.ReactNode,
  api: Partial<AssistantApi>,
  subscriptions?: SubscriptionsApi,
) {
  const host = document.createElement('div')
  document.body.append(host)
  render(
    <AssistantContext.Provider
      value={{
        store: createAssistantStore(api as AssistantApi),
        platform: 'darwin',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
        ...(subscriptions ? { subscriptions } : {}),
      }}
    >
      <UiProvider container={host}>{children}</UiProvider>
    </AssistantContext.Provider>,
    { container: host },
  )
  return within(host)
}

async function pick(view: ReturnType<typeof within>, name: RegExp, item: RegExp) {
  const trigger = await view.findByRole('button', { name })
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  })
  const option = await screen.findByRole('menuitemradio', { name: item })
  await act(async () => {
    fireEvent.click(option)
  })
}

describe('Settings → Account on Maru Server', () => {
  it('adds, tests, and removes an API-key account', async () => {
    const server = await startServer()
    const connection = await pair(server)
    const accounts = createServerAccountsService({
      sources: [maruServerAccountSource(connection)],
      platform: 'darwin',
    })
    cleanups.push(() => accounts.stop())
    const view = mount(<SubscriptionsSettings />, {}, subscriptionsApi(accounts))

    const [add] = await view.findAllByRole('button', { name: 'Add subscription' })
    if (!add) throw new Error('no Add subscription button')
    fireEvent.click(add)
    fireEvent.change(view.getByRole('textbox', { name: 'Subscription label' }), {
      target: { value: 'Work key' },
    })
    fireEvent.change(view.getByLabelText('Subscription API key'), {
      target: { value: 'sk-test-not-a-real-key' },
    })
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    await vi.waitFor(() =>
      expect(server.accounts().map((account) => account.label)).toEqual(['Work key']),
    )
    const added = server.requests.find((request) => request.method === 'account.add')
    expect(added?.params).toMatchObject({
      kind: 'api-key',
      label: 'Work key',
      provider: 'anthropic',
    })
    const card = (await view.findByText('Work key')).closest('.subscription-account-card')
    if (!(card instanceof HTMLElement)) throw new Error('no card')

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    })
    expect(await within(card).findByText('Account is ready.')).toBeTruthy()
    expect(server.accounts()[0]?.status).toBe('ok')

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Remove' }))
    })
    await vi.waitFor(() => expect(server.accounts()).toEqual([]))
    expect(await view.findByText(/No connected subscriptions yet/)).toBeTruthy()
    expect(
      server.requests
        .filter((request) => request.method === 'account.remove')
        .map((request) => request.params),
    ).toEqual([{ id: expect.any(String) as string, key: expect.any(String) as string }])
  })

  it('saves a server bot’s model fallbacks through bot.update', async () => {
    const server = await startServer()
    server.setAccount(testApiAccount('work', 'Work key'))
    server.setAccount(testApiAccount('home', 'Home key'))
    server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [SONNET],
      builtIn: false,
      fetchedAt: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'home',
      models: [GPT],
      builtIn: false,
      fetchedAt: null,
    })
    const connection = await pair(server)
    const controls = createServerControls({
      call: (method, params) => connection.call(method, params),
      roster: () => connection.roster(),
    })
    const view = mount(<ModelFallbackSettings />, {
      modelChains: async () => ({ ok: true, chains: controls.chains(), readOnlyReason: null }),
      saveModelChain: (input) => controls.saveChain(input),
      controls: (target) => controls.controls(target),
    })

    expect(await view.findByText('No model yet. Pick one so this bot can answer.')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Edit fallbacks for Scout' }))
    await pick(view, /^Primary model for Scout: Pick a model$/, /^Claude Sonnet · Work key/)
    await pick(view, /^Add a fallback for Scout/, /^GPT-5 · Home key/)
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    expect(await view.findByText('Claude Sonnet · Work key → GPT-5 · Home key')).toBeTruthy()
    expect(server.bots()[0]?.chain).toEqual([
      { account: 'work', model: 'claude-sonnet' },
      { account: 'home', model: 'gpt-5' },
    ])
    const update = server.requests.findLast((request) => request.method === 'bot.update')
    expect(update?.params).toEqual({
      id: 'scout',
      key: expect.any(String) as string,
      chain: [
        { account: 'work', model: 'claude-sonnet' },
        { account: 'home', model: 'gpt-5' },
      ],
    })
  })

  it('keeps the editor open with the server’s refusal', async () => {
    const server = await startServer()
    server.setAccount(testApiAccount('work', 'Work key'))
    server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [SONNET],
      builtIn: false,
      fetchedAt: null,
    })
    const connection = await pair(server)
    const controls = createServerControls({
      call: (method, params) => connection.call(method, params),
      roster: () => connection.roster(),
    })
    const view = mount(<ModelFallbackSettings />, {
      modelChains: async () => ({
        ok: true,
        chains: controls.chains(),
        readOnlyReason: 'Needs operator.admin.',
      }),
      saveModelChain: (input) => controls.saveChain(input),
      controls: (target) => controls.controls(target),
    })

    fireEvent.click(await view.findByRole('button', { name: 'Edit fallbacks for Scout' }))
    await pick(view, /^Primary model for Scout: Pick a model$/, /^Claude Sonnet/)
    server.failNext = 'bot.update'
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })
    expect((await view.findByRole('alert')).textContent).toContain(
      'Couldn’t save: bot.update failed',
    )
    expect(server.bots()[0]?.chain).toEqual([])
  })
})

const CREDENTIAL: ChatGptCredential = {
  clientId: 'oaiapp_testclient0001',
  subject: 'subject-synthetic-0001',
  accessToken: 'test-access-token-canary',
  refreshToken: 'test-refresh-token-canary',
  expiresAt: '2026-11-22T12:00:00.000Z',
  scopes: ['openid', 'offline_access', 'chatgpt.tokens.use.direct'],
  idToken: 'test-id-token-canary',
  idTokenIat: 1_700_000_000,
}

function chatgpt(
  id: string,
  label: string,
  status: Extract<Account, { kind: 'chatgpt' }>['status'],
  error: string | null = null,
): Account {
  return { kind: 'chatgpt', id, label, status, skipUntil: null, error, clientId: 'oaiapp_issued' }
}

function claude(
  id: string,
  label: string,
  status: Extract<Account, { kind: 'subscription' }>['status'],
): Account {
  return { kind: 'subscription', id, label, engine: 'claude', status, skipUntil: null, error: null }
}

function browserSignIn() {
  const calls: { clientId?: string; signal: AbortSignal }[] = []
  let finish: (credential: ChatGptCredential) => void = () => undefined
  let fail: (error: Error) => void = () => undefined
  const signIn: ChatGptSignIn = (input) => {
    calls.push(input)
    return new Promise<ChatGptCredential>((resolve, reject) => {
      finish = resolve
      fail = reject
      input.signal.addEventListener('abort', () =>
        reject(new Error('the sign-in callback was cancelled')),
      )
    })
  }
  return {
    signIn,
    calls,
    finish: (credential = CREDENTIAL) => finish(credential),
    fail: (error: Error) => fail(error),
  }
}

async function settings(
  server: FakeMaruServer,
  options: {
    chatgptSignIn?: ChatGptSignIn
    url?: string
    log?: (message: string) => void
    codexWaitMs?: number
    codexKeyMs?: number
  } = {},
) {
  const connection = await pair(server)
  const source = maruServerAccountSource(connection)
  const openUrl = vi.fn(async (_url: string) => undefined)
  const accounts = createServerAccountsService({
    sources: [options.url ? { ...source, url: () => options.url ?? null } : source],
    platform: 'darwin',
    ...(options.chatgptSignIn ? { chatgptSignIn: options.chatgptSignIn } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.codexWaitMs !== undefined ? { codexWaitMs: options.codexWaitMs } : {}),
    ...(options.codexKeyMs !== undefined ? { codexKeyMs: options.codexKeyMs } : {}),
    openUrl,
  })
  cleanups.push(() => accounts.stop())
  const view = mount(<SubscriptionsSettings />, {}, subscriptionsApi(accounts))
  return { view, accounts, openUrl }
}

async function cardOf(view: ReturnType<typeof within>, label: string): Promise<HTMLElement> {
  const title = await view.findByText(label, { selector: '.settings-row-label' })
  const card = title.closest('.subscription-account-card')
  if (!(card instanceof HTMLElement)) throw new Error(`no card for ${label}`)
  return card
}

const addsSent = (server: FakeMaruServer) =>
  server.requests.flatMap((request) =>
    request.method === 'account.add' ? [request.params as Record<string, unknown>] : [],
  )

describe('subscription accounts in Settings → Account', () => {
  it('shows every ChatGPT state the server reports', async () => {
    const server = await startServer()
    server.setAccount(chatgpt('shared', 'Shared plan', 'signed-in'))
    server.setAccount(chatgpt('unshared', 'Unshared plan', 'plan-sharing-not-granted'))
    server.setAccount(chatgpt('expired', 'Expired plan', 'needs-sign-in', 'refresh_token_expired'))
    server.setAccount(chatgpt('limited', 'Limited plan', 'usage-limit-reached'))
    server.setAccount(chatgpt('out', 'Signed-out plan', 'signed-out'))
    server.setAccount(testApiAccount('backup', 'Backup key'))
    const { view } = await settings(server)

    const shared = await cardOf(view, 'Shared plan')
    expect(within(shared).getByText('· Plan shared')).toBeTruthy()
    expect(within(shared).getByRole('button', { name: 'Sign out' })).toBeTruthy()
    const usage = within(shared).getByRole('link', { name: /^Usage on ChatGPT/ })
    expect(usage.getAttribute('href')).toBe('https://chatgpt.com/#settings/Usage')
    expect(usage.getAttribute('target')).toBe('_blank')

    const unshared = await cardOf(view, 'Unshared plan')
    expect(within(unshared).getAllByText('Plan sharing not granted').length).toBeGreaterThan(0)
    expect(
      within(unshared).getByText(
        'Sign in again and allow Maru to use your plan, or add an API key.',
      ),
    ).toBeTruthy()
    expect(within(unshared).getByRole('button', { name: 'Sign in' })).toBeTruthy()

    const expired = await cardOf(view, 'Expired plan')
    expect(within(expired).getAllByText('Needs sign-in').length).toBeGreaterThan(0)
    expect(within(expired).getByText('· refresh_token_expired')).toBeTruthy()
    expect(within(expired).getByRole('button', { name: 'Sign in' })).toBeTruthy()

    const limited = await cardOf(view, 'Limited plan')
    expect(within(limited).getAllByText('Usage limit reached').length).toBeGreaterThan(0)
    expect(within(limited).getByRole('link', { name: /^Usage on ChatGPT/ })).toBeTruthy()
    expect(within(limited).getByRole('button', { name: 'Sign out' })).toBeTruthy()

    const out = await cardOf(view, 'Signed-out plan')
    expect(within(out).getAllByText('Signed out').length).toBeGreaterThan(0)
    expect(within(out).queryByRole('link', { name: /^Usage/ })).toBeNull()
    expect(within(out).getByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(view.queryByRole('note')).toBeNull()
  })

  it('signs in to ChatGPT here: signing in, then signed in with the plan shared', async () => {
    const server = await startServer()
    server.setAccount(chatgpt('plan', 'Personal', 'signed-out'))
    const browser = browserSignIn()
    const { view } = await settings(server, { chatgptSignIn: browser.signIn })

    const card = await cardOf(view, 'Personal')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    expect((await within(card).findAllByText('Signing in…')).length).toBeGreaterThan(0)
    expect(within(card).getByText('· Finish in your browser')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(browser.calls.map((call) => call.clientId)).toEqual(['oaiapp_issued'])

    await act(async () => browser.finish())
    expect(
      await within(card).findByText('Signed in. Your plan is shared with Maru Server.'),
    ).toBeTruthy()
    expect(await within(card).findByText('· Plan shared')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(addsSent(server)).toEqual([
      {
        kind: 'chatgpt',
        id: 'plan',
        label: 'Personal',
        clientId: CREDENTIAL.clientId,
        accessToken: CREDENTIAL.accessToken,
        refreshToken: CREDENTIAL.refreshToken,
        expiresAt: CREDENTIAL.expiresAt,
        scopes: [...CREDENTIAL.scopes],
        idToken: CREDENTIAL.idToken,
      },
    ])
    expect(document.body.textContent).not.toContain(CREDENTIAL.accessToken)

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign out' }))
    })
    expect(await within(card).findByText('Signed out.')).toBeTruthy()
    expect(server.accounts()[0]?.status).toBe('signed-out')
  })

  it('cancels a ChatGPT sign-in and shows why a sign-in failed', async () => {
    const server = await startServer()
    server.setAccount(chatgpt('plan', 'Personal', 'signed-out'))
    const browser = browserSignIn()
    const { view } = await settings(server, { chatgptSignIn: browser.signIn })
    const card = await cardOf(view, 'Personal')

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    const cancel = await within(card).findByRole('button', { name: 'Cancel' })
    await act(async () => {
      fireEvent.click(cancel)
    })
    expect(await within(card).findByText('Sign-in cancelled.')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Sign in' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    await within(card).findAllByText('Signing in…')
    await act(async () =>
      browser.fail(
        Object.assign(new Error('the plan was not shared'), {
          name: 'ChatGptSignInError',
          code: 'scope',
        }),
      ),
    )
    expect(
      await within(card).findByText(
        'Plan sharing was not granted. Sign in again and allow Maru to use your plan, or add an API key.',
      ),
    ).toBeTruthy()
    expect(addsSent(server)).toEqual([])
  })

  it('adds a ChatGPT subscription with Sign in with ChatGPT', async () => {
    const server = await startServer()
    const browser = browserSignIn()
    const { view } = await settings(server, { chatgptSignIn: browser.signIn })

    const [add] = await view.findAllByRole('button', { name: 'Add subscription' })
    if (!add) throw new Error('no Add subscription button')
    fireEvent.click(add)
    await pick(view, /^Subscription kind/, /^ChatGPT subscription/)
    fireEvent.change(view.getByRole('textbox', { name: 'Subscription label' }), {
      target: { value: 'Personal' },
    })
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Sign in with ChatGPT' }))
    })
    expect(await view.findByText('Waiting for the browser…')).toBeTruthy()
    expect(browser.calls.map((call) => call.clientId)).toEqual([undefined])

    await act(async () => browser.finish())
    const card = await cardOf(view, 'Personal')
    expect(await within(card).findByText('· Plan shared')).toBeTruthy()
    expect(addsSent(server)[0]).toMatchObject({
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    expect(await view.findByRole('note')).toBeTruthy()
  })

  it('shows the Claude Code sign-in states the server reports', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    server.setAccount(claude('max', 'Claude Max', 'signed-in'))
    server.setAccount(claude('team', 'Claude Team', 'needs-sign-in'))
    const { view } = await settings(server)

    const max = await cardOf(view, 'Claude Max')
    expect(within(max).getAllByText('Signed in').length).toBeGreaterThan(0)
    expect(within(max).getByRole('button', { name: 'Sign out' })).toBeTruthy()
    const team = await cardOf(view, 'Claude Team')
    expect(within(team).getAllByText('Needs sign-in').length).toBeGreaterThan(0)
    const pro = await cardOf(view, 'Claude Pro')
    expect(within(pro).getAllByText('Signed out').length).toBeGreaterThan(0)
  })

  it.each([
    { where: 'on this computer', url: undefined, device: 'This Mac' },
    { where: 'on a remote device', url: 'wss://gpu.example.test', device: 'gpu.example.test' },
  ])(
    'signs in a Claude subscription $where with the code from the browser and shows it with no refresh',
    async ({ url, device }) => {
      const server = await startServer()
      server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
      const { view, openUrl } = await settings(server, url ? { url } : {})
      const card = await cardOf(view, 'Claude Pro')

      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
      })
      const signInUrl = 'https://claude.ai/oauth/authorize?code=true&client_id=fake&state=pro'
      await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith(signInUrl))
      expect(within(card).getAllByText('Signing in…').length).toBeGreaterThan(0)
      expect(
        within(card).getByText('Sign in to Claude in your browser, then paste the code it shows.'),
      ).toBeTruthy()
      expect(
        within(card).getByRole('link', { name: 'Open sign-in page' }).getAttribute('href'),
      ).toBe(signInUrl)
      expect(server.requests.map((request) => request.method)).toContain('account.signIn')

      const input = within(card).getByLabelText(`Sign-in code for ${device}`)
      fireEvent.change(input, { target: { value: '  good-code#fake-state  ' } })
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Submit code' }))
      })

      expect(await within(card).findByText('Signed in to Claude Code.')).toBeTruthy()
      expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
      expect(within(card).getByRole('button', { name: 'Sign out' })).toBeTruthy()
      expect(within(card).queryByLabelText(`Sign-in code for ${device}`)).toBeNull()
      const sent = server.requests.find((request) => request.method === 'account.signIn.code')
      expect(sent?.params).toEqual({ id: 'pro', code: 'good-code#fake-state' })
      expect(server.requests.some((request) => request.method === 'terminal.open')).toBe(false)
    },
  )

  it('shows a rejected code in the words Claude Code used and offers Sign in again', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    const { view } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    fireEvent.change(await within(card).findByLabelText('Sign-in code for This Mac'), {
      target: { value: 'stale-code#old-state' },
    })
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Submit code' }))
    })
    expect(
      await within(card).findByText(
        "Couldn't log in: That code wasn't accepted. Select Sign in to try again.",
      ),
    ).toBeTruthy()
    expect(within(card).getAllByText('Signed out').length).toBeGreaterThan(0)
    expect(within(card).getByRole('button', { name: 'Sign in' })).toBeTruthy()
  })

  it('refuses text that is not a sign-in code without calling the server', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    const { view } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    fireEvent.change(await within(card).findByLabelText('Sign-in code for This Mac'), {
      target: { value: 'not a code; rm -rf ~' },
    })
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Submit code' }))
    })
    expect(
      await within(card).findByText(
        'That does not look like a sign-in code. Copy the whole code from the browser.',
      ),
    ).toBeTruthy()
    expect(server.requests.some((request) => request.method === 'account.signIn.code')).toBe(false)
  })

  it('cancels an open Claude sign-in on the server', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    const { view } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    await within(card).findByLabelText('Sign-in code for This Mac')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }))
    })
    await vi.waitFor(() =>
      expect(within(card).queryByLabelText('Sign-in code for This Mac')).toBeNull(),
    )
    expect(server.requests.some((request) => request.method === 'account.signIn.cancel')).toBe(true)
    expect(server.claudeSignIns.size).toBe(0)
  })

  it('checks again when Claude Code was signed in another way', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    const { view } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Sign in' }))
    })
    const check = await within(card).findByRole('button', { name: 'Check again' })
    await act(async () => {
      fireEvent.click(check)
    })
    expect(await within(card).findByText('Claude Code is not signed in yet.')).toBeTruthy()

    server.setAccount(claude('pro', 'Claude Pro', 'needs-sign-in'))
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Check again' }))
    })
    expect(await within(card).findByText('Signed in to Claude Code.')).toBeTruthy()
    expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
  })

  it('advises a second account behind a subscription until one is added', async () => {
    const server = await startServer()
    server.setAccount(chatgpt('plan', 'Personal', 'signed-in'))
    const { view } = await settings(server)

    const note = await view.findByRole('note')
    expect(note.textContent).toContain('Add a second account behind each subscription')
    fireEvent.click(within(note).getByRole('button', { name: 'Add an API key' }))
    expect(view.getByLabelText('Subscription API key')).toBeTruthy()

    server.setAccount(testApiAccount('backup', 'Backup key'))
    await cardOf(view, 'Backup key')
    await vi.waitFor(() => expect(view.queryByRole('note')).toBeNull())
  })
})

async function settle(check: () => void): Promise<void> {
  const deadline = performance.now() + 5000
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
      await act(async () => {
        await new Promise((resolve) => setImmediate(resolve))
      })
    }
  }
}

function fakeClock() {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  })
  cleanups.push(() => {
    vi.useRealTimers()
  })
  return async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
}

const sent = (server: FakeMaruServer, method: string) =>
  server.requests.filter((request) => request.method === method).length

const button = (card: HTMLElement, name: string) =>
  within(card).getByRole<HTMLButtonElement>('button', { name })

describe('Claude sign-in when the server is slow', () => {
  it('calls account.signIn while account.test hangs and finishes with the code', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    server.hold('account.test')
    const { view, openUrl } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    const input = await within(card).findByLabelText('Sign-in code for This Mac')
    expect(sent(server, 'account.signIn')).toBe(1)
    expect(sent(server, 'account.test')).toBe(1)
    expect(openUrl).toHaveBeenCalledTimes(1)
    expect(within(card).getByText(/Waiting for code…/)).toBeTruthy()

    fireEvent.change(input, { target: { value: 'good-code#fake-state' } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit code'))
    })
    expect(await within(card).findByText('Signed in to Claude Code.')).toBeTruthy()
    expect(button(card, 'Sign out').disabled).toBe(false)
  })

  it('reads Preparing… until the URL arrives, then Waiting for code…, with elapsed seconds', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    server.hold('account.test')
    server.hold('account.signIn')
    const { view, openUrl } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')
    const advance = fakeClock()

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    await settle(() => expect(within(card).getByText('· Preparing… 0s')).toBeTruthy())
    expect(button(card, 'Cancel').disabled).toBe(false)
    await advance(4000)
    expect(within(card).getByText('· Preparing… 4s')).toBeTruthy()

    server.release('account.signIn')
    await settle(() => expect(within(card).getByText('· Waiting for code… 4s')).toBeTruthy())
    expect(within(card).getByLabelText('Sign-in code for This Mac')).toBeTruthy()
    expect(openUrl).toHaveBeenCalledTimes(1)
    await advance(2000)
    expect(within(card).getByText('· Waiting for code… 6s')).toBeTruthy()
  })

  it('cancels while preparing, sends account.signIn.cancel, and never opens a late URL', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    server.hold('account.signIn')
    const { view, openUrl } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    await within(card).findByText(/Preparing…/)
    await act(async () => {
      fireEvent.click(button(card, 'Cancel'))
    })
    await vi.waitFor(() => expect(button(card, 'Sign in').disabled).toBe(false))
    expect(sent(server, 'account.signIn.cancel')).toBe(1)

    server.release('account.signIn')
    await vi.waitFor(() => expect(sent(server, 'account.signIn.cancel')).toBe(2))
    expect(openUrl).not.toHaveBeenCalled()
    expect(within(card).queryByLabelText('Sign-in code for This Mac')).toBeNull()
    expect(server.claudeSignIns.size).toBe(0)
  })

  it('shows why the sign-in failed and retries it', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    server.failNext = 'account.signIn'
    const { view } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    expect(await within(card).findByText('account.signIn failed')).toBeTruthy()
    expect(button(card, 'Sign in').disabled).toBe(false)
    await act(async () => {
      fireEvent.click(button(card, 'Retry'))
    })
    expect(await within(card).findByLabelText('Sign-in code for This Mac')).toBeTruthy()
    expect(within(card).queryByText('account.signIn failed')).toBeNull()
    expect(sent(server, 'account.signIn')).toBe(2)
  })

  it('shows the URL and code for a device-code sign-in', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    server.signInUserCode = 'WXYZ-2345'
    const { view, openUrl } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    const code = await within(card).findByLabelText('Code for This Mac')
    expect(code.textContent).toBe('WXYZ-2345')
    expect(within(card).getByText(/Waiting for the browser…/)).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'Open browser' }).getAttribute('href')).toBe(
      'https://claude.ai/oauth/authorize?code=true&client_id=fake&state=pro',
    )
    expect(within(card).queryByLabelText('Sign-in code for This Mac')).toBeNull()
    expect(openUrl).toHaveBeenCalledTimes(1)
  })

  it('reads Couldn’t check after 15 s of a hanging test, frees the buttons, and retries', async () => {
    const server = await startServer()
    server.setAccount(testApiAccount('backup', 'Backup key', 'unknown'))
    server.hold('account.test')
    const { view } = await settings(server)
    const card = await cardOf(view, 'Backup key')
    const advance = fakeClock()

    await act(async () => {
      fireEvent.click(button(card, 'Test'))
    })
    await settle(() => expect(sent(server, 'account.test')).toBe(1))
    expect(button(card, 'Test').disabled).toBe(true)
    expect(button(card, 'Remove').disabled).toBe(true)
    await advance(14_900)
    expect(button(card, 'Test').disabled).toBe(true)
    await advance(100)

    const notice = "Couldn't check. The Maru Server did not answer in 15 seconds."
    await settle(() => expect(within(card).getByText(notice)).toBeTruthy())
    expect(within(card).getAllByText(notice)).toHaveLength(1)
    expect(button(card, 'Test').disabled).toBe(false)
    expect(button(card, 'Remove').disabled).toBe(false)
    expect(button(card, 'Retry').disabled).toBe(false)

    server.release('account.test')
    await act(async () => {
      fireEvent.click(button(card, 'Retry'))
    })
    await settle(() => expect(within(card).getByText('Account is ready.')).toBeTruthy())
    expect(within(card).queryByText(notice)).toBeNull()
  })

  it('frees Check again when the check hangs during a Claude sign-in', async () => {
    const server = await startServer()
    server.setAccount(claude('pro', 'Claude Pro', 'signed-out'))
    const { view } = await settings(server)
    const card = await cardOf(view, 'Claude Pro')
    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    await within(card).findByLabelText('Sign-in code for This Mac')
    server.hold('account.test')
    const advance = fakeClock()

    await act(async () => {
      fireEvent.click(button(card, 'Check again'))
    })
    await settle(() => expect(button(card, 'Check again').disabled).toBe(true))
    await advance(15_000)
    await settle(() =>
      expect(
        within(card).getByText("Couldn't check. The Maru Server did not answer in 15 seconds."),
      ).toBeTruthy(),
    )
    expect(button(card, 'Check again').disabled).toBe(false)
    expect(button(card, 'Submit code')).toBeTruthy()
    expect(button(card, 'Cancel').disabled).toBe(false)
  })
})

function mockClipboard() {
  const written: string[] = []
  const previous = Object.getOwnPropertyDescriptor(window, 'maru')
  Object.defineProperty(window, 'maru', {
    configurable: true,
    value: {
      clipboard: {
        writeText: vi.fn(async (text: string) => {
          written.push(text)
        }),
        readText: vi.fn(async () => written.at(-1) ?? ''),
      },
    },
  })
  cleanups.push(() => {
    if (previous) Object.defineProperty(window, 'maru', previous)
    else delete (window as { maru?: unknown }).maru
  })
  return written
}

async function startCodexServer(signedIn: boolean | null = false) {
  const server = await startServer()
  server.setPrimaryDevice('This Mac', 'dev-primary')
  server.setCodexAgent('dev-primary', signedIn)
  return server
}

describe('Codex sign-in on Maru Server', () => {
  it('shows the verification URL and user code with Copy buttons and finishes the wait loop', async () => {
    const server = await startCodexServer(false)
    server.codexVerificationUrl = 'https://auth.openai.com/codex/device'
    server.codexUserCode = 'WXYZ-9876'
    server.hold('account.signIn.wait')
    const written = mockClipboard()
    const { view, openUrl } = await settings(server)
    const card = await cardOf(view, 'Codex')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    const urlNode = await within(card).findByLabelText('Verification URL for This Mac')
    const codeNode = await within(card).findByLabelText('Code for This Mac')
    expect(urlNode.textContent).toBe('https://auth.openai.com/codex/device')
    expect(codeNode.textContent).toBe('WXYZ-9876')
    expect(within(card).getByRole('link', { name: 'Open browser' }).getAttribute('href')).toBe(
      'https://auth.openai.com/codex/device',
    )
    expect(openUrl).toHaveBeenCalledWith('https://auth.openai.com/codex/device')

    const signInCall = server.requests.find((request) => request.method === 'account.signIn')
    expect(signInCall?.params).toEqual({ id: 'dev-primary', engine: 'codex' })

    await act(async () => {
      fireEvent.click(button(card, 'Copy verification URL for This Mac'))
    })
    await act(async () => {
      fireEvent.click(button(card, 'Copy code for This Mac'))
    })
    expect(written).toEqual(['https://auth.openai.com/codex/device', 'WXYZ-9876'])

    await vi.waitFor(() => expect(sent(server, 'account.signIn.wait')).toBe(1))
    const waitCall = server.requests.find((request) => request.method === 'account.signIn.wait')
    expect(waitCall?.params).toEqual({ id: 'dev-primary', engine: 'codex' })

    server.release('account.signIn.wait')
    expect(await within(card).findByText('Signed in to Codex.')).toBeTruthy()
    await vi.waitFor(() => {
      expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
      expect(within(card).queryByRole('button', { name: 'Sign in' })).toBeNull()
    })
  })

  it('loops account.signIn.wait through pending responses until done', async () => {
    const server = await startCodexServer(false)
    server.codexWaitQueue = [{ outcome: 'pending' }, { outcome: 'pending' }, { outcome: 'ok' }]
    const { view } = await settings(server)
    const card = await cardOf(view, 'Codex')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    expect(await within(card).findByText('Signed in to Codex.')).toBeTruthy()
    expect(sent(server, 'account.signIn.wait')).toBe(3)
    await vi.waitFor(() => expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0))
  })

  it('stops the wait loop and sends account.signIn.cancel on Cancel', async () => {
    const server = await startCodexServer(false)
    server.hold('account.signIn.wait')
    const { view } = await settings(server)
    const card = await cardOf(view, 'Codex')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    await within(card).findByLabelText('Code for This Mac')
    await vi.waitFor(() => expect(sent(server, 'account.signIn.wait')).toBe(1))

    await act(async () => {
      fireEvent.click(button(card, 'Cancel'))
    })

    await vi.waitFor(() => expect(button(card, 'Sign in').disabled).toBe(false))
    expect(button(card, 'Use an API key').disabled).toBe(false)
    expect(within(card).queryByLabelText('Code for This Mac')).toBeNull()
    const cancelCall = server.requests.find((request) => request.method === 'account.signIn.cancel')
    expect(cancelCall?.params).toEqual({ id: 'dev-primary', engine: 'codex' })
    expect(server.codexSignIns.size).toBe(0)

    server.release('account.signIn.wait')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(sent(server, 'account.signIn.wait')).toBe(1)
  })

  it('shows a failed wait error with Retry and leaves every button usable', async () => {
    const server = await startCodexServer(false)
    server.codexWaitQueue = [
      { outcome: 'pending' },
      { outcome: 'failed', error: 'the sign-in timed out; start again' },
      { outcome: 'ok' },
    ]
    const { view } = await settings(server)
    const card = await cardOf(view, 'Codex')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    expect(await within(card).findByText('the sign-in timed out; start again')).toBeTruthy()
    expect(button(card, 'Sign in').disabled).toBe(false)
    expect(button(card, 'Use an API key').disabled).toBe(false)
    expect(button(card, 'Retry').disabled).toBe(false)

    await act(async () => {
      fireEvent.click(button(card, 'Retry'))
    })

    expect(await within(card).findByText('Signed in to Codex.')).toBeTruthy()
    expect(sent(server, 'account.signIn')).toBe(2)
  })

  it('times out a hanging account.signIn.wait with Retry and keeps buttons usable', async () => {
    const server = await startCodexServer(false)
    server.hold('account.signIn.wait')
    const { view } = await settings(server, { codexWaitMs: 50 })
    const card = await cardOf(view, 'Codex')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    expect(await within(card).findByText('The Maru Server did not answer in time.')).toBeTruthy()
    expect(button(card, 'Sign in').disabled).toBe(false)
    expect(button(card, 'Use an API key').disabled).toBe(false)
    expect(button(card, 'Retry').disabled).toBe(false)
    expect(sent(server, 'account.signIn.cancel')).toBe(1)
  })

  it('sends the API key once without logging or storing it and clears the field', async () => {
    const server = await startCodexServer(false)
    const logs: string[] = []
    const { view, accounts } = await settings(server, { log: (message) => logs.push(message) })
    const card = await cardOf(view, 'Codex')

    fireEvent.click(button(card, 'Use an API key'))
    const input = await within(card).findByLabelText<HTMLInputElement>('API key for This Mac')
    const secretKey = 'sk-codex-synthetic-canary-998877'
    fireEvent.change(input, { target: { value: secretKey } })

    server.codexKeyResult = {
      outcome: 'failed',
      error: `rejected ${secretKey}`,
    }
    await act(async () => {
      fireEvent.click(button(card, 'Submit key'))
    })

    expect(input.value).toBe('')
    expect(await within(card).findByText('rejected [redacted]')).toBeTruthy()
    expect(button(card, 'Retry').disabled).toBe(false)
    expect(button(card, 'Cancel').disabled).toBe(false)
    expect(button(card, 'Sign in').disabled).toBe(false)
    expect(card.textContent).not.toContain(secretKey)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(secretKey)
    expect(logs.join('\n')).not.toContain(secretKey)

    const secondSecret = 'sk-codex-synthetic-valid-112233'
    server.codexKeyResult = { outcome: 'ok' }
    fireEvent.click(button(card, 'Retry'))
    fireEvent.change(input, { target: { value: secondSecret } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit key'))
    })

    expect(await within(card).findByText('Signed in to Codex.')).toBeTruthy()
    const keyCalls = server.requests.filter((request) => request.method === 'account.signIn.key')
    expect(keyCalls).toHaveLength(2)
    expect(keyCalls[1]?.params).toEqual({
      id: 'dev-primary',
      engine: 'codex',
      apiKey: secondSecret,
    })
    expect(card.textContent).not.toContain(secondSecret)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(secondSecret)
    expect(logs.join('\n')).not.toContain(secondSecret)
    await vi.waitFor(() => expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0))
  })

  it('switches the Codex card to signed in from the agent event with no manual refresh', async () => {
    const server = await startCodexServer(false)
    const { view } = await settings(server)
    const card = await cardOf(view, 'Codex')

    expect(within(card).getAllByText('Signed out').length).toBeGreaterThan(0)
    expect(button(card, 'Sign in')).toBeTruthy()

    server.setCodexAgent('dev-primary', true)

    await vi.waitFor(() => {
      expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
      expect(within(card).queryByRole('button', { name: 'Sign in' })).toBeNull()
      expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()
    })
  })
})

async function startEngineServer(
  engine: 'copilot' | 'kiro' | 'auggie' | 'grok' | 'antigravity' | 'cursor',
  signedIn: boolean | null = false,
) {
  const server = await startServer()
  server.setPrimaryDevice('This Mac', 'dev-primary')
  server.setAgent('dev-primary', engine, signedIn)
  return server
}

describe('Copilot, Kiro and Auggie accounts on Maru Server', () => {
  it.each([
    ['copilot', 'GitHub Copilot', 'GitHub Copilot CLI'],
    ['kiro', 'Kiro', 'Kiro CLI'],
    ['auggie', 'Auggie', 'Auggie CLI'],
  ] as const)(
    'adds a %s account from Settings → Account and refreshes agents on the primary',
    async (engine, label, subtitle) => {
      const server = await startServer()
      server.setPrimaryDevice('This Mac', 'dev-primary')
      const { view } = await settings(server)

      const [add] = await view.findAllByRole('button', { name: 'Add subscription' })
      if (!add) throw new Error('no Add subscription button')
      fireEvent.click(add)
      await pick(view, /^Subscription kind/, new RegExp(`^${label}$`))
      await act(async () => {
        fireEvent.click(view.getByRole('button', { name: 'Save' }))
      })

      const card = await cardOf(view, label)
      expect(within(card).getByText(subtitle)).toBeTruthy()
      expect(within(card).getAllByText('Signed out').length).toBeGreaterThan(0)
      expect(button(card, 'Sign in')).toBeTruthy()
      expect(button(card, 'Use an API key')).toBeTruthy()
      expect(
        server.requests.some(
          (request) =>
            request.method === 'agent.list' &&
            (request.params as { device?: string; refresh?: boolean }).device === 'dev-primary' &&
            (request.params as { device?: string; refresh?: boolean }).refresh === true,
        ),
      ).toBe(true)

      server.setAgent('dev-primary', engine, true)
      await vi.waitFor(() => {
        expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
        expect(within(card).queryByRole('button', { name: 'Sign in' })).toBeNull()
        expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()
      })
    },
  )

  it.each([
    [
      'copilot',
      'GitHub Copilot',
      'https://auth.example.com/login/device',
      'ABCD-1234',
      'ghp-copilot-synthetic-canary-12345',
    ],
    [
      'kiro',
      'Kiro',
      'https://auth.example.com/device?user_code=WXYZ-5678',
      'WXYZ-5678',
      'kiro-synthetic-canary-67890',
    ],
  ] as const)(
    'runs the %s device-code sign-in, wait loop, cancel, API key rule, and agent event',
    async (engine, label, expectedUrl, expectedCode, secretKey) => {
      const server = await startEngineServer(engine, false)
      server.engineWaitQueues.set(engine, [{ outcome: 'pending' }, { outcome: 'ok' }])
      const written = mockClipboard()
      const logs: string[] = []
      const { view, openUrl, accounts } = await settings(server, {
        log: (message) => logs.push(message),
      })
      const card = await cardOf(view, label)

      server.hold('account.signIn.wait')
      await act(async () => {
        fireEvent.click(button(card, 'Sign in'))
      })

      expect(
        (await within(card).findByLabelText('Verification URL for This Mac')).textContent,
      ).toBe(expectedUrl)
      expect((await within(card).findByLabelText('Code for This Mac')).textContent).toBe(
        expectedCode,
      )
      expect(openUrl).toHaveBeenCalledWith(expectedUrl)
      expect(server.requests.find((r) => r.method === 'account.signIn')?.params).toEqual({
        id: 'dev-primary',
        engine,
      })

      await act(async () => {
        fireEvent.click(button(card, 'Copy code for This Mac'))
      })
      expect(written).toEqual([expectedCode])

      await vi.waitFor(() => expect(sent(server, 'account.signIn.wait')).toBe(1))
      await act(async () => {
        fireEvent.click(button(card, 'Cancel'))
      })
      await vi.waitFor(() => expect(button(card, 'Sign in').disabled).toBe(false))
      expect(server.requests.find((r) => r.method === 'account.signIn.cancel')?.params).toEqual({
        id: 'dev-primary',
        engine,
      })

      server.release('account.signIn.wait')
      server.engineWaitQueues.set(engine, [{ outcome: 'pending' }, { outcome: 'ok' }])
      await act(async () => {
        fireEvent.click(button(card, 'Sign in'))
      })
      expect(await within(card).findByText(`Signed in to ${label}.`)).toBeTruthy()

      fireEvent.click(button(card, 'Use an API key'))
      const input = await within(card).findByLabelText<HTMLInputElement>('API key for This Mac')
      fireEvent.change(input, { target: { value: secretKey } })
      server.engineKeyResults.set(engine, { outcome: 'failed', error: `rejected ${secretKey}` })
      await act(async () => {
        fireEvent.click(button(card, 'Submit key'))
      })
      expect(input.value).toBe('')
      expect(await within(card).findByText('rejected [redacted]')).toBeTruthy()
      expect(card.textContent).not.toContain(secretKey)
      expect(JSON.stringify(accounts.snapshot())).not.toContain(secretKey)
      expect(logs.join('\n')).not.toContain(secretKey)

      server.engineKeyResults.set(engine, { outcome: 'ok' })
      fireEvent.click(button(card, 'Retry'))
      fireEvent.change(input, { target: { value: secretKey } })
      await act(async () => {
        fireEvent.click(button(card, 'Submit key'))
      })
      expect(await within(card).findByText(`Signed in to ${label}.`)).toBeTruthy()
      const keyCalls = server.requests.filter((r) => r.method === 'account.signIn.key')
      expect(keyCalls.at(-1)?.params).toEqual({ id: 'dev-primary', engine, apiKey: secretKey })
      expect(card.textContent).not.toContain(secretKey)
      expect(JSON.stringify(accounts.snapshot())).not.toContain(secretKey)
      expect(logs.join('\n')).not.toContain(secretKey)

      server.setAgent('dev-primary', engine, true)
      await vi.waitFor(() => {
        expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
        expect(within(card).queryByRole('button', { name: 'Sign in' })).toBeNull()
        expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()
      })
    },
  )

  it('runs the Auggie pasted-JSON sign-in, keeps the session JSON route, and turns signed in from the agent event', async () => {
    const server = await startEngineServer('auggie', false)
    const written = mockClipboard()
    const logs: string[] = []
    const { view, openUrl, accounts } = await settings(server, {
      log: (message) => logs.push(message),
    })
    const card = await cardOf(view, 'Auggie')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    const link = await within(card).findByRole('link', { name: 'Open sign-in page' })
    expect(link.getAttribute('href')).toBe(server.auggieSignInUrl)
    expect(openUrl).toHaveBeenCalledWith(server.auggieSignInUrl)
    expect(
      within(card).getByText(
        'Sign in to Auggie in your browser, then paste the entire JSON response it shows.',
      ),
    ).toBeTruthy()
    expect(within(card).queryByLabelText('Sign-in command for This Mac')).toBeNull()
    expect(server.requests.find((r) => r.method === 'account.signIn')?.params).toEqual({
      id: 'dev-primary',
      engine: 'auggie',
    })

    await act(async () => {
      fireEvent.click(button(card, 'Copy sign-in URL for This Mac'))
    })
    expect(written).toEqual([server.auggieSignInUrl])

    const input = await within(card).findByLabelText<HTMLInputElement>('Sign-in code for This Mac')
    expect(input.placeholder).toBe('Paste the JSON response')
    fireEvent.change(input, { target: { value: server.auggieSignInCode } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit code'))
    })
    expect(
      await within(card).findByText(
        'That does not look like the sign-in JSON. Copy the entire JSON response from the browser.',
      ),
    ).toBeTruthy()
    expect(sent(server, 'account.signIn.code')).toBe(0)

    const wrongCode = 'test-auggie-wrong-canary-67890'
    fireEvent.change(input, { target: { value: JSON.stringify({ code: wrongCode }) } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit code'))
    })
    expect(
      await within(card).findByText(
        /Authentication failed: the code \[redacted\] was not accepted/,
      ),
    ).toBeTruthy()
    expect(card.textContent).not.toContain(wrongCode)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(wrongCode)

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    const reply = JSON.stringify(
      {
        code: server.auggieSignInCode,
        state: 's'.repeat(1800),
        tenant_url: 'https://tenant.example.com/',
      },
      null,
      2,
    )
    expect(reply.length).toBeGreaterThan(1900)
    expect(reply.length).toBeLessThanOrEqual(4096)
    const again = await within(card).findByLabelText<HTMLInputElement>('Sign-in code for This Mac')
    fireEvent.change(again, { target: { value: reply } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit code'))
    })
    expect(await within(card).findByText('Signed in to Auggie.')).toBeTruthy()
    const codeCalls = server.requests.filter((r) => r.method === 'account.signIn.code')
    expect(codeCalls.at(-1)?.params).toEqual({
      id: 'dev-primary',
      engine: 'auggie',
      code: reply.replace(/\n/g, ''),
    })
    expect(sent(server, 'account.signIn.wait')).toBe(0)
    expect(card.textContent).not.toContain(server.auggieSignInCode)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(server.auggieSignInCode)
    expect(logs.join('\n')).not.toContain(server.auggieSignInCode)

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    await within(card).findByLabelText('Sign-in code for This Mac')
    await act(async () => {
      fireEvent.click(button(card, 'Cancel'))
    })
    await vi.waitFor(() => expect(button(card, 'Sign in').disabled).toBe(false))
    expect(server.requests.find((r) => r.method === 'account.signIn.cancel')?.params).toEqual({
      id: 'dev-primary',
      engine: 'auggie',
    })
    expect(within(card).queryByText('the sign-in was cancelled')).toBeNull()

    await act(async () => {
      fireEvent.click(button(card, 'Use an API key'))
    })
    const keyInput = await within(card).findByLabelText<HTMLInputElement>('API key for This Mac')
    expect(
      within(card).getByText(
        'Paste the session JSON from a signed-in machine for Auggie on This Mac. Sent directly to the server and never stored by Maru.',
      ),
    ).toBeTruthy()
    const badSecret = 'auggie-not-json-canary-12345'
    fireEvent.change(keyInput, { target: { value: badSecret } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit key'))
    })
    expect(keyInput.value).toBe('')
    expect(
      await within(card).findByText(
        'the Auggie token is the session JSON from a signed-in machine',
      ),
    ).toBeTruthy()
    expect(card.textContent).not.toContain(badSecret)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(badSecret)
    expect(logs.join('\n')).not.toContain(badSecret)

    const sessionJson = JSON.stringify({
      accessToken: 'test-auggie-canary-98765',
      tenantURL: 'https://tenant.example.com/',
    })
    fireEvent.click(button(card, 'Retry'))
    fireEvent.change(keyInput, { target: { value: sessionJson } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit key'))
    })
    expect(await within(card).findByText('Signed in to Auggie.')).toBeTruthy()
    expect(card.textContent).not.toContain('test-auggie-canary-98765')
    expect(JSON.stringify(accounts.snapshot())).not.toContain('test-auggie-canary-98765')
    expect(logs.join('\n')).not.toContain('test-auggie-canary-98765')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    await within(card).findByLabelText('Sign-in code for This Mac')
    server.setAgent('dev-primary', 'auggie', true)
    await vi.waitFor(() => {
      expect(within(card).getAllByText('Signed in').length).toBeGreaterThan(0)
      expect(within(card).getByText('Signed in to Auggie.')).toBeTruthy()
      expect(within(card).queryByRole('button', { name: 'Sign in' })).toBeNull()
      expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()
    })
  })

  it('shows sign in on that device when the server says it cannot run a device-code engine sign-in', async () => {
    const server = await startEngineServer('copilot', false)
    server.engineSignInErrors.set('copilot', {
      code: 'unavailable',
      message:
        'GitHub Copilot signs in through Maru Server on the main device only; run copilot login on Home server',
    })
    const { view } = await settings(server)
    const card = await cardOf(view, 'GitHub Copilot')

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    expect(
      await within(card).findByText(
        /GitHub Copilot signs in through Maru Server on the main device only/,
      ),
    ).toBeTruthy()
    expect(within(card).getByText(/Sign in on that device/)).toBeTruthy()
    expect((await within(card).findByLabelText('Sign-in command for This Mac')).textContent).toBe(
      'copilot login',
    )
  })
})

describe('Grok Build and Antigravity accounts on Maru Server', () => {
  it('adds Grok Build from Settings → Account with a neutral unreported status', async () => {
    const server = await startServer()
    server.setPrimaryDevice('This Mac', 'dev-primary')
    const { view } = await settings(server)

    const [add] = await view.findAllByRole('button', { name: 'Add subscription' })
    if (!add) throw new Error('no Add subscription button')
    fireEvent.click(add)
    await pick(view, /^Subscription kind/, /^Grok Build$/)
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    const card = await cardOf(view, 'Grok Build')
    expect(within(card).getByText('Grok Build CLI')).toBeTruthy()
    expect(
      within(card).getAllByText("Sign-in status isn't reported by Grok Build").length,
    ).toBeGreaterThan(0)
    expect(within(card).queryByText('Signed in')).toBeNull()
    expect(within(card).queryByText('Signed out')).toBeNull()
    expect(button(card, 'Sign in')).toBeTruthy()
    expect(button(card, 'Use an API key')).toBeTruthy()
  })

  it('adds Antigravity from Settings → Account as signed out', async () => {
    const server = await startServer()
    server.setPrimaryDevice('This Mac', 'dev-primary')
    const { view } = await settings(server)

    const [add] = await view.findAllByRole('button', { name: 'Add subscription' })
    if (!add) throw new Error('no Add subscription button')
    fireEvent.click(add)
    await pick(view, /^Subscription kind/, /^Antigravity$/)
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    const card = await cardOf(view, 'Antigravity')
    expect(within(card).getByText('Antigravity CLI (agy)')).toBeTruthy()
    expect(within(card).queryByText(/isn't reported/)).toBeNull()
    expect(within(card).getAllByText('Signed out').length).toBeGreaterThan(0)
    expect(button(card, 'Sign in')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()
  })

  it('runs Grok Build device-code sign-in, wait loop, cancel, API key route, and keeps neutral status', async () => {
    const server = await startEngineServer('grok', null)
    server.engineWaitQueues.set('grok', [{ outcome: 'pending' }, { outcome: 'ok' }])
    const written = mockClipboard()
    const logs: string[] = []
    const { view, openUrl, accounts } = await settings(server, {
      log: (message) => logs.push(message),
    })
    const card = await cardOf(view, 'Grok Build')

    expect(
      within(card).getAllByText("Sign-in status isn't reported by Grok Build").length,
    ).toBeGreaterThan(0)
    expect(within(card).queryByText('Signed in')).toBeNull()
    expect(within(card).queryByText('Signed out')).toBeNull()

    server.hold('account.signIn.wait')
    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    const expectedUrl = 'https://accounts.x.ai/oauth2/device?user_code=ABCD-1234'
    expect((await within(card).findByLabelText('Verification URL for This Mac')).textContent).toBe(
      expectedUrl,
    )
    expect((await within(card).findByLabelText('Code for This Mac')).textContent).toBe('ABCD-1234')
    expect(within(card).queryByRole('button', { name: 'Check again' })).toBeNull()
    expect(openUrl).toHaveBeenCalledWith(expectedUrl)
    expect(server.requests.find((r) => r.method === 'account.signIn')?.params).toEqual({
      id: 'dev-primary',
      engine: 'grok',
    })

    await act(async () => {
      fireEvent.click(button(card, 'Copy code for This Mac'))
    })
    expect(written).toEqual(['ABCD-1234'])

    await vi.waitFor(() => expect(sent(server, 'account.signIn.wait')).toBe(1))
    await act(async () => {
      fireEvent.click(button(card, 'Cancel'))
    })
    await vi.waitFor(() => expect(button(card, 'Sign in').disabled).toBe(false))
    expect(server.requests.find((r) => r.method === 'account.signIn.cancel')?.params).toEqual({
      id: 'dev-primary',
      engine: 'grok',
    })
    expect(within(card).queryByText('the sign-in was cancelled')).toBeNull()

    server.release('account.signIn.wait')
    server.engineWaitQueues.set('grok', [{ outcome: 'pending' }, { outcome: 'ok' }])
    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    expect(await within(card).findByText('Signed in to Grok Build.')).toBeTruthy()
    expect(
      within(card).getAllByText("Sign-in status isn't reported by Grok Build").length,
    ).toBeGreaterThan(0)
    expect(within(card).queryByText('Signed in')).toBeNull()

    const secretKey = 'xai-grok-synthetic-canary-12345'
    fireEvent.click(button(card, 'Use an API key'))
    const input = await within(card).findByLabelText<HTMLInputElement>('API key for This Mac')
    fireEvent.change(input, { target: { value: secretKey } })
    server.engineKeyResults.set('grok', { outcome: 'failed', error: `rejected ${secretKey}` })
    await act(async () => {
      fireEvent.click(button(card, 'Submit key'))
    })
    expect(input.value).toBe('')
    expect(await within(card).findByText('rejected [redacted]')).toBeTruthy()
    expect(card.textContent).not.toContain(secretKey)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(secretKey)
    expect(logs.join('\n')).not.toContain(secretKey)

    server.engineKeyResults.set('grok', { outcome: 'ok' })
    fireEvent.click(button(card, 'Retry'))
    fireEvent.change(input, { target: { value: secretKey } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit key'))
    })
    expect(await within(card).findByText('Signed in to Grok Build.')).toBeTruthy()
    const keyCalls = server.requests.filter((r) => r.method === 'account.signIn.key')
    expect(keyCalls.at(-1)?.params).toEqual({
      id: 'dev-primary',
      engine: 'grok',
      apiKey: secretKey,
    })
    expect(card.textContent).not.toContain(secretKey)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(secretKey)
    expect(logs.join('\n')).not.toContain(secretKey)
  })

  it('runs Antigravity paste-code sign-in with a long URL, pasted landing URL, cancel, and event-driven results without wait or key', async () => {
    const server = await startEngineServer('antigravity', null)
    expect(server.antigravitySignInUrl.length).toBeGreaterThan(600)
    const written = mockClipboard()
    const logs: string[] = []
    const { view, openUrl, accounts } = await settings(server, {
      log: (message) => logs.push(message),
    })
    const card = await cardOf(view, 'Antigravity')

    expect(within(card).queryByText(/isn't reported/)).toBeNull()
    expect(within(card).getAllByText('Signed out').length).toBeGreaterThan(0)
    expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })

    const link = await within(card).findByRole('link', { name: 'Open sign-in page' })
    expect(link.getAttribute('href')).toBe(server.antigravitySignInUrl)
    expect(card.textContent).not.toContain(server.antigravitySignInUrl)
    expect(openUrl).toHaveBeenCalledWith(server.antigravitySignInUrl)
    expect(button(card, 'Check again')).toBeTruthy()

    await act(async () => {
      fireEvent.click(button(card, 'Copy sign-in URL for This Mac'))
    })
    expect(written).toEqual([server.antigravitySignInUrl])

    await act(async () => {
      fireEvent.click(button(card, 'Cancel'))
    })
    await vi.waitFor(() => expect(button(card, 'Sign in').disabled).toBe(false))
    expect(server.requests.find((r) => r.method === 'account.signIn.cancel')?.params).toEqual({
      id: 'dev-primary',
      engine: 'antigravity',
    })
    expect(within(card).queryByText('the sign-in was cancelled')).toBeNull()

    await act(async () => {
      fireEvent.click(button(card, 'Sign in'))
    })
    const input = await within(card).findByLabelText<HTMLInputElement>('Sign-in code for This Mac')
    const landingUrl = `https://antigravity.example.test/oauth/callback?code=${encodeURIComponent(server.antigravitySignInCode)}&state=${'q'.repeat(1200)}`
    expect(landingUrl.length).toBeGreaterThan(1024)
    expect(landingUrl.length).toBeLessThanOrEqual(2048)
    fireEvent.change(input, { target: { value: landingUrl } })
    await act(async () => {
      fireEvent.click(button(card, 'Submit code'))
    })

    expect((await view.findAllByText('Signed in as person@example.com')).length).toBeGreaterThan(0)
    const signedIn = await cardOf(view, 'Antigravity')
    expect(within(signedIn).queryByText('Signed in to Antigravity.')).toBeNull()
    expect(within(signedIn).queryByText(/isn't reported/)).toBeNull()
    expect(within(signedIn).queryByText('Signed out')).toBeNull()
    expect(server.requests.find((r) => r.method === 'account.signIn.code')?.params).toEqual({
      id: 'dev-primary',
      engine: 'antigravity',
      code: landingUrl,
    })
    expect(sent(server, 'account.signIn.wait')).toBe(0)
    expect(sent(server, 'account.signIn.key')).toBe(0)
    expect(signedIn.textContent).not.toContain(server.antigravitySignInCode)
    expect(JSON.stringify(accounts.snapshot())).not.toContain(server.antigravitySignInCode)
    expect(logs.join('\n')).not.toContain(server.antigravitySignInCode)

    server.emitSignIn({
      signIn: 'sgn-ext-fail',
      account: 'dev-primary',
      engine: 'antigravity',
      phase: 'failed',
      reason: 'Antigravity did not answer in time',
    })
    expect(await within(signedIn).findByText('Antigravity did not answer in time')).toBeTruthy()
    expect(button(signedIn, 'Retry')).toBeTruthy()
    expect(within(signedIn).getAllByText('Signed in as person@example.com').length).toBeGreaterThan(
      0,
    )

    server.emitSignIn({
      signIn: 'sgn-ext-done',
      account: 'dev-primary',
      engine: 'antigravity',
      phase: 'done',
    })
    await vi.waitFor(() => {
      expect(within(signedIn).queryByText('Antigravity did not answer in time')).toBeNull()
    })
    expect(within(signedIn).getAllByText('Signed in as person@example.com').length).toBeGreaterThan(
      0,
    )
    expect(within(signedIn).queryByText('Signed in to Antigravity.')).toBeNull()
  })
})

describe('Grok Build account on an older Maru Server', () => {
  it('shows a Cursor CLI agent the server still reports as the one Grok Build row', async () => {
    const server = await startEngineServer('cursor', false)
    const { view } = await settings(server)

    const card = await cardOf(view, 'Grok Build')
    expect(within(card).getByText('Grok Build CLI')).toBeTruthy()
    expect(button(card, 'Sign in')).toBeTruthy()
    expect(view.queryByText(/Cursor/)).toBeNull()

    server.setAgent('dev-primary', 'grok', null)
    await vi.waitFor(() => {
      expect(view.getAllByText('Grok Build', { selector: '.settings-row-label' })).toHaveLength(1)
    })
  })
})

describe('OpenCode and Pi accounts on Maru Server', () => {
  it.each([
    [
      'opencode',
      'OpenCode',
      'OpenCode CLI',
      "Sign-in status isn't reported by OpenCode",
      'Open a terminal on This Mac and run this command.',
      'opencode auth login',
    ],
    [
      'pi',
      'Pi',
      'Pi coding agent',
      "Sign-in status isn't reported by Pi",
      'Open a terminal on This Mac, run this command, then type /login and follow the steps.',
      'pi',
    ],
  ] as const)(
    'adds %s and shows the full on-device step instead of the server text',
    async (engine, label, subtitle, status, step, command) => {
      const server = await startServer()
      server.setPrimaryDevice('This Mac', 'dev-primary')
      const { view } = await settings(server)

      const [add] = await view.findAllByRole('button', { name: 'Add subscription' })
      if (!add) throw new Error('no Add subscription button')
      fireEvent.click(add)
      await pick(view, /^Subscription kind/, new RegExp(`^${label}$`))
      await act(async () => {
        fireEvent.click(view.getByRole('button', { name: 'Save' }))
      })

      const card = await cardOf(view, label)
      expect(within(card).getByText(subtitle)).toBeTruthy()
      expect(within(card).getAllByText(status).length).toBeGreaterThan(0)
      expect(within(card).queryByRole('button', { name: 'Use an API key' })).toBeNull()

      server.setAgent('dev-primary', engine, null)
      await act(async () => {
        fireEvent.click(button(card, 'Sign in'))
      })

      expect(await within(card).findByText(step)).toBeTruthy()
      expect(within(card).queryByText(/has no sign-in that Maru Server can run/)).toBeNull()
      expect(within(card).getByText(/Sign in on that device/)).toBeTruthy()
      expect((await within(card).findByLabelText('Sign-in command for This Mac')).textContent).toBe(
        command,
      )
      expect(
        server.requests.some(
          (request) =>
            request.method === 'account.signIn' &&
            (request.params as { engine?: string }).engine === engine,
        ),
      ).toBe(true)
    },
  )
})
