import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sheets = ['panel.css', 'work-trace.css', 'motion.css'].map((name) => ({
  name,
  css: readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'),
}))

describe('work summary row styles', () => {
  it('never targets the row by position, which would hit the icon slot', () => {
    for (const { name, css } of sheets) {
      expect(css, name).not.toMatch(/\.work-toggle\s*>\s*span:first-child/)
    }
  })

  it('keeps the shimmer off the icon slot', () => {
    const rule = sheets
      .map(({ css }) => css)
      .join('\n')
      .split('}')
      .filter((block) => block.includes('color: transparent'))
      .join('}')
    expect(rule).toContain('.work-toggle-label')
    expect(rule).not.toContain('.work-toggle-icon')
  })

  it('styles the timeline rail, status pills, inline code panel, and thumbnails', () => {
    const css = sheets.find((sheet) => sheet.name === 'work-trace.css')?.css ?? ''
    for (const selector of [
      '.step-rail',
      '.step-pill',
      '.step-code',
      '.step-code-block',
      '.work-activity',
      '.step-images',
      '.step-image-button',
    ]) {
      expect(css, selector).toContain(selector)
    }
    expect(css).toContain(".step-pill[data-status='denied']")
    expect(css).toContain('.step-code-block[data-error]')
  })

  it('covers the new trace surfaces in forced colors and reduced motion', () => {
    const css = sheets.find((sheet) => sheet.name === 'work-trace.css')?.css ?? ''
    expect(css).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.step-pill/)
    expect(css).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.step-code \{/)
    expect(css).toContain('transition-property: none')
  })
})
