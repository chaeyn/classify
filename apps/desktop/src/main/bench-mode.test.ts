import { describe, expect, it, vi } from 'vitest'
import { benchMode, registerReturnScheme, startMacServer } from './bench-mode'
import { RETURN_SCHEME } from './sign-in-return'

function protocolApp(packaged = true, current = false) {
  return {
    isPackaged: packaged,
    isDefaultProtocolClient: vi.fn(() => current),
    setAsDefaultProtocolClient: vi.fn(() => true),
  }
}

describe('bench mode', () => {
  it('skips the Mac server manager and the protocol registration with CLASSIFY_BENCH=1', () => {
    const app = protocolApp()
    const create = vi.fn(() => ({ run: vi.fn(async () => undefined) }))
    expect(benchMode({ CLASSIFY_BENCH: '1' })).toBe(true)
    expect(registerReturnScheme(app, { CLASSIFY_BENCH: '1' })).toBe(false)
    expect(startMacServer({ CLASSIFY_BENCH: '1' }, create)).toBeNull()
    expect(app.isDefaultProtocolClient).not.toHaveBeenCalled()
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('registers both classify and maru schemes and starts the Mac server manager outside bench mode', () => {
    const app = protocolApp()
    const manager = { run: vi.fn(async () => undefined) }
    const create = vi.fn(() => manager)
    expect(benchMode({ CLASSIFY_BENCH: '0' })).toBe(false)
    expect(registerReturnScheme(app, {})).toBe(true)
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith(RETURN_SCHEME)
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('maru')
    expect(startMacServer({}, create)).toBe(manager)
    expect(create).toHaveBeenCalledOnce()
    expect(manager.run).toHaveBeenCalledOnce()
  })

  it('registers only unregistered schemes when one is already registered', () => {
    const app = {
      isPackaged: true,
      isDefaultProtocolClient: vi.fn((scheme: string) => scheme === RETURN_SCHEME),
      setAsDefaultProtocolClient: vi.fn(() => true),
    }
    expect(registerReturnScheme(app, {})).toBe(true)
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledTimes(1)
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('maru')
  })

  it('leaves development builds and already registered schemes alone', () => {
    const unpackaged = protocolApp(false)
    expect(registerReturnScheme(unpackaged, {})).toBe(false)
    expect(unpackaged.setAsDefaultProtocolClient).not.toHaveBeenCalled()
    const registered = protocolApp(true, true)
    expect(registerReturnScheme(registered, {})).toBe(false)
    expect(registered.setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })
})
