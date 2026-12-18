import { describe, expect, it } from 'vitest'
import { CURATED_NOTES_FIXTURE, STABLE_CHANGELOG_FIXTURE } from './whatsNew.fixture'
import { whatsNewSections } from './whatsNewItems'

describe('whatsNewSections', () => {
  it('turns a release-please changelog into clean natural-language sections', () => {
    const sections = whatsNewSections(STABLE_CHANGELOG_FIXTURE)
    expect(sections.map((section) => section.key)).toEqual(['new', 'fixed', 'improved'])
    expect(sections[0]?.items).toEqual([
      'Add maru team memory commands',
      'Edit the bot from its name in the sheet and rail',
      'Edit the bot from its name and delete a routine',
      'Add team memory store, methods, caller rules, and deletion',
      'Add team memory store, methods, and CLI',
      'Mention a team with # in the composer',
      'Shiny new sparkle',
      'Follow team seats, origin answers, and routing events',
    ])
    expect(sections[1]?.items).toEqual([
      'Keep secret card wording truthful and list env names',
      'Keep ended terminal output inside the pane',
      'Clear BrowserView progress timer on unmount',
    ])
    expect(sections[2]?.items).toEqual([
      'Keep composer typing from repainting the chrome',
      'Revert something',
    ])
  })

  it('removes markdown links, issue and commit markers, and version headers', () => {
    const text = whatsNewSections(STABLE_CHANGELOG_FIXTURE)
      .flatMap((section) => section.items)
      .join('\n')
    expect(text).not.toContain('##')
    expect(text).not.toContain('](')
    expect(text).not.toContain('github.com')
    expect(text).not.toContain('**')
    expect(text).not.toContain('#2152')
    expect(text).not.toContain('94cee69')
    expect(text).not.toContain('refs')
    expect(text).not.toMatch(/[.!?]$/m)
  })

  it('hides test, docs, build, ci, chore, refactor, bench, and audit lines', () => {
    const notes = `## 20261218.0

### Features
* **desktop:** add team memory ui audit states ([abc1234](https://example.com/commit/abc1234))
* **connect:** measure a manual network switch in the bench ([#2191](https://example.com/issues/2191)) ([abc1234](https://example.com/commit/abc1234))
* **desktop:** fix team rail test type and memory panel effect ([abc1234](https://example.com/commit/abc1234))
* **scripts:** wait for the rail memory list in ui-audit ([abc1234](https://example.com/commit/abc1234))
* **desktop:** add bench mode for packaged apps ([abc1234](https://example.com/commit/abc1234))
* **test:** add a helper ([abc1234](https://example.com/commit/abc1234))
* **docs:** write a guide ([abc1234](https://example.com/commit/abc1234))
* **chore:** bump a tool ([abc1234](https://example.com/commit/abc1234))
* **ci:** cache deps ([abc1234](https://example.com/commit/abc1234))
* **build:** split a bundle ([abc1234](https://example.com/commit/abc1234))
* **style:** format a file ([abc1234](https://example.com/commit/abc1234))
* **refactor:** rename a helper ([abc1234](https://example.com/commit/abc1234))
* **desktop:** keep the chat scrolled to the bottom ([abc1234](https://example.com/commit/abc1234))
### Tests
* **desktop:** add a test ([abc1234](https://example.com/commit/abc1234))
`
    expect(whatsNewSections(notes)).toEqual([
      { key: 'new', items: ['Keep the chat scrolled to the bottom'] },
    ])
  })

  it('keeps an already-curated list as written', () => {
    expect(whatsNewSections(CURATED_NOTES_FIXTURE)).toEqual([
      {
        key: 'new',
        items: [
          'Team memory is now shared across your team',
          'Team routing learns from corrections',
        ],
      },
    ])
  })

  it('returns no sections when nothing readable remains', () => {
    expect(
      whatsNewSections(
        `## [20261218.0](https://example.com) (2026-12-18)\n\n### Tests\n* **desktop:** add a test`,
      ),
    ).toEqual([])
    expect(whatsNewSections('')).toEqual([])
  })
})
