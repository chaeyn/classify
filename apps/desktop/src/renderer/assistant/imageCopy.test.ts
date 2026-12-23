/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PreviewImage } from './attachmentModel'
import { copyImageToClipboard } from './imageActions'

const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const DATA_URL = `data:image/png;base64,${btoa(String.fromCharCode(...PNG_BYTES))}`

type WriteImage = (source: unknown) => Promise<void>

function stubClipboard(writeImage = vi.fn<WriteImage>(async () => undefined)) {
  const writeText = vi.fn(async (_text: string) => undefined)
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: { clipboard: { writeText, readText: vi.fn(), writeImage } },
  })
  return { writeImage, writeText }
}

function image(overrides: Partial<PreviewImage> = {}): PreviewImage {
  return {
    src: DATA_URL,
    name: 'board.png',
    size: PNG_BYTES.length,
    mimeType: 'image/png',
    alt: 'Board',
    ...overrides,
  }
}

afterEach(() => {
  Reflect.deleteProperty(window, 'classify')
})

describe('copyImageToClipboard', () => {
  it('sends the image bytes to main, never the file name', async () => {
    const { writeImage, writeText } = stubClipboard()
    await expect(copyImageToClipboard(image())).resolves.toBe('image')
    expect(writeImage).toHaveBeenCalledTimes(1)
    const source = writeImage.mock.lastCall?.[0] as { bytes: Uint8Array }
    expect(source.bytes).toBeInstanceOf(Uint8Array)
    expect([...source.bytes]).toEqual(PNG_BYTES)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('asks main to read local files and server media so the original is copied', async () => {
    const { writeImage, writeText } = stubClipboard()
    const ref = 'media://inbound/shot---ab12.png'
    await expect(copyImageToClipboard(image({ localPath: ref }))).resolves.toBe('image')
    expect(writeImage).toHaveBeenCalledWith({ path: ref })
    expect(writeText).not.toHaveBeenCalled()
  })

  it('falls back to the shown bytes when main cannot read the local path', async () => {
    const writeImage = vi.fn<WriteImage>(async (source) => {
      if ((source as { path?: string }).path) throw new Error('File not found.')
    })
    const { writeText } = stubClipboard(writeImage)
    await expect(copyImageToClipboard(image({ localPath: '/elsewhere/board.png' }))).resolves.toBe(
      'image',
    )
    expect(writeImage).toHaveBeenCalledTimes(2)
    expect(writeImage.mock.lastCall?.[0]).toHaveProperty('bytes')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('rejects instead of copying the name when the image cannot be copied', async () => {
    const writeImage = vi.fn<WriteImage>(async () => {
      throw new Error('Not a supported image')
    })
    const { writeText } = stubClipboard(writeImage)
    await expect(copyImageToClipboard(image())).rejects.toThrow('Could not copy this image.')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies the link of a remote image whose pixels the renderer cannot read', async () => {
    const writeImage = vi.fn<WriteImage>(async () => {
      throw new Error('Not a supported image')
    })
    const { writeText } = stubClipboard(writeImage)
    const url = 'https://example.com/shot.jpg'
    await expect(copyImageToClipboard(image({ src: url, openUrl: url }))).resolves.toBe('link')
    expect(writeText).toHaveBeenCalledWith(url)
  })
})
