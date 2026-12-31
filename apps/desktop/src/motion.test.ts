import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const motionCss = readFileSync(new URL('./renderer/assistant/motion.css', import.meta.url), 'utf8')
const uiMotionCss = readFileSync(
  new URL('./renderer/assistant/ui-motion.css', import.meta.url),
  'utf8',
)
const tokensCss = readFileSync(new URL('./renderer/assistant/tokens.css', import.meta.url), 'utf8')
const workTraceCss = readFileSync(
  new URL('./renderer/assistant/work-trace.css', import.meta.url),
  'utf8',
)
const botComputerCss = readFileSync(
  new URL('./renderer/assistant/bot-computer.css', import.meta.url),
  'utf8',
)

describe('motion system', () => {
  it('defines the shared duration and easing tokens', () => {
    for (const token of [
      '--duration-instant: 50ms',
      '--duration-fast: 0.1s',
      '--duration-tooltip: 0.125s',
      '--duration-normal: 0.15s',
      '--duration-press: 0.16s',
      '--duration: var(--duration-normal)',
      '--duration-slow: 0.2s',
      '--duration-modal: 0.25s',
      '--duration-slower: 0.3s',
      '--duration-drawer: 0.5s',
      '--easing-out: cubic-bezier(0.23, 1, 0.32, 1)',
      '--easing-in-out: cubic-bezier(0.77, 0, 0.175, 1)',
      '--easing-sharp: cubic-bezier(0.165, 0.84, 0.44, 1)',
      '--easing-drawer: cubic-bezier(0.32, 0.72, 0, 1)',
      '--easing-standard: var(--easing-sharp)',
      '--easing-emphasized: var(--easing-drawer)',
      '--easing: var(--easing-sharp)',
    ]) {
      expect(tokensCss).toContain(token)
    }
  })

  it('disables non-essential motion under prefers-reduced-motion', () => {
    expect(motionCss).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/)
    expect(motionCss).toContain('animation-duration: 0.01ms !important')
    expect(motionCss).toContain('animation-iteration-count: 1 !important')
    expect(motionCss).toContain('transition-duration: 0.01ms !important')
    expect(motionCss).toContain(".work[data-run='running'] .work-toggle-label")
    expect(motionCss).toContain('background-image: none')
  })

  it('shimmers the working header and running steps while keeping reduced motion readable', () => {
    const start = motionCss.indexOf(
      '@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {',
    )
    const rule = motionCss.slice(start, motionCss.indexOf('.scroll-to-bottom-activity', start))
    expect(rule).toContain(".work[data-run='running']:not([data-writing]) .work-toggle-label")
    expect(rule).toContain(".step[data-status='running'] > .step-row > .step-title")
    expect(rule).toContain(".work-live-step[data-status='running'] > .step-title")
    expect(rule).toContain('animation: motion-shimmer 1.8s linear infinite')
    expect(rule).not.toContain("data-status='done'")
    expect(rule).toContain('@media (prefers-reduced-motion: reduce), (forced-colors: active)')
    expect(rule).toContain('font-weight: var(--weight-medium)')
    const reduced = motionCss.slice(motionCss.indexOf('@media (prefers-reduced-motion: reduce) {'))
    const header = reduced.slice(
      reduced.indexOf(".work[data-run='running'] .work-toggle-label {"),
      reduced.indexOf('.avatar-character[data-animated]'),
    )
    expect(header).toContain('background-image: none')
    expect(header).toContain('color: var(--text-secondary)')
    expect(header).not.toContain('work-live')
  })

  it('gives every shimmering label its own paint layer', () => {
    const shimmerRules = (css: string) =>
      [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .map(([, selectors, body]) => ({
          selectors: (selectors ?? '').trim(),
          body: body ?? '',
        }))
        .filter(({ body }) => /animation:\s*motion-shimmer\b/.test(body))
    const rules = shimmerRules(motionCss)
    expect(rules.length).toBeGreaterThan(0)
    for (const { body } of rules) {
      expect(body).toContain('contain: paint')
      expect(body).toContain('will-change: transform')
    }
    const selectors = rules.map(({ selectors: list }) => list).join('\n')
    for (const label of ['.step-title', '.work-toggle-label', '.typing-row-label']) {
      expect(selectors).toContain(label)
    }
    expect(workTraceCss).not.toContain('motion-work-shimmer')
    expect(workTraceCss).not.toMatch(/animation:\s*motion-shimmer/)
  })

  it('covers the surfaces named in the motion spec', () => {
    for (const hook of [
      '.sidebar',
      ".menu[data-state='open']",
      ".menu[data-state='closed']",
      ".palette[data-state='open']",
      ".modal[data-state='open']",
      ".scrim[data-state='open']",
      '.message',
      'motion-shimmer',
      '.tabs::before',
      '--tab-index',
      '.connection-banner',
    ]) {
      expect(motionCss + uiMotionCss).toContain(hook)
    }
  })

  it('scales menus, dialogs, and tooltips from their anchors with the animate curves', () => {
    for (const hook of [
      'var(--radix-dropdown-menu-content-transform-origin, center)',
      'var(--radix-tooltip-content-transform-origin, center)',
      'animation: motion-menu-in var(--duration-slow) var(--easing-out)',
      'animation: motion-modal-in var(--duration-modal) var(--easing-out)',
      'animation: motion-tooltip-in var(--duration-tooltip) var(--easing-out)',
      'transform: scale(0.95)',
      'transform: scale(0.96)',
      'transform: scale(0.97)',
      'scale: 0.97',
      '@starting-style',
    ]) {
      expect(uiMotionCss).toContain(hook)
    }
    const noPreference = uiMotionCss.slice(
      uiMotionCss.indexOf('@media (prefers-reduced-motion: no-preference)'),
    )
    expect(noPreference).toContain('scale: 0.97')
    expect(uiMotionCss).not.toContain('transition: all')
  })

  it('animates sidebar collapse and reveals the expanded roster after one layout', () => {
    expect(motionCss).toMatch(
      /\.assistant\[data-sidebar='expanded'\]\s*\{[^}]*--sidebar-layout-duration:\s*0s/,
    )
    expect(motionCss).toMatch(
      /\.sidebar\s*\{[^}]*transition:\s*width\s+var\(--sidebar-layout-duration,\s*var\(--duration-slow\)\)\s+var\(--easing\)/,
    )
    expect(motionCss).toMatch(
      /\.assistant\[data-sidebar='expanded'\]\s*\.sidebar-scroll\s*\{[^}]*animation:\s*motion-sidebar-reveal/,
    )
    expect(motionCss).toMatch(
      /\.assistant\[data-resizing='true'\]\s*\.sidebar[\s\S]*?transition:\s*none/,
    )
    const reduced = motionCss.slice(motionCss.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/\.sidebar[\s\S]*?transition:\s*none\s*!important/)
  })

  it('animates the activity avatar while a bot works and keeps it still under reduced motion', () => {
    expect(motionCss).not.toContain('.typing-row-dot')
    const start = botComputerCss.indexOf('@media (prefers-reduced-motion: no-preference)')
    const end = botComputerCss.indexOf('@keyframes avatar-character-breathe', start)
    expect(start).toBeGreaterThanOrEqual(0)
    const animated = botComputerCss.slice(start, end)
    expect(animated).toContain('.avatar-character[data-animated] .avatar-character-eye')
    expect(animated).toContain('animation: avatar-character-blink')
    expect(animated).toContain('.avatar-character[data-animated] .avatar-character-idle-glance')
    expect(animated).toContain('animation: avatar-character-glance')
    expect(botComputerCss.slice(0, start)).not.toContain('avatar-character-blink')
    const reduced = motionCss.slice(motionCss.indexOf('@media (prefers-reduced-motion: reduce) {'))
    expect(reduced).toMatch(/animation-duration:\s*0\.01ms\s*!important/)
    expect(reduced).toContain('.avatar-character[data-animated] .avatar-character-eye')
    expect(reduced).toMatch(
      /\.avatar-character\[data-animated\] \.avatar-character-eye\s*\{[^}]*animation:\s*none/,
    )
  })

  it('unifies work trace disclosure motion and shimmer in motion.css', () => {
    for (const level of ['.step-detail', '.work-step-group-detail', '.work-body']) {
      expect(motionCss, level).toContain(`${level}[data-state='open']`)
      expect(motionCss, level).toContain(`${level}[data-state='closed']:not([hidden])`)
    }
    expect(motionCss).toMatch(
      /\.step-detail\[data-state='open'\],[\s\S]*\.work-step-group-detail\[data-state='open'\],[\s\S]*\.work-body\[data-state='open'\][\s\S]*animation:\s*motion-work-expand var\(--duration-slow\) var\(--easing-out\)/,
    )
    expect(motionCss).toMatch(
      /\.step-detail\[data-state='closed'\]:not\(\[hidden\]\),[\s\S]*\.work-step-group-detail\[data-state='closed'\]:not\(\[hidden\]\),[\s\S]*\.work-body\[data-state='closed'\]:not\(\[hidden\]\)[\s\S]*animation:\s*motion-work-collapse var\(--duration-slow\) var\(--easing-out\)/,
    )
    for (const keyframe of ['motion-work-expand', 'motion-work-collapse']) {
      const start = motionCss.indexOf(`@keyframes ${keyframe}`)
      expect(start, keyframe).toBeGreaterThanOrEqual(0)
      const end = motionCss.indexOf('}', motionCss.indexOf('}', start) + 1)
      const block = motionCss.slice(start, end)
      expect(block, keyframe).toContain('height: var(--radix-collapsible-content-height)')
      expect(block, keyframe).toContain('height: 0')
      expect(block, keyframe).toContain('overflow: clip')
      expect(block, keyframe).toContain('opacity:')
      expect(block, keyframe).toContain('translateY(calc(-1 * var(--space-1)))')
    }
    expect(motionCss).toContain("[data-state='open'] > .icon")
    expect(motionCss).toMatch(
      /transition:\s*rotate var\(--duration-slow\) var\(--easing-out\)/,
    )
    expect(motionCss).toContain('--work-shimmer-peak: var(--ink-light)')
    expect(motionCss).toContain('animation: motion-shimmer 1.8s linear infinite')
    expect(motionCss).toContain(".step[data-status='running'] > .step-row:hover:not(:disabled)")
    expect(motionCss).not.toContain('motion-work-shimmer')
    expect(workTraceCss).not.toContain('@keyframes')
    expect(workTraceCss).not.toContain('motion-work-')
    expect(workTraceCss).not.toContain('prefers-reduced-motion')
  })

  it('keeps reduced motion and forced colors readable for work trace labels', () => {
    const reduced = motionCss.slice(
      motionCss.indexOf('@media (prefers-reduced-motion: reduce), (forced-colors: active)'),
    )
    expect(reduced).toContain('background-image: none')
    expect(reduced).toContain('animation: none')
    expect(reduced).toContain('transition-property: none')
    expect(reduced).toContain('color: var(--text-primary)')
    expect(reduced).toContain('font-weight: var(--weight-medium)')
    const noPreference = motionCss.slice(
      motionCss.indexOf('@media (prefers-reduced-motion: no-preference)'),
      motionCss.indexOf('@keyframes motion-work-expand'),
    )
    expect(noPreference).toContain(".step-detail[data-state='closed']:not([hidden])")
    expect(noPreference).toContain(".work-step-group-detail[data-state='closed']:not([hidden])")
    expect(noPreference).toContain(".work-body[data-state='closed']:not([hidden])")
  })

  it('slides expanded sidebar sections and rotates their chevrons with shared tokens', () => {
    const noPreferenceStart = uiMotionCss.indexOf(
      '@media (prefers-reduced-motion: no-preference)',
    )
    expect(noPreferenceStart).toBeGreaterThanOrEqual(0)
    const noPreference = uiMotionCss.slice(noPreferenceStart)
    expect(noPreference).toMatch(
      /\.sidebar-section-toggle > \.icon\s*\{[^}]*opacity var\(--duration-normal\) var\(--easing-out\),\s*rotate var\(--duration-normal\) var\(--easing-out\)/,
    )
    for (const [section, list] of [
      ['.teams-section', '.team-list'],
      ['.created-bots', '.bot-list'],
      ['.hidden-bots', '.bot-list'],
    ] as const) {
      expect(noPreference, section).toContain(`${section} ${list}[data-state='open']`)
      expect(noPreference, section).toContain(`${section} ${list}[data-state='closed']:not([hidden])`)
    }
    expect(noPreference).toMatch(
      /\.teams-section \.team-list\[data-state='open'\],[\s\S]*\.created-bots \.bot-list\[data-state='open'\],[\s\S]*\.hidden-bots \.bot-list\[data-state='open'\][\s\S]*animation:\s*motion-section-expand var\(--duration-normal\) var\(--easing-out\)/,
    )
    expect(noPreference).toMatch(
      /\.teams-section \.team-list\[data-state='closed'\]:not\(\[hidden\]\),[\s\S]*\.created-bots \.bot-list\[data-state='closed'\]:not\(\[hidden\]\),[\s\S]*\.hidden-bots \.bot-list\[data-state='closed'\]:not\(\[hidden\]\)[\s\S]*animation:\s*motion-section-collapse var\(--duration-normal\) var\(--easing-out\)/,
    )
    for (const keyframe of ['motion-section-expand', 'motion-section-collapse']) {
      const start = uiMotionCss.indexOf(`@keyframes ${keyframe}`)
      expect(start, keyframe).toBeGreaterThanOrEqual(0)
      const end = uiMotionCss.indexOf('}\n}\n', start) + 4
      const block = uiMotionCss.slice(start, end)
      expect(block, keyframe).toContain('height: var(--radix-collapsible-content-height)')
      expect(block, keyframe).toContain('height: 0')
      expect(block, keyframe).toContain('opacity: 0')
      expect(block, keyframe).toContain('translateY(calc(-1 * var(--space-1)))')
    }
    expect(noPreference).not.toContain('.bot-rail-stack')
    expect(uiMotionCss).not.toMatch(/@media \(prefers-reduced-motion: reduce\)/)
  })

  it('ripples the scroll-to-bottom activity dots and holds them still under reduced motion', () => {
    expect(motionCss).toMatch(
      /\.scroll-to-bottom-activity > span\s*\{[^}]*animation:\s*motion-dot-wave\s+[^;]*infinite/,
    )
    for (const suffix of [':nth-child(2)', ':nth-child(3)']) {
      expect(motionCss).toContain(`.scroll-to-bottom-activity > span${suffix}`)
    }
    expect(motionCss).toMatch(/@keyframes motion-dot-wave\s*\{[\s\S]*?opacity:\s*0\.4/)
    const reduced = motionCss.slice(motionCss.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(
      /\.scroll-to-bottom-activity > span\s*\{[^}]*animation:\s*none;[^}]*opacity:\s*1/,
    )
  })
})
