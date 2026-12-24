import { testDevice } from './test-device'
import type { Routine as ServerRoutine } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ASSISTANT_CHANNELS, type AssistantPush, type Message } from '../../shared/assistant'
import { ipcPair } from '../assistant/fakeIpc'
import { registerRoutinesIpc } from '../assistant/routinesIpc'
import { createServerAssistant, type ServerAssistant } from './assistant'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'
import { createServerRoutines, type ServerRoutines } from './routines'

const KEY = 'agent:scout:main'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function routine(id: string, change: Partial<ServerRoutine> = {}): ServerRoutine {
  return {
    id,
    bot: 'scout',
    name: `Routine ${id}`,
    prompt: `Run ${id}`,
    schedule: {
      kind: 'weekly',
      days: [1, 2, 3, 4, 5],
      times: [{ hour: 8, minute: 15 }],
      tz: 'Asia/Seoul',
    },
    enabled: true,
    lastRunAt: null,
    nextRunAt: '2026-01-05T08:15:00.000Z',
    ...change,
  }
}

async function setup(seed: ServerRoutine[] = []) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  for (const row of seed) server.setRoutine(row)
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes: AssistantPush[] = []
  let ids = 0
  let changes = 0
  let chat: ServerAssistant | null = null
  let routines: ServerRoutines | null = null
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: (status) => {
      if (status.kind === 'connected') routines?.resume()
    },
    onRoster: () => undefined,
    onEvent: (frame) => {
      routines?.apply(frame)
      chat?.apply(frame)
    },
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  routines = createServerRoutines({
    call: (method, params) => client.call(method, params),
    changed: () => {
      changes += 1
    },
    newId: () => `id-${String(++ids)}`,
    timeZone: () => 'Asia/Seoul',
  })
  const serverRoutines = routines
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => pushes.push(push),
    newId: () => `chat-${String(++ids)}`,
    routineName: (id) => serverRoutines.name(id),
  })
  const ipc = ipcPair()
  registerRoutinesIpc(ipc.ipcMain, serverRoutines)
  const invoke = (channel: string, ...args: unknown[]) => ipc.ipcRenderer.invoke(channel, ...args)
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(1))
  await vi.waitFor(() => expect(serverRoutines.routines()).toHaveLength(seed.length))
  const calls = (method: string) => server.requests.filter((request) => request.method === method)
  const messages = () => pushes.flatMap((push) => (push.type === 'message' ? [push.message] : []))
  const lastMessage = (id: string): Message | undefined =>
    messages().findLast((message) => message.id === id)
  return {
    server,
    chat,
    routines: serverRoutines,
    invoke,
    calls,
    pushes,
    messages,
    lastMessage,
    changes: () => changes,
  }
}

describe('Classify Server routines', () => {
  it('lists each schedule kind in the desktop routine shape', async () => {
    const h = await setup([
      routine('weekly'),
      routine('every', { schedule: { kind: 'every', minutes: 30 }, nextRunAt: null }),
      routine('once', { schedule: { kind: 'once', at: '2026-03-01T09:00:00.000Z' } }),
    ])
    const byId = Object.fromEntries(h.routines.routines().map((row) => [row.id, row]))
    expect(byId.weekly).toMatchObject({
      agentId: 'scout',

      schedule: 'Weekdays at 8:15 AM (Asia/Seoul)',
      scheduleKind: 'cron',
      tz: 'Asia/Seoul',
      weekly: { days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 15 }] },
      nextRunAt: Date.parse('2026-01-05T08:15:00.000Z'),
      sessionKey: KEY,
      prompt: 'Run weekly',
    })
    expect(byId.every).toMatchObject({
      scheduleKind: 'every',
      everyMs: 30 * 60_000,
      schedule: 'Every 30 minutes',
      nextRunAt: null,
    })
    expect(byId.once).toMatchObject({
      scheduleKind: 'at',
      atMs: Date.parse('2026-03-01T09:00:00.000Z'),
    })
  })

  it('creates, edits, runs now, and deletes a routine through the routine methods', async () => {
    const h = await setup()

    const created = await h.invoke(ASSISTANT_CHANNELS.createRoutine, {
      agentId: 'scout',
      name: 'Morning brief',
      prompt: 'Summarize my day',
      schedule: { days: [1, 3, 5], times: [{ hour: 7, minute: 30 }] },
    })
    expect(created).toEqual({ ok: true })
    expect(h.calls('routine.create').map((request) => request.params)).toEqual([
      {
        id: 'id-1',
        bot: 'scout',
        name: 'Morning brief',
        prompt: 'Summarize my day',
        schedule: {
          kind: 'weekly',
          days: [1, 3, 5],
          times: [{ hour: 7, minute: 30 }],
          tz: 'Asia/Seoul',
        },
      },
    ])
    expect(h.routines.routines().map((row) => row.name)).toEqual(['Morning brief'])

    await expect(h.invoke(ASSISTANT_CHANNELS.setRoutineEnabled, 'id-1', false)).resolves.toEqual({
      ok: true,
    })
    await expect(
      h.invoke(ASSISTANT_CHANNELS.updateRoutineSchedule, 'id-1', {
        days: [0, 6],
        times: [
          { hour: 9, minute: 0 },
          { hour: 21, minute: 45 },
        ],
      }),
    ).resolves.toEqual({ ok: true })
    await expect(
      h.invoke(ASSISTANT_CHANNELS.editRoutine, {
        id: 'id-1',
        name: 'Weekend brief',
        prompt: 'Summarize my weekend',
        schedule: { days: [0, 6], times: [{ hour: 10, minute: 0 }] },
      }),
    ).resolves.toEqual({ ok: true })
    expect(h.calls('routine.update').map((request) => request.params)).toEqual([
      { id: 'id-1', key: 'id-2', enabled: false },
      {
        id: 'id-1',
        key: 'id-3',
        schedule: {
          kind: 'weekly',
          days: [0, 6],
          times: [
            { hour: 9, minute: 0 },
            { hour: 21, minute: 45 },
          ],
          tz: 'Asia/Seoul',
        },
      },
      {
        id: 'id-1',
        key: 'id-4',
        name: 'Weekend brief',
        prompt: 'Summarize my weekend',
        schedule: {
          kind: 'weekly',
          days: [0, 6],
          times: [{ hour: 10, minute: 0 }],
          tz: 'Asia/Seoul',
        },
      },
    ])
    expect(h.server.routines()[0]).toMatchObject({ name: 'Weekend brief', enabled: false })
    expect(h.routines.routines()[0]).toMatchObject({ name: 'Weekend brief', enabled: false })

    await expect(h.invoke(ASSISTANT_CHANNELS.runRoutine, 'id-1')).resolves.toEqual({ ok: true })
    expect(h.calls('routine.run').map((request) => request.params)).toEqual([
      { id: 'id-1', key: 'id-5' },
    ])
    await vi.waitFor(() => expect(h.routines.routines()[0]?.lastStatus).toBe('ok'))
    await expect(h.invoke(ASSISTANT_CHANNELS.openRoutineSession, 'id-1')).resolves.toEqual({
      ok: true,
      sessionKey: KEY,
    })

    await expect(h.invoke(ASSISTANT_CHANNELS.deleteRoutine, 'id-1')).resolves.toEqual({ ok: true })
    expect(h.calls('routine.delete').map((request) => request.params)).toEqual([
      { id: 'id-1', key: 'id-6' },
    ])
    expect(h.server.routines()).toEqual([])
    expect(h.routines.routines()).toEqual([])
  })

  it('sends interval and one-time schedules in the server shape', async () => {
    const h = await setup([
      routine('every', { schedule: { kind: 'every', minutes: 30 } }),
      routine('once', { schedule: { kind: 'once', at: '2026-03-01T09:00:00.000Z' } }),
    ])
    await h.invoke(ASSISTANT_CHANNELS.updateRoutineSchedule, 'every', {
      kind: 'every',
      everyMs: 2 * 3_600_000,
    })
    const at = Date.parse('2026-04-01T06:30:00.000Z')
    await h.invoke(ASSISTANT_CHANNELS.updateRoutineSchedule, 'once', { kind: 'at', atMs: at })
    expect(
      h
        .calls('routine.update')
        .map((request) => (request.params as { schedule?: unknown }).schedule),
    ).toEqual([
      { kind: 'every', minutes: 120 },
      { kind: 'once', at: '2026-04-01T06:30:00.000Z' },
    ])
    await expect(
      h.invoke(ASSISTANT_CHANNELS.updateRoutineSchedule, 'every', {
        kind: 'every',
        everyMs: 30_000,
      }),
    ).resolves.toMatchObject({ ok: false })
    await expect(
      h.invoke(ASSISTANT_CHANNELS.updateRoutineSchedule, 'every', { kind: 'at', atMs: at }),
    ).resolves.toEqual({ ok: false, error: 'an edit keeps the schedule kind' })
  })
})

describe('Classify Server routine cards', () => {
  it('shows a finished run as a bot message with a routine label, without its steps', async () => {
    const h = await setup([routine('brief', { name: 'Morning brief' })])
    await h.chat.openSession(KEY)

    const { card } = h.server.runRoutine('brief', {
      steps: [
        { id: 'step-mail', tool: 'mail.search', summary: 'Read 4 new mails' },
        { id: 'step-cal', tool: 'calendar.list', summary: 'Read today' },
      ],
      text: 'Two meetings today.',
    })

    await vi.waitFor(() => expect(h.lastMessage(card.id)?.routineLabel).toBe('Morning brief'))
    expect(h.lastMessage(card.id)).toMatchObject({ role: 'assistant', text: 'Two meetings today.' })
    expect(h.lastMessage(card.id)?.card).toBeUndefined()
    expect(h.messages().some((message) => message.id.startsWith('step-'))).toBe(false)

    const history = await h.chat.openSession(KEY)
    const shown = history.messages.find((message) => message.id === card.id)
    expect(shown).toMatchObject({ routineLabel: 'Morning brief', text: 'Two meetings today.' })
    expect(history.messages.some((message) => message.id.startsWith('step-'))).toBe(false)
  })

  it('shows the progress of a routine run only as its passing status, then one message', async () => {
    const h = await setup([routine('brief', { name: 'Morning brief' })])
    await h.chat.openSession(KEY)

    const { card, turn } = h.server.runRoutine('brief', {
      progress: ['Checking 2 new mails', 'Writing the briefing'],
      sends: [{ id: 'send-1', text: 'Two meetings today.' }],
      text: 'Sent the briefing.',
    })

    await vi.waitFor(() =>
      expect(
        h.pushes.some(
          (push) => push.type === 'run' && push.run.runId === turn.id && push.run.state === 'done',
        ),
      ).toBe(true),
    )
    const runs = h.pushes.flatMap((push) =>
      push.type === 'run' && push.run.runId === turn.id ? [push.run] : [],
    )
    expect(runs.filter((run) => run.state === 'running').map((run) => run.progress)).toEqual([
      null,
      'Checking 2 new mails',
      'Writing the briefing',
    ])
    expect(runs.every((run) => run.routine === true)).toBe(true)
    expect(runs.at(-1)).toMatchObject({ state: 'done', progress: null })
    expect(card.id).toBe('send-1')
    expect(h.messages().map((message) => message.text)).toEqual(['Two meetings today.'])

    const history = await h.chat.openSession(KEY)
    expect(history.messages.map((message) => message.text)).toEqual(['Two meetings today.'])
  })

  it('marks the error card from the failed notice and from the turn on reload', async () => {
    const h = await setup([routine('alerts', { name: 'Alerts' })])
    await h.chat.openSession(KEY)

    const { card } = h.server.runRoutine('alerts', {
      steps: [{ id: 'step-x', tool: 'mail.search', summary: 'Mail search', status: 'failed' }],
      error: 'Every model in the chain failed.',
    })

    await vi.waitFor(() => expect(h.lastMessage(card.id)?.card?.error).toBe(true))
    expect(h.lastMessage(card.id)).toMatchObject({
      text: 'Every model in the chain failed.',
      card: { name: 'Alerts', error: true },
    })
    expect(h.lastMessage(card.id)?.card?.steps.map((step) => step.status)).toEqual(['error'])

    const fresh = await setup([routine('alerts', { name: 'Alerts' })])
    fresh.server.runRoutine('alerts', { error: 'Every model in the chain failed.' })
    const history = await fresh.chat.openSession(KEY)
    expect(history.messages.find((message) => message.card)?.card).toMatchObject({
      name: 'Alerts',
      error: true,
    })
  })

  it('shows a quiet run as one routine quiet line and no bot message', async () => {
    const h = await setup([routine('brief', { name: 'Morning brief' })])
    await h.chat.openSession(KEY)

    const { card, run } = h.server.runRoutine('brief', { quiet: true })

    expect(run.status).toBe('quiet')
    await vi.waitFor(() =>
      expect(h.lastMessage(card.id)?.routineQuiet).toEqual({
        routine: 'brief',
        name: 'Morning brief',
      }),
    )
    expect(h.messages().some((message) => message.role === 'assistant')).toBe(false)

    const history = await h.chat.openSession(KEY)
    expect(history.messages.filter((message) => message.routineQuiet)).toMatchObject([
      { role: 'system', routineQuiet: { routine: 'brief', name: 'Morning brief' } },
    ])
  })

  it('names a message whose routine was deleted as a routine', async () => {
    const h = await setup([routine('gone', { name: 'Gone soon' })])
    h.server.runRoutine('gone', { text: 'Done.' })
    await h.invoke(ASSISTANT_CHANNELS.deleteRoutine, 'gone')
    const history = await h.chat.openSession(KEY)
    expect(history.messages.find((message) => message.text === 'Done.')?.routineLabel).toBe(
      'Routine',
    )
  })
})
