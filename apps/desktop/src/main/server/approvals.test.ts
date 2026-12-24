import { testDevice } from './test-device'
import { METHOD_NAMES, type ErrorCode, type EventFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest } from '../../shared/approvals'
import { createServerApprovalsService, toApprovalRequest } from './approvals'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(before?: (server: FakeClassifyServer) => void) {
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
  const notified: ApprovalRequest[] = []
  let ids = 0
  const approvals = createServerApprovalsService({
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
    notify: (request) => notified.push(request),
    newId: () => `key-${String(++ids)}`,
  })
  cleanups.push(() => approvals.stop())
  await vi.waitFor(() => expect(approvals.snapshot().state).toBe('connected'))
  return { server, approvals, notified }
}

describe('toApprovalRequest', () => {
  const approval = {
    kind: 'ask' as const,
    id: 'ap-1',
    bot: 'scout',
    conversation: 'team-1',
    tool: 'shell',
    summary: 'npm test',
    detail: '',
    createdAt: new Date(0).toISOString(),
    expiresAt: new Date(0).toISOString(),
    state: 'pending' as const,
    decidedBy: null,
    decidedAt: null,
  }

  it('carries the session key of the conversation the request waits in', () => {
    const keys = (id: string) => (id === 'team-1' ? 'agent:lead:group-team-1' : null)
    expect(toApprovalRequest(approval, keys).sessionKey).toBe('agent:lead:group-team-1')
  })

  it("falls back to the bot's main conversation while the conversation is not known", () => {
    expect(toApprovalRequest(approval, () => null).sessionKey).toBe('agent:scout:main')
    expect(toApprovalRequest(approval).sessionKey).toBe('agent:scout:main')
  })
})

describe('Classify Server approvals', () => {
  it('lists the pending approvals on connect', async () => {
    const h = await setup((server) =>
      server.requestApproval({ id: 'ap-1', bot: 'scout', tool: 'shell', summary: 'rm -rf build' }),
    )
    await vi.waitFor(() => expect(h.approvals.snapshot().pending).toHaveLength(1))
    expect(h.approvals.snapshot().pending[0]).toEqual({
      id: 'ap-1',
      kind: 'plugin',
      agentId: 'scout',
      sessionKey: 'agent:scout:main',
      action: 'rm -rf build',
      detail: null,
      target: 'shell',
      severity: null,
      createdAtMs: null,
      expiresAtMs: expect.any(Number) as number,
    })
    expect(h.notified).toEqual([])
  })

  it('adds a new approval from its event and notifies once', async () => {
    const h = await setup()
    h.server.requestApproval({
      id: 'ap-2',
      bot: 'scout',
      tool: 'shell',
      summary: 'git push',
      detail: 'in the repo folder',
    })
    await vi.waitFor(() => expect(h.approvals.has('ap-2')).toBe(true))
    expect(h.notified.map((request) => request.id)).toEqual(['ap-2'])
    expect(h.approvals.snapshot().pending[0]?.detail).toBe('in the repo folder')
  })

  it('resolves with approval.resolve and drops the card', async () => {
    const h = await setup()
    h.server.requestApproval({ id: 'ap-3', bot: 'scout', tool: 'shell', summary: 'ls' })
    await vi.waitFor(() => expect(h.approvals.has('ap-3')).toBe(true))

    expect(await h.approvals.resolve('ap-3', 'allow-once')).toEqual({ ok: true })
    expect(h.approvals.snapshot().pending).toEqual([])
    expect(h.server.approval('ap-3')?.state).toBe('allowed')
    expect(
      h.server.requests.flatMap((request) =>
        request.method === 'approval.resolve' ? [request.params] : [],
      ),
    ).toEqual([{ id: 'ap-3', decision: 'allow-once', key: 'key-1' }])
  })

  it('denies, and says when another client answered first', async () => {
    const h = await setup()
    h.server.requestApproval({ id: 'ap-4', bot: 'scout', tool: 'shell', summary: 'ls' })
    h.server.requestApproval({ id: 'ap-5', bot: 'scout', tool: 'shell', summary: 'pwd' })
    await vi.waitFor(() => expect(h.approvals.snapshot().pending).toHaveLength(2))

    expect(await h.approvals.resolve('ap-4', 'deny')).toEqual({ ok: true })
    expect(h.server.approval('ap-4')?.state).toBe('denied')

    h.server.holdEvents = true
    h.server.decideApproval('ap-5', 'allowed', 'other-device')
    expect(await h.approvals.resolve('ap-5', 'deny')).toEqual({
      ok: false,
      reason: 'already-resolved',
    })
    expect(h.approvals.snapshot().pending).toEqual([])
    expect(await h.approvals.resolve('ap-5', 'deny')).toEqual({ ok: false, reason: 'not-pending' })
  })

  it('edits a draft approval with a keyed approval.edit call', async () => {
    const h = await setup()
    h.server.requestDraft({
      id: 'draft-1',
      bot: 'scout',
      summary: 'chat/work post_reply',
      preview: {
        form: 'table',
        address: 'chat/work',
        rows: [
          { name: 'channel', value: 'release' },
          { name: 'text', value: 'hi' },
        ],
      },
    })
    await vi.waitFor(() => expect(h.approvals.has('draft-1')).toBe(true))

    expect(await h.approvals.edit('draft-1', { channel: 'release', text: 'edited' })).toEqual({
      ok: true,
      arguments: { channel: 'release', text: 'edited' },
      observed: null,
      preview: {
        form: 'table',
        address: 'chat/work',
        rows: [
          { name: 'channel', value: 'release' },
          { name: 'text', value: 'edited' },
        ],
      },
      recipientChanged: false,
    })
    expect(
      h.server.requests.flatMap((request) =>
        request.method === 'approval.edit' ? [request.params] : [],
      ),
    ).toEqual([
      {
        id: 'draft-1',
        arguments: { channel: 'release', text: 'edited' },
        key: 'key-1',
      },
    ])
  })

  it('reports an edit as unsupported when the server lacks approval.edit', async () => {
    const h = await setup((server) => {
      server.features = METHOD_NAMES.filter((method) => method !== 'approval.edit')
    })
    h.server.requestDraft({
      id: 'draft-1',
      bot: 'scout',
      summary: 'chat/work post_reply',
      preview: { form: 'table', address: 'chat/work', rows: [{ name: 'text', value: 'hi' }] },
    })
    await vi.waitFor(() => expect(h.approvals.has('draft-1')).toBe(true))

    expect(await h.approvals.edit('draft-1', { text: 'edited' })).toEqual({
      ok: false,
      reason: 'unsupported',
    })
    expect(
      h.server.requests.flatMap((request) =>
        request.method === 'approval.edit' ? [request.params] : [],
      ),
    ).toEqual([])
  })

  it('maps edit error codes and forgets a missing or answered draft', async () => {
    const h = await setup()
    expect(await h.approvals.edit('missing', { text: 'edited' })).toEqual({
      ok: false,
      reason: 'not_found',
    })

    const codes: readonly ErrorCode[] = [
      'not_found',
      'invalid_params',
      'conflict',
      'forbidden',
      'unavailable',
    ]
    for (const code of codes) {
      const id = `draft-${code}`
      h.server.requestDraft({
        id,
        bot: 'scout',
        summary: 'chat/work post_reply',
        preview: { form: 'table', address: 'chat/work', rows: [{ name: 'text', value: 'hi' }] },
      })
      await vi.waitFor(() => expect(h.approvals.has(id)).toBe(true))
      h.server.failNext = 'approval.edit'
      h.server.failNextCode = code
      expect(await h.approvals.edit(id, { text: 'edited' })).toEqual({
        ok: false,
        reason: code,
        message: 'approval.edit failed',
      })
      if (code === 'not_found' || code === 'conflict') {
        expect(h.approvals.has(id)).toBe(false)
      }
    }

    h.server.requestDraft({
      id: 'draft-internal',
      bot: 'scout',
      summary: 'chat/work post_reply',
      preview: { form: 'table', address: 'chat/work', rows: [{ name: 'text', value: 'hi' }] },
    })
    await vi.waitFor(() => expect(h.approvals.has('draft-internal')).toBe(true))
    h.server.failNext = 'approval.edit'
    h.server.failNextCode = 'internal'
    expect(await h.approvals.edit('draft-internal', { text: 'edited' })).toEqual({
      ok: false,
      reason: 'failed',
      message: 'approval.edit failed',
    })
  })

  it('resolves a run card without putting it in the ask dock', async () => {
    const h = await setup((server) => {
      server.requestApproval({ id: 'ap-ask', bot: 'scout', tool: 'shell', summary: 'ls' })
      server.requestRun({
        id: 'ap-run',
        bot: 'scout',
        command: 'maru profile write --text "Likes tea"',
        reason: 'Save a preference',
        binding: 'a'.repeat(64),
      })
    })
    await vi.waitFor(() => expect(h.approvals.has('ap-run')).toBe(true))
    expect(h.approvals.snapshot().pending.map((request) => request.id)).toEqual(['ap-ask'])
    expect(h.notified).toEqual([])
    expect(await h.approvals.resolve('ap-run', 'allow-once')).toEqual({ ok: true })
    expect(h.approvals.has('ap-run')).toBe(false)
    expect(h.approvals.snapshot().pending.map((request) => request.id)).toEqual(['ap-ask'])
    expect(h.server.approval('ap-run')).toMatchObject({ kind: 'run', state: 'allowed' })
  })
})
