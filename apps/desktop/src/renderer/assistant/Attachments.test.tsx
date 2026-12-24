// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentInfo } from '../../shared/assistant'
import { artifactUrl } from '../../shared/artifacts'
import { filePreviewTargetFromRef } from '../../shared/file-preview'
import { listPanes } from '../workspace/splitTree'
import { getWorkspaceState } from '../workspace/workspaceStore'
import type { ArtifactVersions } from './artifactVersions'
import { AttachmentList } from './Attachments'
import { artifactOriginKey } from './artifactOrigins'
import { EMPTY_ARTIFACT_VERSIONS, ThreadContext } from './thread-context'
import { UiProvider } from './ui'

const EMPTY_THREAD_SERVICES = {
  actions: null,
  mentionMembers: [],
  mentionTeams: [],
  artifactVersions: EMPTY_ARTIFACT_VERSIONS,
  jumpTo: () => undefined,
  announce: () => undefined,
}

const panelCss = readFileSync(path.resolve(__dirname, 'panel.css'), 'utf8')
const tokensCss = readFileSync(path.resolve(__dirname, 'tokens.css'), 'utf8')

const transcriptImageFromContent: AttachmentInfo = {
  name: 'shot.png',
  mimeType: 'image/png',
  size: 12,
  url: 'data:image/png;base64,iVBORw0KGgo=',
  alt: 'Desk screenshot',
}

const transcriptImageFromMedia: AttachmentInfo = {
  name: 'shot.jpg',
  mimeType: 'image/jpeg',
  size: 99,
  url: 'https://example.com/shot.jpg',
}

const transcriptLocalImage: AttachmentInfo = {
  name: 'desk.png',
  mimeType: 'image/png',
  size: 40,
  url: 'data:image/png;base64,iVBORw0KGgo=',
  localPath: '/tmp/desk.png',
  alt: 'Local desk photo',
}

const sentServerImage: AttachmentInfo = {
  name: 'Screenshot 2026-11-18 at 7.33.20 PM.png',
  mimeType: 'image/png',
  size: 1_500_000,
  ref: `media://${'d'.repeat(64)}`,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'classify')
})

const png: AttachmentInfo = {
  name: 'board.png',
  mimeType: 'image/png',
  size: 2048,
  url: 'data:image/png;base64,iVBORw0KGgo=',
  alt: 'Board photo',
}

const zip: AttachmentInfo = {
  name: 'bundle.zip',
  mimeType: 'application/zip',
  size: 4096,
  localPath: '/tmp/bundle.zip',
}

function renderList(
  attachments: AttachmentInfo[],
  placement: 'inline' | 'above-bubble' = 'inline',
) {
  render(<AttachmentList attachments={attachments} label="Attachments" placement={placement} />, {
    wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider>,
  })
}

describe('AttachmentList', () => {
  it('renders image thumbnails and typed file cards together', () => {
    renderList([png, zip])
    expect(screen.getByRole('button', { name: 'Open board.png' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Board photo' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open bundle.zip' })).toBeTruthy()
    expect(screen.getByText('4 KB')).toBeTruthy()
    expect(screen.queryByText('board.png')).toBeNull()
    expect(document.querySelector('.attachment-thumb-meta')).toBeNull()
  })

  it('opens a photo-only lightbox with close button and actions in the context menu', async () => {
    renderList([png])
    fireEvent.click(screen.getByRole('button', { name: 'Open board.png' }))
    const dialog = screen.getByRole('dialog')
    const img = within(dialog).getByRole('img', { name: 'Board photo' })
    expect(dialog.querySelector('.lightbox-toolbar')).toBeNull()
    expect(dialog.querySelector('.lightbox-caption')).toBeNull()
    fireEvent.contextMenu(img)
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Save image as…')).toBeTruthy()
    expect(within(menu).getByText('Copy image')).toBeTruthy()
    expect(within(menu).getByText('Details')).toBeTruthy()
    expect(within(menu).getByText('board.png')).toBeTruthy()
    fireEvent.keyDown(menu, { key: 'Escape' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('falls back to a chip when the thumbnail fails to load', () => {
    renderList([png])
    fireEvent.error(screen.getByRole('img', { name: 'Board photo' }))
    expect(screen.queryByRole('img', { name: 'Board photo' })).toBeNull()
    expect(screen.getByText('board.png')).toBeTruthy()
  })

  it('shows a sent Classify Server image as a thumbnail read through main', async () => {
    const thumbnail = vi.fn(async () => ({
      ok: true as const,
      url: 'data:image/png;base64,iVBORw0KGgo=',
      width: 144,
      height: 90,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { open: vi.fn(), reveal: vi.fn(), thumbnail, pathForFile: () => null } },
    })

    renderList([sentServerImage], 'above-bubble')
    expect(
      await screen.findByRole('img', { name: 'Screenshot 2026-11-18 at 7.33.20 PM.png' }),
    ).toBeTruthy()
    expect(thumbnail).toHaveBeenCalledWith(sentServerImage.ref, 400)

    fireEvent.click(
      screen.getByRole('button', { name: 'Open Screenshot 2026-11-18 at 7.33.20 PM.png' }),
    )
    expect(within(screen.getByRole('dialog')).getByRole('img')).toBeTruthy()
    expect(thumbnail).toHaveBeenCalledWith(sentServerImage.ref, 2048)
  })

  it('asks main for a cover source three times the 2x thumbnail edge for inline attachments', async () => {
    const thumbnail = vi.fn(async () => ({
      ok: true as const,
      url: 'data:image/png;base64,iVBORw0KGgo=',
      width: 144,
      height: 90,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { open: vi.fn(), reveal: vi.fn(), thumbnail, pathForFile: () => null } },
    })

    renderList([sentServerImage], 'inline')
    expect(
      await screen.findByRole('img', { name: 'Screenshot 2026-11-18 at 7.33.20 PM.png' }),
    ).toBeTruthy()
    expect(thumbnail).toHaveBeenCalledWith(sentServerImage.ref, 432)
  })

  it('loads a message image thumbnail only when its card enters the thread viewport', async () => {
    const observers: {
      callback: IntersectionObserverCallback
      elements: Element[]
      options?: IntersectionObserverInit
    }[] = []
    class FakeIntersectionObserver {
      readonly elements: Element[] = []
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        observers.push({ callback, elements: this.elements, options })
      }
      observe(element: Element) {
        this.elements.push(element)
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return []
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    const thumbnail = vi.fn(async () => ({
      ok: true as const,
      url: 'data:image/png;base64,iVBORw0KGgo=',
      width: 400,
      height: 225,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { open: vi.fn(), reveal: vi.fn(), thumbnail, pathForFile: () => null } },
    })
    renderList(
      [
        { name: 'one.png', mimeType: 'image/png', size: 10, localPath: '/tmp/one.png' },
        { name: 'two.png', mimeType: 'image/png', size: 10, localPath: '/tmp/two.png' },
      ],
      'above-bubble',
    )
    expect(thumbnail).not.toHaveBeenCalled()
    const cards = document.querySelectorAll('.attachment-thumb')
    expect(cards).toHaveLength(2)
    expect(observers).toHaveLength(2)
    const firstCard = cards[0]
    const observer = observers.find((entry) => entry.elements[0] === firstCard)
    if (!firstCard || !observer) throw new Error('missing observer for the first card')
    expect(observer.options).toMatchObject({ root: null, rootMargin: '300px 0px' })
    act(() => {
      observer.callback(
        [{ target: firstCard, isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
    })
    expect(await screen.findByRole('img', { name: 'one.png' })).toBeTruthy()
    expect(thumbnail).toHaveBeenCalledTimes(1)
    expect(thumbnail).toHaveBeenCalledWith('/tmp/one.png', 400)
    expect(screen.queryByRole('img', { name: 'two.png' })).toBeNull()
  })

  it('draws a message thumbnail main already sized without fetching it again', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('unexpected fetch')
    })
    const decodeMock = vi.fn(async () => {
      throw new Error('unexpected decode')
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('createImageBitmap', decodeMock)
    const thumbnail = vi.fn(async () => ({
      ok: true as const,
      url: 'data:image/png;base64,iVBORw0KGgo=',
      width: 400,
      height: 225,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { open: vi.fn(), reveal: vi.fn(), thumbnail, pathForFile: () => null } },
    })
    renderList(
      [{ name: 'one.png', mimeType: 'image/png', size: 10, localPath: '/tmp/one.png' }],
      'above-bubble',
    )
    expect(await screen.findByRole('img', { name: 'one.png' })).toBeTruthy()
    expect(thumbnail).toHaveBeenCalledWith('/tmp/one.png', 400)
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled())
    expect(decodeMock).not.toHaveBeenCalled()
  })

  it('keeps a sent Classify Server image as a chip when main cannot read it', async () => {
    const thumbnail = vi.fn(async () => ({ ok: false as const, error: 'File not found.' }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { open: vi.fn(), reveal: vi.fn(), thumbnail, pathForFile: () => null } },
    })

    renderList([sentServerImage], 'above-bubble')
    expect(
      await screen.findByText('Screenshot 2026-11-18 at 7.33.20 PM.png', {
        selector: '.attachment-chip .attachment-name',
      }),
    ).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('opens a file the bot sent through Classify Server in a pane and offers Save', () => {
    const open = vi.fn(async () => ({ ok: true as const }))
    const save = vi.fn(async () => ({ ok: true as const }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        localFiles: { open, save, reveal: vi.fn(), thumbnail: vi.fn(), pathForFile: () => null },
      },
    })
    const report = {
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 0,
      ref: `media://${'e'.repeat(64)}`,
    }

    renderList([report])
    fireEvent.click(screen.getByRole('button', { name: 'Open report.pdf' }))
    expect(open).not.toHaveBeenCalled()
    const shown = listPanes(getWorkspaceState().tree).find(
      (pane) => filePreviewTargetFromRef(pane.ref)?.mediaId === 'e'.repeat(64),
    )
    expect(shown?.kind).toBe('artifact')
    expect(filePreviewTargetFromRef(shown?.ref ?? null)).toEqual({
      mediaId: 'e'.repeat(64),
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 0,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save report.pdf' }))
    expect(save).toHaveBeenCalledWith(report.ref, 'report.pdf')
    expect(screen.queryByRole('button', { name: 'Reveal report.pdf in folder' })).toBeNull()
  })

  it('saves an image the bot sent at full size from Classify Server', async () => {
    const save = vi.fn(async () => ({ ok: true as const }))
    const thumbnail = vi.fn(async () => ({
      ok: true as const,
      url: 'data:image/png;base64,iVBORw0KGgo=',
      width: 144,
      height: 144,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        localFiles: { open: vi.fn(), save, reveal: vi.fn(), thumbnail, pathForFile: () => null },
      },
    })
    const avatar = {
      name: 'avatar-01.png',
      mimeType: 'image/png',
      size: 8605,
      ref: `media://${'f'.repeat(64)}`,
      alt: 'avatar-01.png',
    }

    renderList([avatar], 'above-bubble')
    expect(await screen.findByRole('img', { name: 'avatar-01.png' })).toBeTruthy()
    const [saveButton] = screen.getAllByRole('button', { name: 'Save as…' })
    if (saveButton) fireEvent.click(saveButton)
    expect(save).toHaveBeenCalledWith(avatar.ref, 'avatar-01.png')
  })

  it('opens local files through main and offers reveal in folder', async () => {
    const open = vi.fn(async () => ({ ok: true as const }))
    const reveal = vi.fn(async () => true)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        localFiles: {
          open,
          reveal,
          thumbnail: vi.fn(async () => ({ ok: false as const, error: 'n/a' })),
          pathForFile: () => null,
        },
      },
    })

    renderList([zip])
    fireEvent.click(screen.getByRole('button', { name: 'Open bundle.zip' }))
    expect(open).toHaveBeenCalledWith('/tmp/bundle.zip', 'bundle.zip')

    fireEvent.click(screen.getByRole('button', { name: 'Reveal bundle.zip in folder' }))
    expect(reveal).toHaveBeenCalledWith('/tmp/bundle.zip', 'bundle.zip')
  })

  it('renders inline thumbnails from real-shaped server user transcript rows', () => {
    renderList([transcriptImageFromContent])
    expect(screen.getByRole('img', { name: 'Desk screenshot' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open shot.png' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('renders http media from transcript fixtures inline', () => {
    renderList([transcriptImageFromMedia])
    expect(screen.getByRole('img', { name: 'shot.jpg' })).toBeTruthy()
  })

  it('moves between images with arrow keys in the lightbox', () => {
    renderList([
      png,
      {
        name: 'second.png',
        mimeType: 'image/png',
        size: 512,
        url: 'data:image/png;base64,bbbb',
        alt: 'Second',
      },
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Open board.png' }))
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByText('2 / 2')).toBeTruthy()
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'Second' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })

  it('draws several message images as one group, two or three across', () => {
    const shots = (count: number): AttachmentInfo[] =>
      Array.from({ length: count }, (_, index) => ({
        ...png,
        name: `shot-${String(index + 1)}.png`,
        alt: `Shot ${String(index + 1)}`,
      }))
    for (const [count, columns] of [
      [2, '2'],
      [3, '3'],
      [4, '2'],
      [5, '3'],
    ] as const) {
      renderList(shots(count), 'above-bubble')
      const list = screen.getByRole('list', { name: 'Attachments' })
      expect(list.dataset['columns'], `${String(count)} images`).toBe(columns)
      expect(within(list).getAllByRole('img')).toHaveLength(count)
      cleanup()
    }
    renderList(shots(1), 'above-bubble')
    expect(screen.getByRole('list', { name: 'Attachments' }).dataset['columns']).toBeUndefined()
    cleanup()
    renderList(shots(3))
    expect(screen.getByRole('list', { name: 'Attachments' }).dataset['columns']).toBeUndefined()

    const group = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const match = new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(panelCss)
      expect(match, `missing CSS rule for ${selector}`).toBeTruthy()
      return match?.[1] ?? ''
    }
    expect(group('.message-images[data-columns]')).toMatch(/display:\s*grid/)
    expect(group(".message-images[data-columns='2']")).toMatch(/repeat\(2,/)
    expect(group(".message-images[data-columns='3']")).toMatch(/repeat\(3,/)
  })

  it('opens the image that was clicked when an earlier image in the message cannot be drawn', () => {
    renderList(
      [
        { name: 'gone.png', mimeType: 'image/png', size: 10, localPath: '/tmp/gone.png' },
        { ...png, name: 'second.png', alt: 'Second' },
      ],
      'above-bubble',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open second.png' }))
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'Second' })).toBeTruthy()
  })

  it('places a single message image in the thumbnail row and opens the lightbox', () => {
    renderList([transcriptLocalImage], 'above-bubble')
    const list = screen.getByRole('list', { name: 'Attachments' })
    expect(list.className).toContain('message-images')

    fireEvent.click(screen.getByRole('button', { name: 'Open desk.png' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('places several message thumbnails in one wrapping list with corner actions', () => {
    renderList([png, transcriptImageFromMedia, transcriptLocalImage], 'above-bubble')
    const grid = screen.getByRole('list', { name: 'Attachments' })
    expect(grid.className).toContain('message-images')
    expect(within(grid).getAllByRole('img')).toHaveLength(3)

    const actionGroups = within(grid).getAllByRole('group')
    expect(actionGroups).toHaveLength(3)
    for (const group of actionGroups) {
      expect(group.className).toContain('attachment-thumb-actions')
      expect(group.parentElement?.className).toBe('attachment-thumb-frame')
    }
    expect(screen.getAllByRole('button', { name: 'Copy image' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'Save as…' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'Open in default app' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Reveal file' })).toHaveLength(1)
  })

  it('opens the image actions from a message thumbnail', async () => {
    renderList([transcriptLocalImage], 'above-bubble')
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Copy image')).toBeTruthy()
    expect(within(menu).getByText('Save image as…')).toBeTruthy()
    expect(within(menu).getByText('Open in default app')).toBeTruthy()
    expect(within(menu).getByText('Reveal file')).toBeTruthy()
  })

  it('styles message images as square previews larger than composer chips, with corner actions', () => {
    const rule = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const match = new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(panelCss)
      expect(match, `missing CSS rule for ${selector}`).toBeTruthy()
      return match?.[1] ?? ''
    }

    const messageImages = rule('.message-images')
    expect(messageImages).toMatch(/display:\s*flex/)
    expect(messageImages).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(".message[data-role='user'] .message-images")).toMatch(
      /justify-content:\s*flex-end/,
    )
    const messageThumb = rule('.message-images .attachment-thumb')
    expect(messageThumb).toMatch(/container-type:\s*inline-size/)
    expect(messageThumb).toMatch(/width:\s*var\(--size-image-chat\)/)
    expect(messageThumb).toMatch(/max-width:\s*100%/)
    expect(rule('.attachment-thumb')).toMatch(/width:\s*var\(--size-thumb\)/)
    expect(rule('.attachment-thumb-button')).toMatch(/aspect-ratio:\s*1;/)
    expect(rule('.message-images .attachment-thumb-button')).toMatch(
      /border-radius:\s*var\(--radius-lg\)/,
    )
    expect(rule('.attachment-thumb-image')).toMatch(/object-fit:\s*cover/)

    const actions = rule('.attachment-thumb-actions')
    expect(actions).toMatch(/position:\s*absolute/)
    expect(actions).toMatch(/top:\s*var\(--space-1-5\)/)
    expect(actions).toMatch(/right:\s*var\(--space-1-5\)/)
    expect(actions).not.toMatch(/\bleft:/)
    expect(actions).toMatch(/flex-wrap:\s*nowrap/)

    const actionButton = rule('.attachment-thumb-actions .icon-button.attachment-thumb-action')
    expect(actionButton).toMatch(/width:\s*var\(--size-step-icon\)/)
    expect(actionButton).toMatch(/height:\s*var\(--size-step-icon\)/)

    expect(tokensCss).toMatch(/--size-thumb:\s*72px/)
    expect(tokensCss).toMatch(/--size-image-chat:\s*200px/)
    expect(panelCss).toMatch(/@container\s*\(max-width:\s*210px\)/)
  })

  it('offers Reveal file and Open in default app for local transcript images', () => {
    const open = vi.fn(async () => ({ ok: true as const }))
    const reveal = vi.fn(async () => true)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        localFiles: {
          open,
          reveal,
          thumbnail: vi.fn(async () => ({ ok: false as const, error: 'n/a' })),
          pathForFile: () => null,
        },
      },
    })

    renderList([transcriptLocalImage], 'above-bubble')
    fireEvent.click(screen.getByRole('button', { name: 'Open in default app' }))
    expect(open).toHaveBeenCalledWith('/tmp/desk.png', 'desk.png')
    fireEvent.click(screen.getByRole('button', { name: 'Reveal file' }))
    expect(reveal).toHaveBeenCalledWith('/tmp/desk.png', 'desk.png')
  })

  it('opens the image action menu from the context menu', async () => {
    renderList([png], 'above-bubble')
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Open board.png' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Copy image')).toBeTruthy()
    expect(within(menu).getByText('Save image as…')).toBeTruthy()
  })

  it('right-clicking the lightbox image offers Copy image and Save image as…', async () => {
    const writeImage = vi.fn(async (_source: unknown) => undefined)
    const writeText = vi.fn(async (_text: string) => undefined)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { clipboard: { writeImage, writeText, readText: vi.fn() } },
    })
    renderList([png])
    fireEvent.click(screen.getByRole('button', { name: 'Open board.png' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.contextMenu(within(dialog).getByRole('img', { name: 'Board photo' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Save image as…')).toBeTruthy()
    fireEvent.click(within(menu).getByText('Copy image'))
    await vi.waitFor(() => expect(writeImage).toHaveBeenCalledTimes(1))
    expect(writeImage.mock.lastCall?.[0]).toHaveProperty('bytes')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies the image, not the file name, from the lightbox context menu', async () => {
    const writeImage = vi.fn(async (_source: unknown) => undefined)
    const writeText = vi.fn(async (_text: string) => undefined)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { clipboard: { writeImage, writeText, readText: vi.fn() } },
    })
    renderList([png])
    fireEvent.click(screen.getByRole('button', { name: 'Open board.png' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.contextMenu(within(dialog).getByRole('img', { name: 'Board photo' }))
    const menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByText('Copy image'))
    await vi.waitFor(() => expect(writeImage).toHaveBeenCalledTimes(1))
    expect(writeText).not.toHaveBeenCalledWith('board.png')
  })

  it('exposes Open and Show in folder in the lightbox context menu for local files', async () => {
    const open = vi.fn(async () => ({ ok: true as const }))
    const reveal = vi.fn(async () => true)
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        platform: 'linux',
        localFiles: {
          open,
          reveal,
          thumbnail: vi.fn(async () => ({ ok: false as const, error: 'n/a' })),
          pathForFile: () => null,
        },
      },
    })

    renderList([transcriptLocalImage], 'above-bubble')
    fireEvent.click(screen.getByRole('button', { name: 'Open desk.png' }))
    const dialog = screen.getByRole('dialog')
    const img = within(dialog).getByRole('img', { name: 'Local desk photo' })

    fireEvent.contextMenu(img)
    const openMenu = await screen.findByRole('menu')
    fireEvent.click(within(openMenu).getByText('Open in default app'))
    expect(open).toHaveBeenCalledWith('/tmp/desk.png', 'desk.png')

    fireEvent.contextMenu(img)
    const revealMenu = await screen.findByRole('menu')
    fireEvent.click(within(revealMenu).getByText('Show in folder'))
    expect(reveal).toHaveBeenCalledWith('/tmp/desk.png', 'desk.png')
  })
})

describe('an HTML attachment', () => {
  const page: AttachmentInfo = {
    name: 'budget.html',
    mimeType: 'text/html',
    size: 2048,
    ref: `maru-media:${'d'.repeat(64)}`,
  }

  it('draws a page card in a message and opens it beside the conversation', async () => {
    const { serverMediaRef } = await import('../../shared/local-files')
    const store = await import('../workspace/workspaceStore')
    const open = vi.spyOn(store, 'openArtifactVersion').mockImplementation(() => undefined)
    const attachment = { ...page, ref: serverMediaRef('d'.repeat(64)) }
    render(
      <UiProvider container={null}>
        <AttachmentList attachments={[attachment]} label="Attachments" />
      </UiProvider>,
    )
    expect(screen.getByText('budget')).toBeTruthy()
    expect(screen.getByText(/^Page/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open budget' }))
    expect(open).toHaveBeenCalledWith(`maru-artifact://${'d'.repeat(64)}/`, [], { name: 'budget' })
    open.mockRestore()
  })

  it('records which conversation opened the page, so its errors can go back there', async () => {
    const { serverMediaRef } = await import('../../shared/local-files')
    const store = await import('../workspace/workspaceStore')
    const open = vi.spyOn(store, 'openArtifactVersion').mockImplementation(() => undefined)
    const { ArtifactOriginContext } = await import('./artifactOrigins')
    const attachment = { ...page, ref: serverMediaRef('d'.repeat(64)) }
    render(
      <UiProvider container={null}>
        <ArtifactOriginContext.Provider value="chat:agent:research:main">
          <AttachmentList attachments={[attachment]} label="Attachments" />
        </ArtifactOriginContext.Provider>
      </UiProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open budget' }))
    expect(artifactOriginKey(`maru-artifact://${'d'.repeat(64)}/`)).toBe('chat:agent:research:main')
    open.mockRestore()
  })

  it('shows the version of a page and opens a sibling version in the same pane', async () => {
    const { serverMediaRef } = await import('../../shared/local-files')
    const store = await import('../workspace/workspaceStore')
    const open = vi.spyOn(store, 'openArtifactVersion').mockImplementation(() => undefined)
    const ids = ['1', '2', '3'].map((digit) => digit.repeat(64))
    const attachments = ids.map((id) => ({
      ...page,
      name: 'page.html',
      ref: serverMediaRef(id),
    }))
    const first = artifactUrl(ids[0] ?? '')
    const third = artifactUrl(ids[2] ?? '')
    const versions: ArtifactVersions = new Map([
      [ids[0] ?? '', { index: 1, total: 3, isLatest: false, siblingUrls: [third] }],
      [ids[1] ?? '', { index: 2, total: 3, isLatest: false, siblingUrls: [first, third] }],
      [ids[2] ?? '', { index: 3, total: 3, isLatest: true, siblingUrls: [first] }],
    ])

    render(
      <UiProvider container={null}>
        <ThreadContext.Provider value={{ ...EMPTY_THREAD_SERVICES, artifactVersions: versions }}>
          <AttachmentList attachments={attachments.slice(0, 1)} label="Attachments" />
          <AttachmentList attachments={attachments.slice(2)} label="Attachments" />
        </ThreadContext.Provider>
      </UiProvider>,
    )
    expect(screen.getByText('Version 1 of 3 · Page · 2 KB')).toBeTruthy()
    expect(screen.getByText('Version 3 of 3 · Latest · Page · 2 KB')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Open page' })[1] as HTMLElement)
    expect(open).toHaveBeenCalledWith(third, [first], { name: 'page' })
    open.mockRestore()
  })

  it('shows no version text for a single page', () => {
    const attachment = { ...page, ref: `maru-media:${'d'.repeat(64)}` }
    render(
      <UiProvider container={null}>
        <AttachmentList attachments={[attachment]} label="Attachments" />
      </UiProvider>,
    )
    expect(screen.queryByText(/Version /)).toBeNull()
  })

  it('stays a plain file in the composer, and when the file is not on a Classify Server', () => {
    render(
      <UiProvider container={null}>
        <AttachmentList
          attachments={[{ ...page, ref: undefined }]}
          label="Attachments"
          removable
          onRemove={() => undefined}
        />
      </UiProvider>,
    )
    expect(screen.queryByRole('button', { name: 'Open budget' })).toBeNull()
    expect(screen.getByText('budget.html')).toBeTruthy()
  })
})

describe('a Markdown attachment', () => {
  it('draws a Markdown card that opens the rendered page', async () => {
    const { serverMediaRef } = await import('../../shared/local-files')
    const store = await import('../workspace/workspaceStore')
    const open = vi.spyOn(store, 'openArtifactVersion').mockImplementation(() => undefined)
    const file: AttachmentInfo = {
      name: 'release-notes.md',
      mimeType: 'text/markdown',
      size: 1024,
      ref: serverMediaRef('a'.repeat(64)),
    }

    renderList([file])
    expect(screen.getByText('release-notes')).toBeTruthy()
    expect(screen.getByText(/^Markdown/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open release-notes' }))
    expect(open).toHaveBeenCalledWith(`maru-artifact://${'a'.repeat(64)}/markdown`, [], {
      name: 'release-notes',
    })
    open.mockRestore()
  })

  it('opens a document a bot sent in the artifact pane and saves that message', async () => {
    const { serverMediaRef } = await import('../../shared/local-files')
    const commands = await import('../artifacts/commands')
    const saving = await import('./saveArtifact')
    const open = vi.spyOn(commands, 'openDocumentTab').mockReturnValue('pane-1')
    const save = vi.spyOn(saving, 'saveArtifactDownload').mockResolvedValue({ ok: true })
    const mediaId = 'b'.repeat(64)
    const versions: ArtifactVersions = new Map([
      [
        mediaId,
        {
          index: 2,
          total: 2,
          isLatest: true,
          siblingUrls: [`maru-artifact://${'c'.repeat(64)}/markdown`],
        },
      ],
    ])
    const file: AttachmentInfo = {
      name: '계획.md',
      mimeType: 'text/markdown',
      size: 12,
      ref: serverMediaRef(mediaId),
      document: 'doc-1',
    }

    render(
      <UiProvider container={null}>
        <ThreadContext.Provider value={{ ...EMPTY_THREAD_SERVICES, artifactVersions: versions }}>
          <AttachmentList attachments={[file]} label="Attachments" />
        </ThreadContext.Provider>
      </UiProvider>,
    )
    expect(screen.getByText(/^Document/)).toBeTruthy()
    expect(screen.queryByText(/Version /)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open 계획' }))
    expect(open).toHaveBeenCalledWith('doc-1')
    fireEvent.click(screen.getByRole('button', { name: 'Save 계획.md' }))
    expect(save).toHaveBeenCalledWith(mediaId, '계획.md', expect.any(String))
    open.mockRestore()
    save.mockRestore()
  })
})

describe('an SVG attachment', () => {
  it('keeps its preview and opens the drawing beside the conversation', async () => {
    const { serverMediaRef } = await import('../../shared/local-files')
    const store = await import('../workspace/workspaceStore')
    const open = vi.spyOn(store, 'openUrlInPane').mockImplementation(() => undefined)
    const thumbnail = vi.fn(async () => ({
      ok: true as const,
      url: 'data:image/svg+xml;base64,PHN2Zy8+',
      width: 144,
      height: 144,
    }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { localFiles: { open: vi.fn(), reveal: vi.fn(), thumbnail, pathForFile: () => null } },
    })
    const drawing: AttachmentInfo = {
      name: 'chart.svg',
      mimeType: 'image/svg+xml',
      size: 512,
      ref: serverMediaRef('c'.repeat(64)),
    }

    renderList([drawing], 'above-bubble')
    expect(await screen.findByRole('img', { name: 'chart.svg' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open drawing' }))
    expect(open).toHaveBeenCalledWith(`maru-artifact://${'c'.repeat(64)}/svg`, { name: 'chart' })
    open.mockRestore()
  })
})
