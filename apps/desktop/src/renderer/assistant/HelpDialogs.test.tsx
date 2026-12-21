/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { ShortcutsDialog, WhatsNewDialog } from './HelpDialogs'
import { CURATED_NOTES_FIXTURE, STABLE_CHANGELOG_FIXTURE } from './whatsNew.fixture'

beforeEach(() => {
  setCurrentLanguage('en', ['en-US'])
})

afterEach(cleanup)

describe('ShortcutsDialog', () => {
  it('lists the app and tab shortcuts for the platform', () => {
    render(<ShortcutsDialog platform="darwin" onClose={() => undefined} />)
    expect(screen.getByRole('dialog').textContent).toContain('Command palette')
    expect(screen.getByText('⌘K')).toBeTruthy()
    expect(screen.getByText('⌘T')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('Split down')
    expect(screen.queryByText('⌘⇧D')).toBeNull()
  })

  it('uses Ctrl chords off macOS and closes', () => {
    const onClose = vi.fn()
    render(<ShortcutsDialog platform="linux" onClose={onClose} />)
    expect(screen.getByText('Ctrl+K')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('Split down')
    expect(screen.queryByText('Ctrl+Alt+Shift+D')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('WhatsNewDialog', () => {
  it('shows changelog entries as clean sections and can be dismissed', () => {
    const onClose = vi.fn()
    render(
      <WhatsNewDialog version="20261218.0" notes={STABLE_CHANGELOG_FIXTURE} onClose={onClose} />,
    )
    const dialog = screen.getByRole('dialog', { name: "What's new" })
    expect(dialog.textContent).toContain('Classify 20261218.0')
    expect(dialog.textContent).not.toContain('##')
    expect(dialog.textContent).not.toContain('](')
    expect(dialog.textContent).not.toContain('94cee69')
    expect(dialog.textContent).not.toContain('**')
    expect(screen.getByRole('heading', { name: 'New' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Fixed' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Improved' })).toBeTruthy()
    expect(screen.getByRole('list', { name: 'New' }).textContent).toContain(
      'Add maru team memory commands',
    )
    expect(screen.getByRole('list', { name: 'New' }).textContent).not.toContain('bench')
    expect(screen.getByRole('list', { name: 'New' }).textContent).not.toContain('audit')
    expect(dialog.textContent?.match(/Mention a team with # in the composer/g)?.length).toBe(1)
    expect(screen.getByRole('region', { name: 'Release notes' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('renders an already-curated short list as written', () => {
    render(
      <WhatsNewDialog
        version="20261218.0"
        notes={CURATED_NOTES_FIXTURE}
        onClose={() => undefined}
      />,
    )
    const list = screen.getByRole('list', { name: 'New' })
    expect(list.children).toHaveLength(2)
    expect(list.textContent).toContain('Team memory is now shared across your team')
    expect(list.textContent).not.toContain("What's new in")
  })

  it('says so when a version has no readable notes', () => {
    render(<WhatsNewDialog version="" notes="" onClose={() => undefined} />)
    expect(screen.getByRole('dialog').textContent).toContain('no release notes')
  })

  it('says so when every changelog line is filtered out', () => {
    render(
      <WhatsNewDialog
        version="20261218.0"
        notes={
          '### Tests\n* **desktop:** add a test ([#1](https://example.com)) ([abc1234](https://example.com))'
        }
        onClose={() => undefined}
      />,
    )
    expect(screen.getByRole('dialog').textContent).toContain('no release notes')
  })

  it('keeps the header outside the scrollable list for a long version', () => {
    const lines = Array.from(
      { length: 40 },
      (_, index) =>
        `* **desktop:** ship change number ${index + 1} ([abc123${index}](https://example.com/commit/abc123${index}))`,
    ).join('\n')
    render(
      <WhatsNewDialog
        version="20261218.0"
        notes={`## 20261218.0\n\n### Features\n${lines}`}
        onClose={() => undefined}
      />,
    )
    const body = screen.getByRole('region', { name: 'Release notes' })
    const heading = screen.getByRole('heading', { name: "What's new" })
    expect(body.contains(heading)).toBe(false)
    expect(body.querySelectorAll('li')).toHaveLength(40)
    expect(body.contains(screen.getByRole('list', { name: 'New' }))).toBe(true)
  })

  it('uses Korean section labels', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    render(
      <WhatsNewDialog
        version="20261218.0"
        notes={STABLE_CHANGELOG_FIXTURE}
        onClose={() => undefined}
      />,
    )
    expect(screen.getByRole('heading', { name: '새 기능' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '수정' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '개선' })).toBeTruthy()
  })
})
