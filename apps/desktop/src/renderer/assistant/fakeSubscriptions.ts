import { derivedAccountLabel } from '../../shared/provider-rows'
import {
  buildSubscriptionsSnapshot,
  engineCliState,
  chatgptFailureText,
  isAgentStorageEngine,
  subscriptionEngineSpec,
  type ConnectedServerSummary,
  type ServerAccountEntry,
  type SignInNotice,
  type ChatGptFailureReason,
  type SignInPhase,
  type SignInProgress,
  type SubscriptionActionInput,
  type SubscriptionActionResult,
  type SubscriptionEngine,
  type SubscriptionsApi,
  type SubscriptionsSnapshot,
  ENGINE_CLI_INSTALL,
} from '../../shared/subscriptions'

const FAKE_SERVERS: readonly ConnectedServerSummary[] = [
  {
    serverId: 'local',
    deviceName: 'This Mac',
    url: 'ws://127.0.0.1:4777',
    connected: true,
  },
  {
    serverId: 'home',
    deviceName: 'Home server',
    url: 'wss://home.example.test',
    connected: true,
  },
]

const HOUR_MS = 60 * 60 * 1000

function initialEntries(): ServerAccountEntry[] {
  const now = Date.now()
  return [
    {
      serverId: 'local',
      deviceName: 'This Mac',
      account: {
        kind: 'chatgpt',
        id: 'chatgpt-personal-mac',
        label: 'alex@example.com',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        clientId: 'oaiapp_synthetic_mac',
        usage: {
          windows: [
            {
              id: 'primary',
              label: '5-hour limit',
              usedPercent: 42,
              resetsAt: new Date(now + 2 * HOUR_MS).toISOString(),
            },
            {
              id: 'secondary',
              label: 'Weekly limit',
              usedPercent: 18,
              resetsAt: new Date(now + 4 * 24 * HOUR_MS).toISOString(),
            },
          ],
          updatedAt: new Date(now).toISOString(),
        },
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'chatgpt',
        id: 'chatgpt-personal-home',
        label: 'alex@example.com',
        status: 'usage-limit-reached',
        skipUntil: '2026-11-19T18:00:00.000Z',
        error: 'Usage limit reached',
        clientId: 'oaiapp_synthetic_home',
      },
    },
    {
      serverId: 'local',
      deviceName: 'This Mac',
      account: {
        kind: 'subscription',
        id: 'claude-pro',
        label: 'Claude Pro',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'claude-max',
        label: 'Claude Max',
        engine: 'claude',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'Codex',
        engine: 'codex',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'GitHub Copilot',
        engine: 'copilot',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'Kiro',
        engine: 'kiro',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'Auggie',
        engine: 'auggie',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'Grok Build',
        engine: 'grok',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'Antigravity',
        engine: 'antigravity',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'OpenCode',
        engine: 'opencode',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'subscription',
        id: 'home-primary',
        label: 'Pi',
        engine: 'pi',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'chatgpt',
        id: 'chatgpt-work',
        label: 'team@example.com',
        status: 'plan-sharing-not-granted',
        skipUntil: null,
        error: null,
        clientId: 'oaiapp_synthetic_work',
      },
    },
    {
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'api-key',
        id: 'anthropic-backup',
        label: 'Anthropic backup',
        provider: 'anthropic',
        baseUrl: null,
        status: 'unknown',
        skipUntil: null,
        error: null,
      },
    },
  ]
}

function planEntries(withChatGpt: boolean): ServerAccountEntry[] {
  const entries: ServerAccountEntry[] = [
    {
      serverId: 'local',
      deviceName: 'This Mac',
      account: {
        kind: 'subscription',
        id: 'claude-pro',
        label: 'Claude Pro',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      },
    },
  ]
  if (withChatGpt) {
    entries.push({
      serverId: 'home',
      deviceName: 'Home server',
      account: {
        kind: 'chatgpt',
        id: 'chatgpt',
        label: 'alex@example.com',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        clientId: 'oaiapp_synthetic_home',
      },
    })
  }
  entries.push({
    serverId: 'home',
    deviceName: 'Home server',
    account: {
      kind: 'subscription',
      id: 'home-primary',
      label: 'Codex',
      engine: 'codex',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    },
  })
  return entries
}

function antigravityTwoEntries(): ServerAccountEntry[] {
  const now = Date.now()
  const at = new Date(now).toISOString()
  return [
    {
      serverId: 'local',
      deviceName: 'This Mac',
      identity: 'first@example.com',
      account: {
        kind: 'subscription',
        id: 'engine:antigravity',
        label: 'Antigravity',
        engine: 'antigravity',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        usage: {
          windows: [
            {
              id: 'gemini-5h',
              label: 'Gemini (5-hour)',
              usedPercent: 25,
              resetsAt: new Date(now + 2 * HOUR_MS).toISOString(),
            },
            {
              id: 'gemini-week',
              label: 'Gemini (Weekly)',
              usedPercent: 10,
              resetsAt: new Date(now + 4 * 24 * HOUR_MS).toISOString(),
            },
          ],
          updatedAt: at,
        },
      },
    },
    {
      serverId: 'local',
      deviceName: 'This Mac',
      identity: 'second@example.com',
      account: {
        kind: 'subscription',
        id: 'antigravity-2',
        label: 'Antigravity',
        engine: 'antigravity',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        usage: {
          windows: [
            {
              id: 'gemini-5h',
              label: 'Gemini (5-hour)',
              usedPercent: 62,
              resetsAt: new Date(now + 3 * HOUR_MS).toISOString(),
            },
            {
              id: 'gemini-week',
              label: 'Gemini (Weekly)',
              usedPercent: 41,
              resetsAt: new Date(now + 5 * 24 * HOUR_MS).toISOString(),
            },
          ],
          updatedAt: at,
        },
      },
    },
  ]
}

type FakeSubscriptionSet =
  'default' | 'empty' | 'codex-only' | 'chatgpt-single' | 'antigravity-two' | 'demo'

export function fakeSubscriptionSetOf(value: string | null): FakeSubscriptionSet {
  return value === 'empty' ||
    value === 'codex-only' ||
    value === 'chatgpt-single' ||
    value === 'antigravity-two' ||
    value === 'demo'
    ? value
    : 'default'
}

const FAKE_CLIS: Readonly<Record<string, { version: string; signedIn: boolean } | undefined>> = {
  'home:claude': { version: '2.1.0', signedIn: true },
  'local:claude': { version: '2.1.0', signedIn: true },
  'home:codex': { version: '0.166.0', signedIn: true },
}

function withCli(entries: ServerAccountEntry[]): ServerAccountEntry[] {
  return entries.map((entry) => {
    const { account } = entry
    const engine =
      account.kind === 'subscription' ? account.engine : account.kind === 'chatgpt' ? 'codex' : null
    if (engine === null) return entry
    const found = FAKE_CLIS[`${entry.serverId}:${engine}`]
    return { ...entry, cli: engineCliState(engine, found ?? null) }
  })
}

function demoEntries(): ServerAccountEntry[] {
  const keep = new Set(['chatgpt-personal-mac', 'claude-pro', 'claude-max', 'home-primary'])
  const now = Date.now()
  const entries = initialEntries()
    .filter(({ account }) => keep.has(account.id))
    .filter(({ account }) => !('engine' in account) || ['claude', 'codex'].includes(account.engine))
    .map((entry) =>
      entry.account.kind === 'subscription' && entry.account.status === 'signed-out'
        ? { ...entry, account: { ...entry.account, status: 'signed-in' as const } }
        : entry,
    )
  entries.push({
    serverId: 'home',
    deviceName: 'Home server',
    account: {
      kind: 'chatgpt',
      id: 'chatgpt-team',
      label: 'team@example.com',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      clientId: 'oaiapp_synthetic_team',
      usage: {
        windows: [
          {
            id: 'primary',
            label: '5-hour limit',
            usedPercent: 71,
            resetsAt: new Date(now + 3 * HOUR_MS).toISOString(),
          },
          {
            id: 'secondary',
            label: 'Weekly limit',
            usedPercent: 33,
            resetsAt: new Date(now + 5 * 24 * HOUR_MS).toISOString(),
          },
        ],
        updatedAt: new Date(now).toISOString(),
      },
    },
  })
  entries.push({
    serverId: 'home',
    deviceName: 'Home server',
    account: {
      kind: 'api-key',
      id: 'anthropic-api',
      label: 'Anthropic API',
      provider: 'anthropic',
      baseUrl: null,
      status: 'ok',
      skipUntil: null,
      error: null,
    },
  })
  return entries
}

function entriesOf(set: FakeSubscriptionSet): ServerAccountEntry[] {
  if (set === 'demo') return withCli(demoEntries())
  if (set === 'empty') return []
  if (set === 'codex-only') return withCli(planEntries(false))
  if (set === 'chatgpt-single') return withCli(planEntries(true))
  if (set === 'antigravity-two') return withCli(antigravityTwoEntries())
  return withCli(initialEntries())
}

type FakeSignIn =
  | 'code'
  | 'preparing'
  | 'device-code'
  | 'check-timeout'
  | 'codex-failed'
  | 'chatgpt-failed'
  | 'chatgpt-plan'
  | 'not-installed'
  | 'install-failed'

export function fakeSignInOf(value: string | null): FakeSignIn {
  return value === 'preparing' ||
    value === 'device-code' ||
    value === 'check-timeout' ||
    value === 'codex-failed' ||
    value === 'chatgpt-failed' ||
    value === 'chatgpt-plan' ||
    value === 'not-installed' ||
    value === 'install-failed'
    ? value
    : 'code'
}

const FAKE_TOKEN_REJECTED =
  'HTTP 400 · invalid_grant · the code was already used · the token request was rejected'

const FAKE_PLAN_REFUSED = 'HTTP 400 · invalid_grant · the ChatGPT plan cannot be shared'

function chatgptFailureNotice(
  input: SubscriptionActionInput,
  reason: ChatGptFailureReason,
  detail: string,
): SignInNotice {
  return {
    ...input,
    tone: 'error',
    text: chatgptFailureText(reason, detail),
    retry: 'sign-in',
    reason,
    detail,
  }
}

const FAKE_DEVICE_CODES: Readonly<
  Partial<Record<SubscriptionEngine, { readonly url: string; readonly code?: string }>>
> = {
  codex: { url: 'https://auth.openai.com/codex/device', code: 'WXYZ-2345' },
  copilot: { url: 'https://auth.example.com/login/device', code: 'ABCD-1234' },
  kiro: { url: 'https://auth.example.com/device?user_code=WXYZ-5678', code: 'WXYZ-5678' },
  grok: { url: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-1234', code: 'ABCD-1234' },
}

const FAKE_ANTIGRAVITY_URL = `https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test-antigravity-client.apps.googleusercontent.com&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.example.test%2Foauth%2Fcallback&response_type=code&scope=${encodeURIComponent('openid email profile https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile')}&state=${'s'.repeat(260)}`

const FAKE_AUGGIE_URL =
  'https://auth.augmentcode.com/authorize?response_type=code&client_id=auggie-cli-json-paste&code_challenge=test-challenge&code_challenge_method=S256&state=test-state'

const FAKE_CHECKED =
  'Checked: ~/.local/bin/claude, /opt/homebrew/bin/claude, /usr/local/bin/claude, ~/.npm-global/bin/claude, ~/.claude/local/claude'

function fakeSignInPhase(
  signIn: FakeSignIn,
  engine?: SubscriptionEngine,
  install = false,
): SignInPhase {
  if (signIn === 'preparing') return { phase: 'preparing' }
  if (signIn === 'not-installed' || signIn === 'install-failed') {
    if (!install || signIn === 'install-failed') {
      return {
        phase: 'not-installed',
        details: FAKE_CHECKED,
        command: ENGINE_CLI_INSTALL[engine ?? 'claude'],
        ...(install
          ? {
              failure: {
                text: 'The installer for Claude Code could not reach the network.',
                url: 'https://docs.claude.com/en/docs/claude-code/setup',
              },
            }
          : {}),
      }
    }
  }
  if (engine && subscriptionEngineSpec(engine).signIn === 'on-device') {
    const spec = subscriptionEngineSpec(engine)
    return {
      phase: 'on-device',
      ...(spec.onDeviceCommand ? { command: spec.onDeviceCommand } : {}),
    }
  }
  const deviceCode = engine ? FAKE_DEVICE_CODES[engine] : undefined
  if (deviceCode) {
    return {
      phase: 'waiting-for-browser',
      url: deviceCode.url,
      ...(deviceCode.code ? { code: deviceCode.code } : {}),
    }
  }
  if (
    engine &&
    isAgentStorageEngine(engine) &&
    subscriptionEngineSpec(engine).signIn === 'code-paste'
  ) {
    return {
      phase: 'waiting-for-code',
      url: engine === 'auggie' ? FAKE_AUGGIE_URL : FAKE_ANTIGRAVITY_URL,
    }
  }
  if (signIn === 'device-code') {
    return { phase: 'waiting-for-browser', url: 'https://example.com/device', code: 'WXYZ-2345' }
  }
  return {
    phase: 'waiting-for-code',
    url: 'https://claude.ai/oauth/authorize?code=true&client_id=synthetic',
  }
}

export function createFakeSubscriptions(
  options: { empty?: boolean; set?: FakeSubscriptionSet; signIn?: FakeSignIn } = {},
): SubscriptionsApi {
  const fakeSignIn = options.signIn ?? 'code'
  let entries: ServerAccountEntry[] = entriesOf(
    options.empty ? 'empty' : (options.set ?? 'default'),
  )
  const listeners = new Set<(snapshot: SubscriptionsSnapshot) => void>()
  const waiting = new Map<string, (result: SubscriptionActionResult) => void>()
  const codes = new Map<string, SignInProgress>()
  const notices = new Map<string, SignInNotice>()
  const keyOf = (input: SubscriptionActionInput) =>
    `${input.serverId}/${isAgentStorageEngine(input.engine) ? `${input.engine}/` : ''}${input.accountId}`
  const failChatGpt = (input: SubscriptionActionInput): SubscriptionActionResult => {
    const reason: ChatGptFailureReason =
      fakeSignIn === 'chatgpt-plan' ? 'planNotEligible' : 'tokenRequest'
    const detail = fakeSignIn === 'chatgpt-plan' ? FAKE_PLAN_REFUSED : FAKE_TOKEN_REJECTED
    const notice = chatgptFailureNotice(input, reason, detail)
    notices.set(keyOf(input), notice)
    emit()
    return { ok: false, error: notice.text, reason, detail }
  }
  if (fakeSignIn === 'chatgpt-plan' && (options.set ?? 'default') === 'default') {
    const unlisted = { serverId: 'local', accountId: 'chatgpt' }
    notices.set(
      keyOf(unlisted),
      chatgptFailureNotice(unlisted, 'planNotEligible', FAKE_PLAN_REFUSED),
    )
  }
  if (fakeSignIn === 'chatgpt-failed' && (options.set ?? 'default') === 'default') {
    const unlisted = { serverId: 'local', accountId: 'chatgpt' }
    notices.set(
      keyOf(unlisted),
      chatgptFailureNotice(unlisted, 'tokenRequest', FAKE_TOKEN_REJECTED),
    )
    const listed = { serverId: 'local', accountId: 'chatgpt-personal-mac' }
    notices.set(
      keyOf(listed),
      chatgptFailureNotice(listed, 'idToken', 'the ID token audience is not valid'),
    )
  }
  const matchesEntry = (entry: ServerAccountEntry, input: SubscriptionActionInput) => {
    if (entry.serverId !== input.serverId || entry.account.id !== input.accountId) return false
    const entryEngine =
      entry.account.kind === 'subscription' && isAgentStorageEngine(entry.account.engine)
        ? entry.account.engine
        : undefined
    const targetEngine = isAgentStorageEngine(input.engine) ? input.engine : undefined
    return entryEngine === targetEngine
  }
  const signingIn = (): SignInProgress[] => [
    ...[...waiting.keys()].map((key) => {
      const [serverId = '', accountId = ''] = key.split('/')
      return { serverId, accountId }
    }),
    ...codes.values(),
  ]
  const markSignedIn = (input: SubscriptionActionInput) => {
    const spec = subscriptionEngineSpec(input.engine ?? 'claude')
    if (spec.reportsStatus) {
      entries = entries.map((entry) =>
        matchesEntry(entry, input) && entry.account.kind === 'subscription'
          ? {
              ...entry,
              ...(input.engine === 'antigravity'
                ? {
                    identity:
                      entry.identity ??
                      (entry.account.id === 'antigravity-2'
                        ? 'second@example.com'
                        : 'person@example.com'),
                  }
                : {}),
              account: { ...entry.account, status: 'signed-in' as const, error: null },
            }
          : entry,
      )
    }
    codes.delete(keyOf(input))
    notices.set(keyOf(input), {
      ...input,
      tone: 'ok',
      text: `Signed in to ${spec.signedInLabel}.`,
    })
    emit()
  }
  const waitForBrowser = (input: SubscriptionActionInput) =>
    new Promise<SubscriptionActionResult>((resolve) => {
      waiting.set(keyOf(input), resolve)
      emit()
    })

  const current = (): SubscriptionsSnapshot =>
    buildSubscriptionsSnapshot(FAKE_SERVERS, entries, signingIn(), [...notices.values()])
  const emit = () => {
    const snap = current()
    for (const listener of listeners) listener(snap)
  }

  return {
    async snapshot() {
      return current()
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async signIn({ serverId, accountId, engine, intent }) {
      const lookup: SubscriptionActionInput = {
        serverId,
        accountId,
        ...(engine ? { engine } : {}),
      }
      const index = entries.findIndex((entry) => matchesEntry(entry, lookup))
      if (index < 0) return { ok: false, error: 'Account not found.' }
      const target = entries[index]
      if (!target) return { ok: false, error: 'Account not found.' }
      if (target.account.kind === 'chatgpt') {
        if (fakeSignIn === 'chatgpt-failed' || fakeSignIn === 'chatgpt-plan') {
          return failChatGpt({ serverId, accountId })
        }
        return waitForBrowser({ serverId, accountId })
      }
      if (target.account.kind === 'subscription') {
        const agentEngine = isAgentStorageEngine(target.account.engine)
          ? target.account.engine
          : undefined
        const input: SubscriptionActionInput = {
          serverId,
          accountId,
          ...(agentEngine ? { engine: agentEngine } : {}),
        }
        if (target.account.engine === 'codex' && fakeSignIn === 'codex-failed') {
          notices.set(keyOf(input), {
            ...input,
            tone: 'error',
            text: 'the sign-in timed out; start again',
            retry: 'sign-in',
          })
          emit()
          return { ok: true }
        }
        codes.set(keyOf(input), {
          ...input,
          phase: fakeSignInPhase(fakeSignIn, target.account.engine, intent === 'install'),
          startedAt: Date.now() - 12_000,
        })
        notices.delete(keyOf(input))
        emit()
        return { ok: true }
      }
      const account = { ...target.account, status: 'ok' as const, error: null }
      entries = entries.map((entry, idx) => (idx === index ? { ...entry, account } : entry))
      emit()
      return { ok: true, message: 'Signed in.' }
    },
    async submitCode(input) {
      if (!codes.has(keyOf(input))) return { ok: false, error: 'No sign-in is open.' }
      if (input.engine === 'antigravity' && input.code.includes('wrong-authorization')) {
        codes.delete(keyOf(input))
        const error = 'login failed: the authorization code [redacted] was not accepted'
        notices.set(keyOf(input), { ...input, tone: 'error', text: error, retry: 'sign-in' })
        emit()
        return { ok: false, error }
      }
      markSignedIn(input)
      return { ok: true, message: 'Code sent. Checking the sign-in…' }
    },
    async submitKey(input) {
      if (
        !isAgentStorageEngine(input.engine) ||
        subscriptionEngineSpec(input.engine).apiKey === null
      ) {
        return { ok: false, error: 'This account does not sign in with an API key.' }
      }
      if (!input.apiKey.trim()) return { ok: false, error: 'Enter an API key.' }
      markSignedIn(input)
      return {
        ok: true,
        message: `Signed in to ${subscriptionEngineSpec(input.engine).signedInLabel}.`,
      }
    },
    async rename(input) {
      const index = entries.findIndex((entry) => matchesEntry(entry, input))
      const target = entries[index]
      if (!target) return { ok: false, error: 'Account not found.' }
      const account = { ...target.account, label: input.label }
      entries = entries.map((entry, idx) => (idx === index ? { ...entry, account } : entry))
      emit()
      return { ok: true }
    },
    async check(input) {
      const spec = subscriptionEngineSpec(input.engine ?? 'claude')
      if (!codes.has(keyOf(input))) {
        return { ok: false, error: `${spec.signedInLabel} is not signed in yet.` }
      }
      markSignedIn(input)
      return { ok: true, message: 'Signed in.' }
    },
    async cancel(input) {
      if (codes.delete(keyOf(input))) {
        emit()
        return { ok: true }
      }
      const resolve = waiting.get(keyOf(input))
      if (!resolve) return { ok: false, error: 'No sign-in is open for this account.' }
      waiting.delete(keyOf(input))
      resolve({ ok: false, error: 'Sign-in cancelled.' })
      emit()
      return { ok: true }
    },
    async signOut(input) {
      const index = entries.findIndex((entry) => matchesEntry(entry, input))
      if (index < 0) return { ok: false, error: 'Account not found.' }
      const target = entries[index]
      if (!target) return { ok: false, error: 'Account not found.' }
      const drop = input.intent === 'remove' || target.account.kind === 'api-key'
      if (!drop && (target.account.kind === 'chatgpt' || target.account.kind === 'subscription')) {
        const account = {
          ...target.account,
          status: 'signed-out' as const,
          error: null,
          skipUntil: null,
        }
        entries = entries.map((entry, idx) => (idx === index ? { ...entry, account } : entry))
        emit()
        return { ok: true, message: 'Signed out.' }
      }
      entries = entries.filter((_, idx) => idx !== index)
      emit()
      return { ok: true, message: 'Removed.' }
    },
    async test({ serverId, accountId }) {
      const index = entries.findIndex(
        (entry) => entry.serverId === serverId && entry.account.id === accountId,
      )
      if (index < 0) return { ok: false, error: 'Account not found.' }
      const target = entries[index]
      if (!target) return { ok: false, error: 'Account not found.' }
      if (fakeSignIn === 'check-timeout') {
        const text = "Couldn't check. The Classify Server did not answer in 15 seconds."
        notices.set(keyOf({ serverId, accountId }), {
          serverId,
          accountId,
          tone: 'error',
          text,
          retry: 'test',
        })
        emit()
        return { ok: false, error: text, onRow: true }
      }
      const account =
        target.account.kind === 'api-key'
          ? { ...target.account, status: 'ok' as const, error: null }
          : { ...target.account, status: 'signed-in' as const, error: null, skipUntil: null }
      entries = entries.map((entry, idx) => (idx === index ? { ...entry, account } : entry))
      emit()
      return { ok: true, message: 'Account is ready.' }
    },
    async add(input) {
      const server = FAKE_SERVERS.find((candidate) => candidate.serverId === input.serverId)
      if (!server) return { ok: false, error: 'Server not found.' }
      const provider =
        input.kind === 'chatgpt'
          ? 'chatgpt'
          : input.kind === 'subscription'
            ? input.engine
            : input.provider
      const label = input.label.trim() || derivedAccountLabel(provider)
      if (label === 'error') {
        return {
          ok: false,
          error: `Classify Server refused this account: an account named ${input.id} already exists on ${server.deviceName}. Remove it first, or use another label.`,
        }
      }
      if (input.kind === 'chatgpt') {
        if (fakeSignIn === 'chatgpt-failed' || fakeSignIn === 'chatgpt-plan') {
          return failChatGpt({ serverId: server.serverId, accountId: input.id })
        }
        return waitForBrowser({ serverId: server.serverId, accountId: input.id })
      }
      if (input.kind === 'subscription') {
        entries = [
          ...entries,
          {
            serverId: server.serverId,
            deviceName: server.deviceName,
            account: {
              kind: 'subscription',
              id: input.id,
              label,
              engine: input.engine,
              status: input.engine === 'antigravity' ? 'signed-out' : 'signed-in',
              skipUntil: null,
              error: null,
            },
          },
        ]
        emit()
        return { ok: true, message: 'Added subscription.' }
      }
      if (!input.apiKey.trim()) return { ok: false, error: 'Enter an API key.' }
      entries = [
        ...entries,
        {
          serverId: server.serverId,
          deviceName: server.deviceName,
          account: {
            kind: 'api-key',
            id: input.id,
            label,
            provider: input.provider,
            baseUrl: input.baseUrl?.trim() ? input.baseUrl.trim() : null,
            status: 'ok',
            skipUntil: null,
            error: null,
          },
        },
      ]
      emit()
      return { ok: true, message: 'Saved API key.' }
    },
  }
}
