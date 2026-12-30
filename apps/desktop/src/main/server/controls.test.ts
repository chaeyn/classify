import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectClassifyServer } from './client'
import { createServerControls, newBotModels, parseModelRef } from './controls'
import { seatSessionKey, teamSessionKey } from '../../shared/teams'
import { FakeClassifyServer, SONNET, testApiAccount as apiAccount } from './fake-server'
import { emptyTaskModels } from '../../shared/task-models'

const KEY = 'agent:scout:main'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(modelOnly?: () => boolean) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  server.setAccount(apiAccount('work', 'Work key'))
  server.setModelList({
    state: 'fresh',
    account: 'work',
    models: [SONNET],
    builtIn: false,
    fetchedAt: '2026-01-02T03:04:05.000Z',
  })
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  let ids = 0
  const controls = createServerControls({
    call: (method, params) => client.call(method, params),
    roster: () => client.roster(),
    newId: () => `key-${String(++ids)}`,
    ...(modelOnly ? { modelOnly } : {}),
  })
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(1))
  const sent = (method: string) =>
    server.requests.flatMap((request) => (request.method === method ? [request.params] : []))
  return { server, client, controls, sent }
}

describe('models for a new bot', () => {
  const option = (ref: string, unavailable: string | null = null) => ({
    ref,
    name: ref,
    unavailable,
    thinkingLevels: [],
    thinkingDefault: null,
  })
  const bot = (id: string, createdAt: string, chain: { account: string; model: string }[]) => ({
    id,
    name: id,
    appearance: {},
    orchestrator: false,
    chain,
    effort: null,
    permission: null,
    allowlist: [],
    device: null,
    createdAt,
  })

  it('suggests the only usable model, and none when there is a choice', () => {
    expect(newBotModels([option('work/a')], []).suggested).toBe('work/a')
    expect(newBotModels([option('work/a'), option('work/b', 'Work key: signed out')], [])).toEqual({
      options: [
        { ref: 'work/a', name: 'work/a', unavailable: null },
        { ref: 'work/b', name: 'work/b', unavailable: 'Work key: signed out' },
      ],
      suggested: 'work/a',
    })
    expect(newBotModels([option('work/a'), option('work/b')], []).suggested).toBeNull()
    expect(newBotModels([], []).suggested).toBeNull()
  })

  it('suggests the model the newest bot uses when it can still be used', () => {
    const models = [option('work/a'), option('work/b'), option('gone/c', 'Gone: signed out')]
    const bots = [
      bot('old', '2026-01-01T00:00:00.000Z', [{ account: 'work', model: 'a' }]),
      bot('new', '2026-01-03T00:00:00.000Z', [{ account: 'gone', model: 'c' }]),
      bot('mid', '2026-01-02T00:00:00.000Z', [{ account: 'work', model: 'b' }]),
    ]
    expect(newBotModels(models, bots).suggested).toBe('work/b')
  })

  it('suggests the Default tier primary first when it can still be used', () => {
    const models = [option('@auto/a'), option('@auto/b'), option('@auto/c', 'Work key: signed out')]
    const bots = [bot('new', '2026-01-03T00:00:00.000Z', [{ account: 'work', model: 'a' }])]
    expect(newBotModels(models, bots, { model: 'b' }).suggested).toBe('@auto/b')
    expect(newBotModels(models, bots, { model: 'c' }).suggested).toBe('@auto/a')
    expect(newBotModels(models, bots, { account: 'work', model: 'b' }).suggested).toBe('@auto/a')
    expect(newBotModels([option('work/a')], [], { model: 'a' }).suggested).toBe('work/a')
  })

  it("lists the server's models with no bot named", async () => {
    const h = await setup()
    expect(await h.controls.newBotModels()).toEqual({
      options: [
        {
          ref: '@auto/claude-sonnet',
          name: 'Claude Sonnet',
          group: 'Work key',
          unavailable: null,
        },
      ],
      suggested: '@auto/claude-sonnet',
    })
  })
})

describe('Classify Server chat controls', () => {
  it('returns the account model list and effort levels without a bot target', async () => {
    const h = await setup()
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    expect(view.models).toMatchObject([
      {
        ref: '@auto/claude-sonnet',
        thinkingLevels: [{ id: 'low' }, { id: 'high' }],
      },
    ])
    expect(h.sent('model.list')).toContainEqual({})
  })

  it('lists each account’s models with their efforts and the bot’s defaults', async () => {
    const h = await setup()
    h.server.updateBot('scout', {
      chain: [{ account: 'work', model: 'claude-sonnet' }],
      effort: 'low',
      permission: 'guarded',
    })
    await vi.waitFor(() => expect(h.client.roster().bots[0]?.effort).toBe('low'))
    const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(view.models).toEqual([
      {
        ref: '@auto/claude-sonnet',
        name: 'Claude Sonnet',
        unavailable: null,
        thinkingLevels: [
          { id: 'low', label: 'low' },
          { id: 'high', label: 'high' },
        ],
        thinkingDefault: null,
        group: 'Work key',
        provider: 'openai-compatible',
        account: 'Work key',
        short: 'Claude Sonnet',
        images: true,
      },
    ])
    expect(view.defaults).toEqual({
      model: '@auto/claude-sonnet',
      thinkingLevel: 'low',
      thinkingLevels: [
        { id: 'low', label: 'low' },
        { id: 'high', label: 'high' },
      ],
      permissionMode: 'guarded',
      tier: null,
    })
    expect(view.settings).toEqual({ model: null, thinkingLevel: null, permissionMode: null })
    expect(view.modelsError).toBeNull()
    expect(view.modelsNotice).toBeNull()
  })

  it('carries model metadata into deduped and account-qualified rows', async () => {
    const h = await setup()
    const metadata = {
      pricing: { input: 3, output: 15 },
      tools: true,
      contextWindow: 200000,
      images: true,
      family: 'claude',
      description: 'Claude Sonnet for tests.',
      releasedAt: '2026-01-01T00:00:00.000Z',
    }
    h.server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [{ ...SONNET, ...metadata }],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    expect(view.models.find((option) => option.ref === '@auto/claude-sonnet')).toMatchObject(
      metadata,
    )
    const advanced = await h.controls.controls({ agentId: null, sessionKey: null, advanced: true })
    expect(advanced.models.find((option) => option.ref === 'work/claude-sonnet')).toMatchObject(
      metadata,
    )
    const plain = await setup()
    plain.server.setModelList({
      state: 'fresh',
      account: 'work',
      models: [{ ...SONNET, contextWindow: null, images: false }],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    const plainOptions = await plain.controls.controls({ agentId: null, sessionKey: null })
    const plainOption = plainOptions.models.find((option) => option.ref === '@auto/claude-sonnet')
    for (const key of [
      'pricing',
      'tools',
      'contextWindow',
      'images',
      'family',
      'description',
      'releasedAt',
    ]) {
      expect(plainOption, key).not.toHaveProperty(key)
    }
  })

  it('merges model metadata when several accounts serve the same model', async () => {
    const h = await setup()
    for (const id of ['claude', 'claude-2']) {
      h.server.setAccount({
        kind: 'subscription',
        id,
        label: 'Claude',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      })
    }
    const metadata = {
      pricing: { input: 15, output: 75 },
      tools: true,
      contextWindow: 200000,
      images: true,
      family: 'claude',
      description: 'Claude Opus 5.5 for deep reasoning.',
    }
    h.server.setModelList({
      state: 'fresh',
      account: 'claude',
      models: [
        {
          ...SONNET,
          id: 'claude-opus-5-5',
          label: 'Claude Opus 5.5',
          contextWindow: null,
          images: false,
        },
      ],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    h.server.setModelList({
      state: 'fresh',
      account: 'claude-2',
      models: [{ ...SONNET, id: 'claude-opus-5-5', label: 'Claude Opus 5.5', ...metadata }],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    expect(view.models.find((option) => option.ref === '@auto/claude-opus-5-5')).toMatchObject(
      metadata,
    )
  })

  it('lists one row for a model served by three Claude accounts', async () => {
    const h = await setup()
    for (const id of ['claude', 'claude-2', 'claude-3']) {
      h.server.setAccount({
        kind: 'subscription',
        id,
        label: 'Claude',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      })
      h.server.setModelList({
        state: 'fresh',
        account: id,
        models: [{ ...SONNET, id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }],
        builtIn: false,
        fetchedAt: '2026-01-02T03:04:05.000Z',
      })
    }
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    const opus = view.models.filter((option) => option.short === 'Claude Opus 5.5')
    expect(opus).toHaveLength(1)
    expect(opus[0]).toMatchObject({
      ref: '@auto/claude-opus-5-5',
      name: 'Claude Opus 5.5',
      group: 'Claude',
      unavailable: null,
    })
  })

  const info = (id: string, name: string, efforts = ['low', 'medium', 'high', 'xhigh', 'max']) => ({
    ...SONNET,
    id,
    label: name,
    name,
    efforts,
  })
  const freshList = (account: string, models: ReturnType<typeof info>[]) => ({
    state: 'fresh' as const,
    account,
    models,
    builtIn: false,
    fetchedAt: '2026-01-02T03:04:05.000Z',
  })
  function addClaudeAccounts(
    h: Awaited<ReturnType<typeof setup>>,
    models: ReturnType<typeof info>[],
  ) {
    for (const id of ['claude', 'claude-2', 'claude-3']) {
      h.server.setAccount({
        kind: 'subscription',
        id,
        label: 'Claude',
        engine: 'claude',
        status: 'signed-in',
        skipUntil: null,
        error: null,
      })
      h.server.setModelList(freshList(id, models))
    }
  }
  function addOtherAccounts(h: Awaited<ReturnType<typeof setup>>) {
    h.server.setAccount({
      kind: 'subscription',
      id: 'engine:antigravity',
      label: 'Antigravity',
      engine: 'antigravity',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    h.server.setModelList(
      freshList('engine:antigravity', [
        info('gemini-3-pro', 'Gemini 3 Pro'),
        info('claude-opus-5-5', 'Claude Opus 5.5'),
        info('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
        info('gemini-3-flash', 'Gemini 3 Flash'),
        info('gemini-4-neon', 'Gemini 4 Neon'),
      ]),
    )
    h.server.setAccount({
      kind: 'api-key',
      id: 'opengateway',
      label: 'OpenGateway',
      provider: 'anthropic',
      baseUrl: 'https://gateway.example.com',
      status: 'ok',
      skipUntil: null,
      error: null,
    })
    h.server.setModelList(
      freshList('opengateway', [
        info('claude-opus-5-5', 'Claude Opus 5.5'),
        info('deepseek/deepseek-v4.1-flash-eco', 'DeepSeek V4.1 Flash Eco', []),
      ]),
    )
  }
  const claudeFleet = [
    info('claude-fable-5-2', 'Claude Fable 5.2'),
    info('claude-opus-5-5', 'Claude Opus 5.5'),
    info('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
    info('claude-haiku-5-5', 'Claude Haiku 5.5'),
    info('claude-opus-5', 'Claude Opus 5'),
    info('claude-sonnet-5', 'Claude Sonnet 5'),
    info('default', 'Default'),
  ]
  const rawClaudeModels = ['claude-fable-5', 'claude-opus-5', 'claude-sonnet-5', 'default'].map(
    (id) => info(id, id),
  )
  async function addTwoBots(h: Awaited<ReturnType<typeof setup>>, model = 'claude-opus-5-5') {
    h.server.createBot('problem', 'InnoLive PM')
    h.server.createBot('normal', 'Normal')
    h.server.updateBot('problem', {
      chain: [{ account: 'claude', model }],
      effort: null,
    })
    h.server.updateBot('normal', {
      chain: [
        { account: 'claude-2', model },
        { account: 'claude-3', model },
        { account: 'claude', model },
      ],
      effort: 'medium',
    })
    await vi.waitFor(() => expect(h.client.roster().bots).toHaveLength(3))
  }

  it('keeps a model in its provider group when an earlier account group also reports it', async () => {
    const h = await setup()
    addOtherAccounts(h)
    addClaudeAccounts(h, claudeFleet)
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    const opus = view.models.filter((option) => option.ref === '@auto/claude-opus-5-5')
    expect(opus).toHaveLength(1)
    expect(opus[0]).toMatchObject({
      group: 'Claude',
      provider: 'claude',
      account: 'Claude',
      unavailable: null,
    })
    expect(
      view.models.filter((option) => option.group === 'Claude').map((option) => option.short),
    ).toEqual([
      'Claude Fable 5.2',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
      'Claude Haiku 5.5',
      'Claude Opus 5',
      'Claude Sonnet 5',
      'Default',
    ])
    expect(
      view.models.filter((option) => option.group === 'Antigravity').map((option) => option.short),
    ).toEqual(['Gemini 3 Pro', 'Gemini 3 Flash', 'Gemini 4 Neon'])
    expect(
      view.models.filter((option) => option.group === 'OpenGateway').map((option) => option.short),
    ).toEqual(['DeepSeek V4.1 Flash Eco'])
  })

  it('shows Opus 5.5 in both bot chain shapes, including a null effort', async () => {
    const h = await setup()
    addOtherAccounts(h)
    addClaudeAccounts(h, claudeFleet)
    await addTwoBots(h)
    const problem = await h.controls.controls({
      agentId: 'problem',
      sessionKey: 'agent:problem:main',
    })
    const normal = await h.controls.controls({
      agentId: 'normal',
      sessionKey: 'agent:normal:main',
    })
    for (const view of [problem, normal]) {
      expect(view.models.find((option) => option.ref === '@auto/claude-opus-5-5')).toMatchObject({
        group: 'Claude',
        provider: 'claude',
        name: 'Claude Opus 5.5',
        unavailable: null,
      })
    }
    expect(problem.models).toEqual(normal.models)
    expect(problem.settings).toEqual({ model: null, thinkingLevel: null, permissionMode: null })
    expect(problem.defaults.model).toBe('@auto/claude-opus-5-5')
    expect(problem.defaults.thinkingLevel).toBeNull()
    expect(normal.defaults.thinkingLevel).toBe('medium')
  })

  it('offers the current model, effort levels, and pinned ref when no account list has it', async () => {
    const h = await setup()
    addClaudeAccounts(h, rawClaudeModels)
    await addTwoBots(h, 'claude-opus-5-6')
    const problem = await h.controls.controls({
      agentId: 'problem',
      sessionKey: 'agent:problem:main',
    })
    const option = problem.models.find((item) => item.ref === '@auto/claude-opus-5-6')
    expect(option).toMatchObject({
      group: 'Claude',
      provider: 'claude',
      account: 'Claude',
      name: 'Claude Opus 5.6',
      unavailable: null,
    })
    expect(option?.thinkingLevels.map((level) => level.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(problem.defaults.model).toBe('@auto/claude-opus-5-6')
    expect(problem.defaults.thinkingLevels.map((level) => level.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    const advanced = await h.controls.controls({
      agentId: 'problem',
      sessionKey: 'agent:problem:main',
      advanced: true,
    })
    expect(advanced.models.find((item) => item.ref === 'claude/claude-opus-5-6')).toMatchObject({
      group: 'Claude',
      name: 'Claude Opus 5.6',
    })
    h.server.createBot('auto', 'Auto')
    h.server.updateBot('auto', { chain: [{ model: 'claude-opus-5-6' }], effort: null })
    await vi.waitFor(() => expect(h.client.roster().bots).toHaveLength(4))
    const auto = await h.controls.controls({ agentId: 'auto', sessionKey: 'agent:auto:main' })
    expect(auto.models.find((item) => item.ref === '@auto/claude-opus-5-6')).toMatchObject({
      name: 'Claude Opus 5.6',
      unavailable: null,
    })
  })

  it('lists two Antigravity accounts by id and keeps both in an explicit chain', async () => {
    const h = await setup()
    const gemini = {
      id: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      efforts: ['low', 'high'],
      contextWindow: null,
      images: false,
    }
    for (const [id, identity] of [
      ['engine:antigravity', 'first@example.com'],
      ['antigravity-2', 'second@example.com'],
    ] as const) {
      h.server.setAccount({
        kind: 'subscription',
        id,
        label: 'Antigravity',
        engine: 'antigravity',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        identity,
      })
      h.server.setModelList({
        state: 'fresh',
        account: id,
        models: [gemini],
        builtIn: false,
        fetchedAt: '2026-01-02T03:04:05.000Z',
      })
    }
    const view = await h.controls.controls({ agentId: null, sessionKey: null, advanced: true })
    expect(
      view.models
        .filter((option) => option.ref.endsWith('/gemini-4-neon'))
        .map((option) => ({
          ref: option.ref,
          group: option.group,
          name: option.name,
          account: option.account,
          accountIdentity: option.accountIdentity,
        })),
    ).toEqual([
      {
        ref: 'engine:antigravity/gemini-4-neon',
        group: 'Antigravity (first@example.com)',
        name: 'Gemini 4 Neon · Antigravity (first@example.com)',
        account: 'Antigravity (first@example.com)',
        accountIdentity: 'first@example.com',
      },
      {
        ref: 'antigravity-2/gemini-4-neon',
        group: 'Antigravity (second@example.com)',
        name: 'Gemini 4 Neon · Antigravity (second@example.com)',
        account: 'Antigravity (second@example.com)',
        accountIdentity: 'second@example.com',
      },
    ])
    h.server.createBot('chain-bot', 'Chain')
    h.server.updateBot('chain-bot', {
      chain: [
        { account: 'engine:antigravity', model: 'gemini-4-neon' },
        { account: 'antigravity-2', model: 'gemini-4-neon' },
      ],
      effort: null,
    })
    await vi.waitFor(() =>
      expect(h.client.roster().bots.find((bot) => bot.id === 'chain-bot')?.chain).toHaveLength(2),
    )
    expect(h.controls.chains().find((chain) => chain.agentId === 'chain-bot')).toEqual({
      agentId: 'chain-bot',
      name: 'Chain',
      primary: 'engine:antigravity/gemini-4-neon',
      fallbacks: ['antigravity-2/gemini-4-neon'],
    })
  })

  it('keeps each Antigravity account identity on a deduped model option for the ring', async () => {
    const h = await setup()
    for (const [id, identity, model] of [
      ['engine:antigravity', 'first@example.com', info('gemini-4-neon', 'Gemini 4 Neon')],
      ['antigravity-2', 'second@example.com', info('gemini-4-pro', 'Gemini 4 Pro')],
    ] as const) {
      h.server.setAccount({
        kind: 'subscription',
        id,
        label: 'Antigravity',
        engine: 'antigravity',
        status: 'signed-in',
        skipUntil: null,
        error: null,
        identity,
      })
      h.server.setModelList(freshList(id, [model]))
    }
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    expect(
      view.models
        .filter((option) => option.ref.startsWith('@auto/gemini-'))
        .map((option) => [option.ref, option.account, option.accountIdentity]),
    ).toEqual([
      ['@auto/gemini-4-neon', 'Antigravity', 'first@example.com'],
      ['@auto/gemini-4-pro', 'Antigravity', 'second@example.com'],
    ])
  })

  it('titles an API-key gateway account by its name with a neutral mark', async () => {
    const h = await setup()
    h.server.setAccount({
      kind: 'api-key',
      id: 'og',
      label: 'OpenGateway',
      provider: 'anthropic',
      baseUrl: 'https://gateway.example.com',
      status: 'ok',
      skipUntil: null,
      error: null,
    })
    h.server.setModelList({
      state: 'fresh',
      account: 'og',
      models: [
        {
          ...SONNET,
          id: 'deepseek/deepseek-v4.1-flash-eco',
          label: 'DeepSeek V4.1 Flash Eco',
          efforts: [],
        },
      ],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    expect(view.models.find((option) => option.short === 'DeepSeek V4.1 Flash Eco')).toMatchObject({
      ref: '@auto/deepseek/deepseek-v4.1-flash-eco',
      group: 'OpenGateway',
      provider: 'openai-compatible',
      account: 'OpenGateway',
      unavailable: null,
    })
    const newBot = await h.controls.newBotModels()
    expect(
      newBot.options.find((option) => option.ref === '@auto/deepseek/deepseek-v4.1-flash-eco'),
    ).toMatchObject({ group: 'OpenGateway' })
  })

  it('keeps account-specific picks for a server without model-only chains', async () => {
    const h = await setup(() => false)
    const view = await h.controls.controls({ agentId: null, sessionKey: null })
    expect(view.models.map((option) => option.ref)).toEqual(['work/claude-sonnet'])
    expect(view.models[0]?.group).toBe('Anthropic API key · Work key')
  })

  it('reverses only the ChatGPT model group and preserves custom account names', async () => {
    const h = await setup()
    h.server.setAccount({
      kind: 'chatgpt',
      id: 'plan',
      label: 'Personal',
      status: 'signed-in',
      skipUntil: null,
      error: null,
      clientId: 'oaiapp_test',
    })
    h.server.setAccount({
      kind: 'subscription',
      id: 'claude',
      label: 'Claude Pro',
      engine: 'claude',
      status: 'needs-sign-in',
      skipUntil: null,
      error: null,
    })
    const model = (id: string, label: string) => ({ ...SONNET, id, label, efforts: [] })
    h.server.setModelList({
      state: 'fresh',
      account: 'claude',
      models: [model('claude-opus', 'Claude Opus'), model('claude-haiku', 'Claude Haiku')],
      builtIn: false,
      fetchedAt: null,
    })
    h.server.setModelList({
      state: 'fresh',
      account: 'plan',
      models: [model('gpt-5', 'GPT-5'), model('gpt-5-mini', 'GPT-5 mini')],
      builtIn: true,
      fetchedAt: null,
    })
    const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(view.models.map((option) => [option.group, option.short, option.unavailable])).toEqual([
      ['ChatGPT', 'GPT-5 mini', null],
      ['ChatGPT', 'GPT-5', null],
      ['Claude', 'Claude Opus', 'Claude Pro: needs sign-in'],
      ['Claude', 'Claude Haiku', 'Claude Pro: needs sign-in'],
      ['Work key', 'Claude Sonnet', null],
    ])
    expect(view.models.find((option) => option.short === 'GPT-5')?.account).toBe('Personal')
  })

  it.each([
    ['antigravity', 'Antigravity', 'gemini-4-neon-high', 'Gemini 4 Neon (High)'],
    ['grok', 'Grok Build', 'grok-4.7', 'Grok 4.7'],
  ] as const)(
    'names the %s subscription group once when its label is the engine name',
    async (engine, label, model, short) => {
      const h = await setup()
      h.server.setAccount({
        kind: 'subscription',
        id: `engine:${engine}`,
        label,
        engine,
        status: 'signed-in',
        skipUntil: null,
        error: null,
      })
      h.server.setModelList({
        state: 'fresh',
        account: `engine:${engine}`,
        models: [{ ...SONNET, id: model, label: short, efforts: [] }],
        builtIn: false,
        fetchedAt: null,
      })
      const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
      const option = view.models.find((item) => item.short === short)
      expect([option?.group, option?.short, option?.unavailable]).toEqual([label, short, null])
    },
  )

  it('says why the list is empty when every list failed, and Retry asks for a refresh', async () => {
    const h = await setup()
    h.server.setModelList({
      state: 'failed',
      account: 'work',
      models: [],
      builtIn: false,
      fetchedAt: null,
      error: 'HTTP 401',
    })
    const failed = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(failed.models).toEqual([])
    expect(failed.modelsError).toBe('Work key: HTTP 401')

    h.server.onModelRefresh = () =>
      h.server.setModelList({
        state: 'fresh',
        account: 'work',
        models: [SONNET],
        builtIn: false,
        fetchedAt: '2026-01-02T03:05:00.000Z',
      })
    const retried = await h.controls.controls({ agentId: 'scout', sessionKey: KEY, refresh: true })
    expect(h.sent('model.refresh')).toEqual([{ key: 'key-1' }])
    expect(retried.models.map((option) => option.ref)).toEqual(['@auto/claude-sonnet'])
    expect(retried.modelsError).toBeNull()
  })

  it('shows a repeated list failure once across accounts with the same label', async () => {
    const h = await setup()
    for (const id of ['claude-a', 'claude-b']) {
      h.server.setAccount(apiAccount(id, 'Claude'))
      h.server.setModelList({
        state: 'failed',
        account: id,
        models: [],
        builtIn: false,
        fetchedAt: null,
        error: 'HTTP 401',
      })
    }
    const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(view.modelsNotice).toBe('Couldn’t load Claude: HTTP 401')
  })

  it('keeps a signed-out account reason on its rows without a separate load notice', async () => {
    const h = await setup()
    h.server.setAccount(apiAccount('claude', 'Claude Pro', 'needs-sign-in'))
    h.server.setModelList({
      state: 'failed',
      account: 'claude',
      models: [{ ...SONNET, id: 'claude-opus', label: 'Claude Opus' }],
      builtIn: false,
      fetchedAt: null,
      error: 'signed out',
    })
    const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(view.models.find((option) => option.short === 'Claude Opus')?.unavailable).toBe(
      'Claude Pro: needs sign-in',
    )
    expect(view.modelsNotice).toBeNull()
  })

  it('keeps a stale or refreshing list and says so', async () => {
    const h = await setup()
    h.server.setModelList({
      state: 'stale',
      account: 'work',
      models: [SONNET],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
      reason: 'the provider did not answer',
    })
    const stale = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(stale.models).toHaveLength(1)
    expect(stale.modelsNotice).toBe('Work key may be out of date: the provider did not answer')

    h.server.setModelList({
      state: 'refreshing',
      account: 'work',
      models: [SONNET],
      builtIn: false,
      fetchedAt: null,
    })
    const refreshing = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(refreshing.modelsNotice).toBe('Updating the Work key list…')
  })

  it('marks models of an account that needs sign-in as unavailable', async () => {
    const h = await setup()
    h.server.setAccount(apiAccount('work', 'Work key', 'needs-sign-in'))
    const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(view.models[0]?.unavailable).toBe('Work key: needs sign-in')
  })

  it('drops model lists whose account id has no account row so every offered model can be picked', async () => {
    const h = await setup()
    h.server.setModelList({
      state: 'fresh',
      account: 'claude-old',
      models: [{ ...SONNET, id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }],
      builtIn: false,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    })
    const view = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(view.models.map((option) => option.ref)).toEqual(['@auto/claude-sonnet'])
    for (const option of view.models) {
      const result = await h.controls.patch(KEY, { model: option.ref })
      expect(result.ok).toBe(true)
    }
  })

  it('saves the model, effort, and permission through conversation.settings', async () => {
    const h = await setup()
    const result = await h.controls.patch(KEY, {
      model: 'work/claude-sonnet',
      thinkingLevel: 'high',
      permissionMode: 'workspace',
    })
    expect(result.ok && result.view.settings).toEqual({
      model: '@auto/claude-sonnet',
      thinkingLevel: 'high',
      permissionMode: 'workspace',
    })
    expect(h.sent('conversation.settings')).toEqual([
      {
        conversation: 'scout-main',
        key: 'key-1',
        model: { account: 'work', model: 'claude-sonnet' },
        effort: 'high',
        permission: 'workspace',
      },
    ])
    expect(h.server.conversation('scout-main').model).toEqual({
      account: 'work',
      model: 'claude-sonnet',
    })

    await h.controls.patch(KEY, { model: null })
    expect(h.sent('conversation.settings').at(-1)).toEqual({
      conversation: 'scout-main',
      key: 'key-2',
      model: null,
    })
  })

  it('reads and patches a team member seat and the team conversation through their own settings', async () => {
    const h = await setup()
    h.server.createBot('helper', 'Helper')
    h.server.createTeam('desk', 'Desk', 'scout', ['helper'])
    await vi.waitFor(() =>
      expect(h.client.roster().conversations.find((row) => row.id === 'desk')?.seats).toHaveLength(
        2,
      ),
    )
    const team = h.client.roster().conversations.find((row) => row.id === 'desk')
    const helperSeat = team?.seats?.find((seat) => seat.bot === 'helper')?.conversation
    if (!helperSeat) throw new Error('no helper seat')
    const seatKey = seatSessionKey('helper', 'desk')
    const before = await h.controls.controls({ agentId: 'helper', sessionKey: seatKey })
    expect(before.settings).toEqual({ model: null, thinkingLevel: null, permissionMode: null })

    const patchedSeat = await h.controls.patch(seatKey, {
      model: '@auto/claude-sonnet',
      thinkingLevel: 'high',
    })
    expect(patchedSeat.ok).toBe(true)
    expect(h.sent('conversation.settings')).toEqual([
      {
        conversation: helperSeat,
        key: 'key-1',
        model: { model: 'claude-sonnet' },
        effort: 'high',
      },
    ])
    expect(h.server.conversation(helperSeat).model).toEqual({ model: 'claude-sonnet' })
    expect(h.server.conversation('helper-main').model).toBeNull()
    await vi.waitFor(async () => {
      const after = await h.controls.controls({ agentId: 'helper', sessionKey: seatKey })
      expect(after.settings).toEqual({
        model: '@auto/claude-sonnet',
        thinkingLevel: 'high',
        permissionMode: null,
      })
    })
    await vi.waitFor(() =>
      expect(
        h.client
          .roster()
          .conversations.find((row) => row.id === 'desk')
          ?.seats?.find((seat) => seat.bot === 'helper'),
      ).toMatchObject({ model: { model: 'claude-sonnet' }, effort: 'high' }),
    )
    const main = await h.controls.controls({
      agentId: 'helper',
      sessionKey: 'agent:helper:main',
    })
    expect(main.settings).toEqual({ model: null, thinkingLevel: null, permissionMode: null })

    const teamKey = teamSessionKey('scout', 'desk')
    const patchedTeam = await h.controls.patch(teamKey, {
      model: '@auto/claude-sonnet',
      thinkingLevel: 'low',
    })
    expect(patchedTeam.ok).toBe(true)
    expect(h.sent('conversation.settings').at(-1)).toEqual({
      conversation: 'desk',
      key: 'key-2',
      model: { model: 'claude-sonnet' },
      effort: 'low',
    })
    await vi.waitFor(async () => {
      const after = await h.controls.controls({ agentId: 'scout', sessionKey: teamKey })
      expect(after.settings).toEqual({
        model: '@auto/claude-sonnet',
        thinkingLevel: 'low',
        permissionMode: null,
      })
    })
  })

  it('saves the reply suggestion switch through conversation.settings', async () => {
    const h = await setup()
    const off = await h.controls.patch(KEY, { replySuggest: false })
    expect(off.ok).toBe(true)
    expect(h.sent('conversation.settings')).toEqual([
      { conversation: 'scout-main', key: 'key-1', replySuggest: false },
    ])
    expect(h.server.conversation('scout-main').replySuggest).toBe(false)
    const on = await h.controls.patch(KEY, { replySuggest: null })
    expect(on.ok).toBe(true)
    expect(h.sent('conversation.settings').at(-1)).toEqual({
      conversation: 'scout-main',
      key: 'key-2',
      replySuggest: null,
    })
    expect(h.server.conversation('scout-main').replySuggest).toBeUndefined()
  })

  it('sends the Full access confirmation only with full', async () => {
    const h = await setup()
    const result = await h.controls.patch(KEY, { permissionMode: 'full' })
    expect(result.ok).toBe(true)
    expect(h.sent('conversation.settings')).toEqual([
      { conversation: 'scout-main', key: 'key-1', permission: 'full', confirm: 'full-access' },
    ])
  })

  it('returns the server’s refusal', async () => {
    const h = await setup()
    const result = await h.controls.patch(KEY, { model: 'work/gone' })
    expect(result).toEqual({ ok: false, error: 'no model gone on work' })
    expect(await h.controls.patch('agent:nobody:main', { model: null })).toEqual({
      ok: false,
      error: 'This chat is not on the Classify Server.',
    })
  })

  it('splits a model ref at its first slash', () => {
    expect(parseModelRef('openrouter/meta/llama')).toEqual({
      account: 'openrouter',
      model: 'meta/llama',
    })
    expect(parseModelRef('@auto/claude-opus-5-5')).toEqual({
      model: 'claude-opus-5-5',
    })
    expect(parseModelRef('no-slash')).toBeNull()
  })

  it('lists each server bot’s chain and saves it with bot.update', async () => {
    const h = await setup()
    expect(h.controls.chains()).toEqual([
      { agentId: 'scout', name: 'Scout', primary: null, fallbacks: [] },
    ])

    const saved = await h.controls.saveChain({
      agentId: 'scout',
      primary: 'work/claude-sonnet',
      fallbacks: ['work/claude-haiku'],
    })

    expect(saved).toEqual({ ok: true })
    expect(h.sent('bot.update')).toEqual([
      {
        id: 'scout',
        key: 'key-1',
        chain: [
          { account: 'work', model: 'claude-sonnet' },
          { account: 'work', model: 'claude-haiku' },
        ],
      },
    ])
    expect(h.controls.chains()[0]).toMatchObject({
      primary: 'work/claude-sonnet',
      fallbacks: ['work/claude-haiku'],
    })
    expect(
      await h.controls.saveChain({ agentId: 'gone', primary: 'work/x', fallbacks: [] }),
    ).toEqual({
      ok: false,
      error: 'no such bot',
    })
  })

  it('saves a bot effort when the caller sets one', async () => {
    const h = await setup()
    expect(
      await h.controls.saveChain({
        agentId: 'scout',
        primary: 'work/claude-sonnet',
        fallbacks: [],
        effort: 'medium',
      }),
    ).toEqual({ ok: true })
    expect(h.sent('bot.update')[0]).toMatchObject({ effort: 'medium' })
  })

  it('saves a task tier and clears the direct chain', async () => {
    const h = await setup()
    h.server.updateBot('scout', {
      chain: [{ account: 'work', model: 'claude-sonnet' }],
      effort: 'low',
    })
    await vi.waitFor(() => expect(h.client.roster().bots[0]?.chain).toHaveLength(1))
    expect(await h.controls.saveChain({ agentId: 'scout', tier: 'standard' })).toEqual({
      ok: true,
    })
    expect(h.sent('bot.update')).toEqual([{ id: 'scout', key: 'key-1', tier: 'standard' }])
    expect(h.server.bots()[0]?.chain).toEqual([])
    expect(h.server.bots()[0]?.tier).toBe('standard')
  })

  it('saves a direct chain and clears the task tier', async () => {
    const h = await setup()
    h.server.updateBot('scout', { tier: 'deep', effort: 'high' })
    await vi.waitFor(() => expect(h.client.roster().bots[0]?.tier).toBe('deep'))
    expect(
      await h.controls.saveChain({
        agentId: 'scout',
        primary: '@auto/claude-sonnet',
        fallbacks: ['work/claude-haiku'],
      }),
    ).toEqual({ ok: true })
    expect(h.sent('bot.update')).toEqual([
      {
        id: 'scout',
        key: 'key-1',
        chain: [{ model: 'claude-sonnet' }, { account: 'work', model: 'claude-haiku' }],
      },
    ])
    expect(h.server.bots()[0]?.tier).toBeUndefined()
    expect(h.client.roster().bots[0]?.chain).toHaveLength(2)
  })
})

describe('bot model view', () => {
  it('shows the task tier chain, conversations with another model, and every bot', async () => {
    const h = await setup()
    const tasks = {
      ...emptyTaskModels(),
      standard: {
        ...emptyTaskModels().standard,
        model: { model: 'claude-sonnet' },
        effort: 'high',
        chain: [{ model: 'claude-haiku' }],
      },
    }
    h.server.setSettings({ tasks })
    h.server.updateBot('scout', { tier: 'standard' })
    h.server.createBot('helper', 'Helper')
    h.server.updateConversation('scout-main', {
      model: { account: 'work', model: 'claude-haiku' },
      effort: null,
    })
    await vi.waitFor(() => expect(h.client.roster().bots).toHaveLength(2))
    await vi.waitFor(() =>
      expect(h.client.roster().conversations.find((row) => row.id === 'scout-main')?.model).toEqual(
        {
          account: 'work',
          model: 'claude-haiku',
        },
      ),
    )
    const view = await h.controls.botModels('scout')
    expect(view.tier).toBe('standard')
    expect(view.effective).toEqual({
      model: { model: 'claude-sonnet' },
      effort: 'high',
    })
    expect(view.models.map((option) => option.ref)).toEqual(['@auto/claude-sonnet'])
    expect(view.accountModels.map((option) => option.ref)).toEqual(['work/claude-sonnet'])
    expect(view.conversations).toEqual([
      {
        id: 'scout-main',
        sessionKey: KEY,
        kind: 'main',
        model: 'work/claude-haiku',
        effort: null,
      },
    ])
    expect(view.bots).toEqual([
      { id: 'scout', name: 'Scout', tier: 'standard', primary: null, effort: null },
      { id: 'helper', name: 'Helper', tier: null, primary: null, effort: null },
    ])
  })
})

describe('model.apply bridge', () => {
  it('applies one model to every listed bot and preserves fallback tails', async () => {
    const h = await setup()
    h.server.updateBot('scout', {
      chain: [
        { account: 'work', model: 'claude-sonnet' },
        { account: 'work', model: 'claude-haiku' },
        { model: 'claude-sonnet' },
      ],
      effort: 'low',
    })
    h.server.createBot('helper', 'Helper')
    h.server.updateBot('helper', { tier: 'standard' })
    await vi.waitFor(() => expect(h.client.roster().bots).toHaveLength(2))

    const result = await h.controls.applyModel({
      scope: 'bots',
      ids: ['scout', 'helper'],
      model: '@auto/claude-sonnet',
      effort: 'high',
      keepFallbacks: true,
      includesNewBotDefault: true,
    })

    expect(h.sent('model.apply')).toEqual([
      {
        scope: 'bots',
        key: 'key-1',
        ids: ['scout', 'helper'],
        model: { model: 'claude-sonnet' },
        effort: 'high',
        keepFallbacks: true,
        includesNewBotDefault: true,
      },
    ])
    expect(result).toEqual({
      ok: true,
      scope: 'bots',
      bots: [
        {
          id: 'scout',
          name: 'Scout',
          tier: null,
          primary: '@auto/claude-sonnet',
          effort: 'high',
        },
        {
          id: 'helper',
          name: 'Helper',
          tier: null,
          primary: '@auto/claude-sonnet',
          effort: 'high',
        },
      ],
      changed: 2,
      tierCleared: 1,
    })
    expect(h.server.bots().find((bot) => bot.id === 'scout')?.chain).toEqual([
      { model: 'claude-sonnet' },
      { account: 'work', model: 'claude-haiku' },
    ])
    expect(h.server.bots().find((bot) => bot.id === 'helper')?.tier).toBeUndefined()
  })

  it('clears model and effort overrides across conversations', async () => {
    const h = await setup()
    h.server.createBot('helper', 'Helper')
    h.server.updateConversation('scout-main', {
      model: { account: 'work', model: 'claude-sonnet' },
      effort: 'high',
    })
    h.server.updateConversation('helper-main', {
      model: { account: 'work', model: 'claude-sonnet' },
      effort: null,
    })
    await vi.waitFor(() => expect(h.client.roster().bots).toHaveLength(2))

    const result = await h.controls.applyModel({
      scope: 'overrides',
      conversations: ['scout-main', 'helper-main'],
      model: null,
      effort: null,
    })

    expect(h.sent('model.apply')).toEqual([
      {
        scope: 'overrides',
        key: 'key-1',
        conversations: ['scout-main', 'helper-main'],
        model: null,
        effort: null,
      },
    ])
    expect(result).toEqual({ ok: true, scope: 'overrides', changed: 2 })
    expect(h.server.conversation('scout-main').model).toBeNull()
    expect(h.server.conversation('scout-main').effort).toBeNull()
    expect(h.server.conversation('helper-main').model).toBeNull()
  })

  it('resolves team session keys to conversation ids for overrides', async () => {
    const h = await setup()
    h.server.createBot('helper', 'Helper')
    h.server.createTeam('desk', 'Desk', 'scout', ['helper'])
    await vi.waitFor(() =>
      expect(h.client.roster().conversations.find((row) => row.id === 'desk')?.seats).toHaveLength(
        2,
      ),
    )
    const team = h.client.roster().conversations.find((row) => row.id === 'desk')
    const helperSeat = team?.seats?.find((seat) => seat.bot === 'helper')?.conversation
    if (!helperSeat) throw new Error('no helper seat')
    const teamKey = teamSessionKey('scout', 'desk')
    const seatKey = seatSessionKey('helper', 'desk')

    const result = await h.controls.applyModel({
      scope: 'overrides',
      sessionKeys: [teamKey, seatKey],
      model: '@auto/claude-sonnet',
      effort: 'high',
    })

    expect(h.sent('model.apply')).toEqual([
      {
        scope: 'overrides',
        key: 'key-1',
        conversations: ['desk', helperSeat],
        model: { model: 'claude-sonnet' },
        effort: 'high',
      },
    ])
    expect(result).toEqual({ ok: true, scope: 'overrides', changed: 2 })
    expect(h.server.conversation('desk').model).toEqual({ model: 'claude-sonnet' })
    expect(h.server.conversation(helperSeat).effort).toBe('high')

    const missing = await h.controls.applyModel({
      scope: 'overrides',
      sessionKeys: ['agent:nobody:main'],
      model: null,
      effort: null,
    })
    expect(missing.ok).toBe(false)
    expect(h.sent('model.apply')).toHaveLength(1)
  })
})

describe('bot model updates', () => {
  it('picks a model, keeps the fallback tail, and drops an exact duplicate', async () => {
    const h = await setup()
    h.server.updateBot('scout', {
      chain: [
        { account: 'work', model: 'claude-haiku' },
        { account: 'work', model: 'claude-sonnet' },
        { account: 'other', model: 'claude-opus' },
      ],
      effort: 'low',
    })
    await vi.waitFor(() => expect(h.client.roster().bots[0]?.chain).toHaveLength(3))
    const result = await h.controls.updateBot(
      { agentId: 'scout', sessionKey: KEY },
      { model: 'work/claude-sonnet', thinkingLevel: 'high' },
    )
    expect(h.sent('bot.update')).toEqual([
      {
        id: 'scout',
        key: 'key-1',
        chain: [
          { account: 'work', model: 'claude-sonnet' },
          { account: 'other', model: 'claude-opus' },
        ],
        effort: 'high',
      },
    ])
    expect(result.ok && result.view.defaults.model).toBe('@auto/claude-sonnet')
    expect(result.ok && result.view.defaults.thinkingLevel).toBe('high')
  })

  it('clears a task tier when a model chain is sent', async () => {
    const h = await setup()
    h.server.updateBot('scout', { tier: 'standard' })
    await vi.waitFor(() => expect(h.client.roster().bots[0]?.tier).toBe('standard'))
    const before = await h.controls.controls({ agentId: 'scout', sessionKey: KEY })
    expect(before.defaults.tier).toBe('standard')
    const result = await h.controls.updateBot(
      { agentId: 'scout', sessionKey: KEY },
      { model: '@auto/claude-sonnet' },
    )
    expect(h.sent('bot.update')).toEqual([
      {
        id: 'scout',
        key: 'key-1',
        chain: [{ model: 'claude-sonnet' }],
      },
    ])
    expect(result.ok && result.view.defaults.tier).toBeNull()
    expect(h.server.bots()[0]?.tier).toBeUndefined()
  })

  it('keeps the tier and chain on an effort-only change', async () => {
    const h = await setup()
    h.server.updateBot('scout', { tier: 'standard', effort: 'low' })
    h.server.createBot('chain-bot', 'Chain')
    h.server.updateBot('chain-bot', {
      chain: [{ account: 'work', model: 'claude-sonnet' }],
      effort: 'low',
    })
    await vi.waitFor(() => expect(h.client.roster().bots).toHaveLength(2))
    const tiered = await h.controls.updateBot(
      { agentId: 'scout', sessionKey: KEY },
      { thinkingLevel: 'high' },
    )
    expect(h.sent('bot.update').at(-1)).toEqual({
      id: 'scout',
      key: 'key-1',
      effort: 'high',
    })
    expect(tiered.ok && tiered.view.defaults.tier).toBe('standard')
    expect(tiered.ok && tiered.view.defaults.thinkingLevel).toBe('high')
    const chained = await h.controls.updateBot(
      { agentId: 'chain-bot', sessionKey: 'agent:chain-bot:main' },
      { thinkingLevel: 'high' },
    )
    expect(h.sent('bot.update').at(-1)).toEqual({
      id: 'chain-bot',
      key: 'key-2',
      effort: 'high',
    })
    expect(chained.ok && chained.view.defaults.model).toBe('@auto/claude-sonnet')
    expect(chained.ok && chained.view.defaults.tier).toBeNull()
  })

  it('rejects an invalid model and an unknown bot', async () => {
    const h = await setup()
    expect(
      await h.controls.updateBot({ agentId: 'scout', sessionKey: KEY }, { model: 'nope' }),
    ).toEqual({ ok: false, error: 'Choose a model from the list.' })
    expect(h.sent('bot.update')).toEqual([])
    expect(
      await h.controls.updateBot(
        { agentId: 'gone', sessionKey: KEY },
        { model: '@auto/claude-sonnet' },
      ),
    ).toEqual({ ok: false, error: 'This bot is not on the Classify Server.' })
    expect(
      await h.controls.updateBot(
        { agentId: null, sessionKey: null },
        { model: '@auto/claude-sonnet' },
      ),
    ).toEqual({ ok: false, error: 'This bot is not on the Classify Server.' })
  })
})
