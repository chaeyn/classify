// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import type { PatchResult } from '../../shared/session-settings'
import {
  buildSubscriptionsSnapshot,
  type SubscriptionsApi,
  type SubscriptionsSnapshot,
} from '../../shared/subscriptions'
import { createServerControls, type ServerControls } from '../../main/server/controls'
import { FakeClassifyServer, SONNET, testApiAccount } from '../../main/server/fake-server'
import { createClassifyServerService } from '../../main/server/service'
import { ModelControls } from './ChatControls'
import type { BotConnection } from './connection'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'
import { useChatControls } from './useChatControls'

const KEY = 'agent:scout:main'
const LIVE: BotConnection = {
  connected: true,
  status: { kind: 'connected' },
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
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

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  server.setAccount(testApiAccount('work', 'Work key'))
  server.setModelList({
    state: 'fresh',
    account: 'work',
    models: [SONNET],
    builtIn: false,
    fetchedAt: '2026-01-02T03:04:05.000Z',
  })
  return server
}

async function openDevice(server: FakeClassifyServer): Promise<ServerControls> {
  let text: string | null = null
  const connection = createClassifyServerService({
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
  return createServerControls({
    call: (method, params) => connection.call(method, params),
    roster: () => connection.roster(),
  })
}

function Controls({ link }: { link: BotConnection }) {
  const model = useChatControls('scout', KEY, link)
  return (
    <>
      <ModelControls model={model} />
      {model.error && <p role="alert">{model.error}</p>}
    </>
  )
}

function openWindow(
  api: Partial<AssistantApi>,
  link: BotConnection = LIVE,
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
      <UiProvider container={host}>
        <Controls link={link} />
      </UiProvider>
    </AssistantContext.Provider>,
    { container: host },
  )
  return within(host)
}

function windowApi(controls: ServerControls): Partial<AssistantApi> {
  return {
    controls: (target) => controls.controls(target),
    patchSession: (sessionKey, patch) => controls.patch(sessionKey, patch),
    updateBotModel: (target, patch) => controls.updateBot(target, patch),
  }
}

async function openMenu(view: ReturnType<typeof within>, name: RegExp) {
  await view.findByRole('button', { name })
  await vi.waitFor(
    async () => {
      if (screen.queryByRole('menu')) return
      const trigger = view.getByRole('button', { name })
      await act(async () => {
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
      })
      expect(screen.getByRole('menu')).toBeTruthy()
    },
    { timeout: 3000 },
  )
  return screen.findByRole('menu')
}

async function pick(view: ReturnType<typeof within>, name: RegExp, item: string) {
  await openMenu(view, name)
  const option = await screen.findByRole('menuitemradio', { name: new RegExp(`^${item}`) })
  await act(async () => {
    fireEvent.click(option)
  })
}

const settingsSent = (server: FakeClassifyServer) =>
  server.requests.flatMap((request) =>
    request.method === 'conversation.settings' ? [request.params] : [],
  )

describe('composer controls for a Classify Server bot', () => {
  it('shows a short ChatGPT heading alongside other accounts', async () => {
    const server = await startServer()
    server.setAccount({
      kind: 'chatgpt',
      id: 'plan',
      label: 'ChatGPT',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      clientId: 'oaiapp_test',
    })
    server.setAccount({
      kind: 'subscription',
      id: 'claude',
      label: 'Claude Pro',
      engine: 'claude',
      status: 'signed-out',
      skipUntil: null,
      error: null,
    })
    const model = (id: string, label: string) => ({ ...SONNET, id, label, efforts: [] })
    server.setModelList({
      state: 'fresh',
      account: 'plan',
      models: [model('gpt-5', 'GPT-5')],
      builtIn: true,
      fetchedAt: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'claude',
      models: [model('claude-opus', 'Claude Opus')],
      builtIn: false,
      fetchedAt: null,
    })
    const view = openWindow(windowApi(await openDevice(server)))

    const menu = await openMenu(view, /^Model and effort: Opus 5.6/)
    const order = [...menu.querySelectorAll('.menu-group-label, .menu-item-title')].map(
      (node) => node.textContent,
    )
    expect(order).toEqual([
      'Claude Opus 5.6',
      'ChatGPT',
      'GPT-5',
      'Claude',
      'Claude Opus',
      'Work key',
      'Claude Sonnet',
      'Effort',
      'Default',
      'Off',
      'Low',
      'Medium',
      'High',
      'Ultra',
      'Scope',
      'Check again',
    ])
    const opus = within(menu).getByRole('menuitemradio', {
      name: 'Claude Opus, Claude',
    })
    const gpt = within(menu).getByRole('menuitemradio', { name: 'GPT-5, ChatGPT' })
    expect(within(menu).getByText('ChatGPT').querySelector('.provider-mark')).toBeTruthy()
    expect(gpt.querySelector('.provider-mark[aria-hidden="true"]')).toBeTruthy()
    expect(within(menu).getByText('Claude').querySelector('.provider-mark')).toBeTruthy()
    expect(gpt.querySelector('.provider-mark path')?.getAttribute('d')).toContain('M22.2819 9.8211')
    expect(opus.querySelector('.provider-mark path')?.getAttribute('d')).toContain(
      'm4.7144 15.9555',
    )
    expect(opus.getAttribute('aria-disabled')).toBe('true')
    expect(opus.textContent).not.toContain('Claude Pro: signed out')
    expect(menu.querySelectorAll('.model-group-reason')).toHaveLength(1)
    expect(menu.querySelector('.model-group-reason')?.textContent).toBe('Claude Pro: signed out')
    await act(async () => {
      fireEvent.click(gpt)
    })
    await vi.waitFor(() =>
      expect(settingsSent(server).at(-1)).toMatchObject({
        model: { model: 'gpt-5' },
      }),
    )
  })

  it('lists Opus 5.5 once under Claude when Antigravity and a gateway also serve it', async () => {
    const server = await startServer()
    const model = (id: string, label: string) => ({
      ...SONNET,
      id,
      label,
      name: label,
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    server.setAccount({
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'engine:antigravity',
      models: [
        model('gemini-3-pro', 'Gemini 3 Pro'),
        model('claude-opus-5-5', 'Claude Opus 5.5'),
        model('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
        model('gemini-3-flash', 'Gemini 3 Flash'),
        model('gemini-4-neon', 'Gemini 4 Neon'),
      ],
      builtIn: false,
      fetchedAt: null,
    })
    for (const id of ['claude', 'claude-2', 'claude-3']) {
      server.setAccount({
        kind: 'subscription',
        id,
        label: 'Claude',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      })
      server.setModelList({
        state: 'fresh',
        account: id,
        models: [
          model('claude-fable-5-2', 'Claude Fable 5.2'),
          model('claude-opus-5-5', 'Claude Opus 5.5'),
          model('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
          model('claude-haiku-5-5', 'Claude Haiku 5.5'),
          model('claude-opus-5', 'Claude Opus 5'),
          model('claude-sonnet-5', 'Claude Sonnet 5'),
        ],
        builtIn: false,
        fetchedAt: null,
      })
    }
    server.setAccount({
      kind: 'api-key',
      id: 'opengateway',
      label: 'OpenGateway',
      provider: 'anthropic',
      baseUrl: 'https://gateway.example.com',
      status: 'ok',
      skipUntil: null,
      error: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'opengateway',
      models: [
        model('claude-opus-5-5', 'Claude Opus 5.5'),
        model('deepseek/deepseek-v4.1-flash-eco', 'DeepSeek V4.1 Flash Eco'),
      ],
      builtIn: false,
      fetchedAt: null,
    })
    const view = openWindow(windowApi(await openDevice(server)))

    const menu = await openMenu(view, /^Model and effort: Opus 5.6/)
    const order = [...menu.querySelectorAll('.menu-group-label, .menu-item-title')].map(
      (node) => node.textContent,
    )
    expect(order.slice(0, 16)).toEqual([
      'Claude Opus 5.6',
      'Antigravity',
      'Gemini 3 Pro',
      'Gemini 3 Flash',
      'Gemini 4 Neon',
      'Claude',
      'Claude Fable 5.2',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
      'Claude Haiku 5.5',
      'Claude Opus 5',
      'Claude Sonnet 5',
      'Work key',
      'Claude Sonnet',
      'OpenGateway',
      'DeepSeek V4.1 Flash Eco',
    ])
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Claude Opus 5.5, Claude' }),
    ).toBeTruthy()
    expect(
      within(menu).queryByRole('menuitemradio', { name: 'Claude Opus 5.5, Antigravity' }),
    ).toBeNull()
  })

  it('lists Opus 5.5 and Sonnet 5.5 under Anthropic when Claude subscriptions are absent', async () => {
    const server = await startServer()
    server.removeAccount('work')
    const model = (id: string, label: string) => ({
      ...SONNET,
      id,
      label,
      name: label,
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    server.setAccount({
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'engine:antigravity',
      models: [
        model('gemini-3-pro', 'Gemini 3 Pro'),
        model('claude-opus-5-5', 'Claude Opus 5.5'),
        model('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
        model('gemini-3-flash', 'Gemini 3 Flash'),
      ],
      builtIn: false,
      fetchedAt: null,
    })
    server.setAccount({
      kind: 'api-key',
      id: 'anthropic',
      label: 'Anthropic',
      provider: 'anthropic',
      baseUrl: null,
      status: 'ok',
      skipUntil: null,
      error: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'anthropic',
      models: [
        model('claude-opus-5-5', 'Claude Opus 5.5'),
        model('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
      ],
      builtIn: false,
      fetchedAt: null,
    })
    const view = openWindow(windowApi(await openDevice(server)))

    const menu = await openMenu(view, /^Model and effort: Opus 5.6/)
    const order = [...menu.querySelectorAll('.menu-group-label, .menu-item-title')].map(
      (node) => node.textContent,
    )
    expect(order.slice(0, order.indexOf('Effort'))).toEqual([
      'Claude Opus 5.6',
      'Antigravity',
      'Gemini 3 Pro',
      'Gemini 3 Flash',
      'Anthropic',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
    ])
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Claude Opus 5.5, Anthropic' }),
    ).toBeTruthy()
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Claude Sonnet 5.5, Anthropic' }),
    ).toBeTruthy()
    expect(
      within(menu).queryByRole('menuitemradio', { name: 'Claude Opus 5.5, Antigravity' }),
    ).toBeNull()
    expect(
      within(menu).queryByRole('menuitemradio', { name: 'Claude Sonnet 5.5, Antigravity' }),
    ).toBeNull()
  })

  it('switches the chat’s model and shows Switching while the server answers', async () => {
    const server = await startServer()
    const controls = await openDevice(server)
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    const view = openWindow({
      ...windowApi(controls),
      patchSession: async (sessionKey, patch) => {
        await held
        return controls.patch(sessionKey, patch)
      },
    })

    await pick(view, /^Model and effort: Sonnet/, 'Claude Sonnet')

    expect(
      await view.findByRole('button', { name: 'Model and effort: Sonnet Low. Switching model…' }),
    ).toBeTruthy()
    await act(async () => release())
    expect(await view.findByRole('button', { name: 'Model and effort: Sonnet Low' })).toBeTruthy()
    expect(settingsSent(server)).toEqual([
      {
        conversation: 'scout-main',
        key: expect.any(String) as string,
        model: { model: 'claude-sonnet' },
      },
    ])

    await pick(view, /^Model and effort:/, 'High')
    expect(await view.findByRole('button', { name: 'Model and effort: Sonnet High' })).toBeTruthy()
    expect(server.conversation('scout-main').effort).toBe('high')
  })

  it('selects Ultra and sends the existing max effort', async () => {
    const server = await startServer()
    server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [{ ...SONNET, efforts: [...SONNET.efforts, 'max'] }],
      builtIn: false,
      fetchedAt: null,
    })
    const view = openWindow(windowApi(await openDevice(server)))
    const menu = await openMenu(view, /^Model and effort: Sonnet/)
    const ultra = within(menu).getByRole('menuitemradio', { name: 'Ultra' })
    expect(ultra.getAttribute('data-effort')).toBe('max')
    await act(async () => fireEvent.click(ultra))
    const trigger = await view.findByRole('button', { name: 'Model and effort: Sonnet Ultra' })
    expect(within(trigger).getByText('Ultra').getAttribute('data-effort')).toBe('max')
    expect(server.conversation('scout-main').effort).toBe('max')
  })

  it('shows a failed list with one Check again action, which refreshes the list on the server', async () => {
    const server = await startServer()
    server.setModelList({
      state: 'failed',
      account: 'work',
      models: [],
      builtIn: false,
      fetchedAt: null,
      error: 'HTTP 401',
    })
    server.onModelRefresh = () =>
      server.setModelList({
        state: 'fresh',
        account: 'work',
        models: [SONNET],
        builtIn: false,
        fetchedAt: '2026-01-02T03:05:00.000Z',
      })
    const view = openWindow(windowApi(await openDevice(server)))

    const menu = await openMenu(view, /^Model and effort: Opus 5.6/)
    expect(within(menu).getByRole('status').textContent).toBe(
      'Couldn’t load models. Work key: HTTP 401',
    )
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Sonnet/ })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: 'Retry' })).toBeNull()
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Check again' }))
    })

    await vi.waitFor(() =>
      expect(server.requests.some((request) => request.method === 'model.refresh')).toBe(true),
    )
    const again = screen.getByRole('menu')
    expect(await within(again).findByRole('menuitemradio', { name: /^Claude Sonnet/ })).toBeTruthy()
    expect(within(again).queryByRole('status')).toBeNull()
  })

  it('keeps a stale list usable and says it may be out of date', async () => {
    const server = await startServer()
    server.setModelList({
      state: 'stale',
      account: 'work',
      models: [SONNET],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
      reason: 'the provider did not answer',
    })
    const view = openWindow(windowApi(await openDevice(server)))

    const menu = await openMenu(view, /^Model and effort: Sonnet/)
    expect(within(menu).getByRole('status').textContent).toBe(
      'Work key may be out of date: the provider did not answer',
    )
    expect(within(menu).getByRole('menuitem', { name: 'Check again' })).toBeTruthy()
    expect(within(menu).queryByRole('menuitem', { name: 'Retry' })).toBeNull()
    expect(within(menu).getByRole('menuitemradio', { name: /^Claude Sonnet/ })).toBeTruthy()
  })

  it('does not offer a permission picker on a server chat', async () => {
    const server = await startServer()
    const view = openWindow(windowApi(await openDevice(server)))

    await view.findByRole('button', { name: /^Model and effort:/ })
    expect(view.queryByRole('button', { name: /^Permissions:/ })).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(settingsSent(server)).toEqual([])
  })

  it('shows the server’s refusal and keeps the chat’s model', async () => {
    const server = await startServer()
    const controls = await openDevice(server)
    const view = openWindow({
      ...windowApi(controls),
      patchSession: async (): Promise<PatchResult> => ({ ok: false, error: 'busy' }),
    })

    await pick(view, /^Model and effort: Sonnet/, 'Claude Sonnet')

    expect((await view.findByRole('alert')).textContent).toBe('Could not change this chat: busy')
    expect(await view.findByRole('button', { name: /^Model and effort: Sonnet/ })).toBeTruthy()
  })

  it('turns the controls off while Classify Server is not connected', async () => {
    const view = openWindow(
      { controls: () => Promise.reject(new Error('offline')) },
      { connected: false, status: { kind: 'off' } },
    )
    expect(
      await view.findByRole('button', {
        name: 'Model and effort: Opus 5.6 Medium. Connect to Classify Server to change this.',
      }),
    ).toBeTruthy()
  })

  it('drops a removed Claude account from the picker when accounts change', async () => {
    const server = await startServer()
    server.setAccount({
      kind: 'subscription',
      id: 'claude-old',
      label: 'old@example.com',
      engine: 'claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    server.setModelList({
      state: 'fresh',
      account: 'claude-old',
      models: [{ ...SONNET, id: 'claude-opus', label: 'Claude Opus', efforts: [] }],
      builtIn: false,
      fetchedAt: null,
    })
    const controls = await openDevice(server)
    let snapshot: SubscriptionsSnapshot = buildSubscriptionsSnapshot(
      [{ serverId: 'primary', deviceName: 'Home', url: server.url, connected: true }],
      [
        {
          serverId: 'primary',
          deviceName: 'Home',
          account: testApiAccount('work', 'Work key'),
        },
        {
          serverId: 'primary',
          deviceName: 'Home',
          account: {
            kind: 'subscription',
            id: 'claude-old',
            label: 'old@example.com',
            engine: 'claude',
            status: 'signed-in',
            skipUntil: null,
            error: null,
          },
        },
      ],
      [],
      [],
    )
    const listeners = new Set<(next: SubscriptionsSnapshot) => void>()
    const subscriptions = {
      snapshot: async () => snapshot,
      onChange: (listener: (next: SubscriptionsSnapshot) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    } as unknown as SubscriptionsApi
    const view = openWindow(windowApi(controls), LIVE, subscriptions)

    await view.findByRole('button', { name: /^Model and effort: Opus/ })
    server.removeAccount('claude-old')
    snapshot = buildSubscriptionsSnapshot(
      [{ serverId: 'primary', deviceName: 'Home', url: server.url, connected: true }],
      [
        {
          serverId: 'primary',
          deviceName: 'Home',
          account: testApiAccount('work', 'Work key'),
        },
      ],
      [],
      [],
    )
    await act(async () => {
      for (const listener of listeners) listener(snapshot)
    })

    const menu = await openMenu(view, /^Model and effort: Sonnet/)
    expect(within(menu).queryByText('Claude subscription · old@example.com')).toBeNull()
    expect(within(menu).getByRole('menuitemradio', { name: /^Claude Sonnet/ })).toBeTruthy()
  })

  it('updates the bot chain head under This bot and keeps its fallback tail and effort', async () => {
    const server = await startServer()
    const model = (id: string, label: string) => ({
      ...SONNET,
      id,
      label,
      name: label,
      efforts: ['low', 'medium', 'high'],
    })
    server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [model('claude-sonnet', 'Claude Sonnet'), model('claude-opus', 'Claude Opus')],
      builtIn: false,
      fetchedAt: null,
    })
    server.updateBot('scout', {
      chain: [
        { account: 'work', model: 'claude-sonnet' },
        { account: 'work', model: 'claude-haiku' },
      ],
      effort: 'low',
    })
    const view = openWindow(windowApi(await openDevice(server)))
    const menu = await openMenu(view, /^Model and effort: Sonnet Low/)
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'This bot' }))
    })
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Claude Opus, Work key' }))
    })

    await vi.waitFor(() =>
      expect(server.requests.find((request) => request.method === 'bot.update')?.params).toEqual({
        id: 'scout',
        key: expect.any(String) as string,
        chain: [{ model: 'claude-opus' }, { account: 'work', model: 'claude-haiku' }],
      }),
    )
    expect(server.bots()[0]?.effort).toBe('low')
    expect(await view.findByRole('button', { name: 'Model and effort: Opus Low' })).toBeTruthy()
  })

  it('confirms switching a tier bot to a direct model and clears the tier', async () => {
    const server = await startServer()
    server.updateBot('scout', { tier: 'standard', effort: 'low' })
    const view = openWindow(windowApi(await openDevice(server)))
    const menu = await openMenu(view, /^Model and effort: Sonnet Low/)
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'This bot' }))
    })
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Claude Sonnet, Work key' }))
    })

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/Standard task tier/)).toBeTruthy()
    expect(server.requests.some((request) => request.method === 'bot.update')).toBe(false)
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Switch model' }))
    })

    await vi.waitFor(() =>
      expect(server.requests.find((request) => request.method === 'bot.update')?.params).toEqual({
        id: 'scout',
        key: expect.any(String) as string,
        chain: [{ model: 'claude-sonnet' }],
      }),
    )
    await vi.waitFor(() => expect(server.bots()[0]?.tier).toBeUndefined())
  })

  it('checks models again from the menu and reloads the list', async () => {
    const server = await startServer()
    server.setModelList({
      state: 'failed',
      account: 'work',
      models: [],
      builtIn: false,
      fetchedAt: null,
      error: 'HTTP 401',
    })
    server.onModelRefresh = () =>
      server.setModelList({
        state: 'fresh',
        account: 'work',
        models: [SONNET],
        builtIn: false,
        fetchedAt: '2026-01-02T03:08:00.000Z',
      })
    server.hold('model.refresh')
    const view = openWindow(windowApi(await openDevice(server)))
    const menu = await openMenu(view, /^Model and effort: Opus 5.6/)
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Check again' }))
    })
    expect(within(menu).getByText('Checking models…')).toBeTruthy()
    expect(
      within(menu).getByRole('menuitem', { name: 'Check again' }).getAttribute('aria-disabled'),
    ).toBe('true')

    server.release('model.refresh')
    await vi.waitFor(() =>
      expect(
        within(screen.getByRole('menu')).getByRole('menuitemradio', {
          name: /^Claude Sonnet/,
        }),
      ).toBeTruthy(),
    )
    expect(within(screen.getByRole('menu')).queryByRole('status')).toBeNull()
    expect(server.requests.some((request) => request.method === 'model.refresh')).toBe(true)
  })

  it('keeps legacy server models under More models', async () => {
    const server = await startServer()
    server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [
        SONNET,
        {
          ...SONNET,
          id: 'claude-old',
          label: 'Claude Old',
          name: 'Claude Old',
          efforts: [],
          status: 'legacy',
        },
      ],
      builtIn: false,
      fetchedAt: null,
    })
    const view = openWindow(windowApi(await openDevice(server)))
    const menu = await openMenu(view, /^Model and effort: Opus 5.6/)
    expect(within(menu).queryByRole('menuitemradio', { name: /^Claude Old/ })).toBeNull()
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'More models' }))
    })
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Claude Old, Legacy, Work key' }),
    ).toBeTruthy()
  })
})
