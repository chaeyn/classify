import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Routine } from '../../shared/assistant'
import { FakeClassifyServer } from './fake-server'
import { serverAgents, serverIndex, serverSessions, serverUnreadTotal } from './roster'
import { createClassifyServerService } from './service'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function routine(id: string, agentId: string | null): Routine {
  return {
    id,
    agentId,
    name: id,
    enabled: true,
    schedule: 'Every day',
    scheduleKind: 'cron',
    cronExpr: '0 8 * * *',
    tz: null,
    nextRunAt: null,
    lastStatus: null,
    sessionKey: null,
  }
}

async function pairedService() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  const keys = testDevice()
  let text: string | null = null
  const open = () => {
    const service = createClassifyServerService({
      file: { read: () => text, write: (next) => (text = next) },
      identity: {
        publicKey: keys.publicKey,
        sign: keys.sign,
      },
      headers: () => undefined,
      fetch: (url, init) => fetch(url, init),
      deviceName: 'Maru (desktop)',
      log: () => undefined,
      client: { delay: () => 5 },
    })
    cleanups.push(() => service.stop())
    return service
  }
  return { server, service: open(), file: () => text, restart: open }
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

describe('roster from Classify Server only', () => {
  it('is off by default and lists no bots', async () => {
    const { service } = await pairedService()
    expect(service.view()).toEqual({ reach: null, status: { kind: 'off' }, path: null })
    expect(serverIndex(service.roster())).toEqual({
      index: { agents: [], sessions: [], routines: [] },
      unread: 0,
    })
  })

  it('pairs with a code, connects, and lists every server bot', async () => {
    const { server, service, file } = await pairedService()
    server.createBot('helper', 'Helper')
    server.createBot('main', 'Server main')
    server.setUnread('helper-main', 2)

    const paired = await service.pair({ url: server.url, code: server.issueCode() })
    expect(paired).toMatchObject({
      ok: true,
      view: { reach: { kind: 'address', url: server.url } },
    })
    expect(JSON.parse(file() ?? '{}')).toMatchObject({
      version: 3,
      server: { reach: { kind: 'address', url: server.url }, previous: null },
    })
    await until(() => service.view().status.kind === 'connected')
    await until(() => service.roster().bots.length === 2)

    const built = serverIndex(service.roster())
    expect(built.index.agents.map((agent) => agent.id)).toEqual(['helper', 'main'])
    expect(built.index.agents.find((agent) => agent.id === 'helper')).toMatchObject({
      name: 'Helper',
      emoji: '🤖',
      title: 'Helper',
      unread: 2,
    })
    expect(built.index.agents.find((agent) => agent.id === 'main')?.name).toBe('Server main')
    expect(built.unread).toBe(2)
  })

  it('gives each server bot its main chat and flags a paired server', async () => {
    const { server, service } = await pairedService()
    server.createBot('helper', 'Helper')
    server.createBot('main', 'Server main')
    await service.pair({ url: server.url, code: server.issueCode() })
    await until(() => service.roster().bots.length === 2)

    const built = serverIndex(service.roster(), { kind: 'connected' })
    expect(built.index.serverPaired).toBe(true)
    expect(built.index.server).toEqual({ kind: 'connected' })
    expect(built.index.sessions.map((session) => [session.key, session.agentId])).toEqual([
      ['agent:helper:main', 'helper'],
      ['agent:main:main', 'main'],
    ])
    expect(serverIndex({ bots: [], conversations: [] }).index.serverPaired).toBe(undefined)
  })

  it('carries the server data id only while a server is paired', () => {
    const empty = { bots: [], conversations: [] }
    expect(serverIndex(empty, { kind: 'connected' }, [], 'data-1').index.serverDataId).toBe(
      'data-1',
    )
    expect(serverIndex(empty, { kind: 'connected' }).index.serverDataId).toBe(undefined)
    expect(serverIndex(empty, { kind: 'off' }, [], 'data-1').index.serverDataId).toBe(undefined)
  })

  it('keeps only the routines of server bots', async () => {
    const { server, service } = await pairedService()
    server.createBot('helper', 'Helper')
    await service.pair({ url: server.url, code: server.issueCode() })
    await until(() => service.roster().bots.length === 1)

    const routines = [routine('digest', 'helper'), routine('gone', 'other'), routine('free', null)]
    expect(serverIndex(service.roster(), { kind: 'connected' }, routines).index.routines).toEqual([
      routines[0],
    ])
  })

  it('orders and previews a server chat by its last row, live from conversation events', async () => {
    const { server, service } = await pairedService()
    server.createBot('helper', 'Helper')
    await service.pair({ url: server.url, code: server.issueCode() })
    await until(() => service.roster().bots.length === 1)
    const chat = () => serverIndex(service.roster()).index.sessions.at(-1)
    expect(chat()).toMatchObject({ preview: '', updatedAt: Date.parse('2026-01-02T03:04:05.000Z') })

    server.userMessage('helper-main', 'q', 'Plan the week\nwith details')
    await until(() => chat()?.preview === 'Plan the week')
    const lastAt = service.roster().conversations[0]?.lastAt ?? ''
    expect(chat()?.updatedAt).toBe(Date.parse(lastAt))
    expect(chat()?.updatedAt).toBeGreaterThan(Date.parse('2026-01-02T03:04:05.000Z'))
  })

  it('carries the conversation reply suggestion switch into sessions', async () => {
    const { server, service } = await pairedService()
    server.createBot('helper', 'Helper')
    await service.pair({ url: server.url, code: server.issueCode() })
    await until(() => serverIndex(service.roster()).index.sessions.length === 1)
    server.updateConversation('helper-main', { replySuggest: false })
    await until(() => serverIndex(service.roster()).index.sessions[0]?.replySuggest === false)
    server.updateConversation('helper-main', { replySuggest: undefined })
    await until(() => serverIndex(service.roster()).index.sessions[0]?.replySuggest === undefined)
  })

  it('updates the roster as server bots change and empties it on remove', async () => {
    const { server, service } = await pairedService()
    const rosters: string[][] = []
    service.onRoster((roster) => rosters.push(roster.bots.map((bot) => bot.id)))
    await service.pair({ url: server.url, code: server.issueCode() })
    await until(() => service.view().status.kind === 'connected')
    server.createBot('helper')
    await until(() => service.roster().bots.length === 1)
    server.deleteBot('helper')
    await until(() => service.roster().bots.length === 0)

    expect(service.remove()).toEqual({ reach: null, status: { kind: 'off' }, path: null })
    expect(rosters.at(-1)).toEqual([])
    expect(serverIndex(service.roster()).index.agents).toEqual([])
  })

  it('refuses a used code and keeps the setting off', async () => {
    const { server, service, file } = await pairedService()
    const code = server.issueCode()
    await service.pair({ url: server.url, code })
    service.remove()
    const again = await service.pair({ url: server.url, code })
    expect(again).toMatchObject({
      ok: false,
      error: expect.stringContaining('unknown, used, or expired'),
    })
    expect(service.view().reach).toBeNull()
    expect(JSON.parse(file() ?? '{}')).toEqual({ version: 3, server: null })
  })

  it('reconnects to a saved server on start', async () => {
    const h = await pairedService()
    await h.service.pair({ url: h.server.url, code: h.server.issueCode() })
    h.server.createBot('helper')
    await until(() => h.service.roster().bots.length === 1)
    h.service.stop()

    const next = h.restart()
    expect(next.view()).toMatchObject({
      reach: { kind: 'address', url: h.server.url },
      status: { kind: 'connecting' },
    })
    await until(() => next.roster().bots.length === 1)
    expect(h.server.hellos.map((hello) => hello.lastSeq)).toEqual([null, null])
  })
})

describe('hidden bots stay off the Dock badge', () => {
  it('and built unread leaves out main unread while team unread still counts', async () => {
    const probe = await pairedService()
    probe.server.createBot('helper', 'Helper')
    probe.server.createBot('scout', 'Scout')
    probe.server.createTeam('desk', 'Desk', 'helper', ['scout'])
    probe.server.setUnread('helper-main', 1)
    probe.server.setUnread('scout-main', 2)
    probe.server.setUnread('desk', 3)
    await probe.service.pair({ url: probe.server.url, code: probe.server.issueCode() })
    await until(() => probe.service.roster().bots.length === 2)
    await until(() => probe.service.roster().conversations.some((c) => c.id === 'desk'))
    const roster = probe.service.roster()

    expect(serverUnreadTotal(roster)).toBe(6)
    const hidden = new Set(['scout'])
    expect(serverUnreadTotal(roster, hidden)).toBe(4)
    expect(serverIndex(roster, { kind: 'connected' }, [], undefined, hidden).unread).toBe(4)
    expect(serverSessions(roster).find((s) => s.key === 'agent:scout:main')?.unreadCount).toBe(2)
    expect(serverAgents(roster).find((agent) => agent.id === 'scout')?.unread).toBe(2)
    expect(serverUnreadTotal(roster, new Set(['scout', 'helper']))).toBe(3)
    expect(
      serverIndex(roster, { kind: 'connected' }, [], undefined, new Set(['scout', 'helper']))
        .unread,
    ).toBe(3)
  })
})

describe('team unread stays off the personal chat', () => {
  it('counts only the main chat on the bot and the team on its own row', async () => {
    const probe = await pairedService()
    probe.server.createBot('helper', 'Helper')
    probe.server.createBot('scout', 'Scout')
    probe.server.createTeam('desk', 'Desk', 'helper', ['scout'])
    probe.server.setUnread('helper-main', 1)
    probe.server.setUnread('desk', 3)
    await probe.service.pair({ url: probe.server.url, code: probe.server.issueCode() })
    await until(() => probe.service.roster().bots.length === 2)
    await until(() => probe.service.roster().conversations.some((c) => c.id === 'desk'))
    const roster = probe.service.roster()
    expect(serverAgents(roster).map((agent) => [agent.id, agent.unread])).toEqual([
      ['helper', 1],
      ['scout', 0],
    ])
    expect(
      serverSessions(roster)
        .filter((session) => session.unreadCount > 0)
        .map((session) => [session.key, session.unreadCount]),
    ).toEqual([
      ['agent:helper:main', 1],
      ['agent:helper:group-desk', 3],
    ])
    expect(serverUnreadTotal(roster)).toBe(4)
  })
})
