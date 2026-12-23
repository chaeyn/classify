/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UiProvider } from '../assistant/ui'
import { ArtifactControls } from './ArtifactControls'

const ID = 'a'.repeat(64)
const PREVIEW = `maru-artifact://${ID}/`
const SOURCE = `maru-artifact://${ID}/source`

type Bridge = {
  artifacts: {
    readText: (id: string) => Promise<unknown>
    saveFolder?: (
      id: string,
      name: string,
    ) => Promise<{ ok: boolean; skipped?: boolean; error?: string }>
  }
  localFiles: { save: (path: string, name: string) => Promise<unknown> }
  clipboard: { writeText: (text: string) => Promise<void> }
}

function stubBridge(overrides: Partial<Bridge> = {}): Bridge {
  const bridge: Bridge = {
    artifacts: { readText: vi.fn(async () => ({ ok: true, text: '<h1>A</h1>' })) },
    localFiles: { save: vi.fn(async () => ({ ok: true })) },
    clipboard: { writeText: vi.fn(async () => undefined) },
    ...overrides,
  }
  Object.assign(window, { classify: bridge })
  return bridge
}

function renderControls(
  props: Partial<{ url: string; title: string; onNavigate: () => void }> = {},
) {
  const onNavigate = props.onNavigate ?? vi.fn()
  const view = render(
    <UiProvider container={document.body}>
      <ArtifactControls
        url={props.url ?? PREVIEW}
        title={props.title ?? 'Quarterly chart'}
        onNavigate={onNavigate}
      />
    </UiProvider>,
  )
  return { ...view, onNavigate }
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => undefined) },
  })
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ArtifactControls', () => {
  it('shows Preview, Source, Copy, and Save', () => {
    stubBridge()
    renderControls()
    expect(screen.getByLabelText('Preview').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('Source').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByLabelText('Copy source')).toBeTruthy()
    expect(screen.getByLabelText('Save…')).toBeTruthy()
  })

  it('navigates to the source page and back', () => {
    stubBridge()
    const { onNavigate } = renderControls()
    fireEvent.click(screen.getByLabelText('Source'))
    expect(onNavigate).toHaveBeenCalledWith(SOURCE)

    cleanup()
    const again = renderControls({ url: SOURCE, onNavigate })
    expect(again.onNavigate).not.toHaveBeenCalledWith(PREVIEW)
    expect(screen.getByLabelText('Source').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByLabelText('Preview'))
    expect(again.onNavigate).toHaveBeenCalledWith(PREVIEW)
  })

  it('goes back from the source of a Markdown document to the document, never to the raw file', () => {
    stubBridge()
    const markdown = `maru-artifact://${ID}/markdown`
    const first = renderControls({ url: markdown })
    fireEvent.click(screen.getByLabelText('Source'))
    expect(first.onNavigate).toHaveBeenCalledWith(`${SOURCE}?view=%2Fmarkdown`)

    cleanup()
    const second = renderControls({ url: `${SOURCE}?view=%2Fmarkdown` })
    fireEvent.click(screen.getByLabelText('Preview'))
    expect(second.onNavigate).toHaveBeenCalledWith(markdown)
  })

  it('saves a Markdown document and a drawing under their own extensions', async () => {
    const bridge = stubBridge()
    renderControls({ url: `maru-artifact://${ID}/markdown`, title: 'Notes' })
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(bridge.localFiles.save).toHaveBeenLastCalledWith(`media://${ID}`, 'Notes.md')

    cleanup()
    renderControls({ url: `${SOURCE}?view=%2Fsvg`, title: 'Logo' })
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(bridge.localFiles.save).toHaveBeenLastCalledWith(`media://${ID}`, 'Logo.svg')
  })

  it('copies the stored text and says Copied for a moment', async () => {
    vi.useFakeTimers()
    const bridge = stubBridge()
    renderControls()
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Copy source'))
    })
    expect(bridge.artifacts.readText).toHaveBeenCalledWith(ID)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('<h1>A</h1>')
    expect(screen.getByRole('status').textContent).toBe('Copied')
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the error when the text cannot be read', async () => {
    stubBridge({
      artifacts: {
        readText: vi.fn(async () => ({ ok: false, error: 'This file is too large to copy.' })),
      },
    })
    renderControls()
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Copy source'))
    })
    expect(screen.getByRole('alert').textContent).toBe('This file is too large to copy.')
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('saves the stored file under the page title', async () => {
    const bridge = stubBridge()
    renderControls()
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(bridge.localFiles.save).toHaveBeenCalledWith(`media://${ID}`, 'Quarterly chart.html')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names a saved page after its title, without path characters', async () => {
    const bridge = stubBridge()
    renderControls({ title: 'a/b:c*?' })
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(bridge.localFiles.save).toHaveBeenCalledWith(`media://${ID}`, 'abc.html')
  })

  it('saves a folder as a zip and leaves the single file alone', async () => {
    const saveFolder = vi.fn(async () => ({ ok: true }))
    const bridge = stubBridge({
      artifacts: {
        readText: vi.fn(async () => ({ ok: true, text: '' })),
        saveFolder,
      },
    })
    renderControls({ title: 'Board' })
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(saveFolder).toHaveBeenCalledWith(ID, 'Board.zip')
    expect(bridge.localFiles.save).not.toHaveBeenCalled()
  })

  it('saves the single file when the page is not a folder', async () => {
    const bridge = stubBridge({
      artifacts: {
        readText: vi.fn(async () => ({ ok: true, text: '' })),
        saveFolder: vi.fn(async () => ({ ok: false, skipped: true })),
      },
    })
    renderControls()
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(bridge.localFiles.save).toHaveBeenCalledWith(`media://${ID}`, 'Quarterly chart.html')
  })

  it('shows an error when the folder cannot be saved', async () => {
    const bridge = stubBridge({
      artifacts: {
        readText: vi.fn(async () => ({ ok: true, text: '' })),
        saveFolder: vi.fn(async () => ({ ok: false, error: 'Disk full.' })),
      },
    })
    renderControls()
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(screen.getByRole('alert').textContent).toBe('Disk full.')
    expect(bridge.localFiles.save).not.toHaveBeenCalled()
  })

  it('falls back to page.html when the title has no usable characters', async () => {
    const bridge = stubBridge()
    renderControls({ title: '   ' })
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save…'))
    })
    expect(bridge.localFiles.save).toHaveBeenCalledWith(`media://${ID}`, 'page.html')
  })
})
