import { testDevice } from './test-device'
import type { EventFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { firstUnreadAfterSeq, type Session } from '../../shared/assistant'
import { NOTIFICATION_DEFAULTS, type NotificationSettings } from '../../shared/notifications'
import type { ShownNotice } from '../assistant/notices'
import { createDockBadge } from '../dock-badge'
import { createServerAssistant } from './assistant'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'
import { serverAgents, serverSessions, serverUnreadTotal } from './roster'
import { createServerUnread } from './unread'

const KEY = 'agent:scout:main'
const CONVERSATION = 'scout-main'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function connect(server: FakeClassifyServer, name: string) {
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const state = { focused: true, settings: NOTIFICATION_DEFAULTS as NotificationSettings }
  const shown: ShownNotice[] = []
  const badges: number[] = []
  const badge = createDockBadge((count) => badges.push(count))
  let ids = 0
  const parts: { apply: (frame: EventFrame) => void }[] = []
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: (roster) => {
      badge.set('server-unread', serverUnreadTotal(roster))
      unread.rosterChanged()
    },
    onEvent: (frame) => {
      for (const part of parts) part.apply(frame)
    },
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  const chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: () => undefined,
    newId: () => `${name}-${String(++ids)}`,
  })
  const unread = createServerUnread({
    call: (method, params) => client.call(method, params),
    roster: () => client.roster(),
    isFocused: () => state.focused,
    settings: () => state.settings,
    show: (notice) => shown.push(notice),
  })
  parts.push(chat, unread)
  const session = (): Session | undefined =>
    serverSessions(client.roster()).find((entry) => entry.key === KEY)
  const open = async () => {
    unread.open(KEY)
    const history = await chat.openSession(KEY)
    unread.shown(KEY, history.messages)
    return history
  }
  return { client, chat, unread, state, shown, badges, session, open }
}

async function setup() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  const one = connect(server, 'one')
  const two = connect(server, 'two')
  for (const side of [one, two]) {
    await vi.waitFor(() =>
      expect(side.client.roster().bots.map((bot) => bot.id)).toEqual(['scout']),
    )
  }
  return { server, one, two }
}

function replies(server: FakeClassifyServer) {
  server.userMessage(CONVERSATION, 'q-1', 'Plan the week')
  server.reply('turn-q-1', 'Here is Monday')
  server.addRow({
    kind: 'assistant',
    id: 'reply-2',
    conversation: CONVERSATION,
    turn: null,
    text: 'And Tuesday',
    post: 'reply',
    attachments: [],
    model: null,
  })
}

const requests = (server: FakeClassifyServer, method: string) =>
  server.requests.filter((request) => request.method === method)

describe('Classify Server unread on two clients', () => {
  it('shows the same count, read-through seq, divider, and Dock badge on both', async () => {
    const { server, one, two } = await setup()
    replies(server)

    for (const side of [one, two]) {
      await vi.waitFor(() => expect(side.session()?.unreadCount).toBe(2))
      expect(side.badges.at(-1)).toBe(2)
    }
    expect(one.session()).toMatchObject({ unread: true, readSeq: 0 })
    expect(two.session()?.readSeq).toBe(one.session()?.readSeq)

    one.state.focused = false
    two.state.focused = false
    const [first, second] = [await one.open(), await two.open()]
    const divider = (side: typeof one, messages: typeof first.messages) =>
      firstUnreadAfterSeq(messages, side.session()?.readSeq ?? -1)
    expect(divider(one, first.messages)).toBe('reply-turn-q-1')
    expect(divider(two, second.messages)).toBe('reply-turn-q-1')
    expect(requests(server, 'conversation.markRead')).toHaveLength(0)
  })

  it('marks read from one client and updates the other from the read event', async () => {
    const { server, one, two } = await setup()
    replies(server)
    await vi.waitFor(() => expect(two.session()?.unreadCount).toBe(2))
    const rosterReads = requests(server, 'bot.list').length

    await one.open()
    expect(requests(server, 'conversation.markRead')).toHaveLength(0)
    one.unread.reading(KEY, true)

    await vi.waitFor(() => expect(two.session()).toMatchObject({ unread: false, unreadCount: 0 }))
    expect(two.session()?.readSeq).toBe(3)
    expect(one.session()).toMatchObject({ unreadCount: 0, readSeq: 3 })
    expect(two.badges.at(-1)).toBe(0)
    expect(requests(server, 'conversation.markRead').map((request) => request.params)).toEqual([
      { conversation: CONVERSATION, seq: 3 },
    ])
    expect(requests(server, 'bot.list')).toHaveLength(rosterReads)
    expect(requests(server, 'conversation.read')).toHaveLength(1)
  })

  it('keeps a reply unread while the reader is scrolled up or unfocused', async () => {
    const { server, one } = await setup()
    await one.open()
    one.unread.reading(KEY, false)
    replies(server)
    await vi.waitFor(() => expect(one.session()?.unreadCount).toBe(2))

    one.state.focused = false
    one.unread.reading(KEY, true)
    expect(requests(server, 'conversation.markRead')).toHaveLength(0)

    one.state.focused = true
    one.unread.focused()
    await vi.waitFor(() => expect(one.session()?.unreadCount).toBe(0))
  })

  it('leaves rows that arrive while the window is unfocused unread until it is focused', async () => {
    const { server, one } = await setup()
    await one.open()
    one.unread.reading(KEY, true)
    replies(server)
    await vi.waitFor(() => expect(one.session()?.readSeq).toBe(3))
    const markReads = (past: number) =>
      requests(server, 'conversation.markRead')
        .map((request) => (request.params as { seq?: number }).seq ?? 0)
        .filter((seq) => seq > past)

    one.state.focused = false
    for (const id of ['away-1', 'away-2', 'away-3'])
      server.addRow({
        kind: 'assistant',
        id,
        conversation: CONVERSATION,
        turn: null,
        text: id,
        post: 'reply',
        attachments: [],
        model: null,
      })
    await vi.waitFor(() => expect(one.session()?.unreadCount).toBe(3))
    expect(one.session()?.readSeq).toBe(3)
    expect(markReads(3)).toEqual([])

    one.state.focused = true
    one.unread.focused()
    await vi.waitFor(() => expect(one.session()?.unreadCount).toBe(0))
    expect(one.session()?.readSeq).toBe(6)
    expect(requests(server, 'conversation.markRead').at(-1)?.params).toEqual({
      conversation: CONVERSATION,
      seq: 6,
    })
    expect(markReads(6)).toEqual([])
  })

  it('marks a reply read as it lands in the chat being read', async () => {
    const { server, one, two } = await setup()
    await one.open()
    one.unread.reading(KEY, true)
    replies(server)

    await vi.waitFor(() => expect(two.session()).toMatchObject({ unreadCount: 0, readSeq: 3 }))
    expect(one.session()?.unreadCount).toBe(0)
  })

  it('moves the read mark past progress seen at the bottom when the chat is left (#1781)', async () => {
    const { server, one, two } = await setup()
    await one.open()
    one.unread.reading(KEY, true)
    replies(server)
    await vi.waitFor(() => expect(two.session()?.readSeq).toBe(3))
    for (const [id, text] of [
      ['note-1', 'Checking the calendar'],
      ['note-2', 'Still checking'],
    ] as const)
      server.addRow({
        kind: 'assistant',
        id,
        conversation: CONVERSATION,
        turn: null,
        text,
        post: 'progress',
        attachments: [],
        model: null,
      })
    await vi.waitFor(() => expect(one.session()?.preview).toBe('Still checking'))

    one.unread.open('agent:other:main')
    await vi.waitFor(() => expect(two.session()?.readSeq).toBe(5))
    server.addRow({
      kind: 'assistant',
      id: 'reply-3',
      conversation: CONVERSATION,
      turn: null,
      text: 'And Wednesday',
      post: 'reply',
      attachments: [],
      model: null,
    })
    await vi.waitFor(() => expect(two.session()?.unreadCount).toBe(1))
    const history = await two.chat.openSession(KEY)
    expect(firstUnreadAfterSeq(history.messages, two.session()?.readSeq ?? -1)).toBe('reply-3')
  })
})

describe('Classify Server team unread', () => {
  it('keeps team and personal unread apart and clears each by opening it', async () => {
    const server = await FakeClassifyServer.start()
    cleanups.push(() => server.close())
    server.createBot('scout', 'Scout')
    server.createBot('helper', 'Helper')
    server.createTeam('desk', 'Desk', 'scout', ['helper'])
    const one = connect(server, 'one')
    await vi.waitFor(() =>
      expect(one.client.roster().conversations.some((entry) => entry.id === 'desk')).toBe(true),
    )
    const teamKey =
      serverSessions(one.client.roster()).find((entry) => entry.key.includes('desk'))?.key ?? ''
    expect(teamKey).not.toBe('')
    const reply = (conversation: string, id: string) =>
      server.addRow({
        kind: 'assistant',
        id,
        conversation,
        turn: null,
        text: id,
        post: 'reply',
        attachments: [],
        model: null,
      })
    reply('desk', 'team-reply')
    const rows = () => serverSessions(one.client.roster())
    const count = (key: string) => rows().find((entry) => entry.key === key)?.unreadCount
    await vi.waitFor(() => expect(count(teamKey)).toBe(1))
    expect(count(KEY)).toBe(0)
    expect(serverAgents(one.client.roster()).find((bot) => bot.id === 'scout')?.unread).toBe(0)
    expect(serverUnreadTotal(one.client.roster())).toBe(1)

    reply(CONVERSATION, 'main-reply')
    await vi.waitFor(() => expect(count(KEY)).toBe(1))
    expect(count(teamKey)).toBe(1)
    expect(serverAgents(one.client.roster()).find((bot) => bot.id === 'scout')?.unread).toBe(1)
    expect(serverUnreadTotal(one.client.roster())).toBe(2)
    await vi.waitFor(() => expect(one.badges.at(-1)).toBe(2))

    one.unread.open(teamKey)
    const history = await one.chat.openSession(teamKey)
    one.unread.shown(teamKey, history.messages)
    one.unread.reading(teamKey, true)
    await vi.waitFor(() => expect(count(teamKey)).toBe(0))
    expect(count(KEY)).toBe(1)
    expect(requests(server, 'conversation.markRead').map((request) => request.params)).toEqual([
      { conversation: 'desk', seq: 1 },
    ])
    expect(serverUnreadTotal(one.client.roster())).toBe(1)

    one.unread.open(KEY)
    const main = await one.chat.openSession(KEY)
    one.unread.shown(KEY, main.messages)
    one.unread.reading(KEY, true)
    await vi.waitFor(() => expect(count(KEY)).toBe(0))
    expect(count(teamKey)).toBe(0)
    expect(serverUnreadTotal(one.client.roster())).toBe(0)
  })
})

describe('Classify Server notices', () => {
  it('shows one notification per notice, and its click opens the chat at the divider', async () => {
    const { server, one, two } = await setup()
    one.state.focused = false
    await two.open()
    replies(server)
    server.notice('reply', CONVERSATION, 'Here is Monday')

    await vi.waitFor(() => expect(one.shown).toHaveLength(1))
    expect(one.shown[0]).toEqual({
      agentId: 'scout',
      title: 'Scout',
      body: 'Here is Monday',
      sessionKey: KEY,
      silent: false,
    })
    expect(two.shown).toEqual([])

    await vi.waitFor(() => expect(one.session()?.unreadCount).toBe(2))
    const opened = await one.open()
    expect(firstUnreadAfterSeq(opened.messages, one.session()?.readSeq ?? -1)).toBe(
      'reply-turn-q-1',
    )
  })

  it('ignores an older server notice for a Worker that ended', async () => {
    const { server, one } = await setup()
    one.state.focused = false
    server.notice('worker', CONVERSATION, 'Worker wrk-1 done. Build')
    server.notice('worker', CONVERSATION, 'Worker wrk-2 cancelled. Lint')
    server.notice(
      'worker',
      CONVERSATION,
      'Worker wrk-3 has made no progress for a while and may be stuck. Test',
    )
    server.notice('failed', CONVERSATION, 'Worker wrk-4 failed. Deploy API Error')
    server.notice('input', CONVERSATION, 'Worker wrk-5 needs-input. Trust')
    server.notice('failed', CONVERSATION, 'All models failed')
    await vi.waitFor(() => expect(one.shown).toHaveLength(1))
    expect(one.shown.map((notice) => notice.body)).toEqual(['All models failed'])
  })

  it('follows the notification settings and per-bot mute', async () => {
    const { server, one } = await setup()
    server.createBot('atlas', 'Atlas')
    await vi.waitFor(() => expect(one.client.roster().bots).toHaveLength(2))
    one.state.focused = false
    one.state.settings = { ...NOTIFICATION_DEFAULTS, preview: false, sound: false }
    server.notice('failed', CONVERSATION, 'All models failed')
    await vi.waitFor(() => expect(one.shown).toHaveLength(1))
    expect(one.shown[0]).toMatchObject({ body: 'Reply failed', silent: true })

    one.state.settings = { ...NOTIFICATION_DEFAULTS, mutedBots: ['scout'] }
    server.notice('reply', CONVERSATION, 'Muted')
    server.notice('input', 'atlas-main', 'Which branch?')
    await vi.waitFor(() => expect(one.shown).toHaveLength(2))
    expect(one.shown[1]).toMatchObject({
      title: 'Atlas',
      body: 'Which branch?',
      sessionKey: 'agent:atlas:main',
    })
  })
  it('opens the team chat from a team member notice, and follows that team being open or muted', async () => {
    const { server, one } = await setup()
    server.createBot('helper', 'Helper')
    server.createTeam('desk', 'Desk', 'scout', ['helper'])
    server.updateConversation('desk', { seats: [{ bot: 'helper', conversation: 'seat-helper' }] })
    await vi.waitFor(() =>
      expect(one.client.roster().conversations.some((entry) => entry.id === 'seat-helper')).toBe(
        true,
      ),
    )
    const teamKey =
      serverSessions(one.client.roster()).find((entry) => entry.key.includes('desk'))?.key ?? ''
    expect(teamKey).not.toBe('')
    one.state.focused = false

    server.notice('reply', 'seat-helper', 'Tests pass')
    await vi.waitFor(() => expect(one.shown).toHaveLength(1))
    expect(one.shown[0]).toMatchObject({ title: 'Helper', sessionKey: teamKey })

    one.state.focused = true
    one.unread.open(teamKey)
    server.notice('reply', 'seat-helper', 'While open')
    one.state.settings = { ...NOTIFICATION_DEFAULTS, mutedTeams: [teamKey] }
    one.unread.open(null)
    server.notice('reply', 'seat-helper', 'While muted')
    server.notice('reply', CONVERSATION, 'Personal')
    await vi.waitFor(() => expect(one.shown).toHaveLength(2))
    expect(one.shown[1]).toMatchObject({ body: 'Personal', sessionKey: KEY })
  })
})
