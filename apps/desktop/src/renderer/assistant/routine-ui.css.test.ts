import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const panelCss = readFileSync(new URL('./panel.css', import.meta.url), 'utf8').replace(/\s+/g, ' ')

function blockBody(selector: string): string {
  const pattern = new RegExp(
    `(?:^|[}])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`,
  )
  const match = pattern.exec(panelCss)
  if (!match) throw new Error(`missing selector ${selector}`)
  const from = match.index + match[0].length
  const end = panelCss.indexOf('}', from)
  return panelCss.slice(from, end)
}

describe('routine UI CSS contracts', () => {
  it('uses the shared compact text button for routine row actions', () => {
    const compact = blockBody(".text-button[data-size='sm']")
    expect(compact).toContain('min-height: var(--size-control-sm)')
    expect(compact).toContain('padding: 0 var(--space-2)')
    expect(compact).toContain('border-radius: var(--radius-md)')
    expect(compact).toContain('white-space: nowrap')

    const actions = blockBody('.routine-row-actions')
    expect(actions).toContain('display: flex')
    expect(actions).toContain('align-items: center')
  })

  it('fits the routine dialog in the window and scrolls its fields inside a fixed shell', () => {
    const dialog = blockBody('.routine-dialog')
    expect(dialog).toContain('display: flex')
    expect(dialog).toContain('flex-direction: column')
    expect(dialog).toContain('max-height: calc(100vh - 2 * var(--space-6))')
    expect(dialog).toContain('overflow: hidden')

    const body = blockBody('.routine-dialog-body')
    expect(body).toContain('min-height: 0')
    expect(body).toContain('overflow-y: auto')
  })
})
