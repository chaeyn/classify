import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryApi } from '../../preload/memoryApi'
import { ipcPair } from '../assistant/fakeIpc'
import { registerMemoryIpc } from '../assistant/memoryIpc'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'
import { createServerMemory } from './memory'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('chief', 'Chief')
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
  const memory = createServerMemory({
    call: (method, params) => client.call(method, params),
    newId: () => `key-${String(++ids)}`,
  })
  const ipc = ipcPair()
  registerMemoryIpc(ipc.ipcMain, memory)
  const api = createMemoryApi(ipc.ipcRenderer)
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(1))
  const sent = (method: string) => server.requests.filter((request) => request.method === method)
  return { server, api, sent }
}

describe('server bot memory', () => {
  it('reads then writes the shared profile', async () => {
    const { server, api, sent } = await setup()
    server.writeProfile('Likes tea.')

    const loaded = await api.load('chief')
    if ('error' in loaded) throw new Error(loaded.error)
    expect(loaded.profile).toMatchObject({
      name: 'profile.md',
      kind: 'profile',
      content: 'Likes tea.',
      missing: false,
    })

    const saved = await api.save({
      agentId: 'chief',
      name: loaded.profile.name,
      content: 'Likes green tea.',
      expectedHash: loaded.profile.hash,
    })

    expect(saved).toMatchObject({ ok: true, file: { content: 'Likes green tea.' } })
    expect(server.profile().text).toBe('Likes green tea.')
    expect(sent('profile.write').at(-1)?.params).toEqual({
      text: 'Likes green tea.',
      key: 'key-1',
      baseModifiedAt: loaded.profile.hash,
    })
  })

  it('reads then writes a bot memory file', async () => {
    const { server, api, sent } = await setup()
    server.writeBotFile('chief', 'memory/facts.md', 'Ships on Fridays.')
    server.writeBotFile('chief', 'memory/episodic/2026-01-02.md', 'Talked about tea.')

    const loaded = await api.load('chief')
    if ('error' in loaded) throw new Error(loaded.error)
    expect(loaded.notes).toMatchObject({ name: 'memory/facts.md', content: 'Ships on Fridays.' })
    expect(loaded.journals.map((file) => file.name)).toEqual(['memory/episodic/2026-01-02.md'])

    const listed = await api.listByType('chief', 'episodic')
    if ('error' in listed) throw new Error(listed.error)
    expect(listed.items.map((item) => item.name)).toEqual(['memory/episodic/2026-01-02.md'])

    const saved = await api.save({
      agentId: 'chief',
      name: 'memory/facts.md',
      content: 'Ships on Thursdays.',
      expectedHash: loaded.notes.hash,
    })

    expect(saved.ok).toBe(true)
    expect(server.botFile('chief', 'memory/facts.md')?.text).toBe('Ships on Thursdays.')
    expect(sent('bot.files.write').at(-1)?.params).toMatchObject({
      bot: 'chief',
      path: 'memory/facts.md',
      baseModifiedAt: loaded.notes.hash,
    })

    const reread = await api.read('chief', 'memory/facts.md')
    expect(reread).toMatchObject({ content: 'Ships on Thursdays.', missing: false })
  })

  it('creates a missing file without a base and deletes it for real', async () => {
    const { server, api, sent } = await setup()
    const missing = await api.read('chief', 'memory/sites/example.com.md')
    expect(missing).toMatchObject({ missing: true, hash: null })

    const saved = await api.save({
      agentId: 'chief',
      name: 'memory/sites/example.com.md',
      content: 'Log in first.',
      expectedHash: null,
    })
    if (!saved.ok) throw new Error(saved.code)
    expect(sent('bot.files.write').at(-1)?.params).not.toHaveProperty('baseModifiedAt')

    const removed = await api.deleteItem({
      agentId: 'chief',
      name: saved.file.name,
      expectedHash: saved.file.hash,
    })

    expect(removed.ok).toBe(true)
    expect(server.botFile('chief', 'memory/sites/example.com.md')).toBeUndefined()
  })

  it('reports a server error on save and leaves the file as it was', async () => {
    const { server, api } = await setup()
    server.writeBotFile('chief', 'memory/facts.md', 'Ships on Fridays.')
    const before = await api.read('chief', 'memory/facts.md')
    if ('error' in before) throw new Error(before.error)
    server.failNext = 'bot.files.write'

    const saved = await api.save({
      agentId: 'chief',
      name: 'memory/facts.md',
      content: 'Ships on Thursdays.',
      expectedHash: before.hash,
    })

    expect(saved).toEqual({ ok: false, code: 'error', reason: 'bot.files.write failed' })
    expect(server.botFile('chief', 'memory/facts.md')?.text).toBe('Ships on Fridays.')
  })

  it('hands back the newer copy when the profile changed on the server', async () => {
    const { server, api } = await setup()
    server.writeProfile('Likes tea.')
    const loaded = await api.load('chief')
    if ('error' in loaded) throw new Error(loaded.error)
    server.writeProfile('Likes coffee.')

    const saved = await api.save({
      agentId: 'chief',
      name: 'profile.md',
      content: 'Likes green tea.',
      expectedHash: loaded.profile.hash,
    })

    expect(saved).toMatchObject({ ok: false, code: 'conflict', file: { content: 'Likes coffee.' } })
    expect(server.profile().text).toBe('Likes coffee.')
  })

  it('reads, writes, and detects conflicts on memory/superseded.md through bot.files.*', async () => {
    const { server, api, sent } = await setup()
    const missing = await api.read('chief', 'memory/superseded.md')
    expect(missing).toMatchObject({ name: 'memory/superseded.md', missing: true, hash: null })

    const created = await api.save({
      agentId: 'chief',
      name: 'memory/superseded.md',
      content: '- Old host is box-1 (as of 2026-01-01) (superseded 2026-12-01)\n',
      expectedHash: null,
    })
    if (!created.ok) throw new Error(created.code)
    expect(sent('bot.files.write').at(-1)?.params).toMatchObject({
      bot: 'chief',
      path: 'memory/superseded.md',
    })

    server.writeBotFile(
      'chief',
      'memory/superseded.md',
      '- Old host is box-1 (as of 2026-01-01) (superseded 2026-12-01)\n- Server retired item (superseded 2026-12-02)\n',
    )

    const stale = await api.save({
      agentId: 'chief',
      name: 'memory/superseded.md',
      content: '',
      expectedHash: created.file.hash,
    })
    expect(stale).toMatchObject({
      ok: false,
      code: 'conflict',
      file: {
        name: 'memory/superseded.md',
        content:
          '- Old host is box-1 (as of 2026-01-01) (superseded 2026-12-01)\n- Server retired item (superseded 2026-12-02)\n',
      },
    })
  })
})
