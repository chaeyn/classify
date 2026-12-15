// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { maruServerAccountSource } from '../../main/server/accounts'
import { FakeMaruServer } from '../../main/server/fake-server'
import { createMaruServerService } from '../../main/server/service'
import { createServerSettingsService, type ServerSettingsService } from '../../main/server/settings'
import { botAppearanceStore } from './botAppearance'
import { AssistantContext } from './context'
import { EditBotDialog } from './EditBotDialog'
import { ServerDefaults } from './ServerDefaults'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  Reflect.deleteProperty(window, 'maru')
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
  const server = await FakeMaruServer.start()
  cleanups.push(() => server.close())
  return server
}

async function openDevice(server: FakeMaruServer): Promise<ServerSettingsService> {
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
  const settings = createServerSettingsService({ source: maruServerAccountSource(connection) })
  cleanups.push(() => {
    settings.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(settings.snapshot().state).toBe('ready'))
  return settings
}

function windowApi(service: ServerSettingsService): ServerSettingsApi {
  return {
    snapshot: async () => service.snapshot(),
    update: (patch) => service.update(patch),
    updateBot: (edit) => service.updateBot(edit),
    readProfile: () => service.readProfile(),
    writeProfile: (input) => service.writeProfile(input),
    resetReplyStyle: () => service.resetReplyStyle(),
    onChange: (listener) => service.onChange(listener),
  }
}

function openWindow(api: ServerSettingsApi, children: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  render(
    <AssistantContext.Provider
      value={{
        store: createAssistantStore({} as AssistantApi),
        platform: 'darwin',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
        serverSettings: api,
      }}
    >
      <UiProvider container={host}>{children}</UiProvider>
    </AssistantContext.Provider>,
    { container: host },
  )
  return within(host)
}

async function choose(view: ReturnType<typeof within>, menu: RegExp, item: string) {
  const trigger = await view.findByRole('button', { name: menu })
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  })
  const option = await screen.findByRole('menuitemradio', { name: new RegExp(`^${item}`) })
  await act(async () => {
    fireEvent.click(option)
  })
}

const helper: Agent = {
  id: 'helper',
  name: 'Helper',
  emoji: '🤖',
  title: 'Helper',
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
}

describe('Settings → General on Maru Server', () => {
  it('shows a default saved in one window in a second window', async () => {
    const server = await startServer()
    const first = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)
    const second = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)

    expect(second.queryByRole('button', { name: /^Server default permissions/ })).toBeNull()

    await choose(first, /^Server default reasoning effort/, 'High')

    expect(
      await second.findByRole('button', { name: 'Server default reasoning effort: High' }),
    ).toBeTruthy()
    expect(server.settings()).toMatchObject({ effort: 'high' })
  })

  it('turns resume after a restart off on the server', async () => {
    const server = await startServer()
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)
    await view.findByRole('button', { name: /^Server default reasoning effort/ })
    const toggle = await view.findByRole('switch', { name: 'Resume after a restart' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      fireEvent.click(toggle)
    })
    expect(server.settings()).toMatchObject({ resume: false })
    await vi.waitFor(() =>
      expect(
        view.getByRole('switch', { name: 'Resume after a restart' }).getAttribute('aria-checked'),
      ).toBe('false'),
    )
  })

  it('turns reply suggestions off on the server', async () => {
    const server = await startServer()
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)
    await view.findByRole('button', { name: /^Server default reasoning effort/ })
    const toggle = await view.findByRole('switch', { name: 'Reply suggestions' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(
      view.getByText('After a bot answers, suggest your next message. Uses the Fast model.'),
    ).toBeTruthy()
    await act(async () => {
      fireEvent.click(toggle)
    })
    expect(server.settings()).toMatchObject({ replySuggest: false })
    expect(
      (await view.findByRole('switch', { name: 'Reply suggestions' })).getAttribute('aria-checked'),
    ).toBe('false')
  })

  it('shows the writing style summary and resets it on the server', async () => {
    const server = await startServer()
    server.setSettings({
      replyStyle: {
        text: 'Short, casual Korean. Often says ㄱㄱ.',
        builtAt: '2026-01-02T03:04:05.000Z',
        fromCount: 54,
      },
    })
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)
    await view.findByRole('switch', { name: 'Reply suggestions' })
    expect(await view.findByText('Short, casual Korean. Often says ㄱㄱ.')).toBeTruthy()
    expect(view.getByText(/^Built .+ from 54 messages$/)).toBeTruthy()
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Reset' }))
    })
    expect(await view.findByText('Not built yet')).toBeTruthy()
    expect(server.settings().replyStyle).toBeNull()
    expect(
      server.requests.some((request) => request.method === 'conversation.suggestReply.reset'),
    ).toBe(true)
  })

  it('shows the update notice in place of the reply suggestions switch on an old server', async () => {
    const server = await startServer()
    const current = {
      reach: { kind: 'address' as const, url: 'wss://maru.example.com' },
      status: { kind: 'connected' as const, features: ['hello'] },
    }
    Object.defineProperty(window, 'maru', {
      value: {
        connection: {
          maruServer: {
            get: async () => current,
            onChange: () => () => undefined,
          },
        },
      },
      configurable: true,
      writable: true,
    })
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)
    expect(
      await view.findByText('This needs a newer Maru Server. Update Maru Server.'),
    ).toBeTruthy()
    expect(view.queryByRole('switch', { name: 'Reply suggestions' })).toBeNull()
    expect(view.queryByText('Your writing style')).toBeNull()
  })

  it('does not offer a server permission picker', async () => {
    const server = await startServer()
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)

    await view.findByRole('button', { name: /^Server default reasoning effort/ })
    expect(view.queryByRole('button', { name: /^Server default permissions/ })).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(server.requests.some((request) => request.method === 'settings.update')).toBe(false)
  })

  it('shows nothing when no server is paired', () => {
    const api: ServerSettingsApi = {
      snapshot: async () => ({ state: 'off' }),
      update: vi.fn(),
      updateBot: vi.fn(),
      readProfile: vi.fn(),
      writeProfile: vi.fn(),
      resetReplyStyle: vi.fn(),
      onChange: () => () => undefined,
    }
    const view = openWindow(api, <ServerDefaults />)
    expect(view.queryByText('Maru Server bots')).toBeNull()
  })
})

describe('Edit bot on Maru Server', () => {
  it('saves a server bot through bot.update', async () => {
    const server = await startServer()
    server.createBot('helper', 'Helper')
    const onClose = vi.fn()
    const clearPrefs = vi.spyOn(botAppearanceStore, 'set')
    const view = openWindow(
      windowApi(await openDevice(server)),
      <EditBotDialog agent={helper} onClose={onClose} />,
    )

    fireEvent.change(view.getByRole('textbox', { name: 'Display name' }), {
      target: { value: 'Researcher' },
    })
    fireEvent.click(view.getByRole('radio', { name: 'Gem' }))
    fireEvent.click(view.getByRole('radio', { name: 'Lavender' }))
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const update = server.requests.find((request) => request.method === 'bot.update')
    expect(update?.params).toEqual({
      id: 'helper',
      key: expect.any(String),
      name: 'Researcher',
      appearance: { avatar: 'gem', color: '#C7A7F5' },
    })
    expect(server.bots()[0]).toMatchObject({
      name: 'Researcher',
      appearance: { avatar: 'gem', color: '#C7A7F5' },
    })
    expect(clearPrefs).toHaveBeenCalledWith('helper', null)
    expect(server.requests.some((request) => request.method === 'prefs.appearance.set')).toBe(false)
  })

  it('keeps the dialog open and shows the error when bot.update fails', async () => {
    const server = await startServer()
    server.createBot('helper', 'Helper')
    const onClose = vi.fn()
    const view = openWindow(
      windowApi(await openDevice(server)),
      <EditBotDialog agent={helper} onClose={onClose} />,
    )
    server.failNext = 'bot.update'

    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    expect((await view.findByRole('alert')).textContent).toContain('bot.update failed')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps the local path when no server settings are passed', async () => {
    const onClose = vi.fn()
    const setAppearance = vi.spyOn(botAppearanceStore, 'set')
    const chief: Agent = { ...helper, id: 'chief', name: 'Chief' }
    const host = document.createElement('div')
    document.body.append(host)
    render(
      <AssistantContext.Provider
        value={{
          store: createAssistantStore({} as AssistantApi),
          platform: 'darwin',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
          serverSettings: null,
        }}
      >
        <UiProvider container={host}>
          <EditBotDialog agent={chief} onClose={onClose} />
        </UiProvider>
      </AssistantContext.Provider>,
      { container: host },
    )
    const view = within(host)

    fireEvent.click(view.getByRole('radio', { name: 'Gem' }))
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Save' }))
    })

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(setAppearance).toHaveBeenCalledWith(
      'chief',
      expect.objectContaining({ avatarId: 'gem' }),
    )
  })
})
