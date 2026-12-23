// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PreviewImage } from './attachmentModel'
import { ImageLightbox } from './ImageLightbox'
import { UiProvider } from './ui'

const photoOne: PreviewImage = {
  src: 'data:image/png;base64,aaaa',
  name: 'board-photo.png',
  size: 48_200,
  mimeType: 'image/png',
  alt: 'Whiteboard sketch',
  localPath: '/tmp/board-photo.png',
  openUrl: null,
}

const photoTwo: PreviewImage = {
  src: 'data:image/png;base64,bbbb',
  name: 'detail.png',
  size: 12_400,
  mimeType: 'image/png',
  alt: 'detail.png',
  localPath: null,
  openUrl: 'https://example.com/detail.png',
}

function Harness({
  images = [photoOne],
  initialIndex = 0,
  onOpenChange,
}: {
  images?: PreviewImage[]
  initialIndex?: number
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(true)
  const [index, setIndex] = useState(initialIndex)
  return (
    <UiProvider container={null}>
      <ImageLightbox
        images={images}
        index={index}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          onOpenChange?.(next)
        }}
        onIndexChange={setIndex}
      />
    </UiProvider>
  )
}

function setImageDimensions(img: HTMLElement, width: number, height: number) {
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width })
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height })
  fireEvent.load(img)
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (window as unknown as { classify?: unknown }).classify
})

describe('ImageLightbox', () => {
  it('shows only the photo and a close button for a single image, and closes on scrim click', () => {
    const onOpenChange = vi.fn()
    render(<Harness images={[photoOne]} onOpenChange={onOpenChange} />)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('img', { name: 'Whiteboard sketch' })).toBeTruthy()
    expect(within(dialog).getAllByRole('button')).toHaveLength(1)
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(dialog.querySelector('.lightbox-toolbar')).toBeNull()
    expect(dialog.querySelector('.lightbox-caption')).toBeNull()

    const img = within(dialog).getByRole('img', { name: 'Whiteboard sketch' })
    fireEvent.pointerDown(img, { button: 0 })
    fireEvent.click(img)
    expect(onOpenChange).not.toHaveBeenCalled()

    const stage = dialog.querySelector<HTMLElement>('.lightbox-stage')
    if (!stage) throw new Error('expected lightbox stage')
    fireEvent.pointerDown(stage, { button: 0 })
    fireEvent.click(stage)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows actions and copyable details in the right-click menu', async () => {
    const writeText = vi.fn(async (_text: string) => undefined)
    const open = vi.fn(async () => ({ ok: true as const }))
    const reveal = vi.fn(async () => true)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        platform: 'darwin',
        clipboard: { writeImage: vi.fn(async () => undefined), writeText, readText: vi.fn() },
        localFiles: {
          open,
          reveal,
          thumbnail: vi.fn(async () => ({ ok: false as const, error: 'n/a' })),
          pathForFile: () => null,
        },
      },
    })

    render(<Harness images={[photoOne]} />)
    const img = screen.getByRole('img', { name: 'Whiteboard sketch' })
    setImageDimensions(img, 2400, 1600)

    fireEvent.contextMenu(img, { clientX: 200, clientY: 180 })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Copy image')).toBeTruthy()
    expect(within(menu).getByText('Save image as…')).toBeTruthy()
    expect(within(menu).getByText('Open in default app')).toBeTruthy()
    expect(within(menu).getByText('Show in Finder')).toBeTruthy()
    expect(within(menu).getByText('Actual size')).toBeTruthy()
    expect(within(menu).getByText('Details')).toBeTruthy()
    expect(within(menu).getByText('board-photo.png')).toBeTruthy()
    expect(within(menu).getByText('2400 × 1600')).toBeTruthy()
    expect(within(menu).getByText('47 KB')).toBeTruthy()
    expect(within(menu).getByText('image/png')).toBeTruthy()
    expect(within(menu).getByText('Whiteboard sketch')).toBeTruthy()

    fireEvent.click(within(menu).getByText('2400 × 1600'))
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('2400 × 1600'))
  })

  it('omits Show in folder when there is no local path and omits alt text when it matches the name', async () => {
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { platform: 'linux' },
    })

    render(<Harness images={[photoTwo]} />)
    const img = screen.getByRole('img', { name: 'detail.png' })
    setImageDimensions(img, 800, 600)

    fireEvent.contextMenu(img, { clientX: 200, clientY: 180 })
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByText('Show in Finder')).toBeNull()
    expect(within(menu).queryByText('Show in folder')).toBeNull()
    expect(within(menu).queryByText('Alt text')).toBeNull()
    expect(within(menu).getByText('800 × 600')).toBeTruthy()
  })

  it('zooms on trackpad pinch and mouse wheel, ignores trackpad scroll at fit, and hides the zoom badge', () => {
    vi.useFakeTimers()
    render(<Harness images={[photoOne]} />)
    const dialog = screen.getByRole('dialog')
    const stage = dialog.querySelector<HTMLElement>('.lightbox-stage')
    const img = within(dialog).getByRole('img', { name: 'Whiteboard sketch' })
    if (!stage) throw new Error('expected stage')
    setImageDimensions(img, 2000, 1200)

    const scrollAtFit = new WheelEvent('wheel', {
      deltaX: 0,
      deltaY: 12,
      deltaMode: 0,
      ctrlKey: false,
      bubbles: true,
      cancelable: true,
    })
    stage.dispatchEvent(scrollAtFit)
    expect(img.dataset['zoomed']).toBeUndefined()
    expect(dialog.querySelector('.lightbox-zoom-badge')).toBeNull()

    const pinch = new WheelEvent('wheel', {
      deltaX: 0,
      deltaY: -40,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 500,
      clientY: 400,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      stage.dispatchEvent(pinch)
    })
    expect(pinch.defaultPrevented).toBe(true)
    expect(img.dataset['zoomed']).toBe('true')
    const badge = dialog.querySelector('.lightbox-zoom-badge')
    expect(badge?.textContent).toMatch(/%$/)

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(dialog.querySelector('.lightbox-zoom-badge')).toBeNull()

    const wheelIn = new WheelEvent('wheel', {
      deltaX: 0,
      deltaY: -120,
      deltaMode: 0,
      ctrlKey: false,
      clientX: 500,
      clientY: 400,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      stage.dispatchEvent(wheelIn)
    })
    expect(dialog.querySelector('.lightbox-zoom-badge')).not.toBeNull()
  })

  it('toggles fit and 100% on double-click and pans when dragged while zoomed', () => {
    render(<Harness images={[photoOne]} />)
    const dialog = screen.getByRole('dialog')
    const img = within(dialog).getByRole('img', { name: 'Whiteboard sketch' })
    setImageDimensions(img, 2000, 1600)

    fireEvent.doubleClick(img, { clientX: 500, clientY: 400 })
    expect(img.dataset['zoomed']).toBe('true')
    expect(dialog.querySelector('.lightbox-zoom-badge')?.textContent).toBe('100%')

    fireEvent.pointerDown(img, { button: 0, pointerId: 1, clientX: 500, clientY: 400 })
    fireEvent.pointerMove(img, { pointerId: 1, clientX: 620, clientY: 460 })
    fireEvent.pointerUp(img, { pointerId: 1, clientX: 620, clientY: 460 })
    expect(img.style.transform).toContain('translate3d(120px, 60px, 0px)')

    fireEvent.doubleClick(img, { clientX: 500, clientY: 400 })
    expect(img.dataset['zoomed']).toBeUndefined()
  })

  it('handles Cmd+/Cmd-/Cmd0 without triggering app page zoom, keeps arrow keys on the zoomed image, and resets zoom when switching images', () => {
    const appZoomListener = vi.fn()
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { platform: 'darwin' },
    })
    window.addEventListener('keydown', appZoomListener)

    try {
      render(<Harness images={[photoOne, photoTwo]} />)
      const dialog = screen.getByRole('dialog')
      const firstImg = within(dialog).getByRole('img', { name: 'Whiteboard sketch' })
      setImageDimensions(firstImg, 2000, 1600)

      fireEvent.keyDown(window, { key: '=', code: 'Equal', metaKey: true })
      expect(firstImg.dataset['zoomed']).toBe('true')
      expect(appZoomListener).not.toHaveBeenCalled()

      fireEvent.keyDown(window, { key: '0', code: 'Digit0', metaKey: true })
      expect(firstImg.dataset['zoomed']).toBeUndefined()
      expect(appZoomListener).not.toHaveBeenCalled()

      fireEvent.keyDown(window, { key: '=', code: 'Equal', metaKey: true })
      expect(firstImg.dataset['zoomed']).toBe('true')

      fireEvent.keyDown(window, { key: 'ArrowRight' })
      expect(within(dialog).getByRole('img', { name: 'Whiteboard sketch' }).dataset['zoomed']).toBe(
        'true',
      )
      expect(within(dialog).getByText('1 / 2')).toBeTruthy()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Next image' }))
      const secondImg = within(dialog).getByRole('img', { name: 'detail.png' })
      expect(secondImg.dataset['zoomed']).toBeUndefined()
      expect(within(dialog).getByText('2 / 2')).toBeTruthy()
    } finally {
      window.removeEventListener('keydown', appZoomListener)
    }
  })

  it('moves through the images with arrow keys and buttons and stops at both ends', () => {
    const photoThree: PreviewImage = {
      ...photoTwo,
      src: 'data:image/png;base64,cccc',
      name: 'third.png',
      alt: 'Third',
    }
    render(<Harness images={[photoOne, photoTwo, photoThree]} />)
    const dialog = screen.getByRole('dialog')
    const nav = () =>
      within(dialog)
        .queryAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
        .filter((label) => label === 'Previous image' || label === 'Next image')

    expect(within(dialog).getByText('1 / 3')).toBeTruthy()
    expect(nav()).toEqual(['Next image'])
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(within(dialog).getByText('1 / 3')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(within(dialog).getByText('2 / 3')).toBeTruthy()
    expect(within(dialog).getByRole('img', { name: 'detail.png' })).toBeTruthy()
    expect(nav()).toEqual(['Previous image', 'Next image'])

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next image' }))
    expect(within(dialog).getByText('3 / 3')).toBeTruthy()
    expect(within(dialog).getByRole('img', { name: 'Third' })).toBeTruthy()
    expect(nav()).toEqual(['Previous image'])
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(within(dialog).getByText('3 / 3')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous image' }))
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(within(dialog).getByText('1 / 3')).toBeTruthy()
    expect(within(dialog).getByRole('img', { name: 'Whiteboard sketch' })).toBeTruthy()
  })

  it('shows no position or previous and next buttons for one image', () => {
    render(<Harness images={[photoOne]} />)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByText('1 / 1')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Next image' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Previous image' })).toBeNull()
  })

  it('skips zoom animation when prefers-reduced-motion is enabled', () => {
    const previous = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })

    try {
      render(<Harness images={[photoOne]} />)
      const img = screen.getByRole('img', { name: 'Whiteboard sketch' })
      setImageDimensions(img, 2000, 1600)

      fireEvent.doubleClick(img, { clientX: 500, clientY: 400 })
      expect(img.dataset['zoomed']).toBe('true')
      expect(img.dataset['animated']).toBeUndefined()
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: previous,
      })
    }
  })
})
