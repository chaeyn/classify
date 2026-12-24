import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentInfo } from '../../shared/assistant'
import {
  downscaleImageUrl,
  fileKindIcon,
  fileKindOf,
  fileToAttachment,
  isImageFile,
  isImageMime,
  isPreviewable,
  localPathOf,
  mimeTypeOfFile,
  revokePending,
  scaledSize,
  thumbSourceEdge,
  toPendingFile,
  toPreviewImage,
} from './attachmentModel'

const image: AttachmentInfo = {
  name: 'shot.png',
  mimeType: 'image/png',
  size: 12,
  url: 'data:image/png;base64,aaaa',
  alt: 'A shot',
}

const mediaOnly: AttachmentInfo = {
  name: 'hidden.png',
  mimeType: 'image/png',
  size: 0,
  ref: `media://${'b'.repeat(64)}`,
}

const localImage: AttachmentInfo = {
  name: 'desk.png',
  mimeType: 'image/png',
  size: 40,
  ref: '/tmp/desk.png',
}

const pdf: AttachmentInfo = {
  name: 'notes.pdf',
  mimeType: 'application/pdf',
  size: 100,
}

describe('attachment preview helpers', () => {
  it('detects image mime types', () => {
    expect(isImageMime('image/png')).toBe(true)
    expect(isImageMime('IMAGE/JPEG')).toBe(true)
    expect(isImageMime('application/pdf')).toBe(false)
  })

  it('treats empty-type screenshot files as images and builds object URLs', () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:shot')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const shot = new File([new Uint8Array([1, 2, 3])], 'Screenshot 1.3 MB.png', { type: '' })
    expect(isImageFile(shot)).toBe(true)
    expect(mimeTypeOfFile(shot)).toBe('image/png')
    const pending = toPendingFile(shot)
    expect(pending.previewUrl).toBe('blob:shot')
    expect(create).toHaveBeenCalledOnce()
    revokePending(pending)
    expect(revoke).toHaveBeenCalledWith('blob:shot')
    create.mockRestore()
    revoke.mockRestore()
  })

  it('maps mime types and extensions to file kinds and icons', () => {
    expect(fileKindOf(pdf)).toBe('pdf')
    expect(fileKindIcon('pdf')).toBe('filePdf')
    expect(fileKindOf({ name: 'readme.md', mimeType: 'text/markdown' })).toBe('text')
    expect(fileKindOf({ name: 'main.ts', mimeType: 'text/plain' })).toBe('code')
    expect(fileKindOf({ name: 'bundle.zip', mimeType: 'application/zip' })).toBe('archive')
    expect(fileKindOf({ name: 'clip.mp3', mimeType: 'audio/mpeg' })).toBe('audio')
    expect(fileKindOf({ name: 'clip.mp4', mimeType: 'video/mp4' })).toBe('video')
    expect(fileKindOf({ name: 'sheet.csv', mimeType: 'text/csv' })).toBe('spreadsheet')
    expect(
      fileKindOf({
        name: 'brief.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toBe('document')
    expect(fileKindOf({ name: 'blob.bin', mimeType: 'application/octet-stream' })).toBe('generic')
  })

  it('treats absolute paths and Classify Server media as files the desktop can load', () => {
    expect(localPathOf(localImage)).toBe('/tmp/desk.png')
    expect(localPathOf(mediaOnly)).toBe(`media://${'b'.repeat(64)}`)
    expect(localPathOf({ ...mediaOnly, ref: 'media://outbound/x.png' })).toBeNull()
    expect(localPathOf({ ...mediaOnly, ref: `media://${'a'.repeat(64)}` })).toBe(
      `media://${'a'.repeat(64)}`,
    )
    expect(isPreviewable(image)).toBe(true)
    expect(isPreviewable(localImage)).toBe(true)
    expect(isPreviewable(mediaOnly)).toBe(true)
    expect(isPreviewable(pdf)).toBe(false)
  })

  it('builds lightbox entries from attachments that already have a loadable url', () => {
    expect(toPreviewImage(image)).toEqual({
      src: image.url,
      name: 'shot.png',
      size: 12,
      mimeType: 'image/png',
      alt: 'A shot',
      localPath: null,
      openUrl: null,
    })
    expect(toPreviewImage(localImage)).toBeNull()
    expect(
      toPreviewImage({
        name: 'remote.jpg',
        mimeType: 'image/jpeg',
        size: 9,
        url: 'https://example.com/remote.jpg',
      }),
    ).toEqual({
      src: 'https://example.com/remote.jpg',
      name: 'remote.jpg',
      size: 9,
      mimeType: 'image/jpeg',
      alt: 'remote.jpg',
      localPath: null,
      openUrl: 'https://example.com/remote.jpg',
    })
  })

  it('shows an NFD Korean file name as NFC', () => {
    const composed = '계획.html'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    const file = new File(['x'], decomposed, { type: 'text/html' })
    expect(fileToAttachment(file, null).name).toBe(composed)
  })
})

describe('composer image previews', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('asks for a source at least twice the shown size, more on dense screens', () => {
    expect(thumbSourceEdge(56, 1)).toBe(112)
    expect(thumbSourceEdge(56, 2)).toBe(224)
    expect(thumbSourceEdge(72, 3)).toBe(432)
    expect(thumbSourceEdge(56, 0.5)).toBe(112)
    expect(thumbSourceEdge(56, Number.NaN)).toBe(112)
    expect(thumbSourceEdge(4000, 2)).toBe(2048)
  })

  it('sizes a cover thumbnail by its short edge so the crop stays sharp', () => {
    expect(scaledSize(4000, 2250, 224, 'cover')).toEqual({ width: 398, height: 224 })
    expect(scaledSize(4000, 2250, 224, 'contain')).toEqual({ width: 224, height: 126 })
    expect(scaledSize(300, 200, 224, 'cover')).toBeNull()
    expect(scaledSize(20000, 300, 224, 'cover')).toEqual({ width: 2048, height: 31 })
    expect(scaledSize(0, 10, 224, 'cover')).toBeNull()
  })

  it('resizes with high quality off the main thread and keeps the full short edge', async () => {
    const closed: string[] = []
    const createBitmap = vi.fn(
      async (_source: unknown, options?: ImageBitmapOptions): Promise<ImageBitmap> => {
        const width = options?.resizeWidth ?? 3000
        const height = options?.resizeHeight ?? 2000
        return {
          width,
          height,
          close: () => closed.push(`${String(width)}x${String(height)}`),
        } as ImageBitmap
      },
    )
    vi.stubGlobal('createImageBitmap', createBitmap)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ blob: async () => new Blob(['x'], { type: 'image/jpeg' }) })),
    )
    const context = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      drawImage: vi.fn(),
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
      toBlob: (done: (blob: Blob | null) => void) => done(new Blob(['y'], { type: 'image/jpeg' })),
    }
    vi.stubGlobal('document', { createElement: () => canvas })
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:scaled')

    await expect(downscaleImageUrl('blob:source', 224, 'cover')).resolves.toBe('blob:scaled')
    expect(createBitmap).toHaveBeenLastCalledWith(expect.anything(), {
      resizeWidth: 336,
      resizeHeight: 224,
      resizeQuality: 'high',
    })
    expect(canvas.width).toBe(336)
    expect(canvas.height).toBe(224)
    expect(context.imageSmoothingQuality).toBe('high')
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 336, 224)
    expect(closed.sort()).toEqual(['3000x2000', '336x224'])
    createUrl.mockRestore()
  })

  it('keeps the original when it is already small enough', async () => {
    vi.stubGlobal('document', { createElement: vi.fn() })
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 200, height: 150, close: () => undefined }) as ImageBitmap),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ blob: async () => new Blob(['x'], { type: 'image/png' }) })),
    )
    await expect(downscaleImageUrl('blob:small', 224, 'cover')).resolves.toBe('blob:small')
  })
})
