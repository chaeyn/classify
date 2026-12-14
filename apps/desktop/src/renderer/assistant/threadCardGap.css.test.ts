import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const tokensCss = read('./tokens.css')
const panelCss = read('./panel.css')

const CARD_CLASSES = [
  '.choice-card',
  '.design-card',
  '.draft-card',
  '.secret-card',
  '.connect-card',
  '.run-card',
  '.handoff-route',
  '.handoff-reply',
  '.briefing-card',
] as const

const CARD_FILES = [
  ['choice-card.css', '.choice-card'],
  ['draft-card.css', '.draft-card'],
  ['secret-card.css', '.secret-card'],
  ['run-card.css', '.run-card'],
  ['handoff-route.css', '.handoff-route'],
  ['HandoffReplyCard.css', '.handoff-reply'],
] as const

function squash(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
}

function blockBody(css: string, selector: string): string {
  const squashed = squash(css)
  const pattern = new RegExp(
    `(?:^|[}])\\s*(${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*\\{`,
  )
  const match = pattern.exec(squashed)
  if (!match || match.index === undefined) throw new Error(`missing selector ${selector}`)
  const from = match.index + match[0].length
  const end = squashed.indexOf('}', from)
  if (end < 0) throw new Error(`unclosed block for ${selector}`)
  return squashed.slice(from, end)
}

function rules(css: string): Array<{ selector: string; body: string }> {
  return [...squash(css).matchAll(/([^{}]+)\{([^}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? '').trim(),
    body: (match[2] ?? '').trim(),
  }))
}

describe('in-thread card spacing', () => {
  it('defines --thread-card-gap as a spacing token', () => {
    expect(tokensCss).toMatch(/--thread-card-gap:\s*var\(--space-[45]\);/)
  })

  it('sets margin-block in one shared .thread rule for every card type', () => {
    const parsed = rules(panelCss)
    const shared = parsed.find((rule) => rule.body.includes('margin-block: var(--thread-card-gap)'))
    expect(shared).toBeDefined()
    expect(shared?.selector).toMatch(/^\.thread\s*>\s*:is\(/)
    for (const card of CARD_CLASSES) expect(shared?.selector).toContain(card)

    const adjacent = parsed.find(
      (rule) =>
        rule.selector.startsWith('.thread > :is(') &&
        rule.selector.includes('+ :is(') &&
        rule.body.includes('margin-block-start: 0'),
    )
    expect(adjacent).toBeDefined()
    const [before = '', after = ''] = (adjacent?.selector ?? '').split('+')
    for (const card of CARD_CLASSES) {
      expect(before).toContain(card)
      expect(after).toContain(card)
    }

    const followedByMessage = parsed.find(
      (rule) =>
        rule.selector.startsWith('.thread > :is(') &&
        rule.selector.endsWith('+ .message') &&
        rule.body.includes('margin-top: 0'),
    )
    expect(followedByMessage).toBeDefined()
    for (const card of CARD_CLASSES) expect(followedByMessage?.selector).toContain(card)
  })

  it('leaves no per-card margin-block on individual card selectors', () => {
    for (const [file, selector] of CARD_FILES) {
      expect(blockBody(read(`./${file}`), selector)).not.toMatch(/\bmargin(?:-block)?\b/)
    }
    expect(blockBody(panelCss, '.connect-card')).not.toMatch(/\bmargin(?:-block)?\b/)
    expect(blockBody(panelCss, '.briefing-card')).not.toMatch(/\bmargin(?:-block)?\b/)
  })
})
