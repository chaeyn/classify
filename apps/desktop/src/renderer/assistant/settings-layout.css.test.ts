import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const raw = readFileSync(new URL('./panel.css', import.meta.url), 'utf8')
const css = raw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')

function block(selector: string): string {
  const pattern = new RegExp(
    `(?:^|[}{])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`,
  )
  const match = pattern.exec(css)
  if (!match) throw new Error(`missing selector ${selector}`)
  const from = match.index + match[0].length
  const end = css.indexOf('}', from)
  return css.slice(from, end)
}

function blockStarting(selector: string): string {
  const at = css.indexOf(selector)
  if (at < 0) throw new Error(`missing selector ${selector}`)
  const from = css.indexOf('{', at) + 1
  return css.slice(from, css.indexOf('}', from))
}

describe('settings status lines and inline controls', () => {
  it('lets inline controls shrink inside their row and keeps action buttons on one line', () => {
    const controls = block('.inline-controls')
    expect(controls).toContain('min-width: 0')
    expect(controls).toContain('max-width: 100%')
    const buttons = blockStarting('.inline-controls > .text-button,')
    expect(buttons).toContain('flex-shrink: 0')
    expect(buttons).toContain('white-space: nowrap')
    const input = block('.inline-controls > .text-input')
    expect(input).toContain('flex: 1 1 auto')
    expect(input).toContain('min-width: 0')
    const value = block('.inline-controls > .settings-value')
    expect(value).toContain('min-width: 0')
    expect(value).toContain('text-overflow: ellipsis')
    expect(value).toContain('white-space: nowrap')
  })

  it('keeps status lines and problem details direct children of settings cards', () => {
    expect(css).toMatch(
      /\.settings-card:has\(> \.settings-row\):not\(\s*:has\(> :not\(\.settings-row, \.settings-card-note, \.status-line, \.problem-detail\)\)\s*\)/,
    )
    const modalStatus = block('.modal-settings-groups .settings-card > .status-line')
    expect(modalStatus).toContain('margin-inline: var(--space-4)')
    expect(modalStatus).toContain('padding-inline: 0')
    const detail = block('.settings-card > .problem-detail')
    expect(detail).toContain('padding: 0 var(--space-4) var(--space-3)')
    const modalDetail = block('.modal-settings-groups .settings-card > .problem-detail')
    expect(modalDetail).toContain('margin-inline: var(--space-4)')
  })

  it('leaves device rows and inline-control rows to the stacked narrow layout', () => {
    expect(css).toContain(
      ':is(.settings-card, .task-model-block) > .settings-row:not(.devices-row):not(:has(> .settings-row-control > .inline-controls))',
    )
  })

  it('keeps device link actions on one line', () => {
    const actions = blockStarting('.devices-computer > .link-button,')
    expect(actions).toContain('flex: 0 0 auto')
    expect(actions).toContain('white-space: nowrap')
  })

  it('pads a first-child settings card note', () => {
    const note = block('.settings-card > .settings-card-note:first-child')
    expect(note).toContain('padding-top: var(--space-3)')
  })

  it('aligns a status line in subscription add actions', () => {
    const line = block('.subscription-add-actions > .status-line')
    expect(line).toContain('margin: 0')
  })
})
