import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush } from '../../shared/assistant'
import { findTeamMention } from '../../shared/teamRouting'
import { teamSessionKey } from '../../shared/teams'
import { createServerAssistant, type ServerAssistant } from './assistant'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'
import { serverIndex } from './roster'

const TEAM = 'desk'
const TEAM_KEY = teamSessionKey('lead', TEAM)

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('lead', 'Lead')
  server.createBot('scout', 'Scout')
  server.createBot('writer', 'Writer')
  server.createTeam(TEAM, 'Research desk', 'lead', ['lead', 'scout', 'writer'])
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes: AssistantPush[] = []
  let ids = 0
  let chat: ServerAssistant | null = null
  const client: ClassifyServerClient = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => undefined,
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
  })
  await vi.waitFor(() =>
    expect(client.roster().conversations.some((row) => row.kind === 'team')).toBe(true),
  )
  const sends = () =>
    server.requests.flatMap((request) =>
      request.method === 'conversation.send' ? [request.params] : [],
    )
  return { server, client, chat, pushes, sends }
}

describe('Classify Server teams: members', () => {
  it('lists the team from team.* with its leader and members', async () => {
    const h = await setup()
    const { index } = serverIndex(h.client.roster())
    expect(index.serverTeams).toEqual([
      expect.objectContaining({
        id: TEAM,
        name: 'Research desk',
        coordinatorId: 'lead',
        memberIds: ['lead', 'scout', 'writer'],
        sessionKey: TEAM_KEY,
        backend: 'classify-server',
      }),
    ])
  })

  it('accepts seven and eight members and refuses fewer than two', async () => {
    const h = await setup()
    for (const id of ['m4', 'm5', 'm6', 'm7', 'm8']) h.server.createBot(id, id)
    const seven = ['lead', 'scout', 'writer', 'm4', 'm5', 'm6', 'm7']
    const eight = [...seven, 'm8']
    expect(
      await h.chat.createTeam({
        id: 'seven',
        name: 'Seven',
        coordinatorId: 'lead',
        memberIds: seven,
      }),
    ).toEqual({ ok: true })
    expect(
      await h.chat.createTeam({
        id: 'eight',
        name: 'Eight',
        coordinatorId: 'lead',
        memberIds: eight,
      }),
    ).toEqual({ ok: true })
    await vi.waitFor(() => {
      expect(
        h.client.roster().conversations.find((row) => row.id === 'seven')?.members,
      ).toHaveLength(7)
      expect(
        h.client.roster().conversations.find((row) => row.id === 'eight')?.members,
      ).toHaveLength(8)
    })
    expect(
      await h.chat.updateTeam({
        id: 'eight',
        name: 'Eight',
        coordinatorId: 'lead',
        memberIds: seven,
      }),
    ).toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(
        h.client.roster().conversations.find((row) => row.id === 'eight')?.members,
      ).toHaveLength(7),
    )
    expect(
      await h.chat.updateTeam({
        id: 'eight',
        name: 'Eight',
        coordinatorId: 'lead',
        memberIds: eight,
      }),
    ).toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(
        h.client.roster().conversations.find((row) => row.id === 'eight')?.members,
      ).toHaveLength(8),
    )
    const one = { id: 'one', name: 'One', coordinatorId: 'lead', memberIds: ['lead'] }
    expect(await h.chat.createTeam(one)).toEqual({
      ok: false,
      error: 'a team has 2 to 8 bots',
    })
    expect(await h.chat.updateTeam({ ...one, id: 'eight' })).toEqual({
      ok: false,
      error: 'a team has 2 to 8 bots',
    })
  })

  it('creates, updates, and deletes a team through team.*', async () => {
    const h = await setup()
    const input = { id: 'pair', name: 'Pair', coordinatorId: 'scout', memberIds: ['scout', 'lead'] }
    expect(await h.chat.createTeam(input)).toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(h.client.roster().conversations.find((row) => row.id === 'pair')?.title).toBe('Pair'),
    )
    expect(
      await h.chat.updateTeam({ ...input, name: 'Pair two', memberIds: ['scout', 'writer'] }),
    ).toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(h.client.roster().conversations.find((row) => row.id === 'pair')).toMatchObject({
        title: 'Pair two',
        members: [
          { bot: 'scout', role: 'leader' },
          { bot: 'writer', role: 'member' },
        ],
      }),
    )
    expect(await h.chat.deleteTeam('pair')).toEqual({ ok: true })
    expect(h.client.roster().conversations.some((row) => row.id === 'pair')).toBe(false)
    const methods = h.server.requests.map((request) => request.method)
    expect(methods.filter((method) => method.startsWith('team.'))).toEqual([
      'team.create',
      'team.update',
      'team.delete',
    ])
  })
})

describe('Classify Server teams: posts', () => {
  it('sends a post that names no bot to the team, where the leader answers', async () => {
    const h = await setup()
    expect(h.chat.isChat(TEAM_KEY)).toBe(true)
    const sent = await h.chat.send({ sessionKey: TEAM_KEY, text: 'What is new?', attachments: [] })
    expect(sent).toEqual({ ok: true, runId: 'turn-id-1' })
    expect(h.sends()).toEqual([{ conversation: TEAM, id: 'id-1', text: 'What is new?' }])
    h.server.reply('turn-id-1', 'Leader here.')
    await vi.waitFor(() =>
      expect(
        h.pushes.some(
          (push) =>
            push.type === 'message' &&
            push.sessionKey === TEAM_KEY &&
            push.message.text === 'Leader here.',
        ),
      ).toBe(true),
    )
    const runs = h.pushes.flatMap((push) => (push.type === 'run' ? [push.run] : []))
    expect(runs.at(-1)).toMatchObject({ sessionKey: TEAM_KEY, agentId: 'lead', state: 'done' })
    const page = await h.chat.openSession(TEAM_KEY)
    expect(page.messages.map((row) => [row.role, row.text])).toEqual([
      ['user', 'What is new?'],
      ['assistant', 'Leader here.'],
    ])
  })

  it('delivers a #team mention to that team conversation on the server', async () => {
    const h = await setup()
    const { index } = serverIndex(h.client.roster())
    const teams = index.serverTeams ?? []
    const mentionTeams = teams.map((team) => ({
      id: team.id,
      name: team.name,
      displayName: team.name,
    }))
    const text = '#Research desk check this'
    const target = findTeamMention(text, mentionTeams)
    expect(target?.id).toBe(TEAM)
    const sessionKey = teams.find((team) => team.id === target?.id)?.sessionKey ?? ''
    const sent = await h.chat.send({ sessionKey, text, attachments: [] })
    expect(sent).toEqual({ ok: true, runId: 'turn-id-1' })
    expect(h.sends()).toEqual([{ conversation: TEAM, id: 'id-1', text }])
  })

  it('runs a named member in its own main with the user text and no preamble', async () => {
    const h = await setup()
    await h.chat.send({ sessionKey: TEAM_KEY, text: '@scout find the logs', attachments: [] })
    expect(h.sends()).toEqual([{ conversation: TEAM, id: 'id-1', text: '@scout find the logs' }])
    expect(h.server.messages(TEAM)).toEqual([])
    const stored = h.server.messages('scout-main')
    expect(stored.map((row) => [row.kind, 'text' in row ? row.text : null])).toEqual([
      ['user', '@scout find the logs'],
    ])
    h.server.reply('turn-id-1', 'Found them.')
    await vi.waitFor(() =>
      expect(
        h.pushes.some(
          (push) =>
            push.type === 'message' &&
            push.sessionKey === 'agent:scout:main' &&
            push.message.text === 'Found them.',
        ),
      ).toBe(true),
    )
    const runs = h.pushes.flatMap((push) => (push.type === 'run' ? [push.run] : []))
    expect(runs.at(-1)).toMatchObject({ sessionKey: 'agent:scout:main', agentId: 'scout' })
  })
})

describe('Classify Server teams: classifying', () => {
  it('pushes the classifying status on the team session and clears it', async () => {
    const h = await setup()
    const lastRouting = () => h.pushes.findLast((push) => push.type === 'team-routing')
    h.server.emitTeamClassifying({ conversation: TEAM, post: 'post-1', bot: 'lead' })
    await vi.waitFor(() =>
      expect(lastRouting()).toEqual({
        type: 'team-routing',
        routing: [{ sessionKey: TEAM_KEY, post: 'post-1', bot: 'lead' }],
      }),
    )
    expect(h.chat.routing()).toEqual([{ sessionKey: TEAM_KEY, post: 'post-1', bot: 'lead' }])
    h.server.emitTeamClassifying({ conversation: TEAM, post: 'post-1', bot: 'scout' })
    await vi.waitFor(() =>
      expect(lastRouting()).toEqual({
        type: 'team-routing',
        routing: [{ sessionKey: TEAM_KEY, post: 'post-1', bot: 'scout' }],
      }),
    )
    h.server.emitTeamClassifying({ conversation: TEAM, post: 'post-1', bot: null })
    await vi.waitFor(() =>
      expect(lastRouting()).toEqual({
        type: 'team-routing',
        routing: [],
      }),
    )
    expect(h.chat.routing()).toEqual([])
  })

  it('clears an active classifying status when the connection resumes', async () => {
    const h = await setup()
    h.server.emitTeamClassifying({ conversation: TEAM, post: 'post-1', bot: 'lead' })
    await vi.waitFor(() => expect(h.chat.routing()).toHaveLength(1))
    h.chat.resume()
    expect(h.chat.routing()).toEqual([])
    expect(h.pushes.findLast((push) => push.type === 'team-routing')).toEqual({
      type: 'team-routing',
      routing: [],
    })
  })
})

describe('Classify Server bot-to-bot', () => {
  it('draws a bot-message event row as a message from the sending bot', async () => {
    const h = await setup()
    h.server.botMessage('lead', 'scout', 'Check the deploy.', 'bm-1')
    const page = await h.chat.openSession('agent:scout:main')
    expect(page.messages).toEqual([
      expect.objectContaining({
        id: 'bm-1',
        role: 'user',
        text: 'Check the deploy.',
        senderName: 'Lead',
        provenance: {
          kind: 'inter_session',
          sourceTool: 'bot.message',
          sourceSessionKey: 'agent:lead:main',
        },
      }),
    ])
    h.server.botMessage('scout', 'lead', 'Deploy is green.', 'bm-2')
    await vi.waitFor(() =>
      expect(
        h.pushes.find((push) => push.type === 'message' && push.message.id === 'bm-2'),
      ).toMatchObject({
        sessionKey: 'agent:lead:main',
        message: {
          role: 'user',
          text: 'Deploy is green.',
          senderName: 'Scout',
          provenance: { sourceSessionKey: 'agent:scout:main' },
        },
      }),
    )
  })

  it('marks a bot message waiting in line and clears it when its turn starts', async () => {
    const h = await setup()
    const busy = h.server.userMessage('scout-main', 'u-1', 'Keep going.')
    h.server.botMessage('lead', 'scout', 'Check the deploy.', 'bm-1', { queued: true })
    h.server.botMessage('lead', 'scout', 'And the logs.', 'bm-2', { queued: true })
    const page = await h.chat.openSession('agent:scout:main')
    expect(page.messages.find((message) => message.id === 'bm-1')).toMatchObject({
      queuePosition: 1,
    })
    expect(page.messages.find((message) => message.id === 'bm-2')).toMatchObject({
      queuePosition: 2,
    })
    h.pushes.length = 0
    h.server.endTurn(busy.id, 'done')
    const latest = (id: string) =>
      h.pushes.findLast((push) => push.type === 'message' && push.message.id === id)
    await vi.waitFor(() => {
      const first = latest('bm-1')
      if (first?.type !== 'message') throw new Error('bm-1 was not drawn again')
      expect(first.message.queuePosition).toBeUndefined()
      expect(latest('bm-2')).toMatchObject({ message: { queuePosition: 1 } })
    })
  })
})
