import { FeatureMissingError } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { ClassifyServerCallError } from './client'
import { createVaultService, type VaultSource } from './vault'

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as VaultSource }
}

describe('vault service', () => {
  it('reads a note through vault.call and parses it', async () => {
    const { call, source: server } = source(() => ({
      result: {
        path: 'Plan.md',
        title: 'Plan',
        version: 'abc',
        body: 'See [[Daily]]',
        tags: [],
        links: [{ target: 'Daily', embed: false, path: 'Daily.md' }],
        backlinks: ['Daily.md'],
      },
    }))
    const result = await createVaultService(server).read('Plan.md')
    expect(call).toHaveBeenCalledWith('vault.call', {
      tool: 'read_document',
      arguments: { path: 'Plan.md' },
    })
    expect(result).toEqual({
      ok: true,
      value: {
        path: 'Plan.md',
        title: 'Plan',
        version: 'abc',
        body: 'See [[Daily]]',
        tags: [],
        links: [{ target: 'Daily', path: 'Daily.md' }],
        backlinks: ['Daily.md'],
      },
    })
  })

  it('passes the version on write and reports a stale write as a conflict', async () => {
    const { call, source: server } = source(() => {
      throw new ClassifyServerCallError('conflict', 'the note Plan.md changed since you read it')
    })
    const result = await createVaultService(server).write({
      path: 'Plan.md',
      body: 'new',
      version: 'old',
    })
    expect(call).toHaveBeenCalledWith('vault.call', {
      tool: 'write_document',
      arguments: { path: 'Plan.md', body: 'new', version: 'old' },
    })
    expect(result).toEqual({
      ok: false,
      code: 'conflict',
      error: 'the note Plan.md changed since you read it',
    })
  })

  it('sends initGit only when the person confirmed it', async () => {
    const status = { path: '/vaults/Notes', git: true, notes: 2 }
    const { call, source: server } = source(() => status)
    const service = createVaultService(server, () => 'key-1')
    await service.use({ path: '/vaults/Notes', initGit: false })
    expect(call).toHaveBeenLastCalledWith('vault.use', { path: '/vaults/Notes', key: 'key-1' })
    expect(await service.use({ path: '/vaults/Notes', initGit: true })).toEqual({
      ok: true,
      value: status,
    })
    expect(call).toHaveBeenLastCalledWith('vault.use', {
      path: '/vaults/Notes',
      key: 'key-1',
      initGit: true,
    })
  })

  it('says the server is offline without calling it', async () => {
    const { call, source: server } = source(() => null, false)
    expect(await createVaultService(server).status()).toMatchObject({ ok: false, code: 'offline' })
    expect(call).not.toHaveBeenCalled()
  })

  it('tells the person to update an older server instead of passing on its error', async () => {
    const { source: server } = source((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    expect(await createVaultService(server).list('')).toEqual({
      ok: false,
      code: 'outdated',
      error: 'This needs a newer Classify Server. Update Classify Server.',
      missing: { side: 'server', feature: 'vault.call' },
    })
  })
})
