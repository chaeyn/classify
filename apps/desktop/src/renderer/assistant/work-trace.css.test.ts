import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sheets = ['panel.css', 'work-trace.css', 'motion.css'].map((name) => ({
  name,
  css: readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'),
}))
const workTraceCss = sheets.find((sheet) => sheet.name === 'work-trace.css')?.css ?? ''
const motionCss = sheets.find((sheet) => sheet.name === 'motion.css')?.css ?? ''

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
    for (const selector of [
      '.step-rail',
      '.step-pill',
      '.step-code',
      '.step-code-block',
      '.work-activity',
      '.step-images',
      '.step-image-button',
    ]) {
      expect(workTraceCss, selector).toContain(selector)
    }
    expect(workTraceCss).toContain(".step-pill[data-status='denied']")
    expect(workTraceCss).toContain('.step-code-block[data-error]')
  })

  it('bounds the connector to its own row and uses only the group rail inside disclosures', () => {
    const rail = workTraceCss.match(/\.step-rail\s*\{([^}]+)\}/)?.[1]
    expect(rail).toContain('inset-block: 0;')
    expect(rail).not.toContain('height:')
    expect(workTraceCss).toMatch(/\.work-step-group-detail \.step-rail,[^{]+\{\s*display: none/)
  })

  it('uses design tokens for spacing, shadows, code tones, and the focus ring', () => {
    expect(workTraceCss).toContain('var(--size-step-icon)')
    expect(workTraceCss).toContain('var(--size-step-image)')
    expect(workTraceCss).toContain('var(--code-max-height)')
    expect(workTraceCss).not.toMatch(/\b84px\b/)
    expect(workTraceCss).not.toMatch(/\b7px\b/)
    expect(workTraceCss).toContain('--step-code-danger:')
    expect(workTraceCss).toContain('--step-code-surface:')
    expect(workTraceCss).toContain('--step-code-caption:')
    expect(workTraceCss).toContain('var(--bg-danger-secondary-hover)')
    expect(workTraceCss).toContain(
      'outline: var(--focus-ring-width) solid var(--border-focus-primary)',
    )
    expect(workTraceCss).toContain(
      'color: color-mix(in srgb, var(--text-warn-primary) 85%, var(--text-primary))',
    )
    expect(workTraceCss).toContain('.step-image-button:hover')
  })

  it('keeps work trace motion in motion.css without duplicate keyframes', () => {
    expect(workTraceCss).not.toContain('@keyframes')
    expect(workTraceCss).not.toContain('motion-work-')
    expect(workTraceCss).not.toContain('prefers-reduced-motion')
    for (const level of ['.step-detail', '.work-step-group-detail', '.work-body']) {
      expect(motionCss, level).toContain(`${level}[data-state='open']`)
      expect(motionCss, level).toContain(`${level}[data-state='closed']:not([hidden])`)
    }
    expect(motionCss).toContain(
      'animation: motion-work-expand var(--duration-slow) var(--easing-out)',
    )
    expect(motionCss).toContain(
      'animation: motion-work-collapse var(--duration-slow) var(--easing-out)',
    )
  })

  it('covers the trace surfaces in forced colors and labels in reduced motion', () => {
    expect(workTraceCss).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.step-pill/)
    expect(workTraceCss).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.step-code \{/)
    expect(workTraceCss).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.step-image-button/)
    expect(workTraceCss).toMatch(
      /@media \(forced-colors: active\) \{[\s\S]*\.work-activity-more:focus-visible/,
    )
    expect(workTraceCss).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.step-rail/)
    expect(motionCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\), \(forced-colors: active\) \{[\s\S]*transition-property: none/,
    )
    expect(motionCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\), \(forced-colors: active\) \{[\s\S]*animation: none/,
    )
  })
})
