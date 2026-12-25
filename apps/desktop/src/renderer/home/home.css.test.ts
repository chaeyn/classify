import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./home.css', import.meta.url), 'utf8').replace(/\s+/g, ' ')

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

describe('home composer input', () => {
  it('keeps the composer surface background when focused like the chat composer', () => {
    expect(block('.home-composer-input')).toContain('background: transparent')
    const focused = block('.assistant .home-composer-input:focus-visible')
    expect(focused).toContain('outline: none')
    expect(focused).toContain('background-color: transparent')
  })

  it('matches the chat composer placeholder color', () => {
    expect(block('.home-composer-input::placeholder')).toContain('color: var(--text-quaternary)')
  })
})
