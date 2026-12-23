/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INPUT_MAX_BYTES, LOCAL_LOCATION, sessionKey, type RunId } from '../../shared/runs'
import { chunkInput, sessionTransport } from './runTransport'

afterEach(() => {
  Reflect.deleteProperty(window, 'classify')
})

describe('chunkInput', () => {
  it('sends short input as one message', () => {
    expect(chunkInput('ls -la\r')).toEqual(['ls -la\r'])
  })

  it('keeps every chunk of a large paste under the bridge limit and loses nothing', () => {
    const paste = '한글 emoji 👨‍👩‍👧 '.repeat(20_000)
    const chunks = chunkInput(paste)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe(paste)
    const bytes = (text: string) => new TextEncoder().encode(text).length
    for (const chunk of chunks) expect(bytes(chunk)).toBeLessThanOrEqual(INPUT_MAX_BYTES)
  })

  it('never splits a surrogate pair', () => {
    const chunks = chunkInput('a😀b', 2)
    expect(chunks).toEqual(['a', '😀', 'b'])
  })
})

describe('sessionTransport clipboard', () => {
  it('routes copy and paste through the shared clipboard bridge', async () => {
    const writeText = vi.fn(async () => undefined)
    const readText = vi.fn(async () => 'clip')
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        runs: {},
        clipboard: { writeText, readText },
      },
    })
    const transport = sessionTransport(
      sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'shell-1' as RunId }),
    )
    await transport.copy('selected')
    await expect(transport.readClipboard()).resolves.toBe('clip')
    expect(writeText).toHaveBeenCalledWith('selected')
    expect(readText).toHaveBeenCalled()
  })

  it('places a dropped file on the session through the runs bridge', async () => {
    const placeFiles = vi.fn(async () => ({ ok: true as const, text: '/srv/note.txt' }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { runs: { placeFiles }, clipboard: { writeText: vi.fn(), readText: vi.fn() } },
    })
    const key = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'shell-1' as RunId })
    const transport = sessionTransport(key)
    const input = { paths: ['/srv/note.txt'], files: [] }
    await expect(transport.placeDrop(input)).resolves.toEqual({ ok: true, text: '/srv/note.txt' })
    expect(placeFiles).toHaveBeenCalledWith({ kind: 'session', key }, input)
  })
})
