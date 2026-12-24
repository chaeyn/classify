import { FeatureMissingError } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { TEAM_ROUTING_CHANNELS, type TeamRoutingApi } from '../../shared/teamRoutingAdmin'
import { createTeamRoutingService, type TeamRoutingSource } from './teamRouting'
import { registerTeamRoutingIpc } from './team-routing-ipc'

const VIEW = {
  rules: [
    {
      text: 'Posts like "upload a beta" are answered by Classify Release',
      about: 'upload a beta',
      bot: 'classify-release',
      learned: true,
      active: true,
      date: '2030-01-02',
    },
  ],
  tokens: 12,
  cap: 600,
  max: 20,
}

const CHANGE = { ...VIEW, message: 'msg-team-routing' }

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as TeamRoutingSource }
}

describe('team routing service', () => {
  it('reads rules for a team through team.routing.read', async () => {
    const { call, source: server } = source(() => VIEW)
    expect(await createTeamRoutingService(server).read('design-review')).toEqual({
      ok: true,
      value: VIEW,
    })
    expect(call).toHaveBeenCalledWith('team.routing.read', { team: 'design-review' })
  })

  it('sends each change with a fresh key and returns the row id', async () => {
    let keys = 0
    const { call, source: server } = source(() => CHANGE)
    const service = createTeamRoutingService(server, () => `k-${String(++keys)}`)

    expect(
      await service.change('design-review', {
        op: 'remove',
        old: 'Posts like "a" are answered by Ada',
      }),
    ).toEqual({ ok: true, value: CHANGE })
    expect(call).toHaveBeenLastCalledWith('team.routing.change', {
      op: 'remove',
      team: 'design-review',
      key: 'k-1',
      old: 'Posts like "a" are answered by Ada',
    })

    await service.change('design-review', { op: 'clear' })
    expect(call).toHaveBeenLastCalledWith('team.routing.change', {
      op: 'clear',
      team: 'design-review',
      key: 'k-2',
    })

    await service.change('design-review', { op: 'undo', message: 'msg-team-routing' })
    expect(call).toHaveBeenLastCalledWith('team.routing.change', {
      op: 'undo',
      team: 'design-review',
      key: 'k-3',
      message: 'msg-team-routing',
    })
  })

  it('says the server is offline without calling it', async () => {
    const { call, source: server } = source(() => null, false)
    expect(await createTeamRoutingService(server).read('design-review')).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('tells the person to update an older server', async () => {
    const { source: server } = source((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    expect(await createTeamRoutingService(server).read('design-review')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'team.routing.read' },
    })
    expect(
      await createTeamRoutingService(server).change('design-review', { op: 'clear' }),
    ).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'team.routing.change' },
    })
  })

  it('keeps a conflict error so the row can report it', async () => {
    const error = Object.assign(new Error('This rule changed since.'), { code: 'conflict' })
    const { source: server } = source(() => {
      throw error
    })
    expect(
      await createTeamRoutingService(server).change('design-review', {
        op: 'remove',
        old: 'Posts like "a" are answered by Ada',
      }),
    ).toEqual({ ok: false, code: 'conflict', error: 'This rule changed since.' })
  })
})

describe('team routing IPC', () => {
  function register() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service = {
      read: vi.fn(async () => ({ ok: true as const, value: VIEW })),
      change: vi.fn(async () => ({ ok: true as const, value: CHANGE })),
    } satisfies TeamRoutingApi
    const stop = registerTeamRoutingIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(window, ...args)
    return { handlers, service, stop, invoke }
  }

  it('passes checked arguments to the service', async () => {
    const { service, invoke } = register()
    await invoke(TEAM_ROUTING_CHANNELS.read, 'design-review')
    await invoke(TEAM_ROUTING_CHANNELS.change, 'design-review', {
      op: 'remove',
      old: 'Posts like "a" are answered by Ada',
    })
    await invoke(TEAM_ROUTING_CHANNELS.change, 'design-review', {
      op: 'undo',
      message: 'msg-1',
    })
    expect(service.read).toHaveBeenCalledWith('design-review')
    expect(service.change).toHaveBeenCalledWith('design-review', {
      op: 'remove',
      old: 'Posts like "a" are answered by Ada',
    })
    expect(service.change).toHaveBeenCalledWith('design-review', {
      op: 'undo',
      message: 'msg-1',
    })
  })

  it('refuses bad arguments and callers that are not a window', async () => {
    const { handlers, service, stop, invoke } = register()
    expect(await invoke(TEAM_ROUTING_CHANNELS.read, '')).toMatchObject({ ok: false })
    expect(await invoke(TEAM_ROUTING_CHANNELS.read, 'bad id')).toMatchObject({ ok: false })
    expect(
      await invoke(TEAM_ROUTING_CHANNELS.change, 'design-review', { op: 'add', about: 'x' }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(TEAM_ROUTING_CHANNELS.change, 'design-review', {
        op: 'remove',
        old: 'x'.repeat(2001),
      }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(TEAM_ROUTING_CHANNELS.change, 'design-review', { op: 'undo' }),
    ).toMatchObject({ ok: false })
    const fromView = handlers.get(TEAM_ROUTING_CHANNELS.read)?.(
      { sender: { getType: () => 'webview' } },
      'design-review',
    )
    expect(await fromView).toMatchObject({ ok: false })
    expect(service.read).not.toHaveBeenCalled()
    expect(service.change).not.toHaveBeenCalled()
    stop()
    expect(handlers.size).toBe(0)
  })
})
