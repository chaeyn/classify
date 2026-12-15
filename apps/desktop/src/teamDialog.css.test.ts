import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const panelCss = read('./renderer/assistant/panel.css')
const tokensCss = read('./renderer/assistant/tokens.css')

function squash(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
}

function blockBody(css: string, selector: string): string {
  const squashed = squash(css)
  const pattern = new RegExp(
    `(?:^|[}])\\s*(${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*\\{`,
  )
  const match = pattern.exec(squashed)
  if (!match || match.index === undefined || match[1] === undefined) {
    throw new Error(`missing selector ${selector}`)
  }
  const from = match.index + match[0].length
  const end = squashed.indexOf('}', from)
  if (end < 0) throw new Error(`unclosed block for ${selector}`)
  return squashed.slice(from, end)
}

function hasDecl(body: string, property: string, value: string): boolean {
  return body.includes(`${property}: ${value}`)
}

describe('team dialog scrolling CSS contracts', () => {
  it('caps only the team dialog and scrolls the member list inside it', () => {
    const dialog = blockBody(panelCss, '.team-dialog')
    expect(hasDecl(dialog, 'display', 'flex')).toBe(true)
    expect(hasDecl(dialog, 'flex-direction', 'column')).toBe(true)
    expect(hasDecl(dialog, 'max-height', 'calc(100vh - 2 * var(--space-6))')).toBe(true)

    const members = blockBody(panelCss, '.team-members')
    expect(hasDecl(members, 'min-height', '0')).toBe(true)
    expect(hasDecl(members, 'overflow-y', 'auto')).toBe(true)

    const shared = blockBody(panelCss, '.memory-dialog')
    expect(shared.includes('max-height')).toBe(false)
  })
})

describe('team dialog name field CSS contracts', () => {
  it('fills the dialog content width inside .team-dialog while keeping the label stacked above it', () => {
    const field = blockBody(panelCss, '.team-dialog .team-field')
    expect(hasDecl(field, 'display', 'flex')).toBe(true)
    expect(hasDecl(field, 'flex-direction', 'column')).toBe(true)

    const input = blockBody(panelCss, '.team-dialog .text-input')
    expect(hasDecl(input, 'width', '100%')).toBe(true)
    expect(hasDecl(input, 'box-sizing', 'border-box')).toBe(true)
    expect(hasDecl(input, 'min-width', '0')).toBe(true)

    const dialog = blockBody(panelCss, '.memory-dialog')
    expect(hasDecl(dialog, 'width', 'min(360px, calc(100vw - 32px))')).toBe(true)
  })

  it('keeps settings .text-input width on --url-input-width', () => {
    const globalInput = blockBody(panelCss, '.text-input')
    expect(hasDecl(globalInput, 'width', 'var(--url-input-width)')).toBe(true)
    expect(squash(tokensCss)).toContain('--url-input-width: 260px')
  })
})
