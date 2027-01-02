// @vitest-environment jsdom
import { testDevice } from '../../main/server/test-device'
import { METHOD_NAMES, type EventFrame } from '@chaeyn/classify-protocol'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalsApi, ApprovalsSnapshot } from '../../shared/approvals'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { AssistantApi, AssistantIndex, AssistantPush } from '../../shared/assistant'
import { createServerApprovalsService } from '../../main/server/approvals'
import { createServerAssistant } from '../../main/server/assistant'
import { connectClassifyServer } from '../../main/server/client'
import { createServerControls } from '../../main/server/controls'
import { FakeClassifyServer, SONNET, testApiAccount } from '../../main/server/fake-server'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { AssistantApp } from './AssistantPanel'
import { resetBotTeamsCache } from './teams'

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
  Reflect.deleteProperty(window, 'classify')
  resetBotTeamsCache()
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
  server.userMessage(CONVERSATION, 'q-1', 'Mail the checklist to the staff')
  return server
}

async function openPanel(
  server: FakeClassifyServer,
  options: { panelIndex?: AssistantIndex; bots?: number } = {},
) {
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes = new Set<(push: AssistantPush) => void>()
  const frames = new Set<(frame: EventFrame) => void>()
  const statuses = new Set<() => void>()
  let chat: ReturnType<typeof createServerAssistant> | null = null
  const client = connectClassifyServer({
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
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(options.bots ?? 1))
  await vi.waitFor(() => expect(approvals.snapshot().state).toBe('connected'))
  const snapshot = (): ApprovalsSnapshot => {
    const fromServer = approvals.snapshot()
    return { state: fromServer.state, pending: fromServer.pending }
  }
  const approvalApi: ApprovalsApi = {
    snapshot: async () => snapshot(),
    onChange: (listener) => approvals.onChange(() => listener(snapshot())),
    resolve: (id, decision) => approvals.resolve(id, decision),
    edit: (id, arguments_) => approvals.edit(id, arguments_),
  }
  const view = (): ClassifyServerView => ({
    reach: { kind: 'address', url: server.url },
    status: client.status(),
  })
  const classifyServer: ClassifyServerApi = {
    get: async () => view(),
    pair: async () => ({ ok: false, error: 'unused' }),
    remove: async () => view(),
    move: async () => ({ ok: false, error: 'unused' }),
    onChange: (listener) => {
      const forward = () => listener(view())
      statuses.add(forward)
      return () => {
        statuses.delete(forward)
      }
    },
  }
  const serverChat = chat
  const controls = createServerControls({
    call: (method, params) => client.call(method, params),
    roster: () => client.roster(),
  })
  const api = {
    snapshot: async () => ({ index: options.panelIndex ?? index, runs: [], subagents: [] }),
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
  Object.assign(window, {
    classify: {
      approvals: approvalApi,
      connection: { classifyServer },
      runs: { onChanged: () => () => {} },
    },
  })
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
  return { log, approvals }
}

function editCalls(server: FakeClassifyServer) {
  return server.requests.flatMap((request) =>
    request.method === 'approval.edit' ? [request.params] : [],
  )
}

function resolveCalls(server: FakeClassifyServer) {
  return server.requests.flatMap((request) =>
    request.method === 'approval.resolve' ? [request.params] : [],
  )
}

async function findCard(log: HTMLElement, name: string) {
  return within(await within(log).findByRole('article', { name }))
}

async function press(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

function teamIndex(team: {
  readonly id: string
  readonly title: string | null
  readonly bot: string
  readonly seats?: readonly { readonly bot: string; readonly conversation: string }[]
}): AssistantIndex {
  const sessionKey = teamSessionKey(team.bot, team.id)
  const seatKeys = Object.fromEntries(
    (team.seats ?? []).map((seat) => [seat.bot, seatSessionKey(seat.bot, team.id)]),
  )
  const serverTeam: ServerTeam = {
    id: team.id,
    name: team.title ?? 'Team',
    sessionKey,
    coordinatorId: team.bot,
    memberIds: [team.bot, ...Object.keys(seatKeys).filter((bot) => bot !== team.bot)],
    createdAt: 0,
    updatedAt: 0,
    backend: SERVER_TEAM,
    seatKeys,
  }
  const agent = (id: string, name: string, isDefault: boolean) => ({
    id,
    name,
    emoji: null,
    title: null,
    isDefault,
    status: 'idle' as const,
    unread: 0,
    activity: null,
  })
  return {
    agents: [
      agent(team.bot, team.bot === 'lead' ? 'Lead' : team.bot, true),
      agent('scout', 'Scout', false),
    ],
    sessions: [
      {
        key: sessionKey,
        agentId: team.bot,
        title: serverTeam.name,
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
    serverTeams: [serverTeam],
  }
}

describe('draft cards in a Classify Server conversation', () => {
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
    const subject = (await card.findByRole('textbox', { name: 'Subject' })) as HTMLInputElement
    const body = card.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    expect(subject.value).toBe('Release checklist')
    expect(body.value).toBe('The checklist for Friday is attached.')
    expect(card.getByText('checklist.pdf')).toBeTruthy()
    expect(card.getByText('mail/school')).toBeTruthy()
    expect(card.getByText('send_message')).toBeTruthy()
    const fields = card.getByText('From').closest('dl')
    expect(fields?.className).toContain('draft-card-fields')
    expect(within(fields as HTMLElement).getByText('To')).toBeTruthy()
    expect(within(fields as HTMLElement).getByText('Subject')).toBeTruthy()
    expect(within(fields as HTMLElement).getByText('mail/school')).toBeTruthy()
    expect(within(fields as HTMLElement).getByText('send_message')).toBeTruthy()
    expect(card.getByText('mail/school').closest('dd')?.className).toContain('draft-card-from')
    expect(card.getByText('Review: Matches the request.')).toBeTruthy()
    expect(card.getByText('Edit the text, or tell the bot.')).toBeTruthy()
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
    expect(table.queryByRole('textbox', { name: 'channel' })).toBeNull()
    expect(table.getByRole('rowheader', { name: 'text' })).toBeTruthy()
    const text = (await table.findByRole('textbox', { name: 'text' })) as HTMLInputElement
    expect(text.value).toBe('Checklist sent.')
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
    const contents = (await table.findByRole('textbox', { name: 'contents' })) as HTMLInputElement
    expect(contents.value).toBe('The checklist went out.')
    expect(table.getByRole('rowheader', { name: 'subject' })).toBeTruthy()
    const subject = table.getByRole('textbox', { name: 'subject' }) as HTMLInputElement
    expect(subject.value).toBe('Release checklist')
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

  it('edits the mapped body and sends the edited text', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-edit',
      bot: 'scout',
      summary: 'Matches the request. mail/school send_message',
      preview: MAPPED,
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    const body = (await card.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement
    await act(async () => {
      fireEvent.change(body, { target: { value: 'Updated checklist for Friday.' } })
    })

    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-edit')?.state).toBe('allowed'))
    expect(editCalls(server)).toEqual([
      {
        id: 'draft-edit',
        arguments: {
          to: MAPPED.to,
          subject: MAPPED.subject,
          body: 'Updated checklist for Friday.',
        },
        key: expect.any(String),
      },
    ])
    expect(resolveCalls(server)).toEqual([
      { id: 'draft-edit', decision: 'send', key: expect.any(String) },
    ])
    expect(
      server.requests
        .filter(
          (request) => request.method === 'approval.edit' || request.method === 'approval.resolve',
        )
        .map((request) => request.method),
    ).toEqual(['approval.edit', 'approval.resolve'])
    const approval = server.approval('draft-edit')
    if (approval?.kind !== 'draft') throw new Error('missing draft approval')
    expect(approval.edited).toBe(true)
    expect(approval.preview).toMatchObject({
      form: 'mapped',
      body: 'Updated checklist for Friday.',
    })
    const sent = await findCard(log, 'Draft to staff@example.com')
    expect(await sent.findByText('Updated checklist for Friday.')).toBeTruthy()
    expect(sent.getByText('Edited')).toBeTruthy()
  })

  it('edits only body-like rows in a table and keeps other fields read-only', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-table-edit',
      bot: 'scout',
      summary: 'chat/work post_reply',
      preview: {
        form: 'table',
        address: 'chat/work',
        rows: [
          { name: 'channel', value: 'release' },
          { name: 'to', value: 'ops@example.com' },
          { name: 'contents', value: 'Original update.' },
        ],
      },
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft for post_reply')
    const table = within(card.getByRole('table', { name: 'Arguments' }))
    const contents = (await table.findByRole('textbox', { name: 'contents' })) as HTMLInputElement
    expect(table.queryByRole('textbox', { name: 'channel' })).toBeNull()
    expect(table.queryByRole('textbox', { name: 'to' })).toBeNull()
    await act(async () => {
      fireEvent.change(contents, { target: { value: 'Edited update.' } })
    })

    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-table-edit')?.state).toBe('allowed'))
    expect(editCalls(server)).toEqual([
      {
        id: 'draft-table-edit',
        arguments: { channel: 'release', to: 'ops@example.com', contents: 'Edited update.' },
        key: expect.any(String),
      },
    ])
    expect(resolveCalls(server)).toEqual([
      { id: 'draft-table-edit', decision: 'send', key: expect.any(String) },
    ])
  })

  it('refreshes without resolving when the recipient changes, then sends on the next Send', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-refresh',
      bot: 'scout',
      summary: 'Matches the request. mail/school send_message',
      preview: MAPPED,
      onEdit: (next) => ({
        preview: {
          form: 'mapped',
          address: 'mail/school',
          to: 'other@example.com',
          subject: typeof next['subject'] === 'string' ? next['subject'] : null,
          body: typeof next['body'] === 'string' ? next['body'] : null,
          attachments: MAPPED.attachments,
        },
        observed: { recipient: 'Other Person' },
        recipientChanged: true,
      }),
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    const body = (await card.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement
    await act(async () => {
      fireEvent.change(body, { target: { value: 'Needs a new recipient.' } })
    })

    await press(card.getByRole('button', { name: 'Send' }))

    const refreshed = await findCard(log, 'Draft to other@example.com')
    expect(refreshed.getByText('other@example.com')).toBeTruthy()
    expect(refreshed.getByText('Edited')).toBeTruthy()
    expect(editCalls(server)).toHaveLength(1)
    expect(resolveCalls(server)).toEqual([])
    expect(server.approval('draft-refresh')?.state).toBe('pending')
    const nextBody = refreshed.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    expect(nextBody.value).toBe('Needs a new recipient.')

    await press(refreshed.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-refresh')?.state).toBe('allowed'))
    expect(editCalls(server)).toHaveLength(1)
    expect(resolveCalls(server)).toEqual([
      { id: 'draft-refresh', decision: 'send', key: expect.any(String) },
    ])
  })

  it('sends without calling approval.edit when the text is unchanged', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-unchanged',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    await card.findByRole('textbox', { name: 'Message' })

    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-unchanged')?.state).toBe('allowed'))
    expect(editCalls(server)).toEqual([])
    expect(resolveCalls(server)).toEqual([
      { id: 'draft-unchanged', decision: 'send', key: expect.any(String) },
    ])
  })

  it('hides the editors on a server whose feature list lacks approval.edit', async () => {
    const server = await startServer()
    server.features = METHOD_NAMES.filter((method) => method !== 'approval.edit')
    server.requestDraft({
      id: 'draft-old',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(card.queryByRole('textbox', { name: 'Subject' })).toBeNull()
    expect(card.queryByRole('textbox', { name: 'Message' })).toBeNull()
    expect(card.getByText(MAPPED.body)).toBeTruthy()

    await press(card.getByRole('button', { name: 'Send' }))
    await vi.waitFor(() => expect(server.approval('draft-old')?.state).toBe('allowed'))
    expect(editCalls(server)).toEqual([])
  })

  it('falls back to a read-only card when approval.edit answers unknown_method', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-unknown',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
    })
    server.withoutMethods.add('approval.edit')
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    const body = (await card.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement
    await act(async () => {
      fireEvent.change(body, { target: { value: 'Edited before falling back.' } })
    })

    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(card.queryByRole('textbox', { name: 'Message' })).toBeNull())
    expect(editCalls(server)).toHaveLength(1)
    expect(resolveCalls(server)).toEqual([])
    expect(server.approval('draft-unknown')?.state).toBe('pending')
    expect(card.queryByRole('alert')).toBeNull()
    expect(card.queryByRole('textbox', { name: 'Subject' })).toBeNull()
    expect(card.getByText(MAPPED.body)).toBeTruthy()
    expect((card.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it.each([
    ['not_found', 'This draft is no longer available.'],
    ['invalid_params', 'That change cannot be made to this draft.'],
    ['conflict', 'Another client already answered this draft.'],
    ['forbidden', 'You cannot edit this draft.'],
    ['unavailable', 'Could not refresh the draft.'],
  ] as const)(
    'shows the %s edit error, keeps the edited text, and does not resolve',
    async (code, message) => {
      const server = await startServer()
      server.requestDraft({
        id: 'draft-error',
        bot: 'scout',
        summary: 'mail/school send_message',
        preview: MAPPED,
      })
      server.failNext = 'approval.edit'
      server.failNextCode = code
      const { log } = await openPanel(server)
      const card = await findCard(log, 'Draft to staff@example.com')
      const body = (await card.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement
      await act(async () => {
        fireEvent.change(body, { target: { value: 'Keep this text.' } })
      })

      await press(card.getByRole('button', { name: 'Send' }))

      const alert = await card.findByRole('alert')
      expect(alert.textContent).toContain(message)
      expect(alert.textContent).toContain('approval.edit failed')
      const editor = card.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
      expect(editor.value).toBe('Keep this text.')
      expect(editor.disabled).toBe(false)
      expect((card.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false)
      expect((card.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(
        false,
      )
      expect(editCalls(server)).toHaveLength(1)
      expect(resolveCalls(server)).toEqual([])
      expect(server.approval('draft-error')?.state).toBe('pending')
    },
  )

  it('shows an Edited marker on an edited card before and after sending', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-edited',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
      edited: true,
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    expect(card.getByText('Edited')).toBeTruthy()

    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-edited')?.state).toBe('allowed'))
    const sent = await findCard(log, 'Draft to staff@example.com')
    expect(sent.getByText('Edited')).toBeTruthy()
  })

  it('does not send on Cmd/Ctrl+Enter in an editor', async () => {
    const server = await startServer()
    server.requestDraft({
      id: 'draft-keyboard',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview: MAPPED,
    })
    const { log } = await openPanel(server)
    const card = await findCard(log, 'Draft to staff@example.com')
    const body = (await card.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement
    await act(async () => {
      body.focus()
      expect(document.activeElement).toBe(body)
      fireEvent.keyDown(body, { key: 'Enter', metaKey: true })
      fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true })
    })

    expect(editCalls(server)).toEqual([])
    expect(resolveCalls(server)).toEqual([])
    expect(server.approval('draft-keyboard')?.state).toBe('pending')
  })
})

describe('draft cards in a team thread', () => {
  async function startTeam() {
    const server = await FakeClassifyServer.start()
    cleanups.push(() => server.close())
    server.createBot('lead', 'Lead')
    server.createBot('scout', 'Scout')
    server.setAccount(testApiAccount('work', 'Work key'))
    server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [SONNET],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    server.userMessage('lead-main', 'lead-seed', 'Hello')
    const team = server.createTeam('desk', 'Release desk', 'lead', ['lead', 'scout'])
    const seat = team.seats?.find((entry) => entry.bot === 'scout')?.conversation
    if (!seat) throw new Error('missing scout seat')
    return { server, team, seat }
  }

  async function openTeam(server: FakeClassifyServer, team: Parameters<typeof teamIndex>[0]) {
    const { approvals } = await openPanel(server, { panelIndex: teamIndex(team), bots: 2 })
    const row = await screen.findByRole('button', {
      name: /^Release desk(?:, (?:Working|Waiting for you)(?:, .+)?)?$/,
    })
    expect(row.dataset.status).toBe('working')
    expect(row.querySelector('.team-status-mark')?.getAttribute('aria-label')).toBe('Working')
    await act(async () => {
      fireEvent.click(row)
    })
    const log = await screen.findByRole('log', { name: 'Conversation' })
    return { log, approvals }
  }

  function cardFollowsPost(log: HTMLElement, draftId: string, postId: string): boolean {
    const post = log.querySelector<HTMLElement>(`[data-message-id="${postId}"]`)
    const card = log.querySelector<HTMLElement>(`.draft-card[data-message-id="draft:${draftId}"]`)
    return Boolean(
      post && card && (post.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    )
  }

  it('shows a live seat draft card with its turn and sends after an edit', async () => {
    const { server, team, seat } = await startTeam()
    server.userMessage('desk', 'post-1', '@scout send the release note')
    server.addRow({
      kind: 'user',
      id: 'seat-post',
      conversation: seat,
      turn: null,
      text: '@scout send the release note',
      attachments: [],
      team: { conversation: 'desk', post: 'post-1' },
    })
    const seatRow = server.messages(seat)[0]
    if (!seatRow) throw new Error('missing seat post')
    const seatAt = Date.parse(seatRow.createdAt)
    server.addRow({
      kind: 'assistant',
      id: 'seat-reply',
      conversation: seat,
      turn: null,
      text: 'The page builds.',
      post: 'reply',
      attachments: [],
      model: null,
      team: { conversation: 'desk', post: 'post-1' },
    })
    const { log } = await openTeam(server, team)
    await within(log).findByText('The page builds.')
    await act(async () => {
      server.requestDraft({
        id: 'draft-seat',
        bot: 'scout',
        conversation: seat,
        summary: 'Matches the request. mail/school send_message',
        preview: MAPPED,
        createdAt: new Date(seatAt + 500).toISOString(),
      })
    })

    const card = await findCard(log, 'Draft to staff@example.com')
    expect(cardFollowsPost(log, 'draft-seat', 'post-1')).toBe(true)
    const body = (await card.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement
    await act(async () => {
      fireEvent.change(body, { target: { value: 'Updated release note.' } })
    })
    await press(card.getByRole('button', { name: 'Send' }))

    await vi.waitFor(() => expect(server.approval('draft-seat')?.state).toBe('allowed'))
    const sent = await findCard(log, 'Draft to staff@example.com')
    expect(await sent.findByText('Updated release note.')).toBeTruthy()
    expect(sent.getByText('Edited')).toBeTruthy()
    expect(sent.getByText('Sent')).toBeTruthy()
    expect(sent.queryByRole('button', { name: 'Send' })).toBeNull()
  })

  it('shows the coordinator team draft card and settles it on Discard', async () => {
    const { server, team } = await startTeam()
    server.userMessage('desk', 'post-1', '@lead send the release note')
    const teamRow = server.messages('desk')[0]
    if (!teamRow) throw new Error('missing team post')
    const at = Date.parse(teamRow.createdAt) + 500
    server.requestDraft({
      id: 'draft-team',
      bot: 'lead',
      conversation: 'desk',
      summary: 'Matches the request. mail/school send_message',
      preview: MAPPED,
      createdAt: new Date(at).toISOString(),
    })
    const { log } = await openTeam(server, team)

    const card = await findCard(log, 'Draft to staff@example.com')
    expect(cardFollowsPost(log, 'draft-team', 'post-1')).toBe(true)
    await press(card.getByRole('button', { name: 'Discard' }))

    await vi.waitFor(() => expect(server.approval('draft-team')?.state).toBe('denied'))
    const discarded = await findCard(log, 'Draft to staff@example.com')
    expect(await discarded.findByText('Discarded. Nothing was sent.')).toBeTruthy()
    expect(discarded.queryByRole('button', { name: 'Discard' })).toBeNull()
    expect(discarded.queryByRole('button', { name: 'Send' })).toBeNull()
  })
})
