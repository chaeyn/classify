// @vitest-environment jsdom
import { testDevice } from '../../main/server/test-device'
import type { EventFrame } from '@chaeyn/maru-protocol'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalsApi } from '../../shared/approvals'
import type { AssistantApi, AssistantIndex, AssistantPush } from '../../shared/assistant'
import { createServerApprovalsService } from '../../main/server/approvals'
import { createServerAssistant } from '../../main/server/assistant'
import { connectMaruServer } from '../../main/server/client'
import { createServerControls } from '../../main/server/controls'
import { FakeMaruServer, SONNET, testApiAccount } from '../../main/server/fake-server'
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
  Reflect.deleteProperty(window, 'maru')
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

const MAPPED = {
  form: 'mapped' as const,
  address: 'mail/school',
  to: 'staff@example.com',
  subject: 'Release checklist',
  body: 'The checklist for Friday is attached.',
  attachments: ['checklist.pdf'],
}

async function startServer() {
  const server = await FakeMaruServer.start()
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
  server.userMessage(CONVERSATION, 'q-1', 'Mail the checklist to the staff')
  return server
}

async function openPanel(server: FakeMaruServer) {
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes = new Set<(push: AssistantPush) => void>()
  const frames = new Set<(frame: EventFrame) => void>()
  const statuses = new Set<() => void>()
  let chat: ReturnType<typeof createServerAssistant> | null = null
  const client = connectMaruServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => {
      for (const listener of statuses) listener()
    },
    onRoster: () => undefined,
    onEvent: (frame) => {
      chat?.apply(frame)
      for (const listener of frames) listener(frame)
    },
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => {
      for (const listener of pushes) listener(push)
    },
  })
  const approvals = createServerApprovalsService({
    source: {
      url: () => server.url,
      isConnected: () => client.status().kind === 'connected',
      call: (method, params, answered) => client.call(method, params, answered),
      onEvent: (listener) => {
        frames.add(listener)
        return () => frames.delete(listener)
      },
      onStatusChange: (listener) => {
        statuses.add(listener)
        return () => statuses.delete(listener)
      },
    },
  })
  cleanups.push(() => approvals.stop())
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(1))
  await vi.waitFor(() => expect(approvals.snapshot().state).toBe('connected'))
  const resolve: ApprovalsApi['resolve'] = (id, decision) => approvals.resolve(id, decision)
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
    react: (input) => serverChat.react(input),
    listReactions: async (sessionKey: string) => serverChat.reactions(sessionKey),
    controls: (target) => controls.controls(target),
    patchSession: (sessionKey, patch) => controls.patch(sessionKey, patch),
    subscribe: (listener: (push: AssistantPush) => void) => {
      pushes.add(listener)
      return () => pushes.delete(listener)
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
  Object.assign(window, { maru: { approvals: { resolve } } })
  return { log, approvals }
}

async function findCard(log: HTMLElement, name: string) {
  return within(await within(log).findByRole('article', { name }))
}

async function press(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

describe('draft cards in a Maru Server conversation', () => {
  it('shows the mapped preview and the full address, and sends on Send', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-1',
      bot: 'scout',
      summary: 'Matches the request. mail/school send_message',
      preview: MAPPED,
    })
    const { log } = await openPanel(server)

    const card = await findCard(log, 'Draft to staff@example.com')
    expect(card.getByText('staff@example.com')).toBeTruthy()
    expect(card.getByText('Release checklist')).toBeTruthy()
    expect(card.getByText('The checklist for Friday is attached.')).toBeTruthy()
    expect(card.getByText('checklist.pdf')).toBeTruthy()
    expect(card.getByText('mail/school')).toBeTruthy()
    expect(card.getByText('send_message')).toBeTruthy()
    expect(card.getByText('Review: Matches the request.')).toBeTruthy()
    expect(card.getByText('To change it, tell the bot.')).toBeTruthy()
    expect(card.queryByRole('button', { name: /edit/i })).toBeNull()

    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-1')?.state).toBe('allowed'))
    const sent = await findCard(log, 'Draft to staff@example.com')
    expect(await sent.findByText('Sent from mail/school.')).toBeTruthy()
    expect(sent.getByText('Sent')).toBeTruthy()
    expect(sent.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(sent.queryByRole('button', { name: 'Discard' })).toBeNull()
  })

  it('shows a tool with no mapping as a table of its arguments and discards it', async () => {
    const server = await startServer()
    const { log } = await openPanel(server)
    await act(async () => {
      server.requestDraft({
        id: 'draft-2',
        bot: 'scout',
        summary: 'chat/work post_reply',
        preview: {
          form: 'table',
          address: 'chat/work',
          rows: [
            { name: 'channel', value: 'release' },
            { name: 'text', value: 'Checklist sent.' },
          ],
        },
      })
    })

    const card = await findCard(log, 'Draft for post_reply')
    const table = within(card.getByRole('table', { name: 'Arguments' }))
    expect(table.getByRole('rowheader', { name: 'channel' })).toBeTruthy()
    expect(table.getByRole('cell', { name: 'release' })).toBeTruthy()
    expect(table.getByRole('rowheader', { name: 'text' })).toBeTruthy()
    expect(table.getByRole('cell', { name: 'Checklist sent.' })).toBeTruthy()
    expect(card.getByText('chat/work')).toBeTruthy()

    await press(card.getByRole('button', { name: 'Discard' }))

    await vi.waitFor(() => expect(server.approval('draft-2')?.state).toBe('denied'))
    const discarded = await findCard(log, 'Draft for post_reply')
    expect(await discarded.findByText('Discarded. Nothing was sent.')).toBeTruthy()
    expect(discarded.queryByRole('button', { name: 'Send' })).toBeNull()
  })

  it('hides id arguments, shows the observed recipient, and reveals raw ids under Details', async () => {
    const server = await startServer()
    const { log } = await openPanel(server)
    await act(async () => {
      server.requestDraft({
        id: 'draft-ids-observed',
        bot: 'scout',
        summary: 'chat/work flow_send_chat_message',
        preview: {
          form: 'table',
          address: 'chat/work',
          observed: 'Release team',
          rows: [
            { name: 'roomId', value: 'room-7f3a' },
            { name: 'channelId', value: 'channel-2c9e' },
            { name: 'threadId', value: 'thread-4d1b' },
            { name: 'chat_id', value: 'chat-8a20' },
            { name: 'contents', value: 'The checklist went out.' },
            { name: 'subject', value: 'Release checklist' },
          ],
        },
      })
    })

    const card = await findCard(log, 'Draft for flow_send_chat_message')
    const recipient = card.getByText('Recipient').parentElement
    expect(recipient?.textContent).toContain('Release team')
    const table = within(card.getByRole('table', { name: 'Arguments' }))
    expect(table.getByRole('rowheader', { name: 'contents' })).toBeTruthy()
    expect(table.getByRole('cell', { name: 'The checklist went out.' })).toBeTruthy()
    expect(table.getByRole('rowheader', { name: 'subject' })).toBeTruthy()
    for (const name of ['roomId', 'channelId', 'threadId', 'chat_id']) {
      expect(table.queryByRole('rowheader', { name })).toBeNull()
    }
    for (const id of ['room-7f3a', 'channel-2c9e', 'thread-4d1b', 'chat-8a20']) {
      expect(card.queryByText(id)).toBeNull()
    }
    expect(card.queryByRole('button', { name: 'Details' })).toBeTruthy()

    await press(card.getByRole('button', { name: 'Details' }))

    const details = card.getByRole('table', { name: 'Details' })
    expect(within(details).getByRole('rowheader', { name: 'roomId' })).toBeTruthy()
    expect(within(details).getByRole('cell', { name: 'room-7f3a' })).toBeTruthy()
    expect(within(details).getByRole('rowheader', { name: 'chat_id' })).toBeTruthy()
  })

  it('shows the tool label as Recipient when no observed name exists, never the raw id', async () => {
    const server = await startServer()
    const { log } = await openPanel(server)
    await act(async () => {
      server.requestDraft({
        id: 'draft-ids-tool',
        bot: 'scout',
        summary: 'chat/work flow_send_chat_message',
        preview: {
          form: 'table',
          address: 'chat/work',
          rows: [
            { name: 'roomId', value: 'room-7f3a' },
            { name: 'contents', value: 'The checklist went out.' },
          ],
        },
      })
    })

    const card = await findCard(log, 'Draft for flow_send_chat_message')
    const recipient = card.getByText('Recipient').parentElement
    expect(recipient?.textContent).toContain('flow_send_chat_message')
    expect(recipient?.textContent).not.toContain('room-7f3a')
    const table = within(card.getByRole('table', { name: 'Arguments' }))
    expect(table.queryByRole('rowheader', { name: 'roomId' })).toBeNull()
    expect(card.queryByText('room-7f3a')).toBeNull()

    await press(card.getByRole('button', { name: 'Details' }))
    expect(within(card.getByRole('table', { name: 'Details' })).getByText('room-7f3a')).toBeTruthy()
  })

  it('reads as expired when the server expires the draft', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-3',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    expect(card.getByRole('button', { name: 'Send' })).toBeTruthy()

    await act(async () => {
      server.decideApproval('draft-3', 'expired', null)
    })

    expect(await card.findByText('Expired before an answer. Nothing was sent.')).toBeTruthy()
    expect(card.getByText('Expired')).toBeTruthy()
    expect(card.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(card.queryByRole('button', { name: 'Discard' })).toBeNull()
  })

  it('reads as expired once the deadline passes with no event', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-4',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
      expiresAt: new Date(Date.now() + 1500).toISOString(),
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    expect(card.getByText(/^expires in/)).toBeTruthy()

    expect(
      await card.findByText('Expired before an answer. Nothing was sent.', {}, { timeout: 4000 }),
    ).toBeTruthy()
    expect(card.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(server.approval('draft-4')?.state).toBe('pending')
  })

  it('labels a preview-only card Preview, never Sent', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-preview',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
      state: 'allowed',
      previewOnly: true,
    })
    const { log } = await openPanel(server)

    const card = await findCard(log, 'Draft to staff@example.com')
    expect(card.getByText('Preview')).toBeTruthy()
    expect(card.getByText('Preview only. Nothing was sent by this call.')).toBeTruthy()
    expect(card.queryByText('Sent')).toBeNull()
    expect(card.queryByText('Sent from mail/school.')).toBeNull()
  })

  it('follows a decision made on another client', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-5',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
    })
    const { log, approvals } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    await vi.waitFor(() => expect(approvals.has('draft-5')).toBe(true))

    await act(async () => {
      server.decideApproval('draft-5', 'allowed', 'other-device')
    })

    expect(await card.findByText('Sent from mail/school.')).toBeTruthy()
    expect(approvals.has('draft-5')).toBe(false)
  })
})
