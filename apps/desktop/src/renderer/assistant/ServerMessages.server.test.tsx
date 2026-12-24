// @vitest-environment jsdom
import { testDevice } from '../../main/server/test-device'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex, AssistantPush } from '../../shared/assistant'
import { createServerAssistant } from '../../main/server/assistant'
import { connectClassifyServer } from '../../main/server/client'
import { createServerControls } from '../../main/server/controls'
import { FakeClassifyServer, SONNET, testApiAccount } from '../../main/server/fake-server'
import { AssistantApp } from './AssistantPanel'

const KEY = 'agent:scout:main'
const CONVERSATION = 'scout-main'

const cleanups: (() => Promise<void> | void)[] = []
beforeEach(async () => {
  const { resetToasts } = await import('./toasts')
  resetToasts()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(async () => {
  cleanup()
  for (const step of cleanups.splice(0).reverse()) await step()
})

const index: AssistantIndex = {
  agents: [
    {
      id: 'scout',
      name: 'Scout',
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
      key: KEY,
      agentId: 'scout',
      title: 'Scout',
      preview: '',
      updatedAt: Date.now(),
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
  serverPaired: true,
  server: { kind: 'connected' },
}

function twoTurns(server: FakeClassifyServer) {
  server.userMessage(CONVERSATION, 'q-1', 'Plan my week')
  server.reply('turn-q-1', 'Here is the plan.')
  server.userMessage(CONVERSATION, 'q-2', 'Block Tuesday')
  server.reply('turn-q-2', 'Blocked Tuesday.')
}

async function serverPanel(seed = twoTurns, shown = 'Blocked Tuesday.') {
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
  seed(server)
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const listeners = new Set<(push: AssistantPush) => void>()
  let chat: ReturnType<typeof createServerAssistant> | null = null
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    onEvent: (frame) => chat?.apply(frame),
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => {
      for (const listener of listeners) listener(push)
    },
  })
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(1))
  const serverChat = chat
  const controls = createServerControls({
    call: (method, params) => client.call(method, params),
    roster: () => client.roster(),
  })
  const api = {
    snapshot: async () => ({ index, runs: [], subagents: [] }),
    openSession: (sessionKey: string | null) =>
      sessionKey ? serverChat.openSession(sessionKey) : Promise.resolve([]),
    readSession: (sessionKey: string) => serverChat.openSession(sessionKey),
    send: (input) => serverChat.send(input),
    abort: (sessionKey: string) => serverChat.abort(sessionKey),
    queue: (sessionKey, action) => serverChat.queue(sessionKey, action),
    react: (input) => serverChat.react(input),
    listReactions: async (sessionKey: string) => serverChat.reactions(sessionKey),
    retryTurn: (sessionKey: string, turnId: string) => serverChat.retry(sessionKey, turnId),
    controls: (target) => controls.controls(target),
    patchSession: (sessionKey, patch) => controls.patch(sessionKey, patch),
    subscribe: (listener: (push: AssistantPush) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } satisfies Partial<AssistantApi> as unknown as AssistantApi
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  const log = await screen.findByRole('log', { name: 'Conversation' })
  await within(log).findByText(shown)
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Scout' })
  return { server, log, composer }
}

function messageEl(log: HTMLElement, id: string): HTMLElement {
  const element = log.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
  if (!element) throw new Error(`no message ${id}`)
  return element
}

describe('a Classify Server bot’s messages', () => {
  it('keeps progress posts readable without message actions', async () => {
    const { log } = await serverPanel((server) => {
      server.userMessage(CONVERSATION, 'q-1', 'Check the result')
      server.addRow({
        id: 'progress-1',
        kind: 'assistant',
        conversation: CONVERSATION,
        turn: 'turn-q-1',
        text: 'Checking the result.',
        post: 'progress',
        attachments: [],
        model: null,
      })
      server.reply('turn-q-1', 'The result is ready.')
    }, 'The result is ready.')
    const progress = messageEl(log, 'progress-1')
    expect(within(progress).getByText('Checking the result.')).toBeTruthy()
    expect(within(progress).queryByRole('toolbar')).toBeNull()
    expect(within(messageEl(log, 'reply-turn-q-1')).getByRole('toolbar')).toBeTruthy()
  })

  it('shows a message kind from a newer server as a muted update row', async () => {
    const { log } = await serverPanel((server) => {
      server.userMessage(CONVERSATION, 'q-1', 'Lunch?')
      server.addRow({
        id: 'poll-1',
        kind: 'poll',
        conversation: CONVERSATION,
        turn: 'turn-q-1',
        text: 'Pizza or noodles?',
        options: ['Pizza', 'Noodles'],
      } as unknown as Parameters<FakeClassifyServer['addRow']>[0])
      server.reply('turn-q-1', 'Vote above.')
    }, 'Vote above.')
    const row = within(log).getByText('This needs a newer Classify app. Update Classify.')
    expect(row.className).toBe('system-line')
    expect(within(log).queryByText('Pizza or noodles?')).toBeNull()
    expect(within(log).getByText('Lunch?')).toBeTruthy()
  })

  it('edits and resends the last message through conversation.edit', async () => {
    const { server, log, composer } = await serverPanel()
    fireEvent.keyDown(messageEl(log, 'q-2'), { key: 'e' })
    expect(composer.value).toBe('Block Tuesday')
    fireEvent.change(composer, { target: { value: 'Block Wednesday' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))

    await vi.waitFor(() =>
      expect(
        server.requests.flatMap((request) =>
          request.method === 'conversation.edit' ? [request.params] : [],
        ),
      ).toEqual([
        {
          conversation: CONVERSATION,
          message: 'q-2',
          text: 'Block Wednesday',
          key: expect.any(String) as string,
        },
      ]),
    )
    await within(log).findByText('Block Wednesday')
    await vi.waitFor(() =>
      expect(log.querySelector('[data-message-id="reply-turn-q-2"]')).toBeNull(),
    )
    expect(server.messages(CONVERSATION).find((row) => row.id === 'reply-turn-q-2')?.replaced).toBe(
      true,
    )
  })

  it('adds and removes a reaction with message.react and shows the bot’s', async () => {
    const { server, log } = await serverPanel()
    fireEvent.keyDown(messageEl(log, 'reply-turn-q-2'), { key: '+' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Thumbs up' }))

    const chip = await within(messageEl(log, 'reply-turn-q-2')).findByRole('button', {
      name: 'Thumbs up, 1. You reacted. Press to remove.',
    })
    expect(chip.getAttribute('aria-pressed')).toBe('true')

    await act(async () => server.react('q-2', '🎉', 'scout'))
    expect(
      await within(messageEl(log, 'q-2')).findByRole('button', { name: /^Party, 1\./ }),
    ).toBeTruthy()

    fireEvent.click(chip)
    await vi.waitFor(() =>
      expect(
        within(messageEl(log, 'reply-turn-q-2')).queryByRole('list', { name: 'Reactions' }),
      ).toBeNull(),
    )
    await vi.waitFor(() =>
      expect(
        server.requests.flatMap((request) =>
          request.method === 'message.react' ? [request.params] : [],
        ),
      ).toHaveLength(2),
    )
    expect(
      server.requests.flatMap((request) =>
        request.method === 'message.react' ? [request.params] : [],
      ),
    ).toEqual([
      { message: 'reply-turn-q-2', emoji: '👍', key: expect.any(String) as string },
      { message: 'reply-turn-q-2', emoji: '👍', key: expect.any(String) as string, remove: true },
    ])
  })
})

const ATTEMPTS = [
  {
    account: 'work',
    accountLabel: 'Work key',
    model: 'claude-sonnet',
    outcome: 'failed' as const,
    error: 'HTTP 529 overloaded',
  },
  {
    account: 'home',
    accountLabel: 'Home key',
    model: 'gpt-5',
    outcome: 'failed' as const,
    error: 'HTTP 401 invalid key',
  },
]

function failedTurn(attempts: typeof ATTEMPTS) {
  return (server: FakeClassifyServer) => {
    server.userMessage(CONVERSATION, 'q-1', 'Plan my week')
    server.failTurn('turn-q-1', attempts)
  }
}

describe('a Classify Server bot’s failed turn', () => {
  it('shows one titlebar error toast for a new failed turn', async () => {
    const { server, log } = await serverPanel()
    expect(screen.queryByRole('alert')).toBeNull()

    await act(async () => {
      server.userMessage(CONVERSATION, 'q-3', 'Check Wednesday')
      server.failTurn('turn-q-3', ATTEMPTS.slice(0, 1))
    })
    const toast = await screen.findByRole('alert')
    expect(toast.getAttribute('data-tone')).toBe('error')
    expect(toast.closest('.toast-host')?.getAttribute('data-placement')).toBe('titlebar')
    expect(toast.textContent).toContain('failed to answer')
    expect(toast.textContent).toContain('HTTP 529 overloaded')
    expect(within(log).queryByRole('alert')).toBeNull()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('shows an exhausted chain with each attempt and retries with conversation.retry', async () => {
    const { server, log } = await serverPanel(
      failedTurn(ATTEMPTS),
      'Every model in the chain failed',
    )
    expect(screen.queryByRole('alert')).toBeNull()
    const row = within(log).getByRole('group', { name: 'Every model in the chain failed' })
    expect(within(row).queryByRole('list', { name: 'Models tried' })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Every model in the chain failed' }))
    const tried = within(row).getByRole('list', { name: 'Models tried' })
    expect(
      within(tried)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Work key · claude-sonnetHTTP 529 overloaded',
      'Home key · gpt-5HTTP 401 invalid key',
    ])

    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }))
    await vi.waitFor(() =>
      expect(
        server.requests.flatMap((request) =>
          request.method === 'conversation.retry' ? [request.params] : [],
        ),
      ).toEqual([
        { conversation: CONVERSATION, turn: 'turn-q-1', key: expect.any(String) as string },
      ]),
    )
    const retried = server.requests.findLast((request) => request.method === 'conversation.retry')
    const turnId = `turn-${String(retried?.method === 'conversation.retry' && retried.params.key)}`
    await act(async () => server.reply(turnId, 'Here is the plan.'))
    expect(await within(log).findByText('Here is the plan.')).toBeTruthy()
  })

  it('names the model of a single failed attempt and opens the model menu from Change model', async () => {
    const { server, log } = await serverPanel(
      failedTurn(ATTEMPTS.slice(0, 1)),
      'claude-sonnet failed to answer',
    )
    const row = within(log).getByRole('group', { name: 'claude-sonnet failed to answer' })
    fireEvent.click(within(row).getByRole('button', { name: 'claude-sonnet failed to answer' }))
    expect(within(row).getByText('Work key · claude-sonnet')).toBeTruthy()

    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Change model' }))
    })
    const menu = await screen.findByRole('menu', { name: /^Model/ })
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^Claude Sonnet/ }))
    })
    await vi.waitFor(() =>
      expect(server.conversation(CONVERSATION).model).toEqual({
        model: 'claude-sonnet',
      }),
    )
  })

  it('queues a send while a turn runs without flashing in the thread and supports Send now', async () => {
    const { server, log, composer } = await serverPanel((srv) => {
      srv.userMessage(CONVERSATION, 'q-1', 'Check the build')
    }, 'Check the build')
    const followUp = 'Also check the release notes'
    let sawInThread = false
    const observer = new MutationObserver(() => {
      if (log.textContent?.includes(followUp)) sawInThread = true
    })
    observer.observe(log, { childList: true, subtree: true, characterData: true })

    fireEvent.change(composer, { target: { value: followUp } })
    fireEvent.keyDown(composer, { key: 'Enter' })

    const strip = await screen.findByTestId('message-queue')
    expect(within(strip).getByDisplayValue(followUp)).toBeTruthy()
    const pendingRow = strip.querySelector('.message-queue-item')
    expect(within(log).queryByText(followUp)).toBeNull()

    await vi.waitFor(() => expect(server.queue(CONVERSATION)).toHaveLength(1))
    expect(screen.getByTestId('message-queue').querySelector('.message-queue-item')).toBe(
      pendingRow,
    )
    expect(within(log).queryByText(followUp)).toBeNull()
    expect(sawInThread).toBe(false)
    observer.disconnect()

    fireEvent.click(
      within(screen.getByTestId('message-queue')).getByRole('button', { name: 'Send now' }),
    )
    await vi.waitFor(() => expect(server.queue(CONVERSATION)).toEqual([]))
    expect(screen.queryByTestId('message-queue')).toBeNull()
    expect(await within(log).findByText(followUp)).toBeTruthy()
  })
})
