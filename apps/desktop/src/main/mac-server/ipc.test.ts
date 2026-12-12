import { describe, expect, it, vi } from 'vitest'
import { MAC_SERVER_CHANNELS, MAC_SERVER_UNSUPPORTED } from '../../shared/mac-server'
import { registerMacServerIpc } from './ipc'
import type { MacServerManager } from './service'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

function setup() {
  const handlers = new Map<string, Handler>()
  const sent: unknown[][] = []
  const contents = {
    isDestroyed: () => false,
    send: (...args: unknown[]) => sent.push(args),
  }
  const window = { isDestroyed: () => false, webContents: contents }
  let push: ((view: typeof MAC_SERVER_UNSUPPORTED) => void) | null = null
  const manager = {
    view: () => MAC_SERVER_UNSUPPORTED,
    run: vi.fn(async () => undefined),
    setRun: vi.fn(async () => ({ ok: true as const })),
    linkCli: vi.fn(async () => ({ ok: true as const })),
    addToPath: vi.fn(async () => ({ ok: true as const })),
    rejoin: vi.fn(async () => ({ ok: true as const })),
    onChange: (listener: (view: typeof MAC_SERVER_UNSUPPORTED) => void) => {
      push = listener
      return () => undefined
    },
  } as unknown as MacServerManager
  const stop = registerMacServerIpc({
    ipc: {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    } as never,
    manager,
    getWindow: () => window as never,
  })
  const call = (channel: string, sender: unknown, ...args: unknown[]) =>
    handlers.get(channel)?.({ sender }, ...args)
  return { manager, call, contents, sent, stop, handlers, push: () => push }
}

describe('registerMacServerIpc', () => {
  it('answers the view and pushes changes to the window', async () => {
    const { call, contents, sent, push } = setup()
    expect(await call(MAC_SERVER_CHANNELS.view, contents)).toEqual(MAC_SERVER_UNSUPPORTED)
    push()?.(MAC_SERVER_UNSUPPORTED)
    expect(sent).toEqual([[MAC_SERVER_CHANNELS.changed, MAC_SERVER_UNSUPPORTED]])
  })

  it('runs actions only for the main window and a boolean switch', async () => {
    const { manager, call, contents } = setup()
    expect(await call(MAC_SERVER_CHANNELS.setRun, {}, false)).toEqual({
      ok: false,
      error: 'Unknown sender.',
    })
    expect(await call(MAC_SERVER_CHANNELS.setRun, contents, 'off')).toMatchObject({ ok: false })
    expect(manager.setRun).not.toHaveBeenCalled()
    await call(MAC_SERVER_CHANNELS.setRun, contents, false)
    expect(manager.setRun).toHaveBeenCalledWith(false)
    await call(MAC_SERVER_CHANNELS.retry, {})
    expect(manager.run).not.toHaveBeenCalled()
    await call(MAC_SERVER_CHANNELS.retry, contents)
    expect(manager.run).toHaveBeenCalledTimes(1)
  })

  it('removes its handlers', () => {
    const { stop, handlers } = setup()
    stop()
    expect(handlers.size).toBe(0)
  })
})
