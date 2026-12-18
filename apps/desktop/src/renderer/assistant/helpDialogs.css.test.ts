import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./help-dialogs.css', import.meta.url), 'utf8').replace(
  /\s+/g,
  ' ',
)

function block(selector: string): string {
  const pattern = new RegExp(
    `(?:^|[}])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`,
  )
  const match = pattern.exec(css)
  if (!match) throw new Error(`missing selector ${selector}`)
  const from = match.index + match[0].length
  const end = css.indexOf('}', from)
  return css.slice(from, end)
}

describe('What’s new dialog layout', () => {
  it('keeps the header fixed while the list scrolls inside the dialog', () => {
    const dialog = block('.help-whats-new-dialog')
    expect(dialog).toContain('display: flex')
    expect(dialog).toContain('flex-direction: column')
    expect(dialog).toContain('overflow: hidden')
    const body = block('.help-whats-new-body')
    expect(body).toContain('overflow-y: auto')
    expect(body).toContain('min-height: 0')
    expect(block('.help-whats-new-header')).toContain('flex: none')
  })
})
