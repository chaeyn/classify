import { FeatureMissingError } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { TEAM_MEMORY_CHANNELS, type TeamMemoryApi } from '../../shared/teamMemory'
import { createTeamMemoryService, type TeamMemorySource } from './teamMemory'
import { registerTeamMemoryIpc } from './team-memory-ipc'

const VIEW = {
  rules: [{ text: 'Workers commit once per step.', date: '2030-01-02' }],
  tokens: 11,
  cap: 600,
}

const CHANGE = { ...VIEW, message: 'msg-team-memory' }

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as TeamMemorySource }
}

describe('team memory service', () => {
  it('reads rules for a team through team.memory.read', async () => {
    const { call, source: server } = source(() => VIEW)
    expect(await createTeamMemoryService(server).read('design-review')).toEqual({
      ok: true,
      value: VIEW,
    })
    expect(call).toHaveBeenCalledWith('team.memory.read', { team: 'design-review' })
  })

  it('sends each change with a fresh key and returns the row id', async () => {
    let keys = 0
    const { call, source: server } = source(() => CHANGE)
    const service = createTeamMemoryService(server, () => `k-${String(++keys)}`)

    expect(await service.change('design-review', { op: 'add', text: 'Rule one.' })).toEqual({
      ok: true,
      value: CHANGE,
    })
    expect(call).toHaveBeenLastCalledWith('team.memory.change', {
      op: 'add',
      team: 'design-review',
      key: 'k-1',
      text: 'Rule one.',
    })

    await service.change('design-review', { op: 'edit', old: 'Rule one.', text: 'Rule two.' })
    expect(call).toHaveBeenLastCalledWith('team.memory.change', {
      op: 'edit',
      team: 'design-review',
      key: 'k-2',
      old: 'Rule one.',
      text: 'Rule two.',
    })

    await service.change('design-review', { op: 'remove', old: 'Rule two.' })
    expect(call).toHaveBeenLastCalledWith('team.memory.change', {
      op: 'remove',
      team: 'design-review',
      key: 'k-3',
      old: 'Rule two.',
    })

    await service.change('design-review', { op: 'clear' })
    expect(call).toHaveBeenLastCalledWith('team.memory.change', {
      op: 'clear',
      team: 'design-review',
      key: 'k-4',
    })

    await service.change('design-review', { op: 'undo', message: 'msg-team-memory' })
    expect(call).toHaveBeenLastCalledWith('team.memory.change', {
      op: 'undo',
      team: 'design-review',
      key: 'k-5',
      message: 'msg-team-memory',
    })
  })

  it('says the server is offline without calling it', async () => {
    const { call, source: server } = source(() => null, false)
    expect(await createTeamMemoryService(server).read('design-review')).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('tells the person to update an older server', async () => {
    const { source: server } = source((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    expect(await createTeamMemoryService(server).read('design-review')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'team.memory.read' },
    })
    expect(
      await createTeamMemoryService(server).change('design-review', { op: 'clear' }),
    ).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'team.memory.change' },
    })
  })

  it('keeps a conflict error so the row can report it', async () => {
    const error = Object.assign(new Error('This rule changed since.'), { code: 'conflict' })
    const { source: server } = source(() => {
      throw error
    })
    expect(
      await createTeamMemoryService(server).change('design-review', {
        op: 'remove',
        old: 'Rule one.',
      }),
    ).toEqual({ ok: false, code: 'conflict', error: 'This rule changed since.' })
  })
})

describe('team memory IPC', () => {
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
    } satisfies TeamMemoryApi
    const stop = registerTeamMemoryIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(window, ...args)
    return { handlers, service, stop, invoke }
  }

  it('passes checked arguments to the service', async () => {
    const { service, invoke } = register()
    await invoke(TEAM_MEMORY_CHANNELS.read, 'design-review')
    await invoke(TEAM_MEMORY_CHANNELS.change, 'design-review', { op: 'remove', old: 'Rule one.' })
    await invoke(TEAM_MEMORY_CHANNELS.change, 'design-review', { op: 'undo', message: 'msg-1' })
    expect(service.read).toHaveBeenCalledWith('design-review')
    expect(service.change).toHaveBeenCalledWith('design-review', {
      op: 'remove',
      old: 'Rule one.',
    })
    expect(service.change).toHaveBeenCalledWith('design-review', {
      op: 'undo',
      message: 'msg-1',
    })
  })

  it('refuses bad arguments and callers that are not a window', async () => {
    const { handlers, service, stop, invoke } = register()
    expect(await invoke(TEAM_MEMORY_CHANNELS.read, '')).toMatchObject({ ok: false })
    expect(await invoke(TEAM_MEMORY_CHANNELS.read, 'bad id')).toMatchObject({ ok: false })
    expect(await invoke(TEAM_MEMORY_CHANNELS.change, 'design-review', { op: 'add' })).toMatchObject(
      { ok: false },
    )
    expect(
      await invoke(TEAM_MEMORY_CHANNELS.change, 'design-review', {
        op: 'add',
        text: 'x'.repeat(241),
      }),
    ).toMatchObject({ ok: false })
    expect(
      await invoke(TEAM_MEMORY_CHANNELS.change, 'design-review', { op: 'undo' }),
    ).toMatchObject({ ok: false })
    const fromView = handlers.get(TEAM_MEMORY_CHANNELS.read)?.(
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
