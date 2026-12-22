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
    expect(hasDecl(members, 'max-height', 'calc(100vh - 2 * var(--space-6))')).toBe(true)
    expect(hasDecl(members, 'min-height', '0')).toBe(true)
    expect(hasDecl(members, 'overflow-y', 'auto')).toBe(true)

    const shared = blockBody(panelCss, '.memory-dialog')
    expect(shared.includes('max-height')).toBe(false)
  })
})

describe('team dialog and team row typography CSS contracts', () => {
  it('matches sidebar team rows to bot rows and keeps the 14px step on dialog rows', () => {
    expect(
      hasDecl(blockBody(panelCss, '.team-row-name'), 'font-size', 'var(--text-sm)'),
    ).toBe(true)
    expect(
      hasDecl(blockBody(panelCss, '.team-row-count'), 'font-size', 'var(--text-xs)'),
    ).toBe(true)
    for (const selector of ['.team-member-name', '.team-member-title, .team-member-note']) {
      const body = blockBody(panelCss, selector)
      expect(hasDecl(body, 'font-size', 'var(--tab-pane-team-header)'), selector).toBe(true)
    }
    expect(squash(tokensCss)).toContain('--tab-pane-team-header: var(--text-base)')
    expect(squash(tokensCss)).toContain('--text-base: var(--font-size-md)')
    expect(squash(tokensCss)).toContain('--font-size-md: 14px')
  })

  it('clamps a long team member title to two lines', () => {
    const title = blockBody(panelCss, '.team-member-title')
    expect(hasDecl(title, 'display', '-webkit-box')).toBe(true)
    expect(hasDecl(title, '-webkit-line-clamp', '2')).toBe(true)
    expect(hasDecl(title, 'overflow-wrap', 'anywhere')).toBe(true)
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
