// @vitest-environment jsdom
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MediaApi } from '../../shared/media-size'
import { MediaSizeSettings } from './MediaSizeSettings'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
})

function install(media: MediaApi | undefined): void {
  Object.defineProperty(window, 'classify', {
    value: { media },
    configurable: true,
    writable: true,
  })
}

describe('MediaSizeSettings', () => {
  it('shows the total from the server', async () => {
    install({
      size: vi.fn().mockResolvedValue({ ok: true, size: { files: 3, bytes: 5 * 1024 ** 3 } }),
    })
    render(<MediaSizeSettings />)
    await waitFor(() => expect(screen.getByText('5.00 GiB in 3 files')).toBeTruthy())
  })

  it('says so when nothing is stored', async () => {
    install({ size: vi.fn().mockResolvedValue({ ok: true, size: { files: 0, bytes: 0 } }) })
    render(<MediaSizeSettings />)
    await waitFor(() => expect(screen.getByText('No stored media.')).toBeTruthy())
  })

  it('shows a failure', async () => {
    install({ size: vi.fn().mockResolvedValue({ ok: false }) })
    render(<MediaSizeSettings />)
    await waitFor(() =>
      expect(screen.getByText('Could not read the media size from Classify Server.')).toBeTruthy(),
    )
  })

  it('renders nothing without the bridge', () => {
    install(undefined)
    const { container } = render(<MediaSizeSettings />)
    expect(container.textContent).toBe('')
  })
})
