import { describe, expect, it } from 'vitest'
import {
  canSignInAgain,
  canSignOut,
  deviceActionInput,
  filterConnectItems,
  nextAccountId,
  pickerGroupOf,
  providerRowNames,
  rowMeter,
  signInTarget,
  usageWindowsForGroup,
  CONNECT_ITEMS,
} from './provider-rows'
import {
  groupSubscriptions,
  type ServerAccountEntry,
  type SubscriptionAccount,
} from './subscriptions'

function entry(
  id: string,
  account: SubscriptionAccount,
  usage?: number | null,
): ServerAccountEntry {
  return {
    serverId: 'local',
    deviceName: 'This Mac',
    account,
    ...(usage === undefined ? {} : { usage }),
  }
}

function groupsOf(entries: ServerAccountEntry[]) {
  return groupSubscriptions(entries, [], [], 1_800_000_000_000)
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(label)
  return value
}

describe('provider row names', () => {
  it('titles an API-key account by its name and a subscription by its provider', () => {
    const backup = entry('backup', {
      kind: 'api-key',
      id: 'backup',
      label: 'Anthropic backup',
      provider: 'anthropic',
      baseUrl: null,
      status: 'unknown',
      skipUntil: null,
      error: null,
    })
    const gateway = entry('og', {
      kind: 'api-key',
      id: 'og',
      label: 'OpenGateway',
      provider: 'anthropic',
      baseUrl: 'https://gateway.example.com',
      status: 'ok',
      skipUntil: null,
      error: null,
    })
    const claude = entry('claude', {
      kind: 'subscription',
      id: 'claude',
      label: 'Claude Pro',
      engine: 'claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    const backupNames = providerRowNames(groupsOf([backup, claude]))
    expect(backupNames.find((row) => row.providerKey === 'api:anthropic')).toMatchObject({
      title: 'Anthropic backup',
      mark: 'openai-compatible',
      qualifier: null,
      kindLine: 'API key',
    })
    expect(backupNames.find((row) => row.title === 'Claude')).toMatchObject({
      mark: 'claude',
      qualifier: null,
      kindLine: 'Subscription',
    })
    expect(backupNames.some((row) => row.kindLine.includes('Claude Pro'))).toBe(false)
    const gatewayNames = providerRowNames(groupsOf([gateway, claude]))
    expect(gatewayNames.find((row) => row.providerKey === 'api:anthropic')).toMatchObject({
      title: 'OpenGateway',
      mark: 'openai-compatible',
      qualifier: null,
      kindLine: 'API key',
    })
    expect(
      pickerGroupOf({
        kind: 'api-key',
        id: 'og',
        label: 'OpenGateway',
        provider: 'anthropic',
        baseUrl: 'https://gateway.example.com',
        status: 'ok',
        skipUntil: null,
        error: null,
      }),
    ).toEqual({ title: 'OpenGateway', provider: 'openai-compatible' })
    expect(
      pickerGroupOf({
        kind: 'subscription',
        id: 'claude',
        label: 'Claude Pro',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      }),
    ).toEqual({ title: 'Claude', provider: 'claude' })
  })

  it('adds the plan or email when two accounts share a provider', () => {
    const groups = groupsOf([
      entry('pro', {
        kind: 'subscription',
        id: 'pro',
        label: 'Claude Pro',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      }),
      entry('max', {
        kind: 'subscription',
        id: 'max',
        label: 'Claude Max',
        engine: 'claude',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      }),
      entry('alex', {
        kind: 'chatgpt',
        id: 'alex',
        label: 'alex@example.com',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        clientId: 'oaiapp_example',
      }),
      entry('team', {
        kind: 'chatgpt',
        id: 'team',
        label: 'team@example.com',
        status: 'plan-sharing-not-granted',
        skipUntil: null,
        error: null,
        clientId: 'oaiapp_team',
      }),
    ])
    const names = providerRowNames(groups)
    const claude = names.filter((row) => row.title === 'Claude')
    const chatgpt = names.filter((row) => row.title === 'ChatGPT')
    expect(claude.map((row) => row.kindLine).sort()).toEqual([
      'Subscription · Claude Max',
      'Subscription · Claude Pro',
    ])
    expect(chatgpt.map((row) => row.qualifier).sort()).toEqual([
      'alex@example.com',
      'team@example.com',
    ])
  })

  it('shows a renamed account by its name instead of its email', () => {
    const chatgpt = (id: string, label: string) => ({
      ...entry(id, {
        kind: 'chatgpt',
        id,
        label,
        status: 'signed-in',
        skipUntil: null,
        error: null,
        clientId: `oaiapp_${id}`,
      }),
      identity: `${id}@example.com`,
    })
    const names = providerRowNames(
      groupsOf([chatgpt('alex', 'Personal'), chatgpt('team', 'ChatGPT')]),
    )
    expect(names.map((row) => row.kindLine).sort()).toEqual([
      'Subscription · Personal',
      'Subscription · team@example.com',
    ])
  })

  it('distinguishes multiple Claude accounts with default labels by email or account id', () => {
    const claude = (id: string, identity?: string): ServerAccountEntry => ({
      ...entry(id, {
        kind: 'subscription',
        id,
        label: 'Claude',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      }),
      ...(identity ? { identity } : {}),
    })
    const names = providerRowNames(
      groupsOf([
        claude('claude', 'alice@example.com'),
        claude('claude-2', 'bob@example.com'),
        claude('claude-3'),
      ]),
    )
    expect(names.map((row) => row.kindLine).sort()).toEqual([
      'Subscription · alice@example.com',
      'Subscription · bob@example.com',
      'Subscription · claude-3',
    ])
  })

  it('marks engines that run only as Workers and leaves chat engines plain', () => {
    const engine = (id: 'antigravity' | 'grok' | 'opencode'): ServerAccountEntry =>
      entry(id, {
        kind: 'subscription',
        id: 'primary',
        label: id,
        engine: id,
        status: 'signed-in',
        skipUntil: null,
        error: null,
      })
    const groups = groupsOf([engine('antigravity'), engine('grok'), engine('opencode')])
    const lines = new Map(providerRowNames(groups).map((row) => [row.providerKey, row.kindLine]))
    expect(Object.fromEntries(lines)).toEqual({
      antigravity: 'Subscription',
      grok: 'Subscription',
      opencode: 'Subscription · Workers only',
    })
  })
})

describe('provider row usage fallback', () => {
  const NOW = Date.parse('2026-12-07T00:00:00.000Z')
  const RESET = '2026-12-07T03:00:00.000Z'

  it('falls back to Settings Usage numbers for matching Claude and Antigravity rows', () => {
    const groups = groupsOf([
      {
        ...entry('claude', {
          kind: 'subscription',
          id: 'claude',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        }),
        identity: 'alice@example.com',
      },
      {
        ...entry('claude-2', {
          kind: 'subscription',
          id: 'claude-2',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        }),
        identity: 'bob@example.com',
      },
      {
        ...entry('primary', {
          kind: 'subscription',
          id: 'primary',
          label: 'Antigravity',
          engine: 'antigravity',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        }),
        identity: 'person@example.com',
      },
    ])
    const feed = {
      checkedAt: '2026-12-07T00:00:00.000Z',
      agents: [
        {
          agent: 'claude' as const,
          device: 'This Mac',
          account: 'alice@example.com',
          plan: 'Max',
          limits: [{ name: 'All models', usedPercent: 35, resetsAt: RESET, window: 300 }],
          unknown: null,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
        {
          agent: 'antigravity' as const,
          device: 'This Mac',
          account: 'person@example.com',
          plan: null,
          limits: [
            { name: 'Gemini', usedPercent: 20, resetsAt: RESET, window: 300 },
            { name: 'Gemini', usedPercent: 10, resetsAt: RESET, window: 10_080 },
          ],
          unknown: null,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
      ],
    }
    const alice = must(
      groups.find((group) => group.identity === 'alice@example.com'),
      'alice',
    )
    const bob = must(
      groups.find((group) => group.identity === 'bob@example.com'),
      'bob',
    )
    const agy = must(
      groups.find((group) => group.provider === 'antigravity'),
      'antigravity',
    )
    expect(usageWindowsForGroup(alice, feed, NOW)).toEqual([
      { id: 'claude-0', label: '5-hour limit', usedPercent: 35, resetsAt: Date.parse(RESET) },
    ])
    expect(usageWindowsForGroup(bob, feed, NOW)).toEqual([])
    expect(usageWindowsForGroup(agy, feed, NOW)).toEqual([
      {
        id: 'antigravity-0',
        label: 'Gemini (5-hour)',
        usedPercent: 20,
        resetsAt: Date.parse(RESET),
      },
      {
        id: 'antigravity-1',
        label: 'Gemini (Weekly)',
        usedPercent: 10,
        resetsAt: Date.parse(RESET),
      },
    ])
  })

  it('keeps two Antigravity accounts separate by label and identity with their own usage windows', () => {
    const account = (id: string, identity: string): ServerAccountEntry => ({
      ...entry(id, {
        kind: 'subscription',
        id,
        label: 'Antigravity',
        engine: 'antigravity',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      }),
      identity,
    })
    const groups = groupsOf([
      account('engine:antigravity', 'first@example.com'),
      account('antigravity-2', 'second@example.com'),
    ])
    expect(
      providerRowNames(groups)
        .map((row) => row.kindLine)
        .sort(),
    ).toEqual(['Subscription · first@example.com', 'Subscription · second@example.com'])
    const feed = {
      checkedAt: '2026-12-07T00:00:00.000Z',
      agents: [
        {
          agent: 'antigravity' as const,
          device: 'This Mac',
          name: 'Antigravity',
          account: 'first@example.com',
          plan: null,
          limits: [
            { name: 'Gemini', usedPercent: 25, resetsAt: '2026-12-07T03:00:00.000Z', window: 300 },
          ],
          unknown: null,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
        {
          agent: 'antigravity' as const,
          device: 'This Mac',
          name: 'Antigravity',
          account: 'second@example.com',
          plan: null,
          limits: [
            { name: 'Gemini', usedPercent: 62, resetsAt: '2026-12-07T03:00:00.000Z', window: 300 },
          ],
          unknown: null,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
      ],
    }
    const first = must(
      groups.find((group) => group.identity === 'first@example.com'),
      'first',
    )
    const second = must(
      groups.find((group) => group.identity === 'second@example.com'),
      'second',
    )
    expect(usageWindowsForGroup(first, feed, 1_800_000_000_000)[0]?.usedPercent).toBe(25)
    expect(usageWindowsForGroup(second, feed, 1_800_000_000_000)[0]?.usedPercent).toBe(62)
  })

  it('shows Codex usage feed windows for a ChatGPT account and prefers an online row', () => {
    const group = must(
      groupsOf([
        entry('chatgpt', {
          kind: 'chatgpt',
          id: 'chatgpt',
          label: 'ChatGPT',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_example',
        }),
      ])[0],
      'chatgpt',
    )
    const feed = {
      checkedAt: '2026-12-07T00:00:00.000Z',
      agents: [
        {
          agent: 'codex' as const,
          device: 'Old MacBook Pro',
          plan: 'Pro',
          limits: [{ name: 'Codex', usedPercent: 44, resetsAt: RESET, window: 10_080 }],
          unknown: null,
          offline: true,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
        {
          agent: 'codex' as const,
          device: 'MacBook Pro',
          plan: 'Pro',
          limits: [
            { name: 'Codex', usedPercent: 5, resetsAt: RESET, window: 300 },
            { name: 'Codex', usedPercent: 1, resetsAt: RESET, window: 10_080 },
          ],
          unknown: null,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
      ],
    }
    expect(usageWindowsForGroup(group, feed, NOW)).toEqual([
      { id: 'codex-0', label: '5-hour limit', usedPercent: 5, resetsAt: Date.parse(RESET) },
      { id: 'codex-1', label: 'Weekly limit', usedPercent: 1, resetsAt: Date.parse(RESET) },
    ])
    const single = {
      ...feed,
      agents: [
        {
          agent: 'codex' as const,
          device: 'MacBook Pro',
          plan: 'Pro',
          limits: [{ name: 'Codex', usedPercent: 1, resetsAt: RESET, window: 10_080 }],
          unknown: null,
          checkedAt: '2026-12-07T00:00:00.000Z',
        },
      ],
    }
    expect(usageWindowsForGroup(group, single, NOW)).toEqual([
      { id: 'codex-0', label: 'Weekly limit', usedPercent: 1, resetsAt: Date.parse(RESET) },
    ])
    expect(
      usageWindowsForGroup(
        group,
        { ...single, agents: [{ ...must(single.agents[0], 'codex row'), offline: true }] },
        NOW,
      ),
    ).toEqual([
      { id: 'codex-0', label: 'Weekly limit', usedPercent: 1, resetsAt: Date.parse(RESET) },
    ])
    expect(
      usageWindowsForGroup(
        group,
        {
          ...feed,
          agents: [
            {
              agent: 'codex' as const,
              device: 'MacBook Pro',
              plan: 'Pro',
              limits: [{ name: 'Codex', usedPercent: 1, resetsAt: RESET, window: 10_080 }],
              unknown: 'Device offline',
              checkedAt: '2026-12-07T00:00:00.000Z',
            },
          ],
        },
        NOW,
      ),
    ).toEqual([])
  })
})

describe('provider row meter', () => {
  it('uses a ring for a subscription with usage and an empty ring for an API key', () => {
    const groups = groupsOf([
      entry(
        'alex',
        {
          kind: 'chatgpt',
          id: 'alex',
          label: 'alex@example.com',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_example',
          usage: {
            windows: [{ id: 'primary', label: '5h', usedPercent: 42, resetsAt: null }],
            updatedAt: '2026-11-24T00:00:00.000Z',
          },
        },
        0.42,
      ),
      entry('key', {
        kind: 'api-key',
        id: 'key',
        label: 'Anthropic backup',
        provider: 'anthropic',
        baseUrl: null,
        status: 'ok',
        skipUntil: null,
        error: null,
      }),
      entry('free', {
        kind: 'subscription',
        id: 'free',
        label: 'Claude',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      }),
    ])
    expect(rowMeter(must(groups[0], 'plan'))).toEqual({ kind: 'ring', used: 0.42, empty: false })
    expect(
      rowMeter(
        must(
          groups.find((group) => group.kind === 'api-key'),
          'key',
        ),
      ),
    ).toEqual({
      kind: 'ring',
      used: null,
      empty: true,
    })
    expect(
      rowMeter(
        must(
          groups.find((group) => group.label === 'Claude'),
          'claude',
        ),
      ),
    ).toEqual({
      kind: 'ring',
      used: null,
      empty: true,
    })
  })

  it('replaces the ring when the account needs sign-in or is signed out', () => {
    const groups = groupsOf([
      entry('out', {
        kind: 'subscription',
        id: 'out',
        label: 'Claude Max',
        engine: 'claude',
        status: 'signed-out',
        skipUntil: null,
        error: null,
      }),
      entry('share', {
        kind: 'chatgpt',
        id: 'share',
        label: 'team@example.com',
        status: 'plan-sharing-not-granted',
        skipUntil: null,
        error: 'Plan sharing was not granted',
        clientId: 'oaiapp_team',
      }),
    ])
    expect(
      rowMeter(
        must(
          groups.find((group) => group.label === 'Claude Max'),
          'signed out',
        ),
      ),
    ).toEqual({
      kind: 'status',
      text: 'Signed out',
    })
    expect(
      rowMeter(
        must(
          groups.find((group) => group.label === 'team@example.com'),
          'plan',
        ),
      ),
    ).toEqual({
      kind: 'status',
      text: 'Plan sharing was not granted',
    })
  })
})

describe('provider row actions', () => {
  it('signs in the idle device and signs out only a live subscription', () => {
    const group = must(
      groupsOf([
        entry('mac', {
          kind: 'chatgpt',
          id: 'mac',
          label: 'alex@example.com',
          status: 'signed-out',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_example',
        }),
      ])[0],
      'chatgpt',
    )
    expect(canSignInAgain(group)).toBe(true)
    expect(canSignOut(group)).toBe(false)
    expect(signInTarget(group)?.accountId).toBe('mac')
    expect(deviceActionInput(must(group.devices[0], 'device'), 'remove')).toEqual({
      serverId: 'local',
      accountId: 'mac',
      intent: 'remove',
    })
  })

  it('passes the engine only for an agent-storage subscription', () => {
    const group = must(
      groupsOf([
        entry('home-primary', {
          kind: 'subscription',
          id: 'home-primary',
          label: 'Codex',
          engine: 'codex',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        }),
      ])[0],
      'codex',
    )
    expect(canSignOut(group)).toBe(true)
    expect(deviceActionInput(must(group.devices[0], 'device'))).toEqual({
      serverId: 'local',
      accountId: 'home-primary',
      engine: 'codex',
    })
  })
})

describe('connect catalog', () => {
  it('filters by name and keeps a free id', () => {
    expect(filterConnectItems(CONNECT_ITEMS, 'copilot').map((item) => item.label)).toEqual([
      'GitHub Copilot',
    ])
    expect(
      filterConnectItems(CONNECT_ITEMS, 'claude').some((item) => item.label === 'Claude'),
    ).toBe(true)
    expect(
      CONNECT_ITEMS.some((item) => item.kind === 'api-key' && item.label === 'Anthropic'),
    ).toBe(true)
    expect(nextAccountId('Anthropic', new Set(['anthropic']))).toBe('anthropic-2')
    expect(nextAccountId('ChatGPT', new Set())).toBe('chatgpt')
  })

  it('offers OpenCode and Pi, but not Qwen Code, as subscriptions named after their CLI', () => {
    const subscriptions = CONNECT_ITEMS.filter((item) => item.group === 'subscription')
    expect(subscriptions.slice(-3).map((item) => [item.engine, item.label])).toEqual([
      ['antigravity', 'Antigravity'],
      ['opencode', 'OpenCode'],
      ['pi', 'Pi'],
    ])
    expect(filterConnectItems(CONNECT_ITEMS, 'qwen')).toEqual([])
  })
})
