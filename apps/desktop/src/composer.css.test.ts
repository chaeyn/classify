import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const panelCss = read('./renderer/assistant/panel.css')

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

describe('composer CSS contracts', () => {
  it('lets .composer-input grow from resize() instead of flex-filling the bar', () => {
    const input = blockBody(panelCss, '.composer-input')
    expect(hasDecl(input, 'flex', 'none')).toBe(true)
    expect(hasDecl(input, 'min-width', '0')).toBe(true)
    expect(hasDecl(input, 'max-height', 'var(--composer-max-height)')).toBe(true)
    expect(hasDecl(input, 'overflow-y', 'auto')).toBe(true)
  })

  it('keeps the rail child composer on the same .composer-input rules', () => {
    const child = blockBody(panelCss, '.child-composer .composer-input')
    expect(hasDecl(child, 'font-size', 'var(--text-md)')).toBe(true)
    expect(hasDecl(child, 'flex', '1')).toBe(false)
    expect(hasDecl(child, 'flex', 'none')).toBe(false)
  })

  it('shares explicit typography and tracking between .composer-highlight and .composer-input', () => {
    const shared = blockBody(panelCss, '.composer-highlight, .composer-input')
    expect(hasDecl(shared, 'letter-spacing', 'var(--tracking-body)')).toBe(true)
    expect(hasDecl(shared, 'font-family', 'var(--font-sans)')).toBe(true)
    expect(hasDecl(shared, 'font-size', 'var(--text-md)')).toBe(true)
    expect(hasDecl(shared, 'font-kerning', 'normal')).toBe(true)
    expect(hasDecl(shared, 'font-variant-ligatures', 'none')).toBe(true)
    expect(hasDecl(shared, 'line-height', 'var(--leading)')).toBe(true)
    expect(hasDecl(shared, 'padding', 'var(--space-1) var(--space-2)')).toBe(true)
    expect(hasDecl(shared, 'border', '0')).toBe(true)
    expect(hasDecl(shared, 'white-space', 'pre-wrap')).toBe(true)
    expect(hasDecl(shared, 'overflow-wrap', 'break-word')).toBe(true)

    const koShared = blockBody(
      panelCss,
      'html:lang(ko) .composer-highlight, html:lang(ko) .composer-input',
    )
    expect(
      hasDecl(
        koShared,
        'letter-spacing',
        'calc(var(--tracking-body) + var(--tracking-hangul-extra))',
      ),
    ).toBe(true)

    const highlight = blockBody(panelCss, '.composer-highlight')
    const input = blockBody(panelCss, '.composer-input')
    expect(shared).not.toContain('font: inherit')
    expect(highlight).not.toContain('font: inherit')
    expect(input).not.toContain('font: inherit')
    expect(hasDecl(highlight, 'z-index', '2')).toBe(true)
    expect(hasDecl(highlight, 'pointer-events', 'none')).toBe(true)
  })
})

describe('composer paint containment', () => {
  it('scopes the composer stacking context and gives the composer bar its own layer', () => {
    const field = blockBody(panelCss, '.composer-field')
    const bar = blockBody(panelCss, '.composer-bar')
    const highlight = blockBody(panelCss, '.composer-highlight')
    expect(hasDecl(field, 'isolation', 'isolate')).toBe(true)
    expect(hasDecl(bar, 'will-change', 'transform')).toBe(true)
    expect(hasDecl(highlight, 'z-index', '2')).toBe(true)
  })
})
