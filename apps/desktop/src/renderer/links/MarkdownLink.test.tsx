/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UiProvider } from '../assistant/ui'
import { findTabGroup, listPanes } from '../workspace/splitTree'
import { getWorkspaceState, resetWorkspaceState } from '../workspace/workspaceStore'
import { MarkdownLink } from './MarkdownLink'
import { resetAsideLabelCache } from './useAsideLabel'

vi.mock('../workspace/focusPaneContent', () => ({
  focusPaneContent: vi.fn(),
}))

const openExternal = vi.fn(async () => true)

beforeEach(() => {
  resetWorkspaceState()
  resetAsideLabelCache()
  openExternal.mockClear()
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: {
      browser: {
        openExternal,
        defaultBrowserName: async () => 'Chrome',
      },
      clipboard: {
        writeText: vi.fn(async () => undefined),
        readText: vi.fn(async () => ''),
      },
    },
  })
})

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  Reflect.deleteProperty(window, 'classify')
})

function renderLink(href: string, label = 'Docs') {
  return render(
    <UiProvider container={document.body}>
      <MarkdownLink href={href}>{label}</MarkdownLink>
    </UiProvider>,
  )
}

describe('MarkdownLink', () => {
  it('opens http(s) links in a browser tab on click', () => {
    renderLink('https://example.com/docs')
    fireEvent.click(screen.getByRole('link', { name: 'Docs' }))
    const browser = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'browser')
    if (!browser) throw new Error('expected browser')
    expect(browser.ref).toBe('https://example.com/docs')
    expect(findTabGroup(getWorkspaceState().tree, browser.id)?.tabs.map((tab) => tab.ref)).toEqual([
      'https://example.com/docs',
    ])
  })

  it('opens Aside on shift-click', () => {
    renderLink('https://example.com/docs')
    fireEvent.click(screen.getByRole('link', { name: 'Docs' }), { shiftKey: true })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs')
  })

  it('opens the system default browser on Cmd-click', () => {
    renderLink('https://example.com/docs')
    fireEvent.click(screen.getByRole('link', { name: 'Docs' }), { metaKey: true })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs')
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'browser')).toBe(false)
  })

  it('opens the system default browser on Ctrl-click', () => {
    renderLink('https://example.com/docs')
    fireEvent.click(screen.getByRole('link', { name: 'Docs' }), { ctrlKey: true })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs')
    expect(listPanes(getWorkspaceState().tree).some((pane) => pane.kind === 'browser')).toBe(false)
  })

  it('shows the link menu on context menu', async () => {
    renderLink('https://example.com/docs')
    fireEvent.contextMenu(screen.getByRole('link', { name: 'Docs' }))
    expect(await screen.findByText('Open in browser pane')).toBeTruthy()
    expect(await screen.findByText('Open in Chrome')).toBeTruthy()
    expect(await screen.findByText('Copy link')).toBeTruthy()
  })

  it('renders non-http schemes as inert text', () => {
    renderLink('javascript:alert(1)', 'Bad')
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('Bad')).toBeTruthy()
    fireEvent.click(screen.getByText('Bad'))
    expect(listPanes(getWorkspaceState().tree).every((pane) => pane.kind !== 'browser')).toBe(true)
  })
})
