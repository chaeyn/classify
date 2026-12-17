import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const tokensCss = read('./renderer/assistant/tokens.css')
const DESIGN_DIR = new URL('../../../docs/design/', import.meta.url)
const designIndex = read('../../../DESIGN.md')
const areaFiles = readdirSync(DESIGN_DIR)
  .filter((name) => name.endsWith('.md'))
  .sort()
const designMarkdown = areaFiles
  .filter((name) => name.startsWith('tokens'))
  .map((name) => read(`../../../docs/design/${name}`))
  .join('\n')
const MAX_DESIGN_FILE_BYTES = 48 * 1024
const RENDERER_CSS = [
  './renderer/assistant/panel.css',
  './renderer/assistant/task-models.css',
  './renderer/runs/runs.css',
] as const
const panelCss = read('./renderer/assistant/panel.css').replace(/\s+/g, ' ')
const botCss = read('./renderer/assistant/bot-computer.css').replace(/\s+/g, ' ')

function cssBlock(source: string, selector: string): string {
  const pattern = new RegExp(
    `(?:^|[}])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`,
  )
  const match = pattern.exec(source)
  if (!match) throw new Error(`missing selector ${selector}`)
  const from = match.index + match[0].length
  return source.slice(from, source.indexOf('}', from))
}

type Tokens = Record<string, string>

const SELECTORS = {
  shared: ':root',
  dark: ":root, :root[data-theme='dark']",
  light: ":root[data-theme='light']",
} as const

const squash = (text: string) => text.replace(/\s+/g, ' ').trim()

function cssTokens(): Record<keyof typeof SELECTORS, Tokens> {
  const css = tokensCss.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks = new Map<string, Tokens>()
  for (const [, selector = '', body = ''] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const tokens: Tokens = {}
    for (const declaration of body.split(';')) {
      const match = /^(--[\w-]+):(.*)$/.exec(squash(declaration))
      if (match?.[1] && match[2]) tokens[match[1]] = squash(match[2])
    }
    blocks.set(squash(selector), tokens)
  }
  const block = (selector: string) => {
    const tokens = blocks.get(selector)
    if (!tokens) throw new Error(`tokens.css has no "${selector}" block`)
    return tokens
  }
  return {
    shared: block(SELECTORS.shared),
    dark: block(SELECTORS.dark),
    light: block(SELECTORS.light),
  }
}

function designTokens(): Record<keyof typeof SELECTORS, Tokens> {
  const tokens = { shared: {} as Tokens, dark: {} as Tokens, light: {} as Tokens }
  for (const line of designMarkdown.split('\n')) {
    const match = /^\|\s*`(--[\w-]+)`\s*\|(.*)\|\s*$/.exec(line)
    if (!match?.[1] || match[2] === undefined) continue
    const values = match[2].split('|').map((cell) => cell.trim().replace(/^`|`$/g, ''))
    const [first = '', second = ''] = values
    if (values.length === 1) tokens.shared[match[1]] = first
    else {
      tokens.dark[match[1]] = first
      tokens.light[match[1]] = second
    }
  }
  return tokens
}

type Rgba = [number, number, number, number]

function resolve(value: string, theme: Tokens, shared: Tokens, depth = 0): string {
  const ref = /^var\((--[\w-]+)\)$/.exec(value)
  if (!ref?.[1] || depth > 8) return value
  return resolve(theme[ref[1]] ?? shared[ref[1]] ?? '', theme, shared, depth + 1)
}

function parseColor(value: string, theme: Tokens, shared: Tokens): Rgba {
  const color = resolve(value.trim(), theme, shared)
  if (color === 'transparent') return [0, 0, 0, 0]
  const hex8 = /^#([0-9a-f]{8})$/i.exec(color)
  if (hex8?.[1]) {
    const n = parseInt(hex8[1].slice(0, 6), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, parseInt(hex8[1].slice(6), 16) / 255]
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color)
  if (hex?.[1]) {
    const n = parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(color)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)]
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/.exec(color)
  if (mix?.[1] && mix[2] && mix[3]) {
    const weight = Number(mix[2]) / 100
    const a = parseColor(mix[1], theme, shared)
    const b = parseColor(mix[3], theme, shared)
    const alpha = a[3] * weight + b[3] * (1 - weight)
    const channel = (i: number) =>
      alpha === 0 ? 0 : ((a[i] ?? 0) * a[3] * weight + (b[i] ?? 0) * b[3] * (1 - weight)) / alpha
    return [channel(0), channel(1), channel(2), alpha]
  }
  throw new Error(`cannot parse color "${value}"`)
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const [r, g, b, a] = top
  return [r * a + bottom[0] * (1 - a), g * a + bottom[1] * (1 - a), b * a + bottom[2] * (1 - a), 1]
}

function luminance([r, g, b]: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05)
}

const TEXT = [
  '--text',
  '--text-body',
  '--text-inactive',
  '--text-muted',
  '--accent-text',
  '--danger',
]
const BACKGROUNDS = [
  '--bg',
  '--bg-sidebar',
  '--surface-1',
  '--surface-2',
  '--surface-3',
  '--surface-overlay',
  '--surface-dropdown',
]
const INPUT_TEXT = ['--text', '--text-body', '--text-inactive', '--text-muted']
const PAIRS = [
  ...TEXT.flatMap((text) => BACKGROUNDS.map((background) => [text, background] as const)),
  ...INPUT_TEXT.map((text) => [text, '--surface-input-focus'] as const),
]
const NEUTRAL_SURFACES = [
  '--bg-pane',
  '--bg-chrome',
  '--bg-sidebar',
  '--bg-elevated',
  '--bg-elevated-hover',
] as const

describe('DESIGN.md', () => {
  const css = cssTokens()
  const design = designTokens()

  it.each(['shared', 'dark', 'light'] as const)(
    'lists every %s token with its tokens.css value',
    (scope) => {
      expect(design[scope]).toEqual(css[scope])
    },
  )

  it('keeps every design file under the size limit', () => {
    const sizes = [
      '../../../DESIGN.md',
      ...areaFiles.map((name) => `../../../docs/design/${name}`),
    ].map((path) => [path, statSync(new URL(path, import.meta.url)).size] as const)
    expect(sizes.filter(([, size]) => size > MAX_DESIGN_FILE_BYTES)).toEqual([])
  })

  it('lists every area file in the DESIGN.md index', () => {
    expect(areaFiles.length).toBeGreaterThan(0)
    expect(areaFiles.filter((name) => !designIndex.includes(`(docs/design/${name})`))).toEqual([])
  })

  it('defines the same token names in the dark and light themes', () => {
    expect(Object.keys(css.light).sort()).toEqual(Object.keys(css.dark).sort())
  })

  it.each(['dark', 'light'] as const)(
    'keeps %s text colors at 4.5:1 on panel surfaces',
    (theme) => {
      const tokens = css[theme]
      const color = (name: string) => parseColor(`var(${name})`, tokens, css.shared)
      const page = color('--bg')
      const failures = PAIRS.flatMap(([text, background]) => {
        const surface = over(color(background), page)
        const ratio = contrast(over(color(text), surface), surface)
        return ratio >= 4.5 ? [] : [`${text} on ${background}: ${ratio.toFixed(2)}`]
      })
      expect(failures).toEqual([])
    },
  )

  it.each(['dark', 'light'] as const)(
    'keeps %s secondary text at 4.5:1 on neutral surfaces',
    (theme) => {
      const tokens = css[theme]
      const color = (name: string) => parseColor(`var(${name})`, tokens, css.shared)
      const failures = NEUTRAL_SURFACES.flatMap((background) => {
        const surface = color(background)
        const ratio = contrast(over(color('--text-secondary'), surface), surface)
        return ratio >= 4.5 ? [] : [`--text-secondary on ${background}: ${ratio.toFixed(2)}`]
      })
      expect(failures).toEqual([])
    },
  )

  it('keeps dark tertiary text at 4.5:1 and light tertiary text at large-text 3:1', () => {
    const ratioOn = (theme: 'dark' | 'light', background: string) => {
      const tokens = css[theme]
      const color = (name: string) => parseColor(`var(${name})`, tokens, css.shared)
      const surface = color(background)
      return contrast(over(color('--text-tertiary'), surface), surface)
    }
    for (const background of NEUTRAL_SURFACES) {
      expect(ratioOn('dark', background)).toBeGreaterThanOrEqual(4.5)
      expect(ratioOn('light', background)).toBeGreaterThanOrEqual(3)
    }
  })

  it('paints the routine delete button with the danger token at 4.5:1', () => {
    const rule = cssBlock(panelCss, '.routine-delete-button')
    expect(rule).toContain('color: var(--text-danger-primary)')
    expect(rule).toContain('background: transparent')
    expect(rule).toContain('border: 0')
    expect(rule).toContain('min-height: var(--size-control-sm)')
    expect(rule).toContain('min-width: var(--size-control-sm)')
    expect(Number.parseFloat(css.shared['--size-control-sm'] ?? '0')).toBeGreaterThanOrEqual(24)
    for (const theme of ['dark', 'light'] as const) {
      const tokens = css[theme]
      const color = (name: string) => parseColor(`var(${name})`, tokens, css.shared)
      const page = color('--bg')
      for (const background of ['--bg-elevated', '--bg-pane'] as const) {
        const surface = over(color(background), page)
        expect(
          contrast(over(color('--text-danger-primary'), surface), surface),
          `${theme} ${background}`,
        ).toBeGreaterThanOrEqual(4.5)
        const hover = over(color('--bg-danger-secondary'), surface)
        expect(
          contrast(over(color('--text-danger-primary'), hover), hover),
          `${theme} ${background} hover`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('gives the routine delete button a token focus ring and places the edit button beside the name', () => {
    const focus = cssBlock(panelCss, '.routine-delete-button:focus-visible')
    expect(focus).toContain('outline: var(--focus-ring-width) solid var(--border-focus-primary)')
    expect(focus).toContain('color: var(--text-danger-primary)')
    expect(cssBlock(botCss, '.bot-info-name-row')).toContain('display: flex')
    expect(cssBlock(botCss, '.bot-info-rail-names')).toContain('display: flex')
  })

  it('keeps renderer CSS free of text-transform: uppercase', () => {
    const hits = RENDERER_CSS.flatMap((path) => {
      const source = read(path)
      return [...source.matchAll(/text-transform\s*:\s*uppercase/gi)].map(
        (match) => `${path}:${source.slice(0, match.index).split('\n').length}`,
      )
    })
    expect(hits).toEqual([])
  })
})
