// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { Markdown } from './Markdown'
import { StreamingMarkdown } from './StreamingMarkdown'
import { EMPTY_ARTIFACT_VERSIONS, ThreadContext, type ThreadServices } from './thread-context'

const writeClipboardText = vi.hoisted(() => vi.fn(async (_text: string) => undefined))

vi.mock('../clipboard', () => ({
  writeClipboardText,
}))

type StubResizeObserver = { observe(): void; unobserve(): void; disconnect(): void }

beforeEach(() => {
  writeClipboardText.mockReset()
  writeClipboardText.mockResolvedValue(undefined)
  vi.stubGlobal(
    'ResizeObserver',
    class implements StubResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setCurrentLanguage('en', [])
})

function services(announce: (text: string) => void): ThreadServices {
  return {
    actions: null,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce,
  }
}

function renderWithAnnounce(text: string, announce: (text: string) => void) {
  return render(
    <ThreadContext.Provider value={services(announce)}>
      <Markdown text={text} breaks />
    </ThreadContext.Provider>,
  )
}

async function settleCopy(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('copy button on markdown code blocks', () => {
  it('gives every code block a localized accessible copy button', () => {
    const text = '```sh\nnpm run check\n```\n\n```sh\ngit status\ngit diff\n```'
    const { container, unmount } = render(<Markdown text={text} breaks />)
    expect(container.querySelectorAll('pre')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(2)
    unmount()

    setCurrentLanguage('ko', [])
    render(<Markdown text={text} breaks />)
    expect(screen.getAllByRole('button', { name: '코드 복사' })).toHaveLength(2)
  })

  it('copies highlighted code text without markup and keeps the trailing newline', async () => {
    const text = [
      '```ts',
      'const total = prices.reduce((sum, price) => sum + price, 0)',
      'console.log(total)',
      '```',
    ].join('\n')
    const { container } = render(<Markdown text={text} breaks />)
    expect(container.querySelector('pre code .hljs-keyword')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    await waitFor(() =>
      expect(writeClipboardText).toHaveBeenCalledWith(
        'const total = prices.reduce((sum, price) => sum + price, 0)\nconsole.log(total)\n',
      ),
    )
  })

  it('copies a one-line highlighted command with its trailing newline', async () => {
    const { container } = render(<Markdown text={'```bash\necho hello\n```'} breaks />)
    expect(container.querySelector('pre code span')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith('echo hello\n'))
  })

  it('shows a check state briefly and announces the copy', async () => {
    vi.useFakeTimers()
    const announce = vi.fn()
    renderWithAnnounce('```sh\nnpm run check\n```', announce)
    const button = screen.getByRole('button', { name: 'Copy code' })
    expect(button.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true)
    expect(button.tabIndex).toBe(0)

    fireEvent.click(button)
    await settleCopy()

    expect(writeClipboardText).toHaveBeenCalledWith('npm run check\n')
    expect(announce).toHaveBeenCalledWith('Copied code')
    expect(button.getAttribute('aria-label')).toBe('Copy code')
    expect(button.querySelector('svg')?.classList.contains('lucide-check')).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(1200)
    })
    expect(button.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true)
  })

  it('announces in Korean and keeps the Korean accessible name after copying', async () => {
    vi.useFakeTimers()
    setCurrentLanguage('ko', [])
    const announce = vi.fn()
    renderWithAnnounce('```sh\nnpm run check\n```', announce)
    const button = screen.getByRole('button', { name: '코드 복사' })
    fireEvent.click(button)
    await settleCopy()
    expect(announce).toHaveBeenCalledWith('코드를 복사했어요')
    expect(button.getAttribute('aria-label')).toBe('코드 복사')
  })

  it('hides the button for streaming markdown and shows it once settled', () => {
    const text = '```sh\nnpm run check\n```'
    const streaming = render(<Markdown text={text} breaks streaming />)
    expect(streaming.container.querySelector('pre')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull()
    streaming.unmount()

    const live = render(<StreamingMarkdown text={text} breaks />)
    expect(live.container.querySelector('pre')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull()
    live.unmount()

    render(<Markdown text={text} breaks />)
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy()
  })

  it('does not show a copy button on visualize figures', () => {
    const { container } = render(
      <Markdown text={'```visualize\n<div class="card">Ready</div>\n```'} breaks />,
    )
    expect(container.querySelector('figure.md-visualize')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull()
  })
})
