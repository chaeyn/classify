import { testDevice } from './test-device'
import { FeatureMissingError, type Message as ServerMessage } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush, Message, Run } from '../../shared/assistant'
import { teamSessionKey } from '../../shared/teams'
import {
  createServerAssistant,
  toMessage,
  toStep,
  type ServerAssistant,
  type ServerAssistantDeps,
} from './assistant'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'

const KEY = 'agent:scout:main'
const CONVERSATION = 'scout-main'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function start() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  return server
}

async function setup(server?: FakeClassifyServer) {
  server ??= await start()
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes: AssistantPush[] = []
  let ids = 0
  let wasLive = false
  let chat: ServerAssistant | null = null
  const client: ClassifyServerClient = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: (status) => {
      if (status.kind === 'connected' && wasLive) chat?.resume()
      if (status.kind === 'connected') wasLive = true
    },
    onRoster: () => undefined,
    onEvent: (frame) => chat?.apply(frame),
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => pushes.push(push),
    newId: () => `id-${String(++ids)}`,
    hasFeature: (feature) => {
      const status = client.status()
      return status.kind === 'connected' && status.features?.includes(feature) === true
    },
  })
  await vi.waitFor(() => expect(client.roster().bots.map((bot) => bot.id)).toContain('scout'))
  const runs = () =>
    pushes.reduce<Run[]>((all, push) => {
      if (push.type === 'run') return [...all, push.run]
      if (push.type !== 'draft') return all
      const last = all.findLast((run) => run.runId === push.runId)
      return last ? [...all, { ...last, draft: last.draft + push.text }] : all
    }, [])
  const messages = () => pushes.flatMap((push) => (push.type === 'message' ? [push.message] : []))
  const lastRun = (runId: string): Run | undefined => runs().findLast((run) => run.runId === runId)
  return { server, client, chat, pushes, runs, messages, lastRun }
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

const ids = (rows: readonly Message[]) => rows.map((row) => row.id)

function userRows(server: FakeClassifyServer, count: number) {
  for (let index = 1; index <= count; index += 1) {
    server.addRow({
      kind: 'user',
      id: `m-${String(index)}`,
      conversation: CONVERSATION,
      turn: null,
      text: `message ${String(index)}`,
      attachments: [],
    })
  }
}

it('marks only server model switch events as fallbacks in live and historical messages', async () => {
  const { server, chat, messages } = await setup()
  await chat.openSession(KEY)
  const text = 'Switched to test-model because the provider request failed'
  server.addRow({
    kind: 'event',
    id: 'model-switch-event',
    conversation: CONVERSATION,
    turn: null,
    type: 'model-switched',
    text,
  })
  server.addRow({
    kind: 'user',
    id: 'matching-user-text',
    conversation: CONVERSATION,
    turn: null,
    text,
    attachments: [],
  })
  await until(() => messages().some(({ id }) => id === 'matching-user-text'))

  for (const rows of [messages(), (await chat.openSession(KEY)).messages]) {
    expect(rows.find(({ id }) => id === 'model-switch-event')).toMatchObject({
      role: 'system',
      modelFallback: true,
      text,
    })
    expect(rows.find(({ id }) => id === 'matching-user-text')).not.toHaveProperty('modelFallback')
  }
})

describe('Classify Server chat: draft cards', () => {
  const preview = {
    form: 'mapped' as const,
    address: 'mail/school',
    to: 'staff@example.com',
    subject: 'Release checklist',
    body: 'Attached.',
    attachments: [],
  }

  it('keeps a decided draft where it was made after the app restarts, and puts a new one at the end', async () => {
    const server = await start()
    userRows(server, 2)
    server.requestDraft({
      id: 'old',
      bot: 'scout',
      summary: 'mail/school send_message',
      preview,
      createdAt: '2026-01-02T03:04:06.500Z',
    })
    server.decideApproval('old', 'allowed', 'device-1')

    const before = await setup(server)
    expect(ids((await before.chat.openSession(KEY)).messages)).toEqual(['m-1', 'draft:old', 'm-2'])

    const after = await setup(server)
    expect(ids((await after.chat.openSession(KEY)).messages)).toEqual(['m-1', 'draft:old', 'm-2'])

    server.requestDraft({ id: 'new', bot: 'scout', summary: 'mail/school send_message', preview })
    await until(() => after.messages().some((message) => message.id === 'draft:new'))
    expect(ids((await after.chat.openSession(KEY)).messages)).toEqual([
      'm-1',
      'draft:old',
      'm-2',
      'draft:new',
    ])
  })
})

describe('Classify Server chat: search', () => {
  it('finds an old message and names its chat, bot, and place', async () => {
    const h = await setup()
    userRows(h.server, 120)
    h.server.addRow({
      kind: 'user',
      id: 'needle',
      conversation: CONVERSATION,
      turn: null,
      text: 'the quarterly zebra budget',
      attachments: [],
    })

    const answer = await h.chat.searchMessages({ query: 'zebra' })
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(answer.hits).toHaveLength(1)
    expect(answer.hits[0]).toMatchObject({ id: 'needle', sessionKey: KEY, agentId: 'scout' })
    expect(answer.hits[0]?.timestamp).toBeGreaterThan(0)
    expect(h.server.requests.some((request) => request.method === 'message.search')).toBe(true)
  })

  it('sends the bot and the day range to the server and drops a blank query', async () => {
    const h = await setup()
    expect(await h.chat.searchMessages({ query: '   ' })).toEqual({ ok: true, hits: [] })
    await h.chat.searchMessages({ query: 'zebra', agentId: 'scout', from: 0, to: 86_400_000 })
    const sent = h.server.requests.findLast((request) => request.method === 'message.search')
    expect(sent?.params).toEqual({
      query: 'zebra',
      limit: 20,
      bot: 'scout',
      from: '1970-01-01T00:00:00.000Z',
      to: '1970-01-02T00:00:00.000Z',
    })
  })
})

describe('Classify Server chat: history', () => {
  it('opens on the newest page and reads older pages with before', async () => {
    const h = await setup()
    userRows(h.server, 120)

    const newest = await h.chat.openSession(KEY)
    expect(newest.hasMore).toBe(true)
    expect(ids(newest.messages)).toEqual(
      Array.from({ length: 50 }, (_, index) => `m-${String(index + 71)}`),
    )

    const older = await h.chat.loadOlder(KEY)
    expect(older.hasMore).toBe(true)
    expect(ids(older.messages)[0]).toBe('m-21')
    expect(ids(older.messages).at(-1)).toBe('m-70')

    const oldest = await h.chat.loadOlder(KEY)
    expect(oldest.hasMore).toBe(false)
    expect(ids(oldest.messages)).toEqual(
      Array.from({ length: 20 }, (_, index) => `m-${String(index + 1)}`),
    )
    expect(await h.chat.loadOlder(KEY)).toEqual({ messages: [], hasMore: false })

    const reads = h.server.requests.flatMap((request) =>
      request.method === 'conversation.read' ? [request.params] : [],
    )
    expect(reads).toEqual([
      { conversation: CONVERSATION },
      { conversation: CONVERSATION, before: 71 },
      { conversation: CONVERSATION, before: 21 },
    ])
  })

  it('does not emit a backfill for a fresh open', async () => {
    const h = await setup()
    userRows(h.server, 5)
    await h.chat.openSession(KEY)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.pushes.some((push) => push.type === 'backfill')).toBe(false)
  })

  it('keeps the older cursor and marks keepOlder when a refresh is contiguous', async () => {
    const h = await setup()
    userRows(h.server, 120)
    await h.chat.openSession(KEY)
    await h.chat.loadOlder(KEY)
    h.server.cut()
    h.server.userMessage(CONVERSATION, 'm-121', 'message 121')
    h.server.trim()
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    await until(() => h.pushes.some((push) => push.type === 'backfill' && push.reset === true))
    const backfill = h.pushes.findLast((push) => push.type === 'backfill')
    expect(backfill).toMatchObject({ keepOlder: true, reset: true, hasMore: true })
    expect(backfill?.type === 'backfill' && backfill.replace).toBeUndefined()
    expect(ids(backfill?.type === 'backfill' ? backfill.messages : [])).toEqual(
      Array.from({ length: 50 }, (_, index) => `m-${String(index + 72)}`),
    )

    const oldest = await h.chat.loadOlder(KEY)
    expect(ids(oldest.messages)).toEqual(
      Array.from({ length: 20 }, (_, index) => `m-${String(index + 1)}`),
    )
    const reads = h.server.requests.flatMap((request) =>
      request.method === 'conversation.read' ? [request.params] : [],
    )
    expect(reads.at(-1)).toEqual({ conversation: CONVERSATION, before: 21 })
  })

  it('resets the older cursor and replaces when a refresh has a gap', async () => {
    const h = await setup()
    userRows(h.server, 120)
    await h.chat.openSession(KEY)
    h.server.cut()
    for (let index = 121; index <= 180; index += 1) {
      h.server.addRow({
        kind: 'user',
        id: `m-${String(index)}`,
        conversation: CONVERSATION,
        turn: null,
        text: `message ${String(index)}`,
        attachments: [],
      })
    }
    h.server.trim()
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    await until(() => h.pushes.some((push) => push.type === 'backfill' && push.reset === true))
    const backfill = h.pushes.findLast((push) => push.type === 'backfill')
    expect(backfill).toMatchObject({ replace: true, reset: true, hasMore: true })
    expect(backfill?.type === 'backfill' && backfill.keepOlder).toBeUndefined()
    expect(ids(backfill?.type === 'backfill' ? backfill.messages : [])).toEqual(
      Array.from({ length: 50 }, (_, index) => `m-${String(index + 131)}`),
    )

    const older = await h.chat.loadOlder(KEY)
    expect(ids(older.messages)[0]).toBe('m-81')
    expect(ids(older.messages).at(-1)).toBe('m-130')
  })

  it('advances the tracked newest seq on live message frames', async () => {
    const h = await setup()
    userRows(h.server, 120)
    await h.chat.openSession(KEY)
    for (let index = 121; index <= 180; index += 1) {
      h.server.addRow({
        kind: 'user',
        id: `m-${String(index)}`,
        conversation: CONVERSATION,
        turn: null,
        text: `message ${String(index)}`,
        attachments: [],
      })
    }
    await until(() => h.messages().some((row) => row.id === 'm-180'))

    const refreshed = await h.chat.openSession(KEY, { keepOlder: true })
    expect(refreshed.keepOlder).toBe(true)
    expect(refreshed.hasMore).toBe(true)
    const older = await h.chat.loadOlder(KEY)
    expect(ids(older.messages)[0]).toBe('m-21')
  })

  it('refreshes every loaded conversation on reset with the reset flag', async () => {
    const h = await setup()
    userRows(h.server, 5)
    await h.chat.openSession(KEY)
    h.server.createBot('second', 'Second')
    await until(() => h.client.roster().bots.some((bot) => bot.id === 'second'))
    h.server.addRow({
      kind: 'user',
      id: 's-1',
      conversation: 'second-main',
      turn: null,
      text: 'Second chat',
      attachments: [],
    })
    await h.chat.openSession('agent:second:main')

    h.server.cut()
    h.server.addRow({
      kind: 'user',
      id: 'm-6',
      conversation: CONVERSATION,
      turn: null,
      text: 'message 6',
      attachments: [],
    })
    h.server.trim()
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    await until(() => {
      const keys = new Set(
        h.pushes.flatMap((push) =>
          push.type === 'backfill' && push.reset === true ? [push.sessionKey] : [],
        ),
      )
      return keys.has(KEY) && keys.has('agent:second:main')
    })
    const reset = h.pushes.filter((push) => push.type === 'backfill' && push.reset === true)
    expect(reset.map((push) => (push.type === 'backfill' ? push.sessionKey : '')).sort()).toEqual(
      [KEY, 'agent:second:main'].sort(),
    )
    expect(reset.every((push) => push.type === 'backfill' && push.keepOlder === true)).toBe(true)
  })

  it('keeps the server’s ids and kinds on the rows it draws', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    h.server.step('turn-q-1', 'step-1', 'shell', 'ls', 'done')
    h.server.reply('turn-q-1', 'Hi there')
    h.server.addRow({
      kind: 'user',
      id: 'edited',
      conversation: CONVERSATION,
      turn: null,
      text: 'replaced',
      attachments: [],
    })
    h.server.updateRow('edited', { replaced: true })

    const page = await h.chat.openSession(KEY)
    expect(page.messages.map((row) => [row.id, row.role])).toEqual([
      ['q-1', 'user'],
      ['step-1', 'tool'],
      ['reply-turn-q-1', 'assistant'],
    ])
    expect(page.messages[1]?.tool).toMatchObject({ tool: 'shell', title: 'ls', status: 'done' })
    const turn = h.server.turn('turn-q-1')
    expect(page.messages[1]?.workTurn).toEqual({
      id: turn.id,
      state: 'done',
      startedAt: Date.parse(turn.startedAt),
      endedAt: Date.parse(turn.endedAt ?? ''),
    })
    expect(page.messages[2]?.workTurn).toEqual(page.messages[1]?.workTurn)
  })

  it('marks a turn the person did not start and ties a sent file to its turn', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    const asked = h.server.userMessage(CONVERSATION, 'q-1', 'Send the worksheets')
    if (!asked) throw new Error('missing test turn')
    h.server.addRow({
      kind: 'assistant',
      id: 'sheet',
      conversation: CONVERSATION,
      turn: asked.id,
      text: '',
      post: 'file',
      attachments: [],
      model: null,
    })
    h.server.endTurn(asked.id, 'done')
    const quiet = h.server.startTurn(CONVERSATION, 'worker')
    await until(() => h.lastRun(quiet.id)?.state === 'running')
    expect(h.lastRun(quiet.id)?.background).toBe(true)
    expect(h.lastRun(asked.id)?.background).toBeUndefined()
    h.server.step(quiet.id, 'quiet-step', 'shell', 'maru send --quiet', 'done')
    h.server.endTurn(quiet.id, 'done')

    const page = await h.chat.openSession(KEY)
    expect(page.messages.find((row) => row.id === 'sheet')).toMatchObject({
      serverTurnId: asked.id,
    })
    expect(page.messages.find((row) => row.id === 'quiet-step')?.workTurn).toMatchObject({
      id: quiet.id,
      background: true,
    })
  })

  it('carries the measured turn time on a reloaded reply with no tool steps', async () => {
    const h = await setup()
    const turn = h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    if (!turn) throw new Error('missing test turn')
    h.server.reply(turn.id, 'Hi there')
    const end = h.server.turn(turn.id).endedAt
    if (!end) throw new Error('missing test turn end')

    const page = await h.chat.openSession(KEY)
    expect(page.messages[1]).toMatchObject({
      role: 'assistant',
      serverTurnId: turn.id,
      workTurn: {
        id: turn.id,
        state: 'done',
        startedAt: Date.parse(turn.startedAt),
        endedAt: Date.parse(end),
      },
    })
  })
})

describe('Classify Server chat: a reply that lands while history loads', () => {
  it('folds a reply sent before the page’s answer into the page, once', async () => {
    const h = await setup()
    userRows(h.server, 3)
    h.server.beforeReadAnswer = () => {
      h.server.beforeReadAnswer = null
      h.server.addRow({
        kind: 'assistant',
        id: 'late-reply',
        conversation: CONVERSATION,
        turn: null,
        text: 'Done.',
        post: 'reply',
        attachments: [],
        model: null,
      })
    }

    const page = await h.chat.openSession(KEY)
    expect(ids(page.messages)).toEqual(['m-1', 'm-2', 'm-3', 'late-reply'])
    expect(ids(h.messages())).toEqual([])
  })

  it('skips an event the page already holds when it arrives after the answer', async () => {
    const h = await setup()
    userRows(h.server, 2)
    h.server.holdEvents = true
    h.server.addRow({
      kind: 'assistant',
      id: 'stored-before-read',
      conversation: CONVERSATION,
      turn: null,
      text: 'Already stored.',
      post: 'reply',
      attachments: [],
      model: null,
    })

    const page = await h.chat.openSession(KEY)
    expect(ids(page.messages)).toEqual(['m-1', 'm-2', 'stored-before-read'])
    await until(() => h.server.sentSeqs().includes(h.server.newestSeq()))
    h.server.addRow({
      kind: 'user',
      id: 'after',
      conversation: CONVERSATION,
      turn: null,
      text: 'Next',
      attachments: [],
    })
    await until(() => h.messages().length > 0)
    expect(ids(h.messages())).toEqual(['after'])
  })
})

describe('Classify Server chat: streaming', () => {
  it('sends a fast streamed reply to the app as a few pushes of only the new text', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    await h.chat.send({ sessionKey: KEY, text: 'Plan my day', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')
    const before = h.pushes.length

    for (let token = 0; token < 100; token += 1) {
      h.server.delta('turn-id-1', 'answer-1', `word${String(token)} `)
    }
    await until(() => h.lastRun('turn-id-1')?.draft.endsWith('word99 ') ?? false)

    const streamed = h.pushes.slice(before)
    expect(streamed.length).toBeLessThan(10)
    expect(new Set(streamed.map((push) => push.type))).toEqual(new Set(['run', 'draft']))
    const sent = streamed.flatMap((push) =>
      push.type === 'draft' ? [push.text] : push.type === 'run' ? [push.run.draft] : [],
    )
    expect(sent.join('')).toBe(
      Array.from({ length: 100 }, (_, token) => `word${String(token)} `).join(''),
    )
  })

  it('streams deltas into the draft and completes it with the reply under the same id', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    const sent = await h.chat.send({ sessionKey: KEY, text: 'Plan my day', attachments: [] })
    expect(sent).toEqual({ ok: true, runId: 'turn-id-1' })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')

    h.server.delta('turn-id-1', 'answer-1', 'Good ')
    h.server.delta('turn-id-1', 'answer-1', 'morning')
    await until(() => h.lastRun('turn-id-1')?.draft === 'Good morning')
    expect(h.lastRun('turn-id-1')).toMatchObject({ sessionKey: KEY, agentId: 'scout' })

    h.server.reply('turn-id-1')
    await until(() => h.lastRun('turn-id-1')?.state === 'done')
    const replies = h.messages().filter((row) => row.role === 'assistant')
    expect(replies).toEqual([expect.objectContaining({ id: 'answer-1', text: 'Good morning' })])
    expect(h.lastRun('turn-id-1')?.draft).toBe('')
    expect(ids(h.messages())).toEqual(['id-1', 'answer-1'])
    expect(h.chat.runs()).toEqual([])
  })

  it('keeps the streamed reply in the app until the stored reply replaces it', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    await h.chat.send({ sessionKey: KEY, text: 'Plan my day', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')
    h.server.delta('turn-id-1', 'answer-1', 'Good morning')
    await until(() => h.lastRun('turn-id-1')?.draft === 'Good morning')
    const from = h.pushes.length

    h.server.reply('turn-id-1')
    await until(() => h.lastRun('turn-id-1')?.state === 'done')

    let draft = 'Good morning'
    let stored = false
    const replyShown = h.pushes.slice(from).map((push) => {
      if (push.type === 'run' && push.run.runId === 'turn-id-1') draft = push.run.draft
      if (push.type === 'draft' && push.runId === 'turn-id-1') draft += push.text
      if (push.type === 'message' && push.message.id === 'answer-1') stored = true
      return stored || draft !== ''
    })
    expect(stored).toBe(true)
    expect(replyShown).not.toContain(false)
  })

  it('moves streamed narration from the draft into live and saved tool steps', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q', 'Check the disk')
    await until(() => h.lastRun('turn-q')?.state === 'running')
    h.server.delta('turn-q', 'narration', 'Let me look.')
    await until(() => h.lastRun('turn-q')?.draft === 'Let me look.')

    h.server.step('turn-q', 'step-1', 'shell', 'df -h')
    await until(() => h.lastRun('turn-q')?.steps.length === 1)
    expect(h.lastRun('turn-q')).toMatchObject({
      draft: '',
      steps: [
        {
          id: 'step-1',
          tool: 'shell',
          title: 'df -h',
          status: 'running',
          narration: 'Let me look.',
        },
      ],
    })
    h.server.updateRow('step-1', { status: 'done', summary: '42% used' })
    await until(() => h.lastRun('turn-q')?.steps[0]?.status === 'done')
    expect(h.lastRun('turn-q')?.steps).toHaveLength(1)
    expect(
      h
        .messages()
        .filter((row) => row.id === 'step-1')
        .map((row) => row.text),
    ).toEqual(['df -h', '42% used'])
    h.server.reply('turn-q', 'Done')
    await until(() => h.lastRun('turn-q')?.state === 'done')
    const page = await h.chat.openSession(KEY)
    expect(page.messages.find((row) => row.id === 'step-1')?.tool?.narration).toBe('Let me look.')
  })

  it('maps step kind, purpose, images, and denied status from server rows', () => {
    const wire = (value: unknown) => value as Parameters<typeof toStep>[0]
    const media = 'a'.repeat(64)
    const row = {
      replaced: false,
      kind: 'step',
      id: 'step-meta',
      conversation: CONVERSATION,
      turn: null,
      seq: 4,
      createdAt: '2026-01-01T00:00:00.000Z',
      tool: 'shell',
      status: 'denied',
      summary: 'rm notes',
      narration: null,
      arguments: '{"command":"rm notes"}',
      result: 'Denied by policy',
      stepKind: 'shell',
      purpose: 'Delete the notes',
      images: [{ media, name: 'shot-1.png', type: 'image/png', size: 1234 }],
    }
    const message = toMessage(wire(row))
    expect(message?.tool).toMatchObject({
      status: 'denied',
      kind: 'shell',
      purpose: 'Delete the notes',
      input: '{"command":"rm notes"}',
      output: 'Denied by policy',
      images: [
        {
          name: 'shot-1.png',
          mimeType: 'image/png',
          size: 1234,
          ref: `media://${media}`,
        },
      ],
    })
    expect(message?.error).toBe(true)
    const step = toStep(wire(row))
    expect(step).toMatchObject({
      id: 'step-meta',
      status: 'denied',
      kind: 'shell',
      purpose: 'Delete the notes',
      input: '{"command":"rm notes"}',
      output: 'Denied by policy',
      images: [
        {
          name: 'shot-1.png',
          mimeType: 'image/png',
          size: 1234,
          ref: `media://${media}`,
        },
      ],
    })
  })

  it('omits empty step metadata and keeps legacy statuses', () => {
    const wire = (value: unknown) => value as Parameters<typeof toStep>[0]
    const row = {
      replaced: false,
      kind: 'step',
      id: 'step-old',
      conversation: CONVERSATION,
      turn: null,
      seq: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      tool: 'read',
      status: 'failed',
      summary: 'notes/offsite.md',
      narration: null,
      arguments: '{"path":"notes/offsite.md"}',
      result: 'missing',
      stepKind: 'unknown',
      purpose: '   ',
      images: [{ media: '', name: 'bad.png', type: 'image/png', size: 1 }],
    }
    const step = toStep(wire(row))
    expect(step.status).toBe('error')
    expect(step.kind).toBeUndefined()
    expect(step.purpose).toBeUndefined()
    expect(step.images).toBeUndefined()
    expect(toStep(wire({ ...row, status: 'done' })).status).toBe('done')
  })

  it('keeps denied steps distinct when a server sends them', async () => {
    const h = await setup()
    const turn = h.server.userMessage(CONVERSATION, 'q', 'Remove the notes')
    await until(() => h.lastRun(turn.id)?.state === 'running')
    h.server.step(turn.id, 'step-denied', 'shell', 'rm notes', 'denied')
    await until(() => h.lastRun(turn.id)?.steps[0]?.status === 'denied')
    expect(h.lastRun(turn.id)?.steps[0]).toMatchObject({
      id: 'step-denied',
      status: 'denied',
    })
  })

  it('keeps the sequence and turn needed to associate progress in both live and reloaded chat', async () => {
    const h = await setup()
    const turn = h.server.userMessage(CONVERSATION, 'q', 'Check the disk')
    await until(() => h.lastRun(turn.id)?.state === 'running')

    const command = 'maru send --progress "Checking the disk"'
    h.server.step(turn.id, 'step-1', 'shell', JSON.stringify({ command }))
    h.server.addRow({
      kind: 'assistant',
      id: 'progress-1',
      conversation: CONVERSATION,
      turn: turn.id,
      text: 'Checking the disk',
      post: 'progress',
      attachments: [],
      model: null,
    })
    await until(() => h.messages().some((row) => row.id === 'progress-1'))
    const progress = { id: 'progress-1', seq: 3, serverTurnId: turn.id, progressNote: true }
    expect(h.messages()).toContainEqual(expect.objectContaining(progress))
    expect(h.lastRun(turn.id)?.steps).toMatchObject([
      { id: 'step-1', seq: 2, input: JSON.stringify({ command }) },
    ])

    h.server.updateRow('step-1', { status: 'done' })
    h.server.reply(turn.id, 'Disk checked.')
    const after = await setup(h.server)
    const page = await after.chat.openSession(KEY)
    expect(page.messages).toContainEqual(expect.objectContaining(progress))
    expect(page.messages).toContainEqual(
      expect.objectContaining({
        id: 'step-1',
        seq: 2,
        workTurn: {
          id: turn.id,
          state: 'done',
          startedAt: Date.parse(turn.startedAt),
          endedAt: Date.parse(h.server.turn(turn.id).endedAt ?? ''),
        },
      }),
    )
  })

  it('picks up a running turn’s text from the page when the chat opens mid-reply', async () => {
    const h = await setup()
    h.server.holdEvents = true
    h.server.userMessage(CONVERSATION, 'q', 'Write a poem')
    h.server.delta('turn-q', 'poem', 'Roses ')
    h.server.dropHeld()

    const page = await h.chat.openSession(KEY)
    expect(ids(page.messages)).toEqual(['q'])
    expect(h.lastRun('turn-q')).toMatchObject({ state: 'running', draft: 'Roses ' })
    h.server.delta('turn-q', 'poem', 'are red')
    await until(() => h.lastRun('turn-q')?.draft === 'Roses are red')
  })

  it('resumes the draft from the turn snapshot after a reconnect', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q', 'Tell me a story')
    await until(() => h.lastRun('turn-q')?.state === 'running')
    h.server.delta('turn-q', 'story', 'Once ')
    await until(() => h.lastRun('turn-q')?.draft === 'Once ')

    h.server.dropNext = 1
    h.server.cut()
    h.server.delta('turn-q', 'story', 'upon a ')
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    await until(() => h.lastRun('turn-q')?.draft === 'Once upon a ')

    h.server.delta('turn-q', 'story', 'time')
    await until(() => h.lastRun('turn-q')?.draft === 'Once upon a time')
    h.server.reply('turn-q')
    await until(() => h.lastRun('turn-q')?.state === 'done')
    expect(
      h
        .messages()
        .filter((row) => row.role === 'assistant')
        .map((row) => row.text),
    ).toEqual(['Once upon a time'])
  })
})

describe('Classify Server chat: send, queue, interrupt, stop', () => {
  it('queues a second message behind the running turn and runs it after', async () => {
    const h = await setup()
    await h.chat.send({ sessionKey: KEY, text: 'First', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')

    await h.chat.send({ sessionKey: KEY, text: 'Second', attachments: [] })
    await until(() => h.messages().some((row) => row.id === 'id-2'))
    expect(h.lastRun('turn-id-2')).toBeUndefined()
    expect(h.chat.runs().map((run) => run.runId)).toEqual(['turn-id-1'])

    h.server.reply('turn-id-1', 'One')
    await until(() => h.lastRun('turn-id-2')?.state === 'running')
    expect(h.lastRun('turn-id-1')?.state).toBe('done')
  })

  it('Send now interrupts only the running turn, keeps the queue, and runs next', async () => {
    const h = await setup()
    await h.chat.send({ sessionKey: KEY, text: 'Long job', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')
    await h.chat.send({ sessionKey: KEY, text: 'Later', attachments: [] })
    await h.chat.send({ sessionKey: KEY, text: 'Do this instead', attachments: [] })

    expect(await h.chat.queue(KEY, { kind: 'send-now', turnId: 'turn-id-3' })).toEqual({ ok: true })
    expect(h.server.requests.some((request) => request.method === 'conversation.stop')).toBe(false)
    await until(() => h.lastRun('turn-id-3')?.state === 'running')
    expect(h.lastRun('turn-id-1')?.state).toBe('aborted')
    expect(h.server.turn('turn-id-1').state).toBe('interrupted')
    expect(h.server.turn('turn-id-2').state).toBe('queued')
    expect(h.lastRun('turn-id-2')).toBeUndefined()
    const lines = h
      .messages()
      .filter((row) => row.role === 'system')
      .map((row) => row.text)
    expect(lines).toEqual(['Interrupted by a new message.'])

    h.server.reply('turn-id-3', 'Done instead')
    await until(() => h.lastRun('turn-id-2')?.state === 'running')
  })

  it('lists a message the server queued behind a bot-started turn and sends it now', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    const botTurn = h.server.startTurn(CONVERSATION, 'bot')
    await until(() => h.lastRun(botTurn.id)?.state === 'running')

    await h.chat.send({ sessionKey: KEY, text: 'Stop and do this', attachments: [] })
    const queued = () =>
      h.pushes.flatMap((push) => (push.type === 'queue' && push.sessionKey === KEY ? [push] : []))
    await until(() => queued().at(-1)?.items.length === 1)
    expect(queued().at(-1)?.items).toEqual([
      { turnId: 'turn-id-1', messageId: 'id-1', text: 'Stop and do this' },
    ])

    expect(await h.chat.queue(KEY, { kind: 'send-now', turnId: 'turn-id-1' })).toEqual({ ok: true })
    expect(h.server.requests.at(-1)).toMatchObject({
      method: 'conversation.queue.sendNow',
      params: { conversation: CONVERSATION, turn: 'turn-id-1' },
    })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')
    expect(h.lastRun(botTurn.id)?.state).toBe('aborted')
    expect(queued().at(-1)?.items).toEqual([])
  })

  it('reads the server queue when a chat opens, so a reconnect shows what is waiting', async () => {
    const server = await start()
    server.startTurn(CONVERSATION, 'wake')
    server.userMessage(CONVERSATION, 'waiting-1', 'Queued while away')
    const h = await setup(server)
    await h.chat.openSession(KEY)
    await until(() =>
      h.pushes.some(
        (push) =>
          push.type === 'queue' && push.items.map((item) => item.messageId).join() === 'waiting-1',
      ),
    )
  })

  it('edits, moves, and removes waiting turns through the server', async () => {
    const h = await setup()
    h.server.startTurn(CONVERSATION, 'worker')
    h.server.userMessage(CONVERSATION, 'w-1', 'one')
    h.server.userMessage(CONVERSATION, 'w-2', 'two')

    expect(await h.chat.queue(KEY, { kind: 'edit', turnId: 'turn-w-1', text: 'uno' })).toEqual({
      ok: true,
    })
    expect(await h.chat.queue(KEY, { kind: 'move', turnId: 'turn-w-2', index: 0 })).toEqual({
      ok: true,
    })
    expect(h.server.queue(CONVERSATION).map((item) => item.text)).toEqual(['two', 'uno'])
    expect(await h.chat.queue(KEY, { kind: 'remove', turnId: 'turn-w-2' })).toEqual({ ok: true })
    expect(h.server.queue(CONVERSATION).map((item) => item.text)).toEqual(['uno'])
    const refused = await h.chat.queue(KEY, { kind: 'send-now', turnId: 'turn-w-2' })
    expect(refused.ok).toBe(false)
  })

  it('sends a reply link and draws the quote from the user row', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q', 'Ship it?')
    h.server.reply('turn-q', 'Ready to ship.')
    await h.chat.openSession(KEY)

    const sent = await h.chat.send({
      sessionKey: KEY,
      text: 'Yes',
      attachments: [],
      replyToId: 'reply-turn-q',
    })
    expect(sent.ok).toBe(true)
    expect(h.server.requests.at(-1)).toMatchObject({
      method: 'conversation.send',
      params: { text: 'Yes', replyTo: 'reply-turn-q' },
    })
    const quote = { id: 'reply-turn-q', text: 'Ready to ship.', sender: 'Scout' }
    await until(() => h.messages().some((row) => row.id === 'id-1'))
    expect(h.messages().find((row) => row.id === 'id-1')).toMatchObject({
      text: 'Yes',
      replyTo: quote,
    })

    const page = await h.chat.openSession(KEY)
    expect(page.messages.find((row) => row.id === 'id-1')?.replyTo).toEqual(quote)
    expect(page.messages.find((row) => row.id === 'q')?.replyTo).toBeUndefined()
  })

  it('says a quoted message is gone instead of the server error', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    const sent = await h.chat.send({
      sessionKey: KEY,
      text: 'Yes',
      attachments: [],
      replyToId: 'gone-message',
    })
    expect(sent).toEqual({
      ok: false,
      error: 'The message you replied to is gone. Remove the quote and send again.',
    })
  })

  it('keeps the team of a row from a team turn, and reads an older server row without one', () => {
    const row = {
      id: 'm-1',
      conversation: CONVERSATION,
      seq: 3,
      turn: 'turn-7',
      createdAt: '2026-12-06T10:00:00Z',
      replaced: false,
      kind: 'assistant' as const,
      text: 'Next is the review.',
      post: 'reply' as const,
      attachments: [],
      model: null,
    }
    expect(toMessage({ ...row, team: { conversation: 'team-1', post: 'post-1' } })?.team).toEqual({
      conversation: 'team-1',
      post: 'post-1',
      turn: 'turn-7',
    })
    expect(
      toMessage({ ...row, team: { conversation: 'team-1', post: 'post-1', role: 'work' } })?.team,
    ).toEqual({
      conversation: 'team-1',
      post: 'post-1',
      turn: 'turn-7',
      role: 'work',
    })
    expect(toMessage(row)?.team).toBeUndefined()
  })

  it('keeps a team memory event on a team thread row', () => {
    const row = {
      id: 'msg-team-memory',
      conversation: CONVERSATION,
      seq: 6,
      turn: null,
      createdAt: '2026-12-06T10:00:00Z',
      replaced: false,
      kind: 'event' as const,
      type: 'team-memory',
      text: 'Scout added a team rule: Workers commit once per step.',
      teamMemory: {
        team: 'design-review',
        op: 'add' as const,
        before: null,
        after: 'Workers commit once per step.',
        undone: false,
      },
    }
    expect(toMessage(row)).toMatchObject({
      role: 'system',
      text: 'Scout added a team rule: Workers commit once per step.',
      teamMemory: {
        team: 'design-review',
        op: 'add',
        before: null,
        after: 'Workers commit once per step.',
        undone: false,
      },
    })
    const plain = { ...row, kind: 'event' as const, type: 'notice' }
    delete (plain as { teamMemory?: unknown }).teamMemory
    expect(toMessage(plain)?.teamMemory).toBeUndefined()
  })

  it('keeps a team routing event on a team thread row', () => {
    const row = {
      id: 'msg-team-routing',
      conversation: CONVERSATION,
      seq: 7,
      turn: null,
      createdAt: '2026-12-06T10:00:00Z',
      replaced: false,
      kind: 'event' as const,
      type: 'team-routing',
      text: 'Learned a routing rule: Posts like "upload a beta" are answered by Classify Release',
      teamRouting: {
        team: 'design-review',
        op: 'learn' as const,
        before: [],
        after: [{ about: 'upload a beta', bot: 'classify-release', learned: true }],
        undone: false,
      },
    }
    expect(toMessage(row)).toMatchObject({
      role: 'system',
      text: 'Learned a routing rule: Posts like "upload a beta" are answered by Classify Release',
      teamRouting: {
        team: 'design-review',
        op: 'learn',
        before: [],
        after: [{ about: 'upload a beta', bot: 'classify-release', learned: true }],
        undone: false,
      },
    })
    const plain = { ...row, kind: 'event' as const, type: 'notice' }
    delete (plain as { teamRouting?: unknown }).teamRouting
    expect(toMessage(plain)?.teamRouting).toBeUndefined()
  })

  it('keeps a design card on an assistant row', () => {
    const design = {
      origin: 'onboarding' as const,
      packs: [],
      proposals: [
        {
          id: 'p1',
          kind: 'new' as const,
          state: 'proposed' as const,
          name: 'Coder',
          template: 'coder',
          job: 'Fix bugs.',
          notDo: [],
          teamNames: [],
          projectKeys: [],
          reasons: ['a', 'b', 'c'],
          skills: [],
          connectors: [],
          routine: null,
        },
      ],
    }
    const row = {
      id: 'm-2',
      conversation: CONVERSATION,
      seq: 4,
      turn: null,
      createdAt: '2026-12-06T10:00:00Z',
      replaced: false,
      kind: 'assistant' as const,
      text: 'Designer',
      post: 'reply' as const,
      attachments: [],
      model: null,
    }
    expect(toMessage({ ...row, design })?.design).toEqual(design)
    expect(toMessage(row)?.design).toBeUndefined()
  })

  it('maps a protocol voiceCall recap and leaves messages without one unchanged', () => {
    const row = {
      id: 'm-recap',
      conversation: CONVERSATION,
      seq: 8,
      turn: null,
      createdAt: '2027-01-02T09:00:20.000Z',
      replaced: false,
      kind: 'assistant' as const,
      text: '',
      post: 'reply' as const,
      attachments: [],
      model: null,
    }
    const voiceCall = {
      callId: 'call-1',
      startedAt: '2027-01-02T09:00:00.000Z',
      endedAt: '2027-01-02T09:00:18.000Z',
      durationSeconds: 18,
      durationMs: 18_000,
      transcript: [
        { role: 'user' as const, text: 'What is on my calendar?', at: 1_767_344_400_000 },
        { role: 'assistant' as const, text: 'You have a design review at 10.' },
      ],
    }
    const mapped = toMessage({ ...row, voiceCall })
    expect(mapped?.voiceCall).toEqual({
      callId: 'call-1',
      startedAt: Date.parse('2027-01-02T09:00:00.000Z'),
      endedAt: Date.parse('2027-01-02T09:00:18.000Z'),
      durationSeconds: 18,
      durationMs: 18_000,
      transcript: [
        { role: 'user', text: 'What is on my calendar?', at: 1_767_344_400_000 },
        { role: 'assistant', text: 'You have a design review at 10.' },
      ],
    })
    expect(toMessage(row)).not.toHaveProperty('voiceCall')
  })

  it('delivers a stored call recap from a live assistant row', async () => {
    const h = await setup()
    const voiceCall = {
      callId: 'call-live',
      startedAt: '2027-01-02T09:00:00.000Z',
      endedAt: '2027-01-02T09:00:18.000Z',
      durationSeconds: 18,
      durationMs: 18_000,
      transcript: [{ role: 'user' as const, text: 'Hello bot' }],
    }
    h.server.addRow({
      kind: 'assistant',
      id: 'recap-live',
      conversation: CONVERSATION,
      turn: null,
      text: '',
      post: 'reply',
      attachments: [],
      model: null,
      voiceCall,
    })
    const opened = await h.chat.openSession(KEY)
    expect(opened.messages.find((message) => message.id === 'recap-live')?.voiceCall).toEqual({
      callId: 'call-live',
      startedAt: Date.parse('2027-01-02T09:00:00.000Z'),
      endedAt: Date.parse('2027-01-02T09:00:18.000Z'),
      durationSeconds: 18,
      durationMs: 18_000,
      transcript: [{ role: 'user', text: 'Hello bot' }],
    })
    h.server.addRow({
      kind: 'assistant',
      id: 'recap-pushed',
      conversation: CONVERSATION,
      turn: null,
      text: '',
      post: 'reply',
      attachments: [],
      model: null,
      voiceCall: { ...voiceCall, callId: 'call-pushed' },
    })
    await until(() => h.messages().some((message) => message.id === 'recap-pushed'))
    expect(h.messages().find((message) => message.id === 'recap-pushed')?.voiceCall).toEqual({
      callId: 'call-pushed',
      startedAt: Date.parse('2027-01-02T09:00:00.000Z'),
      endedAt: Date.parse('2027-01-02T09:00:18.000Z'),
      durationSeconds: 18,
      durationMs: 18_000,
      transcript: [{ role: 'user', text: 'Hello bot' }],
    })
  })

  it('drops a file post caption that only repeats the file name', () => {
    const name = '국어-2-문제.pdf'
    const filePost = (text: string) =>
      toMessage({
        id: 'f-1',
        conversation: CONVERSATION,
        seq: 5,
        turn: 'turn-9',
        createdAt: '2026-12-06T10:00:00Z',
        replaced: false,
        kind: 'assistant',
        text,
        post: 'file',
        attachments: [{ media: 'media-1', name, type: 'application/pdf', size: 2_048 }],
        model: null,
      })?.text
    for (const repeated of [name, '국어-2-문제', `/home/test-box/out/${name.normalize('NFD')}`]) {
      expect(filePost(repeated)).toBe('')
    }
    expect(filePost('Worksheet for week two')).toBe('Worksheet for week two')
  })

  it('keeps a run result out of the person’s own messages', () => {
    const row = {
      id: 'm-2',
      conversation: CONVERSATION,
      seq: 4,
      turn: 'turn-8',
      createdAt: '2026-12-06T10:00:00Z',
      replaced: false,
      kind: 'user' as const,
      text: 'wrote profile',
      attachments: [],
    }
    expect(toMessage({ ...row, runResult: 'appr-1' })).toMatchObject({
      role: 'user',
      runResult: 'appr-1',
      display: false,
    })
    expect(toMessage(row)?.display).toBeUndefined()
  })

  it('marks a running stop for timing and hides the server’s confirmation', async () => {
    const h = await setup()
    await h.chat.send({ sessionKey: KEY, text: 'Go', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')

    await h.chat.abort(KEY)
    await until(() => h.lastRun('turn-id-1')?.state === 'aborted')
    expect(h.lastRun('turn-id-1')?.stoppedWhileRunning).toBe(true)
    expect(h.server.requests.at(-1)).toMatchObject({
      method: 'conversation.stop',
      params: { conversation: CONVERSATION },
    })
    expect(h.messages().at(-1)).toMatchObject({
      role: 'system',
      text: 'Stopped.',
      display: false,
      serverTurnId: 'turn-id-1',
    })
  })

  it('hides queued stops and keeps timing on stopped partial replies in history', async () => {
    const h = await setup()
    await h.chat.send({ sessionKey: KEY, text: 'Go', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')
    await h.chat.send({ sessionKey: KEY, text: 'Queue this', attachments: [] })
    expect(h.server.turn('turn-id-2').state).toBe('queued')
    h.server.endTurn('turn-id-2', 'stopped', false)
    await until(() => h.lastRun('turn-id-2')?.state === 'aborted')
    expect(h.lastRun('turn-id-2')?.stoppedWhileRunning).toBeUndefined()

    h.server.addRow({
      kind: 'assistant',
      id: 'partial',
      conversation: CONVERSATION,
      turn: 'turn-id-1',
      text: 'Half',
      post: 'reply',
      attachments: [],
      model: null,
    })
    h.server.endTurn('turn-id-1', 'stopped')
    const { messages } = await h.chat.openSession(KEY)
    expect(messages.find((row) => row.id === 'end-turn-id-2')).toMatchObject({ display: false })
    expect(messages.find((row) => row.id === 'partial')).toMatchObject({
      text: 'Half',
      workTurn: { id: 'turn-id-1', state: 'aborted', endedAt: expect.any(Number) },
    })
  })

  it.each([
    ['done', 'done'],
    ['error', 'error'],
    ['stopped', 'aborted'],
    ['interrupted', 'aborted'],
  ] as const)('a turn that ends %s ends its run %s', async (end, state) => {
    const h = await setup()
    await h.chat.send({ sessionKey: KEY, text: 'Hi', attachments: [] })
    await until(() => h.lastRun('turn-id-1')?.state === 'running')
    h.server.endTurn('turn-id-1', end)
    await until(() => h.lastRun('turn-id-1')?.state === state)
    expect(h.lastRun('turn-id-1')?.endedAt).toEqual(expect.any(Number))
    expect(h.chat.runs()).toEqual([])
  })

  it('refuses media the server lacks and edits it cannot send yet, and reports a failed send', async () => {
    const h = await setup()
    const file = { media: '0'.repeat(64), name: 'a.txt', type: 'text/plain', size: 1 }
    expect(await h.chat.send({ sessionKey: KEY, text: 'x', attachments: [file] })).toMatchObject({
      ok: false,
    })
    expect(
      await h.chat.send({ sessionKey: KEY, text: 'x', attachments: [file], replaceId: 'q' }),
    ).toEqual({
      ok: false,
      error: 'Editing a message to a Classify Server bot cannot change its files.',
    })
    expect(
      await h.chat.send({ sessionKey: KEY, text: 'x', attachments: [], replaceId: 'q' }),
    ).toMatchObject({ ok: false })
    h.server.failNext = 'conversation.send'
    expect(await h.chat.send({ sessionKey: KEY, text: 'x', attachments: [] })).toEqual({
      ok: false,
      error: 'conversation.send failed',
    })
  })
})

describe('Classify Server chat: a send whose answer is lost', () => {
  const checked = (h: Awaited<ReturnType<typeof setup>>) =>
    h.pushes.flatMap((push) => (push.type === 'send-checked' ? [push] : []))

  it('confirms a message the server stored after the connection came back', async () => {
    const h = await setup()
    h.server.beforeCall = (request) => {
      if (request.method !== 'conversation.send') return
      h.server.beforeCall = null
      h.server.cut()
    }

    const sent = await h.chat.send({
      sessionKey: KEY,
      text: 'Hello',
      attachments: [],
      clientKey: 'key-1',
    })
    expect(sent).toMatchObject({ ok: false, unconfirmed: true })
    await until(() => checked(h).length === 1)
    expect(checked(h)).toEqual([
      { type: 'send-checked', sessionKey: KEY, clientKey: 'key-1', stored: true },
    ])
    expect(h.server.messages(CONVERSATION).map((row) => row.id)).toEqual(['key-1'])
  })

  it('reports a message the server never got, and a retry with the same key posts it once', async () => {
    const h = await setup()
    h.server.beforeCall = (request) => {
      if (request.method !== 'conversation.send') return
      h.server.beforeCall = null
      h.server.failNext = 'conversation.send'
      h.server.cut()
    }

    const input = { sessionKey: KEY, text: 'Hello', attachments: [], clientKey: 'key-1' }
    expect(await h.chat.send(input)).toMatchObject({ ok: false, unconfirmed: true })
    await until(() => checked(h).length === 1)
    expect(checked(h)[0]).toMatchObject({ clientKey: 'key-1', stored: false })
    expect(h.server.messages(CONVERSATION)).toEqual([])

    expect(await h.chat.send(input)).toEqual({ ok: true, runId: 'turn-key-1' })
    expect(await h.chat.send(input)).toEqual({ ok: true, runId: 'turn-key-1' })
    expect(h.server.messages(CONVERSATION).map((row) => row.id)).toEqual(['key-1'])
  })

  it('checks at once when the server answers unavailable without a reconnect', async () => {
    const h = await setup()
    h.server.failNext = 'conversation.send'
    const sent = await h.chat.send({
      sessionKey: KEY,
      text: 'Hello',
      attachments: [],
      clientKey: 'key-1',
    })
    expect(sent).toMatchObject({ ok: false, unconfirmed: true })
    await until(() => checked(h).length === 1)
    expect(checked(h)[0]).toMatchObject({ clientKey: 'key-1', stored: false })
    expect(h.server.hellos).toHaveLength(1)
  })

  it('keeps a plain failure when the send has no client key', async () => {
    const h = await setup()
    h.server.failNext = 'conversation.send'
    expect(await h.chat.send({ sessionKey: KEY, text: 'x', attachments: [] })).toEqual({
      ok: false,
      error: 'conversation.send failed',
    })
    expect(checked(h)).toEqual([])
  })
})

describe('Classify Server chat: bots', () => {
  it('creates a bot with a model chain, and greets only when asked', async () => {
    const h = await setup()
    await h.chat.createBot({
      id: 'with-model',
      name: 'Scribe',
      chain: { account: 'work', model: 'claude-sonnet' },
    })
    expect(h.server.requests.findLast((request) => request.method === 'bot.create')).toMatchObject({
      params: { id: 'with-model', chain: [{ account: 'work', model: 'claude-sonnet' }] },
    })

    expect(
      h.server.requests.findLast((request) => request.method === 'bot.create')?.params,
    ).not.toHaveProperty('greet')
    await h.chat.createBot({ id: 'greeter', name: 'Hello', greet: true })
    expect(h.server.requests.findLast((request) => request.method === 'bot.create')).toMatchObject({
      params: { id: 'greeter', greet: true },
    })
    expect(h.server.bots().find((bot) => bot.id === 'greeter')?.checkIn).toBeNull()
  })

  it('creates a bot under the client-made id and deletes it with bot.delete', async () => {
    const h = await setup()
    const created = await h.chat.createBot({ id: 'new-bot', name: 'Analyst', emoji: '📈' })
    expect(created).toEqual({ ok: true, agentId: 'new-bot' })
    expect(h.server.requests.find((request) => request.method === 'bot.create')).toMatchObject({
      params: { id: 'new-bot', name: 'Analyst', appearance: { emoji: '📈' } },
    })
    await until(() => h.client.roster().bots.some((bot) => bot.id === 'new-bot'))

    expect(await h.chat.createBot({ id: 'new-bot', name: 'Analyst' })).toEqual(created)
    expect(h.server.bots().filter((bot) => bot.id === 'new-bot')).toHaveLength(1)

    expect(await h.chat.deleteBot('new-bot')).toEqual({ ok: true })
    expect(h.server.requests.at(-1)).toMatchObject({
      method: 'bot.delete',
      params: { id: 'new-bot', key: expect.any(String) },
    })
    await until(() => !h.client.roster().bots.some((bot) => bot.id === 'new-bot'))
  })

  it('creates the bot’s main conversation under a client-made id', async () => {
    const h = await setup()
    await h.chat.createBot({ id: 'new-bot', name: 'Analyst' })
    const create = h.server.requests.find((request) => request.method === 'bot.create')
    const conversation = create?.method === 'bot.create' ? create.params.conversation : undefined
    expect(conversation).toMatch(/^id-\d+$/)
    await until(() =>
      h.client
        .roster()
        .conversations.some((row) => row.id === conversation && row.bot === 'new-bot'),
    )
    h.server.userMessage(conversation ?? '', 'q', 'Hello')
    const page = await h.chat.openSession('agent:new-bot:main')
    expect(page.messages.map((row) => row.id)).toEqual(['q'])
  })

  it('can open and send to a newly created bot immediately after bot.create resolves', async () => {
    const h = await setup()
    const created = await h.chat.createBot({ id: 'instant-bot', name: 'Instant' })
    expect(created).toEqual({ ok: true, agentId: 'instant-bot' })
    expect(h.client.roster().bots.some((bot) => bot.id === 'instant-bot')).toBe(true)
    const page = await h.chat.openSession('agent:instant-bot:main')
    expect(page.messages).toEqual([])
    const sent = await h.chat.send({
      sessionKey: 'agent:instant-bot:main',
      text: 'Hi right away',
      attachments: [],
    })
    expect(sent.ok).toBe(true)
  })

  it('treats not_found from bot.delete as already gone, so nothing rolls back', async () => {
    const h = await setup()
    await h.chat.createBot({ id: 'new-bot', name: 'Analyst' })
    h.server.deleteBot('new-bot')
    expect(await h.chat.deleteBot('new-bot')).toEqual({ ok: true })
    expect(h.server.requests.at(-1)).toMatchObject({
      method: 'bot.delete',
      params: { id: 'new-bot' },
    })
  })

  it('reports a failed create and delete so the store can roll back', async () => {
    const h = await setup()
    h.server.failNext = 'bot.create'
    expect(await h.chat.createBot({ id: 'new-bot', name: 'Analyst' })).toEqual({
      ok: false,
      error: 'bot.create failed',
    })
    expect(h.server.bots().map((bot) => bot.id)).toEqual(['scout'])
    h.server.failNext = 'bot.delete'
    expect(await h.chat.deleteBot('scout')).toEqual({ ok: false, error: 'bot.delete failed' })
    expect(h.server.bots().map((bot) => bot.id)).toEqual(['scout'])
  })

  it('hands each sent turn to the fake server onSend hook, which the benchmark streams into', async () => {
    const h = await setup()
    const seen: string[] = []
    h.server.onSend = (turn) => {
      seen.push(`${turn.conversation} ${turn.state}`)
      h.server.delta(turn.id, 'bench-reply', 'streamed')
    }
    const sent = await h.chat.send({ sessionKey: KEY, text: 'benchmark', attachments: [] })
    expect(sent).toEqual({ ok: true, runId: 'turn-id-1' })
    expect(seen).toEqual([`${CONVERSATION} running`])
    await until(() => h.lastRun('turn-id-1')?.draft === 'streamed')
  })
})

describe('Classify Server chat: edit and resend', () => {
  it('edits the message with conversation.edit and drops the replaced rows', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'First')
    h.server.reply('turn-q-1', 'Answer one')
    h.server.userMessage(CONVERSATION, 'q-2', 'Second')
    h.server.reply('turn-q-2', 'Answer two')
    await h.chat.openSession(KEY)

    const sent = await h.chat.send({
      sessionKey: KEY,
      text: 'First, edited',
      attachments: [],
      replaceId: 'q-1',
    })

    expect(sent).toEqual({ ok: true, runId: 'turn-id-1' })
    const edits = h.server.requests.flatMap((request) =>
      request.method === 'conversation.edit' ? [request.params] : [],
    )
    expect(edits).toEqual([
      { conversation: CONVERSATION, message: 'q-1', text: 'First, edited', key: 'id-1' },
    ])
    await until(() => h.pushes.some((push) => push.type === 'backfill' && push.keepOlder === true))
    const backfill = h.pushes.findLast((push) => push.type === 'backfill')
    expect(backfill).toMatchObject({ keepOlder: true })
    expect(
      backfill?.type === 'backfill' && backfill.messages.map((row) => [row.id, row.text]),
    ).toEqual([['q-1', 'First, edited']])
  })

  it('returns the server’s refusal', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'First')
    h.server.reply('turn-q-1', 'Answer')
    const refused = await h.chat.send({
      sessionKey: KEY,
      text: 'edit',
      attachments: [],
      replaceId: 'reply-turn-q-1',
    })
    expect(refused).toEqual({ ok: false, error: 'that message cannot be edited' })
  })
})

describe('Classify Server chat: reactions', () => {
  it('adds and removes the user’s reaction with message.react', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    h.server.reply('turn-q-1', 'Hi')
    await h.chat.openSession(KEY)

    const added = await h.chat.react({
      sessionKey: KEY,
      messageId: 'reply-turn-q-1',
      emoji: '👍',
      remove: false,
    })
    expect(added).toEqual({ ok: true, reactions: [{ emoji: '👍', count: 1, mine: true }] })
    expect(h.chat.reactions(KEY)).toEqual({
      'reply-turn-q-1': [{ emoji: '👍', count: 1, mine: true }],
    })

    const removed = await h.chat.react({
      sessionKey: KEY,
      messageId: 'reply-turn-q-1',
      emoji: '👍',
      remove: true,
    })
    expect(removed).toEqual({ ok: true, reactions: [] })
    expect(h.chat.reactions(KEY)).toEqual({})
    const reacts = h.server.requests.flatMap((request) =>
      request.method === 'message.react' ? [request.params] : [],
    )
    expect(reacts).toEqual([
      { message: 'reply-turn-q-1', emoji: '👍', key: 'id-1' },
      { message: 'reply-turn-q-1', emoji: '👍', key: 'id-2', remove: true },
    ])
  })

  it('pushes a bot’s reaction event to the chat', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    await h.chat.openSession(KEY)

    h.server.react('q-1', '🎉', 'scout')
    await until(() => h.pushes.some((push) => push.type === 'reactions'))
    expect(h.pushes.findLast((push) => push.type === 'reactions')).toEqual({
      type: 'reactions',
      sessionKey: KEY,
      messageId: 'q-1',
      reactions: [{ emoji: '🎉', count: 1, mine: false }],
    })

    h.server.react('q-1', '🎉', 'scout', true)
    await until(() => {
      const last = h.pushes.findLast((push) => push.type === 'reactions')
      return last?.type === 'reactions' && last.reactions.length === 0
    })
  })

  it('returns the server’s refusal', async () => {
    const h = await setup()
    const result = await h.chat.react({
      sessionKey: KEY,
      messageId: 'missing',
      emoji: '👍',
      remove: false,
    })
    expect(result).toEqual({ ok: false, error: 'no message missing' })
  })
})

const ATTEMPTS = [
  {
    account: 'work',
    accountLabel: 'Work key',
    model: 'claude-sonnet',
    outcome: 'failed' as const,
    error: 'HTTP 529 overloaded',
  },
  {
    account: 'home',
    accountLabel: 'Home key',
    model: 'gpt-5',
    outcome: 'failed' as const,
    error: 'HTTP 401 invalid key',
  },
]

describe('Classify Server chat: failed turns', () => {
  it('draws the turn-failed row with the attempts of its turn', async () => {
    const h = await setup()
    await h.chat.openSession(KEY)
    h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    h.server.failTurn('turn-q-1', ATTEMPTS)

    await until(() =>
      h.messages().some((row) => row.id === 'end-turn-q-1' && row.failure?.attempts?.length === 2),
    )
    const row = h.messages().findLast((message) => message.id === 'end-turn-q-1')
    expect(row).toMatchObject({
      role: 'assistant',
      text: '',
      failure: {
        error:
          'Work key / claude-sonnet: HTTP 529 overloaded\nHome key / gpt-5: HTTP 401 invalid key',
        model: 'gpt-5',
        attempts: ATTEMPTS,
        turnId: 'turn-q-1',
      },
    })
    expect(h.lastRun('turn-q-1')).toMatchObject({ state: 'error', error: null })
  })

  it('reads the attempts from history', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    h.server.failTurn('turn-q-1', ATTEMPTS.slice(0, 1))

    const page = await h.chat.openSession(KEY)
    expect(page.messages.at(-1)?.failure).toEqual({
      error: 'HTTP 529 overloaded',
      model: 'claude-sonnet',
      attempts: ATTEMPTS.slice(0, 1),
      turnId: 'turn-q-1',
    })
  })

  it('retries the newest failed turn with conversation.retry', async () => {
    const h = await setup()
    h.server.userMessage(CONVERSATION, 'q-1', 'Hello')
    h.server.failTurn('turn-q-1', ATTEMPTS)
    await h.chat.openSession(KEY)

    expect(await h.chat.retry(KEY, 'turn-q-1')).toEqual({ ok: true, runId: 'turn-id-1' })
    expect(
      h.server.requests.flatMap((request) =>
        request.method === 'conversation.retry' ? [request.params] : [],
      ),
    ).toEqual([{ conversation: CONVERSATION, turn: 'turn-q-1', key: 'id-1' }])
    await until(() => h.lastRun('turn-id-1')?.state === 'running')

    expect(await h.chat.retry(KEY, 'turn-q-1')).toEqual({
      ok: false,
      error: 'retry is offered on the newest turn only',
    })
  })
})

describe('team reroute', () => {
  it('tells the person to update an older server that lacks team.reroute', async () => {
    const server = await start()
    server.withoutMethods.add('team.reroute')
    const { chat } = await setup(server)
    expect(await chat.rerouteTeamPost('post-1', 'scout')).toEqual({
      ok: false,
      error: 'This needs a newer Classify Server. Update Classify Server.',
    })
  })
})

describe('team plan cancel', () => {
  it('calls team.plan.cancel with the post and a new key', async () => {
    const calls: { method: string; params: unknown }[] = []
    const chat = createServerAssistant({
      call: ((method: string, params: unknown) => {
        calls.push({ method, params })
        return Promise.resolve({})
      }) as ServerAssistantDeps['call'],
      roster: () => ({ bots: [], conversations: [] }),
      emit: () => undefined,
      newId: () => 'id-1',
    })
    expect(await chat.cancelTeamPlan('post-1')).toEqual({ ok: true })
    expect(calls).toEqual([{ method: 'team.plan.cancel', params: { post: 'post-1', key: 'id-1' } }])
  })

  it('returns the update-needed error for an older server', async () => {
    const chat = createServerAssistant({
      call: (() =>
        Promise.reject(
          new FeatureMissingError({ side: 'server', feature: 'team.plan.cancel' }),
        )) as ServerAssistantDeps['call'],
      roster: () => ({ bots: [], conversations: [] }),
      emit: () => undefined,
      newId: () => 'id-1',
    })
    expect(await chat.cancelTeamPlan('post-1')).toEqual({
      ok: false,
      error: 'This needs a newer Classify Server. Update Classify Server.',
    })
  })
})

describe('message comments', () => {
  const COMMENT_FEATURES = [
    'hello',
    'app.version',
    'bot.list',
    'conversation.list',
    'conversation.read',
    'conversation.send',
    'conversation.edit',
    'message-comments',
  ]

  function sourceRow() {
    return {
      kind: 'assistant' as const,
      id: 'source-1',
      conversation: CONVERSATION,
      turn: null,
      text: 'The weekly report goes out at 09:00.',
      post: 'reply' as const,
      attachments: [],
      model: null,
    }
  }

  it('maps stored comments with author snapshots and loaded senders', () => {
    const row: Extract<ServerMessage, { kind: 'user' }> = {
      kind: 'user',
      id: 'u1',
      conversation: CONVERSATION,
      turn: null,
      seq: 1,
      createdAt: '2026-01-02T03:04:05.000Z',
      replaced: false,
      text: 'Check this',
      attachments: [],
      comments: [
        { source: 'a1', quote: 'report', comment: 'Move this', occurrence: 2, author: 'Scout' },
        { source: 'u0', quote: 'keep this' },
      ],
    }
    const mapped = toMessage(
      row,
      (id) => ({ id, text: '', sender: null }),
      (id) => (id === 'u0' ? 'You' : null),
    )
    expect(mapped?.comments).toEqual([
      { source: 'a1', quote: 'report', comment: 'Move this', occurrence: 2, sender: 'Scout' },
      { source: 'u0', quote: 'keep this', occurrence: 0, sender: 'You' },
    ])
  })

  it('sends comments, maps author snapshots, and validates comment sources', async () => {
    const server = await start()
    server.features = COMMENT_FEATURES
    server.addRow(sourceRow())
    const { chat, messages } = await setup(server)
    const ok = await chat.send({
      sessionKey: KEY,
      text: 'Move it?',
      attachments: [],
      comments: [
        {
          source: 'source-1',
          quote: 'goes out at 09:00',
          comment: 'Move to 10:00?',
          occurrence: 1,
        },
      ],
    })
    expect(ok).toEqual({ ok: true, runId: 'turn-id-1' })
    const sendRequest = server.requests.find((request) => request.method === 'conversation.send')
    expect(sendRequest?.params).toMatchObject({
      conversation: CONVERSATION,
      text: 'Move it?',
      comments: [
        {
          source: 'source-1',
          quote: 'goes out at 09:00',
          comment: 'Move to 10:00?',
          occurrence: 1,
        },
      ],
    })
    await until(() => messages().some((message) => message.role === 'user' && message.comments))
    const sent = messages().findLast((message) => message.role === 'user')
    expect(sent?.comments).toEqual([
      {
        source: 'source-1',
        quote: 'goes out at 09:00',
        comment: 'Move to 10:00?',
        occurrence: 1,
        sender: 'Scout',
      },
    ])

    const missing = await chat.send({
      sessionKey: KEY,
      text: 'Question',
      attachments: [],
      comments: [{ source: 'missing', quote: 'goes out at 09:00' }],
    })
    expect(missing.ok).toBe(false)
    const quoteOnly = await chat.send({
      sessionKey: KEY,
      text: '',
      attachments: [],
      comments: [{ source: 'source-1', quote: 'goes out at 09:00' }],
    })
    expect(quoteOnly.ok).toBe(false)
    const commentOnly = await chat.send({
      sessionKey: KEY,
      text: '',
      attachments: [],
      comments: [{ source: 'source-1', quote: 'goes out at 09:00', comment: 'Change it' }],
    })
    expect(commentOnly.ok).toBe(true)
  })

  it('edits comments, preserves omitted ones, and clears with an empty array', async () => {
    const server = await start()
    server.features = COMMENT_FEATURES
    server.addRow(sourceRow())
    const { chat, messages } = await setup(server)
    const sent = await chat.send({
      sessionKey: KEY,
      text: 'Move it?',
      attachments: [],
      comments: [{ source: 'source-1', quote: 'goes out at 09:00', comment: 'First' }],
    })
    expect(sent.ok).toBe(true)
    const sentId =
      (
        server.requests.find((request) => request.method === 'conversation.send')?.params as {
          id?: string
        }
      )?.id ?? ''
    const edited = await chat.send({
      sessionKey: KEY,
      replaceId: sentId,
      text: 'Move it?',
      attachments: [],
      comments: [{ source: 'source-1', quote: 'goes out at 09:00', comment: 'Second' }],
    })
    expect(edited.ok).toBe(true)
    const editRequest = server.requests.find((request) => request.method === 'conversation.edit')
    expect(editRequest?.params).toMatchObject({
      conversation: CONVERSATION,
      message: sentId,
      text: 'Move it?',
      comments: [{ source: 'source-1', quote: 'goes out at 09:00', comment: 'Second' }],
    })

    const omitted = await chat.send({
      sessionKey: KEY,
      replaceId: sentId,
      text: 'Move it please',
      attachments: [],
    })
    expect(omitted.ok).toBe(true)
    const editRequests = server.requests.filter((request) => request.method === 'conversation.edit')
    expect(editRequests.at(-1)?.params).not.toHaveProperty('comments')
    const stored = server.messages(CONVERSATION).find((row) => row.id === sentId)
    expect(stored?.kind === 'user' ? stored.comments?.[0]?.comment : undefined).toBe('Second')

    await chat.openSession(KEY)
    const cleared = await chat.send({
      sessionKey: KEY,
      replaceId: sentId,
      text: 'Move it?',
      attachments: [],
      comments: [],
    })
    expect(cleared.ok).toBe(true)
    await until(() => messages().some((message) => message.id === sentId && !message.comments))
    expect(messages().findLast((message) => message.id === sentId)?.comments).toBeUndefined()
  })

  it('sends team post comments that reference a member seat reply', async () => {
    const server = await start()
    server.createBot('writer', 'Writer')
    server.features = COMMENT_FEATURES
    const team = server.createTeam('desk', 'Desk', 'scout', ['scout', 'writer'])
    const seat = team.seats?.find((entry) => entry.bot === 'writer')?.conversation ?? ''
    server.addRow({
      kind: 'assistant',
      id: 'seat-source',
      conversation: seat,
      turn: null,
      text: 'The weekly report goes out at 09:00.',
      post: 'reply',
      attachments: [],
      model: null,
    })
    const { chat, messages } = await setup(server)
    const sent = await chat.send({
      sessionKey: teamSessionKey('scout', 'desk'),
      text: '',
      attachments: [],
      comments: [
        {
          source: 'seat-source',
          quote: 'weekly report',
          comment: 'Move this to 10:00?',
          occurrence: 2,
        },
      ],
    })
    expect(sent).toEqual({ ok: true, runId: 'turn-id-1' })
    const sendRequest = server.requests.find((request) => request.method === 'conversation.send')
    expect(sendRequest?.params).toMatchObject({
      conversation: 'desk',
      text: '',
      comments: [
        {
          source: 'seat-source',
          quote: 'weekly report',
          comment: 'Move this to 10:00?',
          occurrence: 2,
        },
      ],
    })
    await until(() =>
      messages().some(
        (message) =>
          message.role === 'user' &&
          message.comments?.some(
            (comment) => comment.source === 'seat-source' && comment.sender === 'Writer',
          ),
      ),
    )
  })

  it('omits comments from send and edit calls on a server without the feature', async () => {
    const server = await start()
    server.features = COMMENT_FEATURES.filter((feature) => feature !== 'message-comments')
    server.addRow(sourceRow())
    const { chat } = await setup(server)
    const sent = await chat.send({
      sessionKey: KEY,
      text: 'Move it?',
      attachments: [],
      comments: [{ source: 'source-1', quote: 'goes out at 09:00', comment: 'First' }],
    })
    expect(sent.ok).toBe(true)
    const sendRequest = server.requests.find((request) => request.method === 'conversation.send')
    expect(sendRequest?.params).not.toHaveProperty('comments')
    const id = (sendRequest?.params as { id?: string })?.id ?? ''
    const edited = await chat.send({
      sessionKey: KEY,
      replaceId: id,
      text: 'Move it?',
      attachments: [],
      comments: [{ source: 'source-1', quote: 'goes out at 09:00', comment: 'Second' }],
    })
    expect(edited.ok).toBe(true)
    const editRequest = server.requests.find((request) => request.method === 'conversation.edit')
    expect(editRequest?.params).not.toHaveProperty('comments')
  })
})
