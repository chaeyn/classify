import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./import-settings.css', import.meta.url), 'utf8').replace(
  /\s+/g,
  ' ',
)

describe('import settings control width', () => {
  it('gives row selects and buttons one width', () => {
    expect(css).toContain(
      '.import-settings .settings-row-control > .import-field, .import-settings .settings-row-control > .text-button { width: 100%; max-width: 100%; }',
    )
  })

  it('insets the design pack list and actions inside their card', () => {
    expect(css).toContain(
      '.import-settings .settings-card > .import-design-packs, .import-settings .settings-card > .import-actions { margin-inline: var(--space-4); }',
    )
    expect(css).toContain(
      '.import-settings .settings-card > .import-actions { padding-block: var(--space-3) var(--space-4); }',
    )
  })
})
