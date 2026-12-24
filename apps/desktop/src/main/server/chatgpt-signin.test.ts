import { createSign, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Account } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerStatus } from '../../shared/connection'
import { createServerAccountsService, type ServerAccountSource } from './accounts'
import { desktopChatGptSignIn, SIGN_IN_HOST_ID_FILE } from './chatgpt-signin'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'

const ISSUER = 'https://issuer.example.test'
const ISSUED = 'oaiapp_testclient0001'
const ACCESS = 'test-access-token-canary-aaaaaaaaaaaaaaaa'
const REFRESH = 'test-refresh-token-canary-bbbbbbbbbbbbbbbb'
const SHARING = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const step of cleanups.splice(0).reverse()) await step()
})

const key = (() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return {
    privateKey: pair.privateKey,
    jwk: { ...pair.publicKey.export({ format: 'jwk' }), kid: 'kid-test', alg: 'RS256' },
  }
})()

function idToken(nonce: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const signing = `${encode({ alg: 'RS256', kid: 'kid-test', typ: 'JWT' })}.${encode({
    iss: ISSUER,
    aud: ISSUED,
    sub: 'subject-synthetic-0001',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce,
  })}`
  const signer = createSign('RSA-SHA256')
  signer.update(signing)
  return `${signing}.${signer.sign(key.privateKey).toString('base64url')}`
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function fakeIssuer(scope = SHARING, tokenAnswer?: () => Response) {
  let authorize = ''
  const forms: string[] = []
  let lastIdToken = ''
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith(`${ISSUER}/.well-known/openid-configuration`)) {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/api/accounts/authorize`,
        token_endpoint: `${ISSUER}/api/accounts/oauth/token`,
        jwks_uri: `${ISSUER}/jwks`,
      })
    }
    if (url === `${ISSUER}/jwks`) return json({ keys: [key.jwk] })
    if (url === `${ISSUER}/api/accounts/oauth/token` && init?.method === 'POST') {
      forms.push(typeof init.body === 'string' ? init.body : '')
      if (tokenAnswer) return tokenAnswer()
      lastIdToken = idToken(new URL(authorize).searchParams.get('nonce') ?? '')
      return json({
        access_token: ACCESS,
        refresh_token: REFRESH,
        id_token: lastIdToken,
        expires_in: 3600,
        token_type: 'Bearer',
        scope,
      })
    }
    throw new Error(`unexpected request ${url}`)
  }
  return {
    fetch: fetchImpl,
    forms,
    get lastIdToken() {
      return lastIdToken
    },
    authorizeUrl: () => authorize,
    open: async (url: string) => {
      authorize = url
      return true
    },
  }
}

async function finishInBrowser(authorize: string, extra: Record<string, string> = {}) {
  const url = new URL(authorize)
  const callback = new URL(url.searchParams.get('redirect_uri') ?? '')
  callback.searchParams.set('code', 'test-code')
  callback.searchParams.set('state', url.searchParams.get('state') ?? '')
  callback.searchParams.set('client_id', ISSUED)
  for (const [name, value] of Object.entries(extra)) callback.searchParams.set(name, value)
  expect(callback.hostname).toBe('127.0.0.1')
  const response = await fetch(callback)
  expect(response.status).toBe(200)
  return response.text()
}

async function treeText(dir: string): Promise<string> {
  const parts: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const target = join(dir, entry.name)
    if (entry.isDirectory()) parts.push(await treeText(target))
    else parts.push(await readFile(target, 'latin1'))
  }
  return parts.join('\n')
}

async function setup(scope = SHARING, tokenAnswer?: () => Response) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const status: { current: ClassifyServerStatus } = { current: { kind: 'connecting' } }
  const statusListeners = new Set<() => void>()
  const eventListeners = new Set<Parameters<ServerAccountSource['onEvent']>[0]>()
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: (next) => {
      status.current = next
      for (const listener of statusListeners) listener()
    },
    onRoster: () => undefined,
    onEvent: (frame) => {
      for (const listener of eventListeners) listener(frame)
    },
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  const userData = await mkdtemp(join(tmpdir(), 'classify-desk-signin-'))
  cleanups.push(() => rm(userData, { recursive: true, force: true }))
  const issuer = fakeIssuer(scope, tokenAnswer)
  const logs: string[] = []
  const finished = { count: 0 }
  const service = createServerAccountsService({
    sources: [
      {
        serverId: 'primary',
        url: () => server.url,
        isConnected: () => status.current.kind === 'connected',
        call: (method, params, answered) => client.call(method, params, answered),
        onEvent: (listener) => {
          eventListeners.add(listener)
          return () => eventListeners.delete(listener)
        },
        onStatusChange: (listener) => {
          statusListeners.add(listener)
          return () => statusListeners.delete(listener)
        },
      },
    ],
    log: (line) => logs.push(line),
    chatgptSignIn: desktopChatGptSignIn({
      hostIdPath: join(userData, SIGN_IN_HOST_ID_FILE),
      issuer: ISSUER,
      fetch: issuer.fetch,
      open: issuer.open,
      timeoutMs: 10_000,
      returnUrl: 'maru://sign-in?to=models',
      language: () => 'en',
    }),
    onSignInFinished: () => {
      finished.count += 1
    },
  })
  cleanups.push(() => service.stop())
  await vi.waitFor(() => expect(service.snapshot().servers[0]?.connected).toBe(true))
  const adds = () =>
    server.requests.flatMap((request) =>
      request.method === 'account.add' ? [request.params as Record<string, unknown>] : [],
    )
  return { server, service, issuer, userData, logs, adds, finished }
}

describe('ChatGPT sign-in from the desktop', () => {
  it('runs the sign-in here, moves the credential with account.add, and keeps no copy', async () => {
    const h = await setup()
    const added = h.service.add({
      serverId: 'primary',
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    await vi.waitFor(() => expect(h.issuer.authorizeUrl()).not.toBe(''))
    expect(h.service.snapshot().signingIn).toEqual([
      { serverId: 'primary', accountId: 'chatgpt-personal' },
    ])
    const authorize = new URL(h.issuer.authorizeUrl())
    expect(authorize.origin).toBe(ISSUER)
    expect(authorize.searchParams.get('client_id')).toBe('dynamic_agent_client')
    expect(authorize.searchParams.get('agent_name_hint')).toBe('Classify')
    expect(authorize.searchParams.get('ext_agent_host_id')).toMatch(/^urn:uuid:/)
    const page = await finishInBrowser(h.issuer.authorizeUrl())

    expect(await added).toEqual({
      ok: true,
      message: 'Signed in. Your plan is shared with Classify Server.',
    })
    expect(page).toContain('data-state="ok"')
    expect(page).toContain('Signed in. Your plan is shared with Classify Server.')
    expect(page).toContain('href="maru://sign-in?to=models"')
    expect(h.finished.count).toBe(1)
    expect(h.adds()).toEqual([
      {
        kind: 'chatgpt',
        id: 'chatgpt-personal',
        label: 'Personal',
        clientId: ISSUED,
        accessToken: ACCESS,
        refreshToken: REFRESH,
        expiresAt: expect.any(String) as string,
        scopes: SHARING.split(' '),
        idToken: h.issuer.lastIdToken,
      },
    ])
    expect(h.issuer.forms.some((form) => form.includes('client_secret'))).toBe(false)
    await vi.waitFor(() =>
      expect(h.service.snapshot().accounts[0]?.devices[0]).toMatchObject({
        accountId: 'chatgpt-personal',
        statusLabel: 'Signed in',
        planShared: true,
        signingIn: false,
      }),
    )
    expect(h.service.snapshot().signingIn).toEqual([])

    expect(await readdir(h.userData)).toEqual([SIGN_IN_HOST_ID_FILE])
    const disk = await treeText(h.userData)
    for (const secret of [ACCESS, REFRESH, h.issuer.lastIdToken]) {
      expect(disk).not.toContain(secret)
      expect(JSON.stringify(h.service.snapshot())).not.toContain(secret)
      expect(h.logs.join('\n')).not.toContain(secret)
    }
  })

  it('signs a signed-out account in again with its issued client id and the same host id', async () => {
    const h = await setup()
    const signedOut: Account = {
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
      status: 'signed-out',
      skipUntil: null,
      error: null,
      clientId: ISSUED,
    }
    h.server.setAccount(signedOut)
    await vi.waitFor(() => expect(h.service.snapshot().accounts).toHaveLength(1))

    const first = h.service.signIn({ serverId: 'primary', accountId: 'chatgpt-personal' })
    await vi.waitFor(() => expect(h.issuer.authorizeUrl()).not.toBe(''))
    const authorize = new URL(h.issuer.authorizeUrl())
    expect(authorize.searchParams.get('client_id')).toBe(ISSUED)
    expect(authorize.searchParams.has('agent_name_hint')).toBe(false)
    await finishInBrowser(h.issuer.authorizeUrl())
    expect(await first).toMatchObject({ ok: true })
    expect(h.adds()).toHaveLength(1)
    expect(h.adds()[0]).toMatchObject({ id: 'chatgpt-personal', clientId: ISSUED })
    const hostId = await readFile(join(h.userData, SIGN_IN_HOST_ID_FILE), 'utf8')
    expect(hostId.trim()).toBe(authorize.searchParams.get('ext_agent_host_id'))
  })

  it('adds no account when the plan was not shared', async () => {
    const h = await setup('openid profile email offline_access')
    const added = h.service.add({
      serverId: 'primary',
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    await vi.waitFor(() => expect(h.issuer.authorizeUrl()).not.toBe(''))
    await finishInBrowser(h.issuer.authorizeUrl())
    expect(await added).toEqual({
      ok: false,
      error:
        'Plan sharing was not granted. Sign in again and allow Classify to use your plan, or add an API key.',
      reason: 'planNotShared',
    })
    expect(h.adds()).toEqual([])
    expect(h.server.accounts()).toEqual([])
    expect(await readdir(h.userData)).toEqual([SIGN_IN_HOST_ID_FILE])
  })

  it('cancels a sign-in that is waiting for the browser', async () => {
    const h = await setup()
    const added = h.service.add({
      serverId: 'primary',
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    await vi.waitFor(() => expect(h.service.snapshot().signingIn).toHaveLength(1))
    expect(await h.service.cancel({ serverId: 'primary', accountId: 'chatgpt-personal' })).toEqual({
      ok: true,
    })
    expect(await added).toEqual({ ok: false, error: 'Sign-in cancelled.', reason: 'cancelled' })
    expect(h.service.snapshot().signingIn).toEqual([])
    expect(h.service.snapshot().notices).toEqual([])
    expect(h.adds()).toEqual([])
  })

  it('says the ChatGPT plan cannot be shared when the code exchange is refused, in the app and on the page', async () => {
    const h = await setup(SHARING, () =>
      json({ error: 'invalid_grant', error_description: 'the code was already used' }, 400),
    )
    const added = h.service.add({
      serverId: 'primary',
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    await vi.waitFor(() => expect(h.issuer.authorizeUrl()).not.toBe(''))
    const page = await finishInBrowser(h.issuer.authorizeUrl())
    const text =
      "Your ChatGPT plan can't be shared with other apps. Sign in with a Plus or Pro plan, or add an OpenAI API key."
    const detail = 'HTTP 400 · invalid_grant'
    expect(await added).toEqual({
      ok: false,
      error: `${text} Details: ${detail}`,
      reason: 'planNotEligible',
      detail,
    })
    expect(page).toContain('data-state="failed"')
    expect(page).toContain(text.replace("'", '&#39;'))
    expect(page).toContain(detail)
    expect(h.finished.count).toBe(1)
    expect(h.adds()).toEqual([])
    expect(h.service.snapshot().notices).toEqual([
      expect.objectContaining({
        serverId: 'primary',
        accountId: 'chatgpt-personal',
        tone: 'error',
        retry: 'sign-in',
        reason: 'planNotEligible',
        detail,
      }),
    ])
    const line = h.logs.find((entry) => entry.startsWith('ChatGPT sign-in failed for primary'))
    expect(line).toContain('code=plan')
    expect(line).toContain('step=token_request')
    expect(line).toContain('status=400')
    expect(line).toContain('error=invalid_grant')
    expect(line).toContain('description="the code was already used"')
    const verifier = new URLSearchParams(h.issuer.forms[0]).get('code_verifier') ?? ''
    expect(verifier).not.toBe('')
    for (const secret of [verifier, 'test-code', ACCESS, REFRESH])
      expect(line).not.toContain(secret)
  })

  it('clears the old notice when a new sign-in starts and names a missing token field', async () => {
    let answer: (() => Response) | undefined = () => json({ error: 'server_error' }, 500)
    const h = await setup(SHARING, () => (answer ? answer() : json({}, 500)))
    const first = h.service.add({
      serverId: 'primary',
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    await vi.waitFor(() => expect(h.issuer.authorizeUrl()).not.toBe(''))
    await finishInBrowser(h.issuer.authorizeUrl())
    expect(await first).toMatchObject({ ok: false, reason: 'tokenRequest' })
    expect(h.service.snapshot().notices).toHaveLength(1)
    answer = () => json({ access_token: ACCESS, scope: SHARING })
    const authorize = h.issuer.authorizeUrl()
    const second = h.service.add({
      serverId: 'primary',
      kind: 'chatgpt',
      id: 'chatgpt-personal',
      label: 'Personal',
    })
    await vi.waitFor(() => expect(h.issuer.authorizeUrl()).not.toBe(authorize))
    expect(h.service.snapshot().notices).toEqual([])
    await finishInBrowser(h.issuer.authorizeUrl())
    expect(await second).toMatchObject({
      ok: false,
      reason: 'tokenResponse',
      detail: 'the token response did not include refresh_token',
    })
  })
})
