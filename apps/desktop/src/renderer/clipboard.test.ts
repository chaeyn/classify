/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readClipboardText, writeClipboardImage, writeClipboardText } from './clipboard'

afterEach(() => {
  Reflect.deleteProperty(window, 'classify')
})

describe('clipboard bridge helpers', () => {
  it('writes and reads through the preload clipboard bridge', async () => {
    const writeText = vi.fn(async () => undefined)
    const readText = vi.fn(async () => 'from-main')
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { clipboard: { writeText, readText } },
    })
    await writeClipboardText('paste me')
    expect(writeText).toHaveBeenCalledWith('paste me')
    await expect(readClipboardText()).resolves.toBe('from-main')
  })

  it('rejects when the bridge is missing', async () => {
    await expect(writeClipboardText('x')).rejects.toThrow('Clipboard is unavailable.')
    await expect(readClipboardText()).rejects.toThrow('Clipboard is unavailable.')
  })

  it('writes images through the preload clipboard bridge', async () => {
    const writeImage = vi.fn(async () => undefined)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { clipboard: { writeText: vi.fn(), readText: vi.fn(), writeImage } },
    })
    const bytes = new Uint8Array([1, 2, 3])
    await writeClipboardImage({ bytes })
    expect(writeImage).toHaveBeenCalledWith({ bytes })
    Reflect.deleteProperty(window, 'classify')
    await expect(writeClipboardImage({ bytes })).rejects.toThrow('Clipboard is unavailable.')
  })
})
