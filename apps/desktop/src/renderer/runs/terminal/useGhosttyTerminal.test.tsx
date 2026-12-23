// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listToasts, resetToasts } from '../../assistant/toasts'
import type { TerminalDropInput, TerminalDropResult } from '../../../shared/terminal-drop'
import type { TerminalTransport } from './transport'
import { useGhosttyTerminal } from './useGhosttyTerminal'
import { TerminalZoomContext } from './zoomContext'

let keyHandler: ((event: KeyboardEvent) => boolean) | null = null
const openSpy = vi.fn()
const optionsSpy = vi.fn()
const pasteSpy = vi.fn()
const attachKeyHandlerSpy = vi.fn((fn: (event: KeyboardEvent) => boolean) => {
  keyHandler = fn
})

vi.mock('ghostty-web', () => ({
  Ghostty: { load: async () => ({}) },
  FitAddon: class {
    fit() {}
  },
  Terminal: class {
    constructor(options: unknown) {
      optionsSpy(options)
    }
    cols = 80
    rows = 24
    options = { disableStdin: false }
    buffer = { active: { viewportY: 0, length: 0, getLine: () => null } }
    loadAddon() {}
    open(container: HTMLElement) {
      openSpy(container)
    }
    attachCustomKeyEventHandler(fn: (event: KeyboardEvent) => boolean) {
      attachKeyHandlerSpy(fn)
    }
    attachCustomWheelEventHandler() {}
    onData() {
      return { dispose: () => undefined }
    }
    onResize() {
      return { dispose: () => undefined }
    }
    write() {}
    dispose() {}
    getScrollbackLength() {
      return 0
    }
    scrollToLine() {}
    select() {}
    clearSelection() {}
    focus() {}
    paste(data: string) {
      pasteSpy(data)
    }
  },
}))

vi.mock('./httpLinkProvider', () => ({
  installTerminalHttpLinks: () => () => undefined,
}))

const APPEARANCE = {
  fontSize: 13,
  fontFamily: 'monospace',
  theme: { background: '#171717' },
  reducedMotion: true,
}

vi.mock('./appearance', () => ({
  useTerminalAppearance: () => APPEARANCE,
}))

function Screen({ mount }: { mount: (el: HTMLDivElement | null) => void }) {
  return <div ref={mount} />
}

function Host({ transport }: { transport: TerminalTransport }) {
  const { mount } = useGhosttyTerminal(transport, { screenReader: false })
  return <Screen mount={mount} />
}

function DropHost({ transport }: { transport: TerminalTransport }) {
  const { mount, dropStatus } = useGhosttyTerminal(transport, { screenReader: false })
  return (
    <div>
      <div ref={mount} />
      <p>{dropStatus ?? ''}</p>
    </div>
  )
}

function makeTransport(
  attach: TerminalTransport['attach'],
  placeDrop: TerminalTransport['placeDrop'] = async () => ({ ok: true, text: '/srv/note.txt' }),
): TerminalTransport {
  return {
    attach,
    detach: vi.fn(),
    input: vi.fn(),
    resize: vi.fn(),
    scroll: vi.fn(),
    onData: () => () => undefined,
    onStatus: () => () => undefined,
    copy: vi.fn(),
    readClipboard: async () => '',
    placeDrop,
  }
}

function clipboardEvent(type: 'paste' | 'drop', data: object): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data })
  return event
}

beforeEach(() => {
  keyHandler = null
  openSpy.mockClear()
  optionsSpy.mockClear()
  pasteSpy.mockClear()
  attachKeyHandlerSpy.mockClear()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  resetToasts()
  vi.unstubAllGlobals()
  delete (window as { classify?: unknown }).classify
})

async function liveContainer(transport: TerminalTransport): Promise<HTMLElement> {
  ;(window as unknown as { classify: unknown }).classify = {
    platform: 'darwin',
    localFiles: { pathForFile: () => null },
  }
  render(<DropHost transport={transport} />)
  await vi.waitFor(() => {
    expect(
      keyHandler?.(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', metaKey: true })),
    ).toBe(false)
  })
  return openSpy.mock.calls[0]?.[0] as HTMLElement
}

describe('useGhosttyTerminal app shortcut deferral', () => {
  it('defers Cmd+W on macOS while attach is pending and after attach errors', async () => {
    ;(window as unknown as { classify: unknown }).classify = { platform: 'darwin' }
    let resolveAttach!: (value: { kind: 'error'; reason: string }) => void
    const pending = new Promise<{ kind: 'error'; reason: string }>((resolve) => {
      resolveAttach = resolve
    })
    render(<Host transport={makeTransport(() => pending)} />)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(keyHandler).not.toBeNull()
    expect(
      keyHandler?.(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true })),
    ).toBe(true)

    await act(async () => {
      resolveAttach({ kind: 'error', reason: 'failed' })
      await pending
    })
    expect(
      keyHandler?.(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true })),
    ).toBe(true)
    expect(
      keyHandler?.(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', metaKey: true })),
    ).toBe(true)
  })

  it('defers Ctrl+Shift+W on Linux when attach fails', async () => {
    ;(window as unknown as { classify: unknown }).classify = { platform: 'linux' }
    render(<Host transport={makeTransport(async () => ({ kind: 'error', reason: 'failed' }))} />)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(keyHandler).not.toBeNull()
    expect(
      keyHandler?.(
        new KeyboardEvent('keydown', { key: 'W', code: 'KeyW', ctrlKey: true, shiftKey: true }),
      ),
    ).toBe(true)
    expect(
      keyHandler?.(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true })),
    ).toBe(false)
  })
})

describe('useGhosttyTerminal zoom', () => {
  it("scales the font size by the pane's zoom and lets the zoom keys reach the app", async () => {
    render(
      <TerminalZoomContext.Provider value={1.5}>
        <Host transport={makeTransport(async () => ({ kind: 'error', reason: 'failed' }))} />
      </TerminalZoomContext.Provider>,
    )
    await vi.waitFor(() => expect(optionsSpy).toHaveBeenCalled())
    expect(optionsSpy.mock.calls.at(-1)?.[0]).toMatchObject({ fontSize: 19.5 })

    await vi.waitFor(() => expect(keyHandler).not.toBeNull())
    const zoomOut = new KeyboardEvent('keydown', {
      key: '-',
      code: 'Minus',
      ctrlKey: true,
      shiftKey: true,
    })
    expect(keyHandler?.(zoomOut)).toBe(true)
  })
})

describe('useGhosttyTerminal file drop', () => {
  it('pastes plain text and leaves a file drop alone', async () => {
    const placeDrop = vi.fn(async () => ({ ok: true as const, text: '/srv/note.txt' }))
    const container = await liveContainer(
      makeTransport(async () => ({ kind: 'live', control: 'control' }), placeDrop),
    )
    const event = clipboardEvent('paste', {
      files: [],
      items: [],
      getData: (type: string) => (type === 'text/plain' ? 'ls\n' : ''),
    })
    await act(async () => {
      container.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(pasteSpy).toHaveBeenCalledWith('ls\n')
    expect(placeDrop).not.toHaveBeenCalled()
  })

  it('places a dropped path and types the text main returns', async () => {
    const placeDrop = vi.fn(async (_input: TerminalDropInput) => ({
      ok: true as const,
      text: "'/srv/my file.txt'",
    }))
    const container = await liveContainer(
      makeTransport(async () => ({ kind: 'live', control: 'control' }), placeDrop),
    )
    ;(
      window as unknown as { classify: { localFiles: { pathForFile: () => string } } }
    ).classify.localFiles = { pathForFile: () => '/srv/my file.txt' }
    const file = new File(['hello'], 'note.txt')
    await act(async () => {
      container.dispatchEvent(
        clipboardEvent('drop', { files: [file], items: [], getData: () => '', dropEffect: 'copy' }),
      )
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(placeDrop).toHaveBeenCalled())
    expect(placeDrop.mock.calls[0]?.[0]).toEqual({ paths: ['/srv/my file.txt'], files: [] })
    await vi.waitFor(() => expect(pasteSpy).toHaveBeenCalledWith("'/srv/my file.txt'"))
  })

  it('sends a pasted image with no path and shows Uploading… until it lands', async () => {
    let resolveDrop: (result: TerminalDropResult) => void = () => undefined
    const placeDrop = vi.fn(
      (_input: TerminalDropInput) =>
        new Promise<TerminalDropResult>((resolve) => {
          resolveDrop = resolve
        }),
    )
    const container = await liveContainer(
      makeTransport(async () => ({ kind: 'live', control: 'control' }), placeDrop),
    )
    const image = new File([new Uint8Array([1, 2])], 'shot.png', { type: 'image/png' })
    await act(async () => {
      container.dispatchEvent(
        clipboardEvent('paste', { files: [image], items: [], getData: () => '' }),
      )
    })
    await vi.waitFor(() => expect(screen.getByText('Uploading…')).toBeTruthy())
    await vi.waitFor(() => expect(placeDrop).toHaveBeenCalled())
    const input = placeDrop.mock.calls[0]?.[0]
    expect(input?.paths).toEqual([])
    expect(input?.files[0]).toMatchObject({ name: 'shot.png', png: true })
    expect(Array.from(input?.files[0]?.bytes ?? [])).toEqual([1, 2])
    await act(async () => {
      resolveDrop({ ok: true, text: '/srv/shot.png' })
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(pasteSpy).toHaveBeenCalledWith('/srv/shot.png'))
    await vi.waitFor(() => expect(screen.queryByText('Uploading…')).toBeNull())
  })

  it('toasts a failed drop and does not paste a path', async () => {
    const placeDrop = vi.fn(async () => ({
      ok: false as const,
      reason: 'Could not upload the file.',
    }))
    const container = await liveContainer(
      makeTransport(async () => ({ kind: 'live', control: 'control' }), placeDrop),
    )
    const file = new File(['hello'], 'note.txt')
    await act(async () => {
      container.dispatchEvent(
        clipboardEvent('drop', { files: [file], items: [], getData: () => '', dropEffect: 'copy' }),
      )
      await Promise.resolve()
    })
    await vi.waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual(['Could not upload the file.']),
    )
    expect(pasteSpy).not.toHaveBeenCalled()
  })
})
