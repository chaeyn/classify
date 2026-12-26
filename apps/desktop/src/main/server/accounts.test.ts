import { generateKeyPairSync, sign as signBytes } from 'node:crypto'
import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  FeatureMissingError,
  METHOD_NAMES,
  type Account,
} from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serverHasFeature, type ClassifyServerStatus } from '../../shared/connection'
import {
  createServerAccountsService,
  freeAccountId,
  signInPhaseOf,
  type ServerAccountSource,
} from './accounts'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'

function testIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('missing Ed25519 public key')
  return {
    publicKey: jwk.x,
    sign: (text: string) =>
      signBytes(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

function sourceForClient(
  serverId: string,
  url: string,
  client: ClassifyServerClient,
  statusRef: { current: ClassifyServerStatus },
  onEventListeners: Set<
    (frame: Parameters<Parameters<ServerAccountSource['onEvent']>[0]>[0]) => void
  >,
  onStatusListeners: Set<() => void>,
): ServerAccountSource {
  return {
    serverId,
    url: () => url,
    isConnected: () => statusRef.current.kind === 'connected',
    supports: (feature) => serverHasFeature(statusRef.current, feature),
    call: (method, params, answered) => client.call(method, params, answered),
    onEvent: (listener) => {
      onEventListeners.add(listener)
      return () => onEventListeners.delete(listener)
    },
    onStatusChange: (listener) => {
      onStatusListeners.add(listener)
      return () => onStatusListeners.delete(listener)
    },
  }
}

describe('createServerAccountsService', () => {
  const servers: FakeClassifyServer[] = []
  const clients: ClassifyServerClient[] = []

  afterEach(async () => {
    for (const client of clients.splice(0)) client.stop()
    for (const server of servers.splice(0)) await server.close()
  })

  async function connectServer(
    serverId: string,
    primaryName: string,
    features?: readonly string[],
  ) {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    if (features !== undefined) server.features = [...METHOD_NAMES, ...features]
    server.setPrimaryDevice(primaryName)
    const identity = testIdentity()
    const device = server.addDevice(identity.publicKey)
    const statusRef: { current: ClassifyServerStatus } = { current: { kind: 'connecting' } }
    const eventListeners = new Set<
      (frame: Parameters<Parameters<ServerAccountSource['onEvent']>[0]>[0]) => void
    >()
    const statusListeners = new Set<() => void>()
    const client = connectClassifyServer({
      url: server.url,
      device,
      sign: identity.sign,
      headers: () => undefined,
      onStatus: (next) => {
        statusRef.current = next
        for (const listener of statusListeners) listener()
      },
      onRoster: () => undefined,
      onEvent: (frame) => {
        for (const listener of eventListeners) listener(frame)
      },
      delay: () => 25,
    })
    clients.push(client)
    const source = sourceForClient(
      serverId,
      server.url,
      client,
      statusRef,
      eventListeners,
      statusListeners,
    )
    return { server, client, source }
  }

  it('merges accounts from two connected servers and updates live on account events', async () => {
    const mac = await connectServer('mac', 'This Mac')
    const gpu = await connectServer('gpu', 'GPU server')

    const macPlan: Account = {
      kind: 'chatgpt',
      id: 'chatgpt-mac',
      label: 'alex@example.com',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      clientId: 'oaiapp_mac',
    }
    const gpuPlan: Account = {
      kind: 'chatgpt',
      id: 'chatgpt-gpu',
      label: 'alex@example.com',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      clientId: 'oaiapp_gpu',
    }
    const workPlan: Account = {
      kind: 'chatgpt',
      id: 'chatgpt-work',
      label: 'team@example.com',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      clientId: 'oaiapp_work',
    }

    mac.server.setAccount(macPlan)
    gpu.server.setAccount(gpuPlan)
    gpu.server.setAccount(workPlan)

    const service = createServerAccountsService({ sources: [mac.source, gpu.source] })
    try {
      await vi.waitFor(() => {
        const snap = service.snapshot()
        expect(snap.accounts).toHaveLength(2)
        const personal = snap.accounts.find((item) => item.label === 'alex@example.com')
        expect(personal?.devices.map((device) => device.deviceName)).toEqual([
          'GPU server',
          'This Mac',
        ])
        expect(personal?.tone).toBe('ok')
      })

      gpu.server.setAccount({
        ...gpuPlan,
        status: 'usage-limit-reached',
        error: 'Usage limit reached',
      })

      await vi.waitFor(() => {
        const personal = service
          .snapshot()
          .accounts.find((item) => item.label === 'alex@example.com')
        expect(personal?.tone).toBe('warn')
        expect(personal?.statusLabel).toBe('Usage limit reached')
        expect(
          personal?.devices.find((device) => device.deviceName === 'GPU server')?.statusLabel,
        ).toBe('Usage limit reached')
      })

      const signOut = await service.signOut({ serverId: 'gpu', accountId: 'chatgpt-gpu' })
      expect(signOut.ok).toBe(true)

      await vi.waitFor(() => {
        const personal = service
          .snapshot()
          .accounts.find((item) => item.label === 'alex@example.com')
        expect(personal?.tone).toBe('ok')
        expect(
          personal?.devices.find((device) => device.deviceName === 'GPU server')?.statusLabel,
        ).toBe('Signed out')
      })
    } finally {
      service.stop()
    }
  })

  it.each(['remove', undefined] as const)(
    'disconnects an engine on every device where it is connected (intent %s)',
    async (intent) => {
      const box = await connectServer('box', 'test-box')
      box.server.setAgent('primary', 'grok', true)
      box.server.setAgent('linux-box', 'grok', true)
      box.server.setAgent('spare-box', 'grok', true, '0.1.0', false)
      box.server.setAgent('linux-box', 'codex', true)
      const service = createServerAccountsService({ sources: [box.source] })
      try {
        await vi.waitFor(() => {
          expect(service.snapshot().servers[0]?.connected).toBe(true)
        })
        await vi.waitFor(async () => {
          const listed = await box.client.call('agent.list', {})
          expect(listed.agents.filter((agent) => agent.name === 'grok')).toHaveLength(3)
        })

        const result = await service.signOut({
          serverId: 'box',
          accountId: 'primary',
          engine: 'grok',
          ...(intent === undefined ? {} : { intent }),
        })
        expect(result.ok).toBe(true)

        const disconnected = box.server.requests
          .filter((request) => request.method === 'agent.disconnect')
          .map((request) => (request.params as { device: string; name: string }).device)
        expect(disconnected).toEqual(['primary', 'linux-box'])
        const { agents } = await box.client.call('agent.list', {})
        expect(
          agents.filter((agent) => agent.connected).map((a) => `${a.device}/${a.name}`),
        ).toEqual(['linux-box/codex'])
      } finally {
        service.stop()
      }
    },
  )

  it('shows a signed-in engine once when the server also keeps its chat account', async () => {
    const box = await connectServer('box', 'test-box')
    box.server.setAgent('primary', 'antigravity', true)
    box.server.setAccount({
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    const service = createServerAccountsService({ sources: [box.source] })
    try {
      await vi.waitFor(() => {
        const rows = service
          .snapshot()
          .accounts.filter((item) => item.devices.some((device) => device.engine === 'antigravity'))
        expect(rows).toHaveLength(1)
        expect(rows[0]?.devices).toHaveLength(1)
        expect(rows[0]?.devices[0]?.status).toBe('signed-in')
      })
    } finally {
      service.stop()
    }
  })

  it('targets Antigravity sign-in, progress, code, and cancel at one account id', async () => {
    const box = await connectServer('box', 'test-box', [ANTIGRAVITY_ACCOUNTS_FEATURE])
    const first: Account = {
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-out',
      skipUntil: null,
      error: null,
      identity: 'first@example.com',
    }
    const second: Account = {
      kind: 'subscription',
      id: 'antigravity-2',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-out',
      skipUntil: null,
      error: null,
      identity: 'second@example.com',
    }
    box.server.setAccount(first)
    box.server.setAccount(second)
    const service = createServerAccountsService({ sources: [box.source] })
    try {
      await vi.waitFor(() => {
        const antigravity = service
          .snapshot()
          .accounts.flatMap((group) => group.devices)
          .filter((device) => device.engine === 'antigravity')
        expect(antigravity.map((device) => device.accountId).sort()).toEqual([
          'antigravity-2',
          'engine:antigravity',
        ])
      })
      expect(
        service
          .snapshot()
          .accounts.filter((group) => group.provider === 'antigravity')
          .every((group) => group.key.includes('identity:')),
      ).toBe(true)

      const started = await service.signIn({
        serverId: 'box',
        accountId: 'antigravity-2',
        engine: 'antigravity',
      })
      expect(started.ok).toBe(true)
      await vi.waitFor(() =>
        expect(
          box.server.requests.find((request) => request.method === 'account.signIn')?.params,
        ).toEqual({ id: 'primary', engine: 'antigravity', account: 'antigravity-2' }),
      )
      await vi.waitFor(() =>
        expect(service.snapshot().signingIn).toEqual([
          expect.objectContaining({
            accountId: 'antigravity-2',
            engine: 'antigravity',
            phase: { phase: 'waiting-for-code', url: box.server.antigravitySignInUrl },
          }),
        ]),
      )

      const code = box.server.antigravitySignInCode
      const submitted = await service.submitCode({
        serverId: 'box',
        accountId: 'antigravity-2',
        engine: 'antigravity',
        code,
      })
      expect(submitted).toEqual({ ok: true, message: 'Signed in to Antigravity.' })
      expect(
        box.server.requests.find((request) => request.method === 'account.signIn.code')?.params,
      ).toEqual({
        id: 'primary',
        engine: 'antigravity',
        account: 'antigravity-2',
        code,
      })
      await vi.waitFor(() => {
        const listed = service.snapshot().accounts.flatMap((group) => group.devices)
        expect(listed.find((device) => device.accountId === 'antigravity-2')?.status).toBe(
          'signed-in',
        )
        expect(listed.find((device) => device.accountId === 'engine:antigravity')?.status).toBe(
          'signed-out',
        )
      })

      await service.signIn({
        serverId: 'box',
        accountId: 'engine:antigravity',
        engine: 'antigravity',
      })
      const cancelled = await service.cancel({
        serverId: 'box',
        accountId: 'engine:antigravity',
        engine: 'antigravity',
      })
      expect(cancelled.ok).toBe(true)
      expect(
        box.server.requests.find((request) => request.method === 'account.signIn.cancel')?.params,
      ).toEqual({ id: 'primary', engine: 'antigravity', account: 'engine:antigravity' })
      await vi.waitFor(() => expect(service.snapshot().signingIn).toEqual([]))
    } finally {
      service.stop()
    }
  })

  it('keeps the old-server Antigravity flow when the server lacks the feature', async () => {
    const box = await connectServer('box', 'test-box')
    box.server.setAgent('primary', 'antigravity', true)
    box.server.setAccount({
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    const service = createServerAccountsService({ sources: [box.source] })
    try {
      await vi.waitFor(() => {
        const rows = service.snapshot().accounts.filter((item) => item.provider === 'antigravity')
        expect(rows).toHaveLength(1)
        expect(rows[0]?.devices[0]?.accountId).toBe('primary')
      })

      const added = await service.add({
        serverId: 'box',
        kind: 'subscription',
        id: 'antigravity-2',
        label: 'Antigravity',
        engine: 'antigravity',
      })
      expect(added).toEqual({
        ok: false,
        error:
          'Adding another Antigravity account needs a newer Classify Server. Update Classify Server, then try again.',
      })
      expect(box.server.requests.some((request) => request.method === 'account.add')).toBe(false)
      expect(
        await service.rename({
          serverId: 'box',
          accountId: 'engine:antigravity',
          engine: 'antigravity',
          label: 'Work',
        }),
      ).toEqual({ ok: false, error: 'This account cannot be renamed.' })

      await service.signIn({ serverId: 'box', accountId: 'primary', engine: 'antigravity' })
      await vi.waitFor(() =>
        expect(
          box.server.requests.find((request) => request.method === 'account.signIn')?.params,
        ).toEqual({ id: 'primary', engine: 'antigravity' }),
      )
      const params = box.server.requests.find((request) => request.method === 'account.signIn')
        ?.params as Record<string, unknown>
      expect(Object.hasOwn(params, 'account')).toBe(false)
      await service.cancel({ serverId: 'box', accountId: 'primary', engine: 'antigravity' })

      const signOut = await service.signOut({
        serverId: 'box',
        accountId: 'primary',
        engine: 'antigravity',
        intent: 'remove',
      })
      expect(signOut.ok).toBe(true)
      expect(
        box.server.requests
          .filter((request) => request.method === 'agent.disconnect')
          .map((request) => request.params),
      ).toEqual([{ device: 'primary', name: 'antigravity', key: expect.any(String) }])
      expect(
        box.server.requests.find((request) => request.method === 'account.remove')?.params,
      ).toEqual({ id: 'engine:antigravity', key: expect.any(String) })
    } finally {
      service.stop()
    }
  })

  it('adds, renames, and removes one Antigravity account by id on a feature server', async () => {
    const box = await connectServer('box', 'test-box', [ANTIGRAVITY_ACCOUNTS_FEATURE])
    box.server.setAccount({
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      identity: 'first@example.com',
    })
    const service = createServerAccountsService({ sources: [box.source] })
    try {
      await vi.waitFor(() =>
        expect(
          service.snapshot().accounts.filter((group) => group.provider === 'antigravity').length,
        ).toBe(1),
      )
      const added = await service.add({
        serverId: 'box',
        kind: 'subscription',
        id: 'antigravity-2',
        label: 'Antigravity',
        engine: 'antigravity',
      })
      expect(added.ok).toBe(true)
      expect(
        box.server.requests.find((request) => request.method === 'account.add')?.params,
      ).toEqual({
        kind: 'subscription',
        id: 'antigravity-2',
        label: 'Antigravity',
        engine: 'antigravity',
      })
      await vi.waitFor(() =>
        expect(
          service
            .snapshot()
            .accounts.flatMap((group) => group.devices)
            .filter((device) => device.engine === 'antigravity')
            .map((device) => device.accountId)
            .sort(),
        ).toEqual(['antigravity-2', 'engine:antigravity']),
      )

      const renamed = await service.rename({
        serverId: 'box',
        accountId: 'antigravity-2',
        engine: 'antigravity',
        label: 'Work',
      })
      expect(renamed).toEqual({ ok: true, message: 'Renamed the account.' })
      expect(
        box.server.requests.find((request) => request.method === 'account.rename')?.params,
      ).toEqual({ id: 'antigravity-2', key: expect.any(String), label: 'Work' })
      expect(
        service
          .snapshot()
          .accounts.flatMap((group) => group.devices)
          .filter((device) => device.engine === 'antigravity')
          .map((device) => [device.accountId, device.status])
          .sort(),
      ).toEqual([
        ['antigravity-2', 'signed-out'],
        ['engine:antigravity', 'signed-in'],
      ])

      const removed = await service.signOut({
        serverId: 'box',
        accountId: 'antigravity-2',
        engine: 'antigravity',
      })
      expect(removed.ok).toBe(true)
      expect(
        box.server.requests.find((request) => request.method === 'account.remove')?.params,
      ).toEqual({ id: 'antigravity-2', key: expect.any(String) })
      expect(box.server.requests.some((request) => request.method === 'agent.disconnect')).toBe(
        false,
      )
      await vi.waitFor(() =>
        expect(
          service
            .snapshot()
            .accounts.flatMap((group) => group.devices)
            .filter((device) => device.engine === 'antigravity')
            .map((device) => device.accountId),
        ).toEqual(['engine:antigravity']),
      )
    } finally {
      service.stop()
    }
  })

  it('tests an API key account when it is added, without logging the key', async () => {
    const home = await connectServer('home', 'Home server')
    const logs: string[] = []
    const service = createServerAccountsService({
      sources: [home.source],
      log: (message) => logs.push(message),
    })
    try {
      await vi.waitFor(() => {
        expect(service.snapshot().servers[0]?.connected).toBe(true)
      })

      const secretKey = 'sk-synthetic-canary-do-not-log-12345'
      const added = await service.add({
        serverId: 'home',
        kind: 'api-key',
        id: 'anthropic-main',
        label: 'Anthropic backup',
        provider: 'anthropic',
        apiKey: secretKey,
      })
      expect(added.ok).toBe(true)

      await vi.waitFor(() => {
        const card = service.snapshot().accounts.find((item) => item.label === 'Anthropic backup')
        expect(card?.tone).toBe('ok')
        expect(card?.statusLabel).toBe('OK')
      })

      expect(JSON.stringify(service.snapshot())).not.toContain(secretKey)
      expect(logs.join('\n')).not.toContain(secretKey)
    } finally {
      service.stop()
    }
  })
})

describe('signInPhaseOf', () => {
  it('waits for a pasted code, or for the browser when the server sends a user code', () => {
    expect(signInPhaseOf({ url: 'https://example.com/code' })).toEqual({
      phase: 'waiting-for-code',
      url: 'https://example.com/code',
    })
    expect(signInPhaseOf({ url: 'https://example.com/device', userCode: 'WXYZ-2345' })).toEqual({
      phase: 'waiting-for-browser',
      url: 'https://example.com/device',
      code: 'WXYZ-2345',
    })
  })
})

describe('Auggie pasted JSON in the accounts service', () => {
  it('redacts the values of the pasted JSON from an error the server returns', async () => {
    const code = 'test-auggie-echo-canary-13579'
    const sentCodes: unknown[] = []
    const call = (method: string, params: unknown): Promise<unknown> => {
      if (method === 'account.list') return Promise.resolve({ accounts: [] })
      if (method === 'agent.list') return Promise.resolve({ agents: [] })
      if (method === 'device.list') {
        return Promise.resolve({
          devices: [{ id: 'dev-primary', name: 'This Mac', kind: 'primary', revoked: false }],
        })
      }
      if (method === 'account.signIn') {
        return Promise.resolve({ url: 'https://auth.example.com/authorize', signIn: 'sgn-test-1' })
      }
      if (method === 'account.signIn.code') {
        sentCodes.push(params)
        return Promise.resolve({
          outcome: 'failed',
          error: `Authentication failed: the code ${code} was not accepted`,
        })
      }
      return Promise.resolve({})
    }
    const source: ServerAccountSource = {
      serverId: 'mac',
      url: () => 'ws://127.0.0.1:4777',
      isConnected: () => true,
      call: call as ServerAccountSource['call'],
      onEvent: () => () => undefined,
      onStatusChange: () => () => undefined,
    }
    const service = createServerAccountsService({ sources: [source], platform: 'darwin' })
    try {
      const input = { serverId: 'mac', accountId: 'dev-primary', engine: 'auggie' as const }
      await vi.waitFor(async () => expect((await service.signIn(input)).ok).toBe(true))
      await vi.waitFor(() =>
        expect(service.snapshot().signingIn[0]?.phase?.phase).toBe('waiting-for-code'),
      )
      const pasted = JSON.stringify({ code, state: 'test-state' }, null, 2)
      const result = await service.submitCode({ ...input, code: pasted })
      expect(result).toEqual({
        ok: false,
        error: 'Authentication failed: the code [redacted] was not accepted',
      })
      expect(sentCodes).toEqual([{ id: 'dev-primary', engine: 'auggie', code: pasted }])
      expect(JSON.stringify(service.snapshot())).not.toContain(code)
    } finally {
      service.stop()
    }
  })
})

describe('Claude sign-in when the server is already signed in', () => {
  it('keeps the signed-in notice when the server reports the closed sign-in as cancelled', async () => {
    const listeners = new Set<
      (frame: Parameters<Parameters<ServerAccountSource['onEvent']>[0]>[0]) => void
    >()
    const send = (data: Record<string, unknown>) => {
      for (const listener of listeners) {
        listener({ event: 'account.signIn', data } as Parameters<typeof listener>[0])
      }
    }
    const account = {
      kind: 'subscription',
      id: 'claude-test',
      label: 'Claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      engine: 'claude',
    }
    const call = (method: string): Promise<unknown> => {
      if (method === 'account.list') return Promise.resolve({ accounts: [account] })
      if (method === 'agent.list') return Promise.resolve({ agents: [] })
      if (method === 'device.list') return Promise.resolve({ devices: [] })
      if (method === 'account.signIn') {
        send({ signIn: 'sgn-test-2', account: 'claude-test', engine: 'claude', phase: 'preparing' })
        return Promise.resolve({
          url: 'https://claude.example.com/oauth/authorize?x=1',
          signIn: 'sgn-test-2',
        })
      }
      if (method === 'account.test') return Promise.resolve({ outcome: 'ok' })
      if (method === 'account.signIn.cancel') {
        send({
          signIn: 'sgn-test-2',
          account: 'claude-test',
          engine: 'claude',
          phase: 'failed',
          reason: 'the sign-in was cancelled',
        })
        return Promise.resolve({})
      }
      return Promise.resolve({})
    }
    const source: ServerAccountSource = {
      serverId: 'mac',
      url: () => 'ws://127.0.0.1:4777',
      isConnected: () => true,
      call: call as ServerAccountSource['call'],
      onEvent: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      onStatusChange: () => () => undefined,
    }
    const service = createServerAccountsService({ sources: [source], platform: 'darwin' })
    try {
      await vi.waitFor(async () =>
        expect((await service.signIn({ serverId: 'mac', accountId: 'claude-test' })).ok).toBe(true),
      )
      await vi.waitFor(() =>
        expect(service.snapshot().notices).toEqual([
          expect.objectContaining({ accountId: 'claude-test', tone: 'ok' }),
        ]),
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(JSON.stringify(service.snapshot())).not.toContain('cancelled')
    } finally {
      service.stop()
    }
  })
})

describe('freeAccountId', () => {
  it('keeps a free id and numbers one that is taken', () => {
    expect(freeAccountId(new Map(), 'claude-claude')).toBe('claude-claude')
    const taken = new Map([
      ['claude-claude', {}],
      ['claude-claude-2', {}],
    ])
    expect(freeAccountId(taken, 'claude-claude')).toBe('claude-claude-3')
  })
})

describe('Claude sign-in when the CLI is not installed', () => {
  const CHECKED = 'Checked: ~/.local/bin/claude, /usr/local/bin/claude'
  const missing = Object.assign(
    new Error(`Claude Code isn't installed on this device.\n${CHECKED}`),
    {
      code: 'unavailable',
    },
  )

  function world(install: unknown) {
    const calls: string[] = []
    let installed = false
    const account = {
      kind: 'subscription',
      id: 'claude-test',
      label: 'Claude',
      status: 'signed-out',
      skipUntil: null,
      error: null,
      engine: 'claude',
    }
    const call = (method: string): Promise<unknown> => {
      calls.push(method)
      if (method === 'account.list') return Promise.resolve({ accounts: [account] })
      if (method === 'agent.list') return Promise.resolve({ agents: [] })
      if (method === 'device.list') return Promise.resolve({ devices: [] })
      if (method === 'agent.install') {
        if (install instanceof Error) return Promise.reject(install)
        installed = (install as { outcome: string }).outcome === 'ok'
        return Promise.resolve(install)
      }
      if (method === 'account.signIn') {
        if (!installed) return Promise.reject(missing)
        return Promise.resolve({
          url: 'https://claude.example.com/oauth/authorize?x=1',
          signIn: 'sgn-1',
        })
      }
      if (method === 'account.test') return new Promise(() => undefined)
      return Promise.resolve({})
    }
    const source: ServerAccountSource = {
      serverId: 'mac',
      url: () => 'ws://127.0.0.1:4777',
      isConnected: () => true,
      call: call as ServerAccountSource['call'],
      onEvent: () => () => undefined,
      onStatusChange: () => () => undefined,
    }
    return {
      calls,
      service: createServerAccountsService({ sources: [source], platform: 'darwin' }),
    }
  }

  const phaseOf = (service: ReturnType<typeof world>['service']) =>
    service.snapshot().signingIn.find((entry) => entry.accountId === 'claude-test')?.phase

  it('shows an install state with the install command and the checked paths, not an error', async () => {
    const { calls, service } = world({ outcome: 'ok' })
    try {
      await vi.waitFor(async () =>
        expect((await service.signIn({ serverId: 'mac', accountId: 'claude-test' })).ok).toBe(true),
      )
      await vi.waitFor(() =>
        expect(phaseOf(service)).toEqual({
          phase: 'not-installed',
          details: CHECKED,
          command: 'curl -fsSL https://claude.ai/install.sh | bash',
        }),
      )
      expect(service.snapshot().notices).toEqual([])
      expect(calls).not.toContain('agent.install')
    } finally {
      service.stop()
    }
  })

  it('installs on the press of Install, then continues the sign-in without a second click', async () => {
    const { calls, service } = world({ outcome: 'ok' })
    try {
      await vi.waitFor(async () =>
        expect(
          (await service.signIn({ serverId: 'mac', accountId: 'claude-test', intent: 'install' }))
            .ok,
        ).toBe(true),
      )
      await vi.waitFor(() =>
        expect(phaseOf(service)).toEqual({
          phase: 'waiting-for-code',
          url: 'https://claude.example.com/oauth/authorize?x=1',
        }),
      )
      expect(calls.indexOf('agent.install')).toBeLessThan(calls.lastIndexOf('account.signIn'))
    } finally {
      service.stop()
    }
  })

  it('keeps the install state with the reason and the vendor link when the install fails', async () => {
    const failed = {
      outcome: 'failed',
      error: 'The installer for Claude Code could not reach the network.',
      url: 'https://docs.claude.com/en/docs/claude-code/setup',
    }
    const { calls, service } = world(failed)
    try {
      await vi.waitFor(async () =>
        expect(
          (await service.signIn({ serverId: 'mac', accountId: 'claude-test', intent: 'install' }))
            .ok,
        ).toBe(true),
      )
      await vi.waitFor(() =>
        expect(phaseOf(service)).toEqual({
          phase: 'not-installed',
          details: '',
          command: 'curl -fsSL https://claude.ai/install.sh | bash',
          failure: { text: failed.error, url: failed.url },
        }),
      )
      expect(calls.filter((method) => method === 'account.signIn')).toEqual([])
    } finally {
      service.stop()
    }
  })

  it('tells an older server needs an update instead of showing the raw method error', async () => {
    const { service } = world(new FeatureMissingError({ side: 'server', feature: 'agent.install' }))
    try {
      await vi.waitFor(async () =>
        expect(
          (await service.signIn({ serverId: 'mac', accountId: 'claude-test', intent: 'install' }))
            .ok,
        ).toBe(true),
      )
      await vi.waitFor(() =>
        expect(phaseOf(service)).toEqual({
          phase: 'not-installed',
          details: '',
          command: 'curl -fsSL https://claude.ai/install.sh | bash',
          failure: { text: 'This needs a newer Classify Server. Update Classify Server.' },
        }),
      )
    } finally {
      service.stop()
    }
  })

  it('carries account identity from Classify Server onto Claude entries and status labels', async () => {
    const accounts = [
      {
        kind: 'subscription' as const,
        id: 'claude',
        label: 'Claude',
        engine: 'claude' as const,
        status: 'signed-in' as const,
        skipUntil: null,
        error: null,
        identity: 'alice@example.com',
      },
      {
        kind: 'subscription' as const,
        id: 'claude-2',
        label: 'Claude',
        engine: 'claude' as const,
        status: 'signed-in' as const,
        skipUntil: null,
        error: null,
        identity: 'bob@example.com',
      },
    ]
    const source: ServerAccountSource = {
      serverId: 'mac',
      url: () => 'ws://127.0.0.1:4777',
      isConnected: () => true,
      call: ((method: string) => {
        if (method === 'account.list') return Promise.resolve({ accounts })
        if (method === 'device.list') {
          return Promise.resolve({
            devices: [{ id: 'primary', name: 'This Mac', kind: 'primary', revoked: false }],
          })
        }
        if (method === 'agent.list') return Promise.resolve({ agents: [] })
        return Promise.resolve({})
      }) as ServerAccountSource['call'],
      onEvent: () => () => undefined,
      onStatusChange: () => () => undefined,
    }
    const service = createServerAccountsService({ sources: [source], platform: 'darwin' })
    try {
      await vi.waitFor(() => expect(service.snapshot().accounts).toHaveLength(2))
      expect(
        service
          .snapshot()
          .accounts.map((group) => [group.identity, group.statusLabel])
          .sort(),
      ).toEqual([
        ['alice@example.com', 'Signed in as alice@example.com'],
        ['bob@example.com', 'Signed in as bob@example.com'],
      ])
    } finally {
      service.stop()
    }
  })
})

describe('Qwen Code on the accounts service', () => {
  it('lists no Qwen Code row for the device agent or an engine:qwen account an older build left', async () => {
    const call = (method: string): Promise<unknown> => {
      if (method === 'account.list') {
        return Promise.resolve({
          accounts: [
            {
              kind: 'subscription',
              id: 'old-qwen',
              label: 'Qwen Code',
              engine: 'qwen',
              status: 'signed-in',
              skipUntil: null,
              error: null,
            },
          ],
        })
      }
      if (method === 'agent.list') {
        return Promise.resolve({
          agents: [
            {
              device: 'dev-primary',
              name: 'qwen',
              version: '0.29.9',
              signedIn: true,
              connected: true,
              checkedAt: '2026-12-11T00:00:00.000Z',
            },
            {
              device: 'dev-primary',
              name: 'opencode',
              version: '1.19.6',
              signedIn: true,
              connected: true,
              checkedAt: '2026-12-11T00:00:00.000Z',
            },
          ],
        })
      }
      if (method === 'device.list') {
        return Promise.resolve({
          devices: [{ id: 'dev-primary', kind: 'primary', name: 'test-box', revoked: false }],
        })
      }
      return Promise.resolve({})
    }
    const source: ServerAccountSource = {
      serverId: 'mac',
      url: () => 'ws://127.0.0.1:4777',
      isConnected: () => true,
      call: call as ServerAccountSource['call'],
      onEvent: () => () => undefined,
      onStatusChange: () => () => undefined,
    }
    const service = createServerAccountsService({ sources: [source], platform: 'darwin' })
    try {
      await vi.waitFor(() =>
        expect(
          service
            .snapshot()
            .entries.some(
              (entry) =>
                entry.account.kind === 'subscription' && entry.account.engine === 'opencode',
            ),
        ).toBe(true),
      )
      const entries = service.snapshot().entries
      expect(entries.some((entry) => entry.account.id === 'old-qwen')).toBe(false)
      expect(
        entries.some(
          (entry) => 'engine' in entry.account && String(entry.account.engine) === 'qwen',
        ),
      ).toBe(false)
    } finally {
      service.stop()
    }
  })
})
