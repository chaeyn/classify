/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ARTIFACT_PROMPT_CHANNEL } from '../../shared/artifactPrompt'
import { ARTIFACT_PARTITION } from '../../shared/artifacts'
import { UiProvider } from '../assistant/ui'
import { BrowserView } from './BrowserView'
import { resetGuestRegistry } from './guestRegistry'

beforeEach(() => {
  resetGuestRegistry()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const original = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    if (tag === 'webview') {
      const el = original('div')
      el.className = 'browser-view-guest'
      Object.assign(el, {
        src: '',
        getWebContentsId: () => 7,
        getURL: () => '',
        getTitle: () => '',
        canGoBack: () => false,
        canGoForward: () => false,
        goBack: () => undefined,
        goForward: () => undefined,
        reload: () => undefined,
        stop: () => undefined,
        setZoomFactor: () => undefined,
        loadURL: () => undefined,
        send: vi.fn(),
      })
      return el
    }
    return original(tag)
  })
})

afterEach(() => {
  cleanup()
  resetGuestRegistry()
  vi.restoreAllMocks()
})

const HISTORY = [{ url: 'https://example.com/', title: 'Example', lastVisit: 2, visitCount: 3 }]

const ARTIFACT_PAGE = `maru-artifact://${'a'.repeat(64)}/#result`

function renderView(ui: ReactElement) {
  return render(<UiProvider container={document.body}>{ui}</UiProvider>)
}

describe('BrowserView', () => {
  it('renders address, nav controls, and suggestions from history', () => {
    renderView(
      <BrowserView
        paneId="pane-1"
        history={[
          {
            url: 'https://example.com/',
            title: 'Example',
            lastVisit: 2,
            visitCount: 3,
          },
        ]}
        asideLabel="Open in Safari"
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByLabelText('Address')).toBeTruthy()
    expect(screen.getByLabelText('Back')).toBeTruthy()
    expect(screen.getByLabelText('Forward')).toBeTruthy()
    expect(screen.getByLabelText('Reload')).toBeTruthy()
    expect(screen.getByLabelText('Open in Safari')).toBeTruthy()
    expect(screen.getByLabelText('Close')).toBeTruthy()

    const address = screen.getByLabelText('Address')
    fireEvent.focus(address)
    expect(screen.getByText('Example')).toBeTruthy()
    expect(screen.getByText('https://example.com/')).toBeTruthy()
  })

  it('shows the crash recovery state', () => {
    const { container } = renderView(<BrowserView paneId="pane-crash" src="https://example.com/" />)
    const guest = container.querySelector('.browser-view-guest')
    expect(guest).toBeTruthy()
    fireEvent(guest as Element, new Event('crashed'))
    expect(screen.getByText('This page stopped.')).toBeTruthy()
    expect(screen.getByText('Reload')).toBeTruthy()
  })

  it('shows a download row with progress', () => {
    renderView(
      <BrowserView
        paneId="pane-dl"
        downloads={[
          {
            id: 'dl-1',
            fileName: 'report.pdf',
            savePath: '/tmp/report.pdf',
            receivedBytes: 50,
            totalBytes: 100,
            state: 'progressing',
          },
        ]}
        onDismissDownload={vi.fn()}
      />,
    )
    expect(screen.getByText('report.pdf')).toBeTruthy()
    expect(screen.getByText('50%')).toBeTruthy()
  })

  it('closes the suggestions on Escape and restores the shown address', () => {
    renderView(<BrowserView paneId="pane-esc" src="https://example.com/a" history={HISTORY} />)
    const address = screen.getByLabelText<HTMLInputElement>('Address')
    act(() => address.focus())
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(address.value).toBe('https://example.com/a')
    fireEvent.change(address, { target: { value: 'something else' } })
    fireEvent.keyDown(address, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(address.value).toBe('example.com')
    expect(address.dataset.editing).toBe('false')
    expect(document.activeElement).not.toBe(address)
  })

  it('closes the suggestions when focus leaves the address', () => {
    renderView(<BrowserView paneId="pane-blur" src="https://example.com/a" history={HISTORY} />)
    const address = screen.getByLabelText<HTMLInputElement>('Address')
    act(() => address.focus())
    fireEvent.change(address, { target: { value: 'exa' } })
    expect(screen.getByRole('listbox')).toBeTruthy()
    act(() => address.blur())
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(address.value).toBe('example.com')
    act(() => address.focus())
    expect(address.value).toBe('https://example.com/a')
  })

  it('keeps a typed address while the window is in the background', () => {
    renderView(<BrowserView paneId="pane-away" src="https://example.com/a" history={HISTORY} />)
    const address = screen.getByLabelText<HTMLInputElement>('Address')
    act(() => address.focus())
    fireEvent.change(address, { target: { value: 'half typed' } })
    vi.mocked(document.hasFocus).mockReturnValue(false)
    act(() => address.blur())
    expect(screen.queryByRole('listbox')).toBeNull()
    vi.mocked(document.hasFocus).mockReturnValue(true)
    act(() => address.focus())
    expect(address.value).toBe('half typed')
  })

  it('does not leave a refused address stuck in the field', () => {
    const loadURL = vi.fn()
    renderView(<BrowserView paneId="pane-refuse" src="https://example.com/a" />)
    const guest = document.querySelector('.browser-view-guest') as HTMLElement
    Object.assign(guest, { loadURL })
    const address = screen.getByLabelText<HTMLInputElement>('Address')
    act(() => address.focus())
    fireEvent.change(address, { target: { value: '' } })
    fireEvent.keyDown(address, { key: 'Enter' })
    expect(loadURL).not.toHaveBeenCalled()
    fireEvent.change(address, { target: { value: 'ftp://example.com/file' } })
    fireEvent.keyDown(address, { key: 'Enter' })
    expect(loadURL).toHaveBeenCalledWith(
      'https://www.google.com/search?q=ftp%3A%2F%2Fexample.com%2Ffile',
    )
    expect(screen.queryByRole('listbox')).toBeNull()
    act(() => address.focus())
    fireEvent.change(address, { target: { value: 'javascript:void 0' } })
    act(() => address.blur())
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(address.dataset.editing).toBe('false')
  })

  it('focuses the address on ⌘L in a web page', () => {
    renderView(<BrowserView paneId="pane-cmdl" src="https://example.com/a" history={HISTORY} />)
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'l', ctrlKey: true })
    const address = screen.getByLabelText<HTMLInputElement>('Address')
    expect(document.activeElement).toBe(address)
    expect(address.dataset.editing).toBe('true')
  })

  describe('an artifact pane', () => {
    const PAGE = `maru-artifact://${'a'.repeat(64)}/#result`

    it('loads the chosen version into the artifact guest when src changes', () => {
      const first = `maru-artifact://${'1'.repeat(64)}/`
      const third = `maru-artifact://${'3'.repeat(64)}/`
      const view = (src: string) => (
        <UiProvider container={document.body}>
          <BrowserView paneId="pane-version" src={src} />
        </UiProvider>
      )
      const { container, rerender } = render(view(first))
      const guest = container.querySelector('.browser-view-guest') as HTMLElement
      expect(guest.getAttribute('partition')).toBe(ARTIFACT_PARTITION)
      const loadURL = vi.fn()
      Object.assign(guest, { loadURL })

      rerender(view(third))
      expect(loadURL).toHaveBeenCalledWith(third)
    })

    it('never loads an artifact into a guest attached as a browser page', () => {
      const page = `maru-artifact://${'1'.repeat(64)}/`
      const view = (src: string) => (
        <UiProvider container={document.body}>
          <BrowserView paneId="pane-version-browser" src={src} />
        </UiProvider>
      )
      const { container, rerender } = render(view('https://example.com/'))
      const guest = container.querySelector('.browser-view-guest') as HTMLElement
      expect(guest.getAttribute('partition')).not.toBe(ARTIFACT_PARTITION)
      const loadURL = vi.fn()
      Object.assign(guest, { loadURL })

      rerender(view(page))
      expect(loadURL).not.toHaveBeenCalled()
    })

    it('shows the page name as plain text, with no address to edit', () => {
      const { container } = renderView(
        <BrowserView
          paneId="pane-art"
          src={ARTIFACT_PAGE}
          history={HISTORY}
          asideLabel="Open in Safari"
        />,
      )
      expect(screen.queryByLabelText('Address')).toBeNull()
      expect(screen.queryByRole('combobox')).toBeNull()
      expect(screen.queryByLabelText('Open in Safari')).toBeNull()
      expect(screen.getByLabelText('Back')).toBeTruthy()
      expect(screen.getByLabelText('Forward')).toBeTruthy()
      expect(screen.getByLabelText('Stop')).toBeTruthy()
      const name = container.querySelector('.browser-view-page-name') as HTMLElement
      expect(name.textContent).toBe('Page')
      fireEvent.click(name)
      expect(screen.queryByRole('listbox')).toBeNull()
      expect(container.textContent).not.toContain('maru-artifact:')
    })

    it('shows the page title once the page has one', () => {
      const { container } = renderView(<BrowserView paneId="pane-art-title" src={ARTIFACT_PAGE} />)
      const guest = container.querySelector('.browser-view-guest') as HTMLElement
      Object.assign(guest, { getURL: () => ARTIFACT_PAGE, getTitle: () => 'Quarterly chart' })
      act(() => {
        fireEvent(guest, new Event('page-title-updated'))
      })
      expect(container.querySelector('.browser-view-page-name')?.textContent).toBe(
        'Quarterly chart',
      )
      expect(screen.getByRole('region').getAttribute('aria-label')).toBe('Quarterly chart')
    })

    it('offers Preview, Source, Copy, and Save', () => {
      renderView(<BrowserView paneId="pane-art-controls" src={PAGE} />)
      expect(screen.getByLabelText('Preview').getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByLabelText('Source')).toBeTruthy()
      expect(screen.getByLabelText('Copy source')).toBeTruthy()
      expect(screen.getByLabelText('Save…')).toBeTruthy()
    })

    it('switches to the source page in the guest without changing the pane', () => {
      const loadURL = vi.fn()
      const onUrlChange = vi.fn()
      const { container } = renderView(
        <BrowserView paneId="pane-art-switch" src={PAGE} onUrlChange={onUrlChange} />,
      )
      const guest = container.querySelector('.browser-view-guest') as HTMLElement
      Object.assign(guest, { loadURL })
      fireEvent.click(screen.getByLabelText('Source'))
      expect(loadURL).toHaveBeenCalledWith(`maru-artifact://${'a'.repeat(64)}/source`)
      expect(onUrlChange).not.toHaveBeenCalled()
      expect(screen.getByLabelText('Source').getAttribute('aria-pressed')).toBe('true')
    })

    it('ignores ⌘L', () => {
      const shortcuts: ((shortcut: string) => void)[] = []
      Object.assign(window, {
        classify: {
          browser: { onAppShortcut: (fn: (s: string) => void) => (shortcuts.push(fn), () => {}) },
        },
      })
      try {
        const { container } = renderView(
          <BrowserView paneId="pane-art-l" src={ARTIFACT_PAGE} active />,
        )
        fireEvent.keyDown(screen.getByRole('region'), { key: 'l', ctrlKey: true })
        act(() => shortcuts.forEach((fn) => fn('address')))
        expect(shortcuts.length).toBeGreaterThan(0)
        expect(screen.queryByRole('combobox')).toBeNull()
        expect(screen.queryByRole('listbox')).toBeNull()
        expect(container.querySelector('input')).toBeNull()
      } finally {
        Reflect.deleteProperty(window, 'classify')
      }
    })

    it('hands a page prompt to the conversation and refuses one that is too long', () => {
      const onPagePrompt = vi.fn(() => true)
      const { container } = renderView(
        <BrowserView paneId="pane-prompt" src={ARTIFACT_PAGE} onPagePrompt={onPagePrompt} />,
      )
      const guest = container.querySelector('.browser-view-guest') as HTMLElement & {
        send: ReturnType<typeof vi.fn>
      }
      const send = (args: unknown) => {
        const event = new Event('ipc-message')
        Object.assign(event, { channel: ARTIFACT_PROMPT_CHANNEL, args: [args] })
        guest.dispatchEvent(event)
      }

      send({ id: 'p1', text: 'Option B' })
      expect(onPagePrompt).toHaveBeenCalledExactlyOnceWith('Option B')
      expect(guest.send).toHaveBeenCalledWith(ARTIFACT_PROMPT_CHANNEL, { id: 'p1', ok: true })

      send({ id: 'p2', text: 'x'.repeat(4001) })
      expect(onPagePrompt).toHaveBeenCalledTimes(1)
      expect(guest.send).toHaveBeenLastCalledWith(ARTIFACT_PROMPT_CHANNEL, {
        id: 'p2',
        ok: false,
        error: 'A page can hand at most 4000 characters.',
      })
    })
  })

  it('has none of the artifact controls on a web page', () => {
    renderView(<BrowserView paneId="pane-web" src="https://example.com/" />)
    expect(screen.queryByLabelText('Preview')).toBeNull()
    expect(screen.queryByLabelText('Source')).toBeNull()
    expect(screen.queryByLabelText('Copy source')).toBeNull()
    expect(screen.queryByLabelText('Save…')).toBeNull()
  })

  it('shows the errors a page reports and hides them on a reload', () => {
    const { container } = renderView(<BrowserView paneId="pane-err" src={ARTIFACT_PAGE} />)
    const guest = container.querySelector('.browser-view-guest') as HTMLElement
    const report = (level: number, message: string) => {
      const event = new Event('console-message')
      Object.assign(event, { level, message })
      act(() => {
        fireEvent(guest, event)
      })
    }

    report(2, 'Uncaught Error: warning level')
    expect(screen.queryByText(/This page reported/)).toBeNull()

    report(3, 'Uncaught Error: boom')
    expect(screen.getByText('This page reported 1 error')).toBeTruthy()
    expect(screen.queryByText('Uncaught Error: boom')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText('Uncaught Error: boom')).toBeTruthy()

    act(() => {
      fireEvent(guest, new Event('did-start-loading'))
    })
    expect(screen.queryByText(/This page reported/)).toBeNull()
  })

  it('records nothing for a web page that logs an error', () => {
    const { container } = renderView(
      <BrowserView paneId="pane-web-err" src="https://example.com/" />,
    )
    const guest = container.querySelector('.browser-view-guest') as HTMLElement
    const event = new Event('console-message')
    Object.assign(event, { level: 3, message: 'Uncaught Error: boom' })
    act(() => {
      fireEvent(guest, event)
    })
    expect(screen.queryByText(/This page reported/)).toBeNull()
  })

  it('shows why an artifact failed to load, and Retry reloads it', async () => {
    const { container } = renderView(<BrowserView paneId="pane-load-error" src={ARTIFACT_PAGE} />)
    const guest = container.querySelector('.browser-view-guest') as HTMLElement & {
      reload: () => void
      executeJavaScript: (code: string) => Promise<unknown>
    }
    const reload = vi.fn()
    guest.reload = reload
    guest.executeJavaScript = () => Promise.resolve('no media <id>')
    act(() => {
      fireEvent(guest, new Event('did-stop-loading'))
    })
    expect(await screen.findByText('no media <id>')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(reload).toHaveBeenCalled()
  })

  it('clears the progress reset timer when the pane unmounts', () => {
    vi.useFakeTimers()
    try {
      const { container, unmount } = renderView(
        <BrowserView paneId="pane-stop-timer" src="https://example.com/" />,
      )
      const guest = container.querySelector('.browser-view-guest') as HTMLElement
      act(() => {
        fireEvent(guest, new Event('did-stop-loading'))
      })
      expect(vi.getTimerCount()).toBe(1)
      unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the reason a page failed to load', () => {
    const { container } = renderView(
      <BrowserView paneId="pane-fail-reason" src="https://example.com/" />,
    )
    const guest = container.querySelector('.browser-view-guest') as HTMLElement
    const event = new Event('did-fail-load')
    Object.assign(event, {
      isMainFrame: true,
      errorCode: -105,
      errorDescription: 'Name not resolved.',
    })
    act(() => {
      fireEvent(guest, event)
    })
    expect(screen.getByText('Name not resolved.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('does not count a main frame load the page aborted itself', () => {
    const { container } = renderView(<BrowserView paneId="pane-abort" src={ARTIFACT_PAGE} />)
    const guest = container.querySelector('.browser-view-guest') as HTMLElement
    const event = new Event('did-fail-load')
    Object.assign(event, {
      isMainFrame: true,
      errorCode: -3,
      errorDescription: 'ERR_ABORTED',
    })
    act(() => {
      fireEvent(guest, event)
    })
    expect(screen.queryByText(/This page reported/)).toBeNull()
  })

  it('asks the bot to fix it with the page name and the error text', () => {
    const onAskFix = vi.fn()
    const { container } = renderView(
      <BrowserView paneId="pane-ask" src={ARTIFACT_PAGE} onAskFix={onAskFix} />,
    )
    const guest = container.querySelector('.browser-view-guest') as HTMLElement
    const event = new Event('console-message')
    Object.assign(event, { level: 3, message: 'Uncaught Error: boom' })
    act(() => {
      fireEvent(guest, event)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Ask the bot to fix it' }))
    expect(onAskFix).toHaveBeenCalledTimes(1)
    const report = onAskFix.mock.calls[0]?.[0] as string
    expect(report).toContain('Page')
    expect(report).toContain('boom')
  })

  it('disables Ask the bot to fix it when no conversation can take the report', () => {
    const onAskFix = vi.fn()
    const { container } = renderView(
      <BrowserView
        paneId="pane-ask-off"
        src={ARTIFACT_PAGE}
        onAskFix={onAskFix}
        askFixUnavailableReason="Open a conversation first."
      />,
    )
    const guest = container.querySelector('.browser-view-guest') as HTMLElement
    const event = new Event('console-message')
    Object.assign(event, { level: 3, message: 'Uncaught Error: boom' })
    act(() => {
      fireEvent(guest, event)
    })

    const button = screen.getByRole('button', {
      name: 'Ask the bot to fix it. Open a conversation first.',
    })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(onAskFix).not.toHaveBeenCalled()
  })

  it('shows Dock back and hides Maximize when popped out', () => {
    const onDockBack = vi.fn()
    renderView(
      <BrowserView
        paneId="pane-pop"
        poppedOut
        onDockBack={onDockBack}
        onMaximize={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Dock back')).toBeTruthy()
    expect(screen.queryByLabelText('Maximize')).toBeNull()
    expect(screen.queryByLabelText('Pop out')).toBeNull()
    fireEvent.click(screen.getByLabelText('Dock back'))
    expect(onDockBack).toHaveBeenCalledTimes(1)
  })
})
