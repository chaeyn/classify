import type { Account } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import {
  SUBSCRIPTION_ENGINE_LIST,
  SUBSCRIPTION_ENGINES,
  engineCliState,
  accountKindLabel,
  deviceActionOf,
  formatElapsed,
  fullestUsageWindow,
  onDeviceStepText,
  signInRowView,
  type SignInPhase,
  groupSubscriptions,
  isSignInCodeFor,
  needsBackupAccount,
  signInJsonSecrets,
  statusPresentation,
  subscriptionAriaLabel,
  usageWindowsOf,
  type ServerAccountEntry,
  type SubscriptionAccount,
  isSubscriptionEngine,
} from './subscriptions'

const chatgpt = (
  id: string,
  label: string,
  status: Extract<Account, { kind: 'chatgpt' }>['status'],
  clientId = 'oaiapp_test',
): Account => ({
  kind: 'chatgpt',
  id,
  label,
  status,
  skipUntil: null,
  error: null,
  clientId,
})

const claude = (
  id: string,
  label: string,
  status: Extract<Account, { kind: 'subscription' }>['status'],
): Account => ({
  kind: 'subscription',
  id,
  label,
  engine: 'claude',
  status,
  skipUntil: null,
  error: null,
})

const apiKey = (
  id: string,
  label: string,
  provider: Extract<Account, { kind: 'api-key' }>['provider'],
  status: Extract<Account, { kind: 'api-key' }>['status'],
): Account => ({
  kind: 'api-key',
  id,
  label,
  provider,
  baseUrl: null,
  status,
  skipUntil: null,
  error: null,
})

describe('statusPresentation', () => {
  it.each([
    ['chatgpt', 'signed-in', 'ok', 'Signed in'],
    ['chatgpt', 'needs-sign-in', 'warn', 'Needs sign-in'],
    ['chatgpt', 'plan-sharing-not-granted', 'warn', 'Plan sharing not granted'],
    ['chatgpt', 'usage-limit-reached', 'warn', 'Usage limit reached'],
    ['chatgpt', 'signed-out', 'muted', 'Signed out'],
    ['subscription', 'signed-in', 'ok', 'Signed in'],
    ['subscription', 'needs-sign-in', 'warn', 'Needs sign-in'],
    ['subscription', 'usage-limit-reached', 'warn', 'Usage limit reached'],
    ['subscription', 'signed-out', 'muted', 'Signed out'],
    ['api-key', 'ok', 'ok', 'OK'],
    ['api-key', 'needs-sign-in', 'warn', 'Needs sign-in'],
    ['api-key', 'unusable', 'warn', 'Unusable'],
    ['api-key', 'unknown', 'muted', 'Unknown'],
  ] as const)('maps %s %s to tone %s and label %s', (kind, status, tone, label) => {
    expect(statusPresentation({ kind, status } as Pick<Account, 'kind' | 'status'>)).toEqual({
      tone,
      label,
    })
  })
})

describe('groupSubscriptions', () => {
  it('merges the same account reported by two servers into one entry with two devices', () => {
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: chatgpt('plan-mac', 'alex@example.com', 'signed-in', 'oaiapp_mac'),
      },
      {
        serverId: 'gpu',
        deviceName: 'GPU server',
        account: chatgpt('plan-gpu', 'alex@example.com', 'usage-limit-reached', 'oaiapp_gpu'),
      },
    ]

    const grouped = groupSubscriptions(entries)
    expect(grouped).toHaveLength(1)
    expect(grouped[0]).toMatchObject({
      kind: 'chatgpt',
      provider: 'chatgpt',
      label: 'alex@example.com',
      identity: 'alex@example.com',
      perDevice: false,
      tone: 'warn',
      statusLabel: 'Usage limit reached',
    })
    expect(grouped[0]?.devices.map((device) => [device.deviceName, device.statusLabel])).toEqual([
      ['GPU server', 'Usage limit reached'],
      ['This Mac', 'Signed in'],
    ])
  })

  it('keeps two different accounts of the same provider as two entries', () => {
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: chatgpt('plan-personal', 'alex@example.com', 'signed-in'),
      },
      {
        serverId: 'home',
        deviceName: 'Home server',
        account: chatgpt('plan-work', 'work@example.com', 'signed-in'),
      },
    ]

    const grouped = groupSubscriptions(entries)
    expect(grouped).toHaveLength(2)
    expect(grouped.map((group) => group.label)).toEqual(['alex@example.com', 'work@example.com'])
    expect(grouped.every((group) => group.devices.length === 1)).toBe(true)
  })

  it('keeps accounts without a stable identity separate per device', () => {
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: claude('claude-1', 'Claude Pro', 'signed-in'),
      },
      {
        serverId: 'home',
        deviceName: 'Home server',
        account: claude('claude-2', 'Claude Pro', 'needs-sign-in'),
      },
    ]

    const grouped = groupSubscriptions(entries)
    expect(grouped).toHaveLength(2)
    expect(grouped.every((group) => group.perDevice)).toBe(true)
    expect(grouped.map((group) => group.devices[0]?.deviceName).sort()).toEqual([
      'Home server',
      'This Mac',
    ])
  })

  it('groups by explicit identity when provided and preserves peak usage', () => {
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        identity: 'sub-user-42',
        usage: 0.4,
        account: chatgpt('plan-1', 'Personal', 'signed-in'),
      },
      {
        serverId: 'home',
        deviceName: 'Home server',
        identity: 'sub-user-42',
        usage: 0.75,
        account: chatgpt('plan-2', 'Personal', 'signed-in'),
      },
    ]

    const grouped = groupSubscriptions(entries)
    const first = grouped[0]
    expect(grouped).toHaveLength(1)
    expect(first?.usage).toBe(0.75)
    expect(first?.devices).toHaveLength(2)
    expect(first ? subscriptionAriaLabel(first) : '').toContain('75% used')
  })

  it('maps the usage snapshot into windows and lets the fullest one drive the ring', () => {
    const now = Date.parse('2026-01-02T03:04:05.000Z')
    const hour = '2026-01-02T04:04:05.000Z'
    const week = '2026-01-08T03:04:05.000Z'
    const withUsage = (id: string, windows: NonNullable<Account['usage']>['windows']): Account => ({
      ...chatgpt(id, 'Personal', 'signed-in'),
      usage: { windows, updatedAt: '2026-01-02T03:00:00.000Z' },
    })
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        identity: 'sub-user-42',
        account: withUsage('plan-1', [
          { id: 'primary', label: '5-hour limit', usedPercent: 42.4, resetsAt: hour },
          { id: 'secondary', label: 'Weekly limit', usedPercent: 12, resetsAt: week },
        ]),
      },
      {
        serverId: 'home',
        deviceName: 'Home server',
        identity: 'sub-user-42',
        account: withUsage('plan-2', [
          { id: 'primary', label: '5-hour limit', usedPercent: 8, resetsAt: null },
          { id: 'secondary', label: 'Weekly limit', usedPercent: 81, resetsAt: week },
        ]),
      },
    ]

    const [group] = groupSubscriptions(entries, [], [], now)
    const mac = group?.devices.find((device) => device.serverId === 'mac')
    const home = group?.devices.find((device) => device.serverId === 'home')
    expect(mac?.usage).toBeCloseTo(0.424)
    expect(mac?.usageWindows).toEqual([
      { id: 'primary', label: '5-hour limit', usedPercent: 42.4, resetsAt: Date.parse(hour) },
      { id: 'secondary', label: 'Weekly limit', usedPercent: 12, resetsAt: Date.parse(week) },
    ])
    expect(home?.usage).toBeCloseTo(0.81)
    expect(home?.usageWindows.map((window) => window.resetsAt)).toEqual([null, Date.parse(week)])
    expect(group?.usage).toBeCloseTo(0.81)
    expect(group?.usageResetsAt).toBe(Date.parse(week))
    expect(group ? subscriptionAriaLabel(group) : '').toContain('81% used')
  })

  it('drops a window whose reset has passed and shows no usage when none is left', () => {
    const now = Date.parse('2026-01-02T03:04:05.000Z')
    const past = '2026-01-02T03:04:05.000Z'
    const later = '2026-01-02T05:00:00.000Z'
    const usage = (windows: NonNullable<Account['usage']>['windows']) => ({
      windows,
      updatedAt: '2026-01-02T03:00:00.000Z',
    })
    expect(
      usageWindowsOf(
        {
          usage: usage([
            { id: 'primary', label: '5-hour limit', usedPercent: 97, resetsAt: past },
            { id: 'secondary', label: 'Weekly limit', usedPercent: 140, resetsAt: later },
            { id: 'other', label: 'Daily limit', usedPercent: -4, resetsAt: null },
          ]),
        },
        now,
      ),
    ).toEqual([
      { id: 'secondary', label: 'Weekly limit', usedPercent: 100, resetsAt: Date.parse(later) },
      { id: 'other', label: 'Daily limit', usedPercent: 0, resetsAt: null },
    ])
    expect(usageWindowsOf({ usage: null }, now)).toEqual([])
    expect(usageWindowsOf({}, now)).toEqual([])
    expect(fullestUsageWindow([])).toBeNull()

    const expired: ServerAccountEntry = {
      serverId: 'mac',
      deviceName: 'This Mac',
      account: {
        ...chatgpt('plan-1', 'Personal', 'signed-in'),
        usage: usage([{ id: 'primary', label: '5-hour limit', usedPercent: 97, resetsAt: past }]),
      },
    }
    const [group] = groupSubscriptions([expired], [], [], now)
    expect(group?.usage).toBeNull()
    expect(group?.usageResetsAt).toBeNull()
    expect(group?.devices[0]?.usageWindows).toEqual([])

    const [unknown] = groupSubscriptions(
      [{ serverId: 'mac', deviceName: 'This Mac', account: claude('c-1', 'Claude', 'signed-in') }],
      [],
      [],
      now,
    )
    expect(unknown?.usage).toBeNull()
    expect(unknown?.devices[0]?.usageWindows).toEqual([])
  })

  it('lets a value set on the entry win over the snapshot', () => {
    const now = Date.parse('2026-01-02T03:04:05.000Z')
    const entry: ServerAccountEntry = {
      serverId: 'mac',
      deviceName: 'This Mac',
      usage: 0.25,
      account: {
        ...chatgpt('plan-1', 'Personal', 'signed-in'),
        usage: {
          windows: [
            {
              id: 'primary',
              label: '5-hour limit',
              usedPercent: 90,
              resetsAt: '2026-01-02T05:00:00.000Z',
            },
          ],
          updatedAt: '2026-01-02T03:00:00.000Z',
        },
      },
    }
    const [group] = groupSubscriptions([entry], [], [], now)
    expect(group?.usage).toBe(0.25)
    expect(group?.usageResetsAt).toBeNull()
    expect(group?.devices[0]?.usageWindows).toHaveLength(1)
  })

  it('maps API key statuses and keeps different providers distinct', () => {
    const entries: ServerAccountEntry[] = [
      {
        serverId: 'home',
        deviceName: 'Home server',
        account: apiKey('key-a', 'alex@example.com', 'anthropic', 'ok'),
      },
      {
        serverId: 'home',
        deviceName: 'Home server',
        account: apiKey('key-o', 'alex@example.com', 'openai', 'unusable'),
      },
    ]

    const grouped = groupSubscriptions(entries)
    expect(grouped).toHaveLength(2)
    expect(grouped.map((group) => [group.provider, group.tone, group.statusLabel])).toEqual([
      ['openai', 'warn', 'Unusable'],
      ['anthropic', 'ok', 'OK'],
    ])
  })
})

describe('deviceActionOf', () => {
  it('removes an API key and signs a subscription in or out', () => {
    expect(deviceActionOf(apiKey('work', 'Work key', 'anthropic', 'ok'))).toBe('remove')
    expect(deviceActionOf(chatgpt('plan', 'Plan', 'signed-in'))).toBe('sign-out')
    expect(deviceActionOf(chatgpt('plan', 'Plan', 'signed-out'))).toBe('sign-in')
    expect(
      deviceActionOf({
        kind: 'subscription',
        id: 'primary',
        label: 'Claude',
        engine: 'claude',
        status: 'usage-limit-reached',
        skipUntil: '2026-11-28T15:00:00.000Z',
        error: 'Claude usage limit reached',
      }),
    ).toBe('sign-out')
    expect(
      deviceActionOf({
        kind: 'subscription',
        id: 'primary',
        label: 'Codex',
        engine: 'codex',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      }),
    ).toBe('sign-in')
    expect(
      deviceActionOf({
        kind: 'subscription',
        id: 'primary',
        label: 'Codex',
        engine: 'codex',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      }),
    ).toBeNull()
  })
})

describe('subscription sign-in presentation', () => {
  const entry = (serverId: string, account: Account): ServerAccountEntry => ({
    serverId,
    deviceName: serverId,
    account,
  })

  it('marks the device that is signing in and the ChatGPT plan-sharing state', () => {
    const [shared, unshared, out] = groupSubscriptions(
      [
        entry('mac', chatgpt('a', 'A plan', 'signed-in')),
        entry('mac', chatgpt('b', 'B plan', 'plan-sharing-not-granted')),
        entry('mac', chatgpt('c', 'C plan', 'signed-out')),
      ],
      [{ serverId: 'mac', accountId: 'c' }],
    )
    expect(shared?.devices[0]).toMatchObject({ planShared: true, signingIn: false })
    expect(shared?.devices[0]?.usageUrl).toMatch(/^https:\/\/chatgpt\.com\//)
    expect(unshared?.devices[0]).toMatchObject({ planShared: false })
    expect(out?.devices[0]).toMatchObject({
      signingIn: true,
      statusLabel: 'Signing in…',
      planShared: null,
    })
    const [claudeGroup] = groupSubscriptions([entry('mac', claude('d', 'Claude', 'signed-in'))])
    expect(claudeGroup?.devices[0]).toMatchObject({ planShared: null, usageUrl: null })
  })

  it('advises a second account until another vendor or an API key backs each subscription', () => {
    const plan = entry('mac', chatgpt('plan', 'Plan', 'signed-in'))
    const pro = entry('mac', claude('pro', 'Pro', 'signed-in'))
    const key = entry('mac', apiKey('key', 'Key', 'openai', 'ok'))
    const codexEntry = entry('mac', {
      kind: 'subscription',
      id: 'primary',
      label: 'Codex',
      engine: 'codex',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    expect(needsBackupAccount(groupSubscriptions([plan]))).toBe(true)
    expect(needsBackupAccount(groupSubscriptions([plan, codexEntry]))).toBe(true)
    expect(needsBackupAccount(groupSubscriptions([codexEntry]))).toBe(false)
    expect(needsBackupAccount(groupSubscriptions([plan, pro]))).toBe(false)
    expect(needsBackupAccount(groupSubscriptions([plan, key]))).toBe(false)
    expect(needsBackupAccount(groupSubscriptions([key]))).toBe(false)
    expect(needsBackupAccount([])).toBe(false)
  })

  it('names each account kind for the model menu', () => {
    expect(accountKindLabel(chatgpt('plan', 'Plan', 'signed-in'))).toBe('ChatGPT plan')
    expect(accountKindLabel(claude('pro', 'Pro', 'signed-in'))).toBe('Claude subscription')
    expect(accountKindLabel(apiKey('key', 'Key', 'openai', 'ok'))).toBe('OpenAI API key')
  })
})

describe('signInRowView', () => {
  it('maps each sign-in phase to the row text and panel', () => {
    const phases: (SignInPhase | null)[] = [
      null,
      { phase: 'preparing' },
      { phase: 'downloading' },
      { phase: 'waiting-for-code', url: 'https://example.com/code' },
      { phase: 'waiting-for-browser', url: 'https://example.com/device', code: 'WXYZ-2345' },
      { phase: 'waiting-for-browser', url: 'https://example.com/link' },
      {
        phase: 'on-device',
        message: 'Run auggie auth login on that device.',
        command: 'auggie auth login',
      },
      { phase: 'verifying' },
      { phase: 'done' },
      { phase: 'failed', reason: 'Claude Code is not installed on this device' },
    ]
    expect(phases.map(signInRowView)).toEqual([
      { text: 'Finish in your browser', panel: null, url: null, code: null, message: null },
      { text: 'Preparing…', panel: null, url: null, code: null, message: null },
      { text: 'Downloading…', panel: null, url: null, code: null, message: null },
      {
        text: 'Waiting for code…',
        panel: 'code',
        url: 'https://example.com/code',
        code: null,
        message: null,
      },
      {
        text: 'Waiting for the browser…',
        panel: 'device-code',
        url: 'https://example.com/device',
        code: 'WXYZ-2345',
        message: null,
      },
      {
        text: 'Waiting for the browser…',
        panel: 'device-code',
        url: 'https://example.com/link',
        code: null,
        message: null,
      },
      {
        text: 'Sign in on that device',
        panel: 'on-device',
        url: null,
        code: 'auggie auth login',
        message: 'Run auggie auth login on that device.',
      },
      { text: 'Checking…', panel: null, url: null, code: null, message: null },
      { text: 'Signed in', panel: null, url: null, code: null, message: null },
      {
        text: 'Claude Code is not installed on this device',
        panel: null,
        url: null,
        code: null,
        message: null,
      },
    ])
  })

  it('formats elapsed whole seconds', () => {
    expect([0, 999, 1000, 61_500, -5].map(formatElapsed)).toEqual(['0s', '0s', '1s', '61s', '0s'])
  })

  it('defines Copilot, Kiro and Auggie in the per-engine table with distinct sign-in variants', () => {
    expect(SUBSCRIPTION_ENGINES.copilot).toMatchObject({
      label: 'GitHub Copilot',
      storage: 'agent',
      signIn: 'device-code',
    })
    expect(SUBSCRIPTION_ENGINES.kiro).toMatchObject({
      label: 'Kiro',
      storage: 'agent',
      signIn: 'device-code',
    })
    expect(SUBSCRIPTION_ENGINES.auggie).toMatchObject({
      label: 'Auggie',
      storage: 'agent',
      signIn: 'code-paste',
      onDeviceCommand: 'auggie auth login',
    })
    expect(SUBSCRIPTION_ENGINES.auggie.codePaste).toMatchObject({
      acceptsUrl: false,
      acceptsJson: true,
    })
    expect(SUBSCRIPTION_ENGINES.auggie.addNote).not.toContain('token print')
    expect(SUBSCRIPTION_ENGINES.auggie.apiKey?.hint).toContain(
      'the session JSON from a signed-in machine',
    )
    const acpEntries: ServerAccountEntry[] = (['copilot', 'kiro', 'auggie'] as const).map(
      (engine) => {
        const account: SubscriptionAccount = {
          kind: 'subscription',
          id: 'primary',
          label: SUBSCRIPTION_ENGINES[engine].label,
          engine,
          status: 'signed-out',
          skipUntil: null,
          error: null,
        }
        return { serverId: 'mac', deviceName: 'This Mac', account }
      },
    )
    const grouped = groupSubscriptions(acpEntries)
    expect(grouped.map((group) => [group.provider, group.label])).toEqual([
      ['copilot', 'GitHub Copilot'],
      ['kiro', 'Kiro'],
      ['auggie', 'Auggie'],
    ])
    for (const group of grouped) {
      expect(group.devices[0]?.action).toBe('sign-in')
      expect(group.devices[0]?.canUseApiKey).toBe(true)
    }
    expect(needsBackupAccount(grouped)).toBe(false)
  })

  it('defines Grok Build without a reported sign-in and Antigravity with one status line', () => {
    expect(SUBSCRIPTION_ENGINES.grok).toMatchObject({
      label: 'Grok Build',
      storage: 'agent',
      signIn: 'device-code',
      reportsStatus: false,
      onDeviceCommand: 'grok login',
    })
    expect(SUBSCRIPTION_ENGINES.grok.apiKey).not.toBeNull()
    expect(SUBSCRIPTION_ENGINES.antigravity).toMatchObject({
      label: 'Antigravity',
      storage: 'agent',
      signIn: 'code-paste',
      apiKey: null,
      reportsStatus: true,
      onDeviceCommand: 'agy acp --login',
    })
    expect(SUBSCRIPTION_ENGINES.antigravity.codePaste?.acceptsUrl).toBe(true)

    const entries: ServerAccountEntry[] = (['grok', 'antigravity'] as const).map((engine) => ({
      serverId: 'mac',
      deviceName: 'This Mac',
      account: {
        kind: 'subscription',
        id: 'primary',
        label: SUBSCRIPTION_ENGINES[engine].label,
        engine,
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    }))
    const grouped = groupSubscriptions(entries)
    expect(grouped.map((g) => [g.provider, g.tone, g.statusLabel])).toEqual([
      ['grok', 'muted', "Sign-in status isn't reported by Grok Build"],
      ['antigravity', 'muted', 'Signed out'],
    ])
    const signedIn = groupSubscriptions(
      [
        {
          serverId: 'mac',
          deviceName: 'This Mac',
          identity: 'person@example.com',
          account: {
            kind: 'subscription',
            id: 'primary',
            label: 'Antigravity',
            engine: 'antigravity',
            status: 'signed-in',
            skipUntil: null,
            error: null,
          },
        },
      ],
      [],
      [
        {
          serverId: 'mac',
          accountId: 'primary',
          engine: 'antigravity',
          tone: 'ok',
          text: 'Signed in to Antigravity.',
        },
      ],
    )
    expect(signedIn[0]?.statusLabel).toBe('Signed in as person@example.com')
    expect(signedIn[0]?.devices[0]?.statusLabel).toBe('Signed in as person@example.com')
    expect(signedIn[0]?.devices[0]?.notice).toBeNull()
    const failed = groupSubscriptions(
      entries.filter(
        (entry) => entry.account.kind === 'subscription' && entry.account.engine === 'antigravity',
      ),
      [],
      [
        {
          serverId: 'mac',
          accountId: 'primary',
          engine: 'antigravity',
          tone: 'error',
          text: 'login failed: the authorization code [redacted] was not accepted',
          retry: 'sign-in',
        },
      ],
    )
    expect(failed[0]?.devices[0]?.statusLabel).toBe('Signed out')
    expect(failed[0]?.devices[0]?.notice?.text).toBe(
      'login failed: the authorization code [redacted] was not accepted',
    )
    expect(grouped[0]?.devices[0]?.canUseApiKey).toBe(true)
    expect(grouped[1]?.devices[0]?.canUseApiKey).toBe(false)
    expect(grouped[0]?.devices[0]?.action).toBe('sign-in')
    expect(grouped[1]?.devices[0]?.action).toBe('sign-in')

    const longLandingUrl = `https://antigravity.example.test/oauth/callback?code=4/0synthetic-code&state=${'x'.repeat(1600)}`
    expect(longLandingUrl.length).toBeGreaterThan(1024)
    expect(longLandingUrl.length).toBeLessThanOrEqual(2048)
    expect(isSignInCodeFor('antigravity', longLandingUrl)).toBe(true)
    expect(isSignInCodeFor('antigravity', '4/0synthetic-code-1234')).toBe(true)
    expect(isSignInCodeFor('antigravity', 'not a code with spaces')).toBe(false)
    expect(isSignInCodeFor('claude', longLandingUrl)).toBe(false)
    expect(isSignInCodeFor('claude', 'good-code#fake-state')).toBe(true)
  })

  it('takes a pasted JSON object as the Auggie sign-in code and names its values as secrets', () => {
    const reply = {
      code: 'synthetic-auggie-code-1234',
      state: 's'.repeat(1800),
      tenant_url: 'https://tenant.example.com/',
      ok: true,
    }
    const pretty = JSON.stringify(reply, null, 2)
    expect(JSON.stringify(reply).length).toBeGreaterThan(1900)
    expect(isSignInCodeFor('auggie', JSON.stringify(reply))).toBe(true)
    expect(isSignInCodeFor('auggie', pretty)).toBe(true)
    expect(isSignInCodeFor('auggie', pretty.replace(/\n/g, ' '))).toBe(true)
    expect(isSignInCodeFor('auggie', 'synthetic-auggie-code-1234')).toBe(false)
    expect(isSignInCodeFor('auggie', '["synthetic-auggie-code-1234"]')).toBe(false)
    expect(isSignInCodeFor('auggie', '{"code":"synthetic-auggie-code-1234"')).toBe(false)
    expect(isSignInCodeFor('auggie', JSON.stringify({ state: 's'.repeat(4096) }))).toBe(false)
    expect(isSignInCodeFor('claude', JSON.stringify(reply))).toBe(false)
    expect(isSignInCodeFor('antigravity', pretty)).toBe(false)
    expect(signInJsonSecrets(pretty)).toEqual([reply.state, reply.tenant_url, reply.code])
    expect(signInJsonSecrets('not json')).toEqual([])
  })

  it('lists OpenCode and Pi after Antigravity as on-device sign-ins with an install command, and never Qwen Code', () => {
    expect(SUBSCRIPTION_ENGINE_LIST.map((spec) => spec.id).slice(-3)).toEqual([
      'antigravity',
      'opencode',
      'pi',
    ])
    const engines = [
      ['opencode', 'OpenCode', 'opencode auth login', 'npm install -g opencode-ai', false],
      ['pi', 'Pi', 'pi', 'npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.35', false],
    ] as const
    for (const [engine, label, command, install, reportsStatus] of engines) {
      expect(SUBSCRIPTION_ENGINES[engine]).toMatchObject({
        label,
        storage: 'agent',
        signIn: 'on-device',
        codePaste: null,
        apiKey: null,
        onDeviceCommand: command,
        reportsStatus,
      })
      expect(engineCliState(engine, null).installCommand).toBe(install)
    }
    expect(isSubscriptionEngine('qwen')).toBe(false)
    expect(SUBSCRIPTION_ENGINE_LIST.some((spec) => /qwen/i.test(spec.label))).toBe(false)
    expect(SUBSCRIPTION_ENGINES.pi.addNote).toContain('/login')

    const grouped = groupSubscriptions(
      engines.map(([engine, label]) => ({
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'subscription',
          id: 'primary',
          label,
          engine,
          status: 'signed-out',
          skipUntil: null,
          error: null,
        },
      })),
    )
    expect(grouped.map((g) => [g.provider, g.tone, g.statusLabel])).toEqual([
      ['opencode', 'muted', "Sign-in status isn't reported by OpenCode"],
      ['pi', 'muted', "Sign-in status isn't reported by Pi"],
    ])
    for (const group of grouped) {
      expect(group.devices[0]?.action).toBe('sign-in')
      expect(group.devices[0]?.canUseApiKey).toBe(false)
    }
  })

  it('names the full on-device step, with the follow-up the CLI asks for', () => {
    expect(onDeviceStepText('pi', 'test-box')).toBe(
      'Open a terminal on test-box, run this command, then type /login and follow the steps.',
    )
    expect(onDeviceStepText('opencode', 'test-box')).toBe(
      'Open a terminal on test-box and run this command.',
    )
  })

  it('stops saying Signing in while a sign-in waits on the person', () => {
    const entry: ServerAccountEntry = {
      serverId: 'mac',
      deviceName: 'test-box',
      account: {
        kind: 'subscription',
        id: 'primary',
        label: 'OpenCode',
        engine: 'opencode',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      },
    }
    const label = (phase: SignInPhase) =>
      groupSubscriptions(
        [entry],
        [{ serverId: 'mac', accountId: 'primary', engine: 'opencode', phase }],
      )[0]?.statusLabel
    expect(label({ phase: 'preparing' })).toBe('Signing in…')
    const unreported = "Sign-in status isn't reported by OpenCode"
    expect(label({ phase: 'on-device', command: 'opencode auth login' })).toBe(unreported)
    expect(label({ phase: 'not-installed', details: '', command: null })).toBe(unreported)
  })

  it('lists Grok Build as the one Grok engine, with an API key route and no Cursor CLI', () => {
    expect(SUBSCRIPTION_ENGINE_LIST.filter((spec) => /grok|cursor/i.test(spec.label))).toEqual([
      SUBSCRIPTION_ENGINES.grok,
    ])
    expect(SUBSCRIPTION_ENGINES.grok).toMatchObject({
      label: 'Grok Build',
      storage: 'agent',
      signIn: 'device-code',
      onDeviceCommand: 'grok login',
    })
    expect(SUBSCRIPTION_ENGINES.grok.apiKey).not.toBeNull()
  })
})

describe('engineCliState', () => {
  it('reports an installed CLI with its version and sign-in and no install command', () => {
    expect(engineCliState('codex', { version: '0.166.0', signedIn: false })).toEqual({
      installed: true,
      signedIn: false,
      version: '0.166.0',
      installCommand: null,
    })
  })

  it('offers the install command for a missing CLI and none where there is no published installer', () => {
    expect(engineCliState('claude', null)).toEqual({
      installed: false,
      signedIn: null,
      version: null,
      installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    })
    expect(engineCliState('grok', null).installCommand).toBeNull()
  })
})

describe('Claude signed-in identity', () => {
  it('shows Signed in as email for a signed-in Claude account and keeps Signed out when signed out', () => {
    const grouped = groupSubscriptions([
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        identity: 'alice@example.com',
        account: {
          kind: 'subscription',
          id: 'claude',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        },
      },
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        identity: 'bob@example.com',
        account: {
          kind: 'subscription',
          id: 'claude-2',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-out',
          skipUntil: null,
          error: null,
        },
      },
    ])
    const alice = grouped.find((group) => group.identity === 'alice@example.com')
    const bob = grouped.find((group) => group.identity === 'bob@example.com')
    expect(alice?.statusLabel).toBe('Signed in as alice@example.com')
    expect(bob?.statusLabel).toBe('Signed out')
  })
})
