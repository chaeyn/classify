// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { classifyServerAccountSource } from '../../main/server/accounts'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { createClassifyServerService } from '../../main/server/service'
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
  Reflect.deleteProperty(window, 'classify')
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
  return server
}

async function openDevice(server: FakeClassifyServer): Promise<ServerSettingsService> {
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
  const settings = createServerSettingsService({ source: classifyServerAccountSource(connection) })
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

describe('Settings → General on Classify Server', () => {
  it('turns reply suggestions off on the server', async () => {
    const server = await startServer()
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)
    const toggle = await view.findByRole('switch', { name: 'Reply suggestions' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(
      view.getByText('After a bot answers, suggest your next message. Uses the Fast model.'),
    ).toBeTruthy()
    await act(async () => {
      fireEvent.click(toggle)
    })
    await vi.waitFor(() => {
      expect(server.settings()).toMatchObject({ replySuggest: false })
      expect(
        view.getByRole('switch', { name: 'Reply suggestions' }).getAttribute('aria-checked'),
      ).toBe('false')
    })
  })

  it('shows the update notice in place of the reply suggestions switch on an old server', async () => {
    const server = await startServer()
    const current = {
      reach: { kind: 'address' as const, url: 'wss://classify.example.com' },
      status: { kind: 'connected' as const, features: ['hello'] },
    }
    Object.defineProperty(window, 'classify', {
      value: {
        connection: {
          classifyServer: {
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
      await view.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(view.queryByRole('switch', { name: 'Reply suggestions' })).toBeNull()
  })

  it('does not offer the removed account defaults', async () => {
    const server = await startServer()
    const view = openWindow(windowApi(await openDevice(server)), <ServerDefaults />)

    await view.findByRole('switch', { name: 'Reply suggestions' })
    expect(view.queryByRole('button', { name: /^Server default/ })).toBeNull()
    expect(view.queryByRole('switch', { name: 'Resume after a restart' })).toBeNull()
    expect(view.queryByText('Your writing style')).toBeNull()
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
    expect(view.queryByText('Classify Server bots')).toBeNull()
  })
})

describe('Edit bot on Classify Server', () => {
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
