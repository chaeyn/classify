import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./call.css', import.meta.url), 'utf8')

function blockBody(source: string, selector: string): string {
  const squashed = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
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

describe('call bar layout contracts', () => {
  it('never truncates the state label and gives its space to the partial transcript first', () => {
    const status = blockBody(css, '.call-bar-status')
    expect(hasDecl(status, 'flex', 'none')).toBe(true)
    expect(hasDecl(status, 'white-space', 'nowrap')).toBe(true)

    const phase = blockBody(css, '.call-bar-phase')
    expect(hasDecl(phase, 'flex', 'none')).toBe(true)
    expect(hasDecl(phase, 'white-space', 'nowrap')).toBe(true)

    const partial = blockBody(css, '.call-bar-partial')
    expect(hasDecl(partial, 'flex', '1 1 auto')).toBe(true)
    expect(hasDecl(partial, 'min-width', '0')).toBe(true)
    expect(hasDecl(partial, 'overflow', 'hidden')).toBe(true)
    expect(hasDecl(partial, 'text-overflow', 'ellipsis')).toBe(true)
    expect(hasDecl(partial, 'white-space', 'nowrap')).toBe(true)
  })

  it('wraps the longer working label instead of running under the buttons', () => {
    const working = blockBody(
      css,
      ".call-bar:is([data-state='working'], [data-state='starting']) .call-bar-status, .call-bar:is([data-state='working'], [data-state='starting']) .call-bar-phase",
    )
    expect(hasDecl(working, 'flex', '0 1 auto')).toBe(true)
    expect(hasDecl(working, 'min-width', '0')).toBe(true)
    expect(hasDecl(working, 'white-space', 'normal')).toBe(true)
  })

  it('wraps the waiting label instead of truncating it or running under the buttons', () => {
    const waiting = blockBody(css, '.call-bar-waiting')
    expect(hasDecl(waiting, 'flex', '0 1 auto')).toBe(true)
    expect(hasDecl(waiting, 'min-width', '0')).toBe(true)
    expect(waiting).not.toContain('nowrap')
    expect(waiting).not.toContain('ellipsis')
  })

  it('keeps the mode label compact and wraps the fallback message on its own row', () => {
    const mode = blockBody(css, '.call-bar-mode')
    expect(hasDecl(mode, 'flex', '0 1 auto')).toBe(true)
    expect(hasDecl(mode, 'min-width', '0')).toBe(true)
    expect(hasDecl(mode, 'text-overflow', 'ellipsis')).toBe(true)
    expect(hasDecl(mode, 'white-space', 'nowrap')).toBe(true)

    const fallbackBar = blockBody(css, ".call-bar[data-fallback='true']")
    expect(hasDecl(fallbackBar, 'flex-wrap', 'wrap')).toBe(true)

    const fallback = blockBody(css, '.call-bar-fallback')
    expect(hasDecl(fallback, 'flex', '1 0 100%')).toBe(true)
    expect(hasDecl(fallback, 'overflow-wrap', 'anywhere')).toBe(true)
  })
})

describe('on-call layout contracts', () => {
  it('uses a green timer and a red hangup button', () => {
    const timer = blockBody(css, '.call-bar-timer')
    expect(hasDecl(timer, 'color', 'var(--text-success-primary)')).toBe(true)
    expect(hasDecl(timer, 'font-variant-numeric', 'tabular-nums')).toBe(true)

    const hangup = blockBody(css, '.call-bar-hangup, .call-bar-hangup:hover:not(:disabled)')
    expect(hasDecl(hangup, 'background', 'var(--bg-danger-primary)')).toBe(true)
    expect(hasDecl(hangup, 'color', 'var(--text-on-primary)')).toBe(true)
  })

  it('keeps the call bar inside the composer frame', () => {
    const bar = blockBody(css, '.composer-bar > .call-bar')
    expect(hasDecl(bar, 'max-width', 'none')).toBe(true)
    expect(hasDecl(bar, 'margin', '0')).toBe(true)
  })

  it('dims and blurs the thread while a call is active', () => {
    const thread = blockBody(
      css,
      ".conversation-main[data-call='active'] > .thread-frame, .conversation-main[data-call='active'] > .conversation-empty",
    )
    expect(hasDecl(thread, 'filter', 'blur(5px)')).toBe(true)
    expect(hasDecl(thread, 'opacity', '0.55')).toBe(true)
    expect(hasDecl(thread, 'pointer-events', 'none')).toBe(true)
  })

  it('colors the bot wave green and the user wave orange', () => {
    const bot = blockBody(css, ".call-wave[data-tone='bot']")
    expect(hasDecl(bot, 'color', 'var(--text-success-primary)')).toBe(true)
    const user = blockBody(css, ".call-wave[data-tone='user']")
    expect(hasDecl(user, 'color', 'var(--text-orange-primary)')).toBe(true)
  })

  it('animates the live waveform only when reduced motion is not requested', () => {
    const animations = [...css.matchAll(/animation: call-wave/g)]
    expect(animations).toHaveLength(1)
    const media = css.indexOf('@media (prefers-reduced-motion: no-preference)')
    expect(media).toBeGreaterThan(-1)
    expect(animations[0]?.index ?? -1).toBeGreaterThan(media)
  })

  it('wraps long bubbles inside the floating card', () => {
    const bubble = blockBody(css, '.call-card-bubble')
    expect(hasDecl(bubble, 'overflow-wrap', 'anywhere')).toBe(true)
    expect(hasDecl(bubble, 'max-width', '100%')).toBe(true)
    const card = blockBody(css, '.call-card')
    expect(hasDecl(card, 'overflow-y', 'auto')).toBe(true)
  })
})
