// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentInfo } from '../../shared/assistant'
import { imageOpenTarget, saveImageAs } from './imageActions'

afterEach(() => {
  Reflect.deleteProperty(window, 'classify')
  vi.restoreAllMocks()
})

describe('imageActions', () => {
  it('prefers a local path over an http url for open targets', () => {
    const local: AttachmentInfo = {
      name: 'desk.png',
      mimeType: 'image/png',
      size: 10,
      url: 'https://example.com/desk.png',
      localPath: '/tmp/desk.png',
    }
    expect(imageOpenTarget(local)).toEqual({ kind: 'local', path: '/tmp/desk.png' })
  })

  it('opens remote http images in the system browser', () => {
    expect(
      imageOpenTarget({
        name: 'shot.jpg',
        mimeType: 'image/jpeg',
        size: 1,
        url: 'https://example.com/shot.jpg',
      }),
    ).toEqual({ kind: 'http', url: 'https://example.com/shot.jpg' })
  })

  it('opens Classify Server media through main and has no target for other media refs', () => {
    const sent = { name: 'hidden.png', mimeType: 'image/png', size: 0 }
    const ref = `media://${'c'.repeat(64)}`
    expect(imageOpenTarget({ ...sent, ref })).toEqual({ kind: 'local', path: ref })
    expect(imageOpenTarget({ ...sent, ref: 'media://outbound/hidden---1.png' })).toBeNull()
  })

  it('saves a local image through main instead of the downscaled preview', () => {
    const save = vi.fn(async () => ({ ok: true as const }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { save } },
    })

    saveImageAs({
      src: 'data:image/png;base64,aa',
      name: 'desk.png',
      size: 2,
      mimeType: 'image/png',
      alt: 'desk.png',
      localPath: '/tmp/desk.png',
    })

    expect(save).toHaveBeenCalledWith('/tmp/desk.png', 'desk.png')
  })

  it('triggers Save as… through a temporary download anchor', () => {
    const click = vi.fn()
    const remove = vi.fn()
    const append = vi.spyOn(document.body, 'append').mockImplementation(() => undefined)
    const create = vi.spyOn(document, 'createElement').mockReturnValue({
      href: '',
      download: '',
      rel: '',
      click,
      remove,
    } as unknown as HTMLAnchorElement)

    saveImageAs({
      src: 'data:image/png;base64,aa',
      name: 'board.png',
      size: 2,
      mimeType: 'image/png',
      alt: 'board.png',
    })

    expect(create).toHaveBeenCalledWith('a')
    expect(append).toHaveBeenCalled()
    expect(click).toHaveBeenCalled()
    expect(remove).toHaveBeenCalled()
  })
})
