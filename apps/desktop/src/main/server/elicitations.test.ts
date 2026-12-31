import { METHOD_NAMES, type Elicitation, type EventFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServerElicitationsService, toElicitationRequest } from './elicitations'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'

const SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Confirm' },
    note: { type: 'string', title: 'Note' },
    mode: { type: 'string', title: 'Mode', enum: ['short', 'long'] },
  },
  required: ['confirm', 'mode'],
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(
  before?: (server: FakeClassifyServer) => void,
  options?: {
    sessionKeyOf?: (conversationId: string) => string | null
    resolvedTtlMs?: number
  },
) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  before?.(server)
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const statusListeners = new Set<() => void>()
  const eventListeners = new Set<(frame: EventFrame) => void>()
  let connected = false
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: (status) => {
      connected = status.kind === 'connected'
      for (const listener of statusListeners) listener()
    },
    onRoster: () => undefined,
    onEvent: (frame) => {
      for (const listener of eventListeners) listener(frame)
    },
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  const elicitations = createServerElicitationsService({
    source: {
      url: () => server.url,
      isConnected: () => connected,
      call: (method, params) => client.call(method, params),
      onEvent: (listener) => {
        eventListeners.add(listener)
        return () => eventListeners.delete(listener)
      },
      onStatusChange: (listener) => {
        statusListeners.add(listener)
        return () => statusListeners.delete(listener)
      },
    },
    sessionKeyOf: options?.sessionKeyOf,
    resolvedTtlMs: options?.resolvedTtlMs,
  })
  cleanups.push(() => elicitations.stop())
  await vi.waitFor(() => expect(elicitations.snapshot().state).toBe('connected'))
  return {
    server,
    elicitations,
    pushEvent: (frame: EventFrame) => {
      for (const listener of eventListeners) listener(frame)
    },
  }
}

function request(
  h: { server: FakeClassifyServer },
  id: string,
  extra?: Partial<Parameters<FakeClassifyServer['requestElicitation']>[0]>,
) {
  return h.server.requestElicitation({
    id,
    bot: 'scout',
    tool: 'add_comment_reply',
    step: 'step-reply',
    message: 'Google Drive asks you to confirm this reply.',
    requestedSchema: SCHEMA,
    ...extra,
  })
}

function answers(server: FakeClassifyServer) {
  return server.requests.flatMap((entry) =>
    entry.method === 'elicitation.answer' ? [entry.params] : [],
  )
}

describe('toElicitationRequest', () => {
  const item: Elicitation = {
    id: 'el-1',
    bot: 'scout',
    conversation: 'team-1',
    turn: 'turn-1',
    step: 'step-1',
    connectionId: 'drive-work',
    connector: 'drive-mcp',
    label: 'work',
    address: 'drive-mcp/work',
    tool: 'add_comment_reply',
    message: 'Confirm',
    requestedSchema: SCHEMA,
    state: 'pending',
    createdAt: '2026-01-02T03:04:05.000Z',
    expiresAt: '2026-01-02T03:14:05.000Z',
    decidedBy: null,
    decidedAt: null,
  }

  it('carries the session key of the conversation the request waits in', () => {
    const keys = (id: string) => (id === 'team-1' ? 'agent:lead:group-team-1' : null)
    expect(toElicitationRequest(item, keys)).toMatchObject({
      id: 'el-1',
      agentId: 'scout',
      conversationId: 'team-1',
      sessionKey: 'agent:lead:group-team-1',
      connectionId: 'drive-work',
      address: 'drive-mcp/work',
      tool: 'add_comment_reply',
      label: 'work',
      message: 'Confirm',
      state: 'pending',
      createdAtMs: Date.parse(item.createdAt),
      expiresAtMs: Date.parse(item.expiresAt),
      decidedBy: null,
      decidedAtMs: null,
    })
  })

  it("falls back to the bot's main conversation while the conversation is not known", () => {
    expect(toElicitationRequest(item, () => null).sessionKey).toBe('agent:scout:main')
    expect(toElicitationRequest(item).sessionKey).toBe('agent:scout:main')
  })
})

describe('Classify Server elicitations', () => {
  it('lists only pending elicitations on connect and ignores resolved history', async () => {
    const h = await setup((server) => {
      server.requestElicitation({
        id: 'el-pending',
        bot: 'scout',
        tool: 'add_comment_reply',
        message: 'Pending form',
        requestedSchema: SCHEMA,
      })
      server.requestElicitation({
        id: 'el-old',
        bot: 'scout',
        tool: 'add_comment_reply',
        message: 'Old form',
        requestedSchema: SCHEMA,
      })
      server.decideElicitation('el-old', 'declined', 'other-device')
    })
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))
    expect(h.elicitations.snapshot().pending[0]).toMatchObject({
      id: 'el-pending',
      agentId: 'scout',
      sessionKey: 'agent:scout:main',
      address: 'drive-mcp/work',
      tool: 'add_comment_reply',
      label: 'work',
      message: 'Pending form',
      state: 'pending',
    })
    expect(h.elicitations.snapshot().resolved).toEqual([])
  })

  it('adds an elicitation from its event and moves it to resolved on a state change', async () => {
    const h = await setup()
    request(h, 'el-1')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    h.server.decideElicitation('el-1', 'accepted', 'other-device')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toEqual([]))
    expect(h.elicitations.snapshot().resolved).toMatchObject([
      { id: 'el-1', state: 'accepted', decidedBy: 'other-device' },
    ])
  })

  it('accepts with the item address, tool, and step, and content only on accept', async () => {
    const h = await setup()
    request(h, 'el-2')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    expect(await h.elicitations.answer('el-2', 'accept', { confirm: true, mode: 'short' })).toEqual(
      {
        ok: true,
      },
    )
    expect(answers(h.server)).toEqual([
      {
        id: 'el-2',
        connection: 'drive-mcp/work',
        tool: 'add_comment_reply',
        step: 'step-reply',
        action: 'accept',
        content: { confirm: true, mode: 'short' },
      },
    ])
    expect(h.server.elicitation('el-2')?.state).toBe('accepted')
    expect(h.elicitations.snapshot().pending).toEqual([])
    expect(h.elicitations.snapshot().resolved).toMatchObject([{ id: 'el-2', state: 'accepted' }])
  })

  it('declines and cancels without content', async () => {
    const h = await setup()
    request(h, 'el-3')
    request(h, 'el-4')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(2))

    expect(await h.elicitations.answer('el-3', 'decline')).toEqual({ ok: true })
    expect(await h.elicitations.answer('el-4', 'cancel', { confirm: true })).toEqual({ ok: true })
    expect(answers(h.server)).toEqual([
      {
        id: 'el-3',
        connection: 'drive-mcp/work',
        tool: 'add_comment_reply',
        step: 'step-reply',
        action: 'decline',
      },
      {
        id: 'el-4',
        connection: 'drive-mcp/work',
        tool: 'add_comment_reply',
        step: 'step-reply',
        action: 'cancel',
      },
    ])
    expect(h.server.elicitation('el-3')?.state).toBe('declined')
    expect(h.server.elicitation('el-4')?.state).toBe('cancelled')
  })

  it('drops a card when another client answered first or the item is gone', async () => {
    const h = await setup()
    request(h, 'el-5')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    h.server.holdEvents = true
    h.server.decideElicitation('el-5', 'accepted', 'other-device')
    expect(await h.elicitations.answer('el-5', 'decline')).toEqual({
      ok: false,
      reason: 'already-resolved',
    })
    expect(h.elicitations.snapshot().pending).toEqual([])
    expect(await h.elicitations.answer('el-5', 'decline')).toEqual({
      ok: false,
      reason: 'not-pending',
    })
    h.server.flushHeld()

    request(h, 'el-6')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))
    h.server.failNext = 'elicitation.answer'
    h.server.failNextCode = 'not_found'
    expect(await h.elicitations.answer('el-6', 'decline')).toEqual({
      ok: false,
      reason: 'not-pending',
    })
    expect(h.elicitations.snapshot().pending).toEqual([])
  })

  it('keeps the card on invalid_params and shows the server message', async () => {
    const h = await setup()
    request(h, 'el-7')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    expect(await h.elicitations.answer('el-7', 'accept', { mode: 'short' })).toEqual({
      ok: false,
      reason: 'invalid_params',
      message: 'confirm is required',
    })
    expect(h.elicitations.snapshot().pending).toHaveLength(1)
    expect(await h.elicitations.answer('el-7', 'accept', { confirm: true, mode: 'short' })).toEqual(
      {
        ok: true,
      },
    )
  })

  it('expires a pending card at expiresAt and drops the resolved card after a short interval', async () => {
    const h = await setup(undefined, { resolvedTtlMs: 50 })
    request(h, 'el-exp', { expiresAt: new Date(Date.now() + 300).toISOString() })
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toEqual([]))
    expect(h.elicitations.snapshot().resolved).toMatchObject([{ id: 'el-exp', state: 'expired' }])
    await vi.waitFor(() => expect(h.elicitations.snapshot().resolved).toEqual([]))
  })

  it('renders nothing and answers unsupported on a server without elicitation methods', async () => {
    const h = await setup((server) => {
      server.features = METHOD_NAMES.filter(
        (method) => method !== 'elicitation.list' && method !== 'elicitation.answer',
      )
    })
    expect(h.elicitations.snapshot().pending).toEqual([])
    expect(h.elicitations.snapshot().resolved).toEqual([])
    request(h, 'el-old')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(h.elicitations.snapshot().pending).toEqual([])
    expect(
      await h.elicitations.answer('el-old', 'accept', { confirm: true, mode: 'short' }),
    ).toEqual({
      ok: false,
      reason: 'unsupported',
    })
    expect(answers(h.server)).toEqual([])
  })

  it('reports an answer as unsupported when the server lacks elicitation.answer', async () => {
    const h = await setup((server) => {
      server.features = METHOD_NAMES.filter((method) => method !== 'elicitation.answer')
    })
    request(h, 'el-8')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))
    const result = await h.elicitations.answer('el-8', 'decline')
    expect(result).toMatchObject({ ok: false, reason: 'unsupported' })
    expect(answers(h.server)).toEqual([])
  })

  it('re-hydrates on reset and keeps old history off the cards', async () => {
    const h = await setup()
    request(h, 'el-9')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    h.server.holdEvents = true
    h.server.decideElicitation('el-9', 'declined', 'other-device')
    h.pushEvent({ event: 'reset', seq: 0, data: {} })
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toEqual([]))
    expect(h.elicitations.snapshot().resolved).toEqual([])
    h.server.flushHeld()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.elicitations.snapshot().resolved).toEqual([])
  })

  it('keeps pending cards while Classify Server is offline', async () => {
    const h = await setup()
    request(h, 'el-10')
    await vi.waitFor(() => expect(h.elicitations.snapshot().pending).toHaveLength(1))

    h.server.dropNext = 1000
    await h.server.cut()
    await vi.waitFor(() => expect(h.elicitations.snapshot().state).toBe('offline'))
    expect(h.elicitations.snapshot().pending).toHaveLength(1)
  })
})
