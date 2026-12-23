import { describe, expect, it, vi } from 'vitest'
import { FeatureMissingError, type MethodName } from '@chaeyn/classify-protocol'
import { TYPESAFE_CHANNELS, type TypesafeApi } from '../../shared/typesafe'
import { createTypesafeService, registerTypesafeIpc, type TypesafeSource } from './typesafe'

function source(call: (method: MethodName, params: unknown) => Promise<unknown>, connected = true) {
  return { isConnected: () => connected, call } as unknown as TypesafeSource
}

describe('TypeSafe key service', () => {
  it('calls the server methods and returns the state', async () => {
    const call = vi.fn(async () => ({ status: 'set', last4: 'abcd' }))
    const service = createTypesafeService(source(call))
    expect(await service.set('test-typesafe-key-0042abcd')).toEqual({
      ok: true,
      value: { status: 'set', last4: 'abcd' },
    })
    await service.get()
    await service.test()
    await service.remove()
    expect(call.mock.calls).toEqual([
      ['typesafe.set', { apiKey: 'test-typesafe-key-0042abcd' }],
      ['typesafe.get', {}],
      ['typesafe.test', {}],
      ['typesafe.remove', {}],
    ])
  })

  it('maps a refused key, an old server, and no connection', async () => {
    const refused = Object.assign(new Error('TypeSafe refused the key: 401. Nothing was saved.'), {
      code: 'invalid_params',
    })
    expect(await createTypesafeService(source(() => Promise.reject(refused))).set('k')).toEqual({
      ok: false,
      code: 'refused',
      error: refused.message,
    })
    const missing = new FeatureMissingError({ side: 'server', feature: 'typesafe.get' })
    expect(await createTypesafeService(source(() => Promise.reject(missing))).get()).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'typesafe.get' },
    })
    const call = vi.fn()
    expect(await createTypesafeService(source(call, false)).get()).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })
})

describe('TypeSafe key IPC', () => {
  it('changes the key only for a window and only with a valid key', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service: TypesafeApi = {
      get: vi.fn(async () => ({ ok: true as const, value: { status: 'none' as const } })),
      set: vi.fn(async () => ({ ok: true as const, value: { status: 'set' as const } })),
      test: vi.fn(),
      remove: vi.fn(),
    }
    const stop = registerTypesafeIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    const other = { sender: { getType: () => 'webview' } }
    const set = handlers.get(TYPESAFE_CHANNELS.set)
    expect(await set?.(other, 'test-typesafe-key-0042abcd')).toMatchObject({ ok: false })
    expect(await set?.(window, '')).toMatchObject({ ok: false, error: 'Invalid key.' })
    expect(await set?.(window, 'test-typesafe-key-0042abcd')).toMatchObject({ ok: true })
    expect(service.set).toHaveBeenCalledTimes(1)
    expect(await handlers.get(TYPESAFE_CHANNELS.remove)?.(other)).toMatchObject({ ok: false })
    expect(service.remove).not.toHaveBeenCalled()
    stop()
    expect(handlers.size).toBe(0)
  })
})
