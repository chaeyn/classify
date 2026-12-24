import { testDevice } from './test-device'
import type { RequestFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotAppearanceMap } from '../../shared/bot-appearance'
import { mainSessionKey } from '../../shared/assistant'
import type { BotTeam } from '../../shared/teamModel'
import { NOTIFICATION_DEFAULTS, withBotMuted, withTeamMuted } from '../../shared/notifications'
import type { SettingsFile } from '../connection/config'
import { FakeClassifyServer } from './fake-server'
import {
  createServerHandover,
  classifyServerHandoverSource,
  type ServerHandover,
  type ServerHandoverStatus,
} from './handover'
import { serverAgents, serverSessions, serverTeams } from './roster'
import { createClassifyServerService, type ClassifyServerService } from './service'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

function memoryFile(): SettingsFile & { text: () => string | null } {
  let text: string | null = null
  return { read: () => text, write: (next) => (text = next), text: () => text }
}

function group(id: string, coordinatorId: string, memberIds: string[]): BotTeam {
  return {
    id,
    name: `Team ${id}`,
    coordinatorId,
    memberIds,
    sessionKey: `agent:${coordinatorId}:group-${id}`,
    createdAt: 1,
    updatedAt: 1,
  }
}

const OPS = group('ops', 'main', ['main', 'helper', 'scout'])
const DESK = group('desk', 'helper', ['helper', 'scout'])

type Disk = {
  file: ReturnType<typeof memoryFile>
  records: ReturnType<typeof memoryFile>
  keys: ReturnType<typeof testDevice>
}

type Launch = { connection: ClassifyServerService; handover: ServerHandover }

function disk(): Disk {
  return { file: memoryFile(), records: memoryFile(), keys: testDevice() }
}

function launch(on: Disk, local: { teams: BotTeam[]; appearance: BotAppearanceMap }): Launch {
  const connection = createClassifyServerService({
    file: on.file,
    identity: {
      publicKey: on.keys.publicKey,
      sign: on.keys.sign,
    },
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const handover = createServerHandover({
    source: classifyServerHandoverSource(connection),
    records: on.records,
    appearance: async () => local.appearance,
  })
  handover.offerLocal({ pins: [], teams: local.teams, hidden: [] })
  const quit = () => {
    handover.stop()
    connection.stop()
  }
  cleanups.push(quit)
  return { connection, handover }
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  for (const bot of ['main', 'helper', 'scout']) server.createBot(bot)
  server.importTeam(OPS.sessionKey, 'ops', 'main')
  return server
}

async function settled(app: Launch, ...states: ServerHandoverStatus[]) {
  await until(() => states.includes(app.handover.status()))
  await app.handover.idle()
}

function handoverCalls(server: FakeClassifyServer): RequestFrame[] {
  return server.requests.filter((request) =>
    ['team.create', 'team.update', 'bot.update'].includes(request.method),
  )
}

const LOCAL = {
  teams: [OPS, DESK],
  appearance: {
    main: { avatarId: 'gem', colorSlot: 2 },
    helper: { displayName: 'Help' },
  } satisfies BotAppearanceMap,
}

describe('handover to Classify Server', () => {
  it('sends each team and each bot appearance once', async () => {
    const server = await startServer()
    const on = disk()
    const app = launch(on, LOCAL)
    expect((await app.connection.pair({ url: server.url, code: server.issueCode() })).ok).toBe(true)
    await settled(app, 'done')

    const calls = handoverCalls(server)
    expect(calls.map((call) => call.method).sort()).toEqual([
      'bot.update',
      'bot.update',
      'team.create',
      'team.update',
    ])
    expect(calls.find((call) => call.method === 'team.update')?.params).toMatchObject({
      id: OPS.sessionKey,
      title: 'Team ops',
      coordinator: 'main',
      members: ['main', 'helper', 'scout'],
    })
    expect(calls.find((call) => call.method === 'team.create')?.params).toEqual({
      id: DESK.sessionKey,
      title: 'Team desk',
      coordinator: 'helper',
      members: ['helper', 'scout'],
    })
    expect(server.conversation(OPS.sessionKey).members?.map((member) => member.bot)).toEqual([
      'main',
      'helper',
      'scout',
    ])
    expect(server.conversation(DESK.sessionKey).kind).toBe('team')
    const bots = new Map(server.bots().map((bot) => [bot.id, bot]))
    expect(bots.get('main')?.appearance).toMatchObject({ avatar: 'gem', color: '#C7A7F5' })
    expect(bots.get('main')?.appearance.emoji).toBe('🤖')
    expect(bots.get('helper')?.name).toBe('Help')
    expect(JSON.parse(on.records.text() ?? '{}')).toEqual({
      version: 1,
      servers: {
        [app.connection.paired()?.device ?? '']: {
          sent: [`team:${OPS.sessionKey}`, `team:${DESK.sessionKey}`, 'bot:main', 'bot:helper'],
          done: true,
        },
      },
    })
  })

  it('sends nothing on a second launch', async () => {
    const server = await startServer()
    const on = disk()
    const first = launch(on, LOCAL)
    await first.connection.pair({ url: server.url, code: server.issueCode() })
    await settled(first, 'done')
    first.handover.stop()
    first.connection.stop()
    const before = handoverCalls(server).length

    const second = launch(on, LOCAL)
    await until(() => second.connection.roster().bots.length === 3)
    await settled(second, 'done')

    expect(handoverCalls(server)).toHaveLength(before)
  })

  it('retries only what was not acknowledged, with the same key', async () => {
    const server = await startServer()
    const on = disk()
    let seen = 0
    server.beforeCall = (request) => {
      if (!['team.create', 'team.update', 'bot.update'].includes(request.method)) return
      seen += 1
      if (seen === 3) server.failNext = request.method
    }
    const first = launch(on, LOCAL)
    await first.connection.pair({ url: server.url, code: server.issueCode() })
    await settled(first, 'failed')
    const failed = handoverCalls(server)[2]
    expect(failed?.method).toBe('bot.update')
    expect(failed?.params).toMatchObject({ id: 'main' })
    expect(server.bots().find((bot) => bot.id === 'main')?.appearance.avatar).toBeUndefined()

    await first.connection.call('bot.list', {})
    expect(handoverCalls(server)).toHaveLength(3)
    first.handover.stop()
    first.connection.stop()
    server.beforeCall = null

    const second = launch(on, LOCAL)
    await settled(second, 'done')
    const retried = handoverCalls(server).slice(3)
    expect(retried.map((call) => [call.method, (call.params as { id: string }).id])).toEqual([
      ['bot.update', 'main'],
      ['bot.update', 'helper'],
    ])
    const keyOf = (call: RequestFrame | undefined) =>
      call === undefined ? undefined : (call.params as { key?: string }).key
    expect(keyOf(retried[0])).toBe(keyOf(failed))
    expect(keyOf(failed)).toMatch(/^handover-/)
    expect(server.bots().find((bot) => bot.id === 'main')?.appearance.avatar).toBe('gem')
  })

  it('waits for a bot the server does not have yet, then sends it once', async () => {
    const server = await startServer()
    const on = disk()
    const app = launch(on, {
      teams: [],
      appearance: { later: { colorSlot: 3 }, main: { avatarId: 'star' } },
    })
    await app.connection.pair({ url: server.url, code: server.issueCode() })
    await until(() => handoverCalls(server).length === 1)
    await settled(app, 'pending')
    expect(handoverCalls(server).map((call) => (call.params as { id: string }).id)).toEqual([
      'main',
    ])

    server.createBot('later')
    await settled(app, 'done')
    expect(handoverCalls(server).map((call) => (call.params as { id: string }).id)).toEqual([
      'main',
      'later',
    ])
  })

  it('skips an appearance the server bot already has', async () => {
    const server = await startServer()
    server.updateBot('main', { appearance: { avatar: 'gem', color: '#C7A7F5' } })
    const app = launch(disk(), {
      teams: [],
      appearance: { main: { avatarId: 'gem', colorSlot: 2 } },
    })
    await app.connection.pair({ url: server.url, code: server.issueCode() })
    await settled(app, 'done')
    expect(handoverCalls(server)).toEqual([])
  })

  it('keeps pins, hidden bots, layout, notifications, and drafts resolving after handover', async () => {
    const server = await startServer()
    const app = launch(disk(), LOCAL)
    await app.connection.pair({ url: server.url, code: server.issueCode() })
    await settled(app, 'done')
    await until(() => serverTeams(app.connection.roster()).length === 2)

    const roster = app.connection.roster()
    const botIds = new Set(serverAgents(roster).map((agent) => agent.id))
    const sessionKeys = new Set([
      ...serverSessions(roster).map((session) => session.key),
      ...serverTeams(roster).map((team) => team.sessionKey),
    ])
    const pins = ['main', 'helper']
    const hidden = ['scout']
    const notifications = withTeamMuted(
      withBotMuted(NOTIFICATION_DEFAULTS, 'helper', true),
      OPS.sessionKey,
      true,
    )
    const layoutRefs = [mainSessionKey('main'), OPS.sessionKey, DESK.sessionKey]
    const drafts = [`chat:${mainSessionKey('helper')}`, `chat:${OPS.sessionKey}`]

    for (const id of [...pins, ...hidden, ...notifications.mutedBots]) {
      expect(botIds.has(id)).toBe(true)
    }
    for (const key of [...layoutRefs, ...notifications.mutedTeams]) {
      expect(sessionKeys.has(key)).toBe(true)
    }
    for (const draft of drafts) expect(sessionKeys.has(draft.slice('chat:'.length))).toBe(true)
    expect(serverTeams(roster).map((team) => [team.sessionKey, team.coordinatorId])).toEqual([
      [OPS.sessionKey, 'main'],
      [DESK.sessionKey, 'helper'],
    ])
  })
})
