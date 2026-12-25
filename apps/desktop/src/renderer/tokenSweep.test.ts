import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const OLD_NAMES = [
  '--accent-line',
  '--accent-soft',
  '--attention-bg',
  '--attention-text',
  '--badge-bg',
  '--badge-text',
  '--bg',
  '--border',
  '--border-focus',
  '--border-strong',
  '--bubble-assistant',
  '--bubble-error',
  '--bubble-user',
  '--button-emphasis-bg',
  '--button-emphasis-text',
  '--button-secondary-bg',
  '--code-bg',
  '--code-inline-bg',
  '--danger',
  '--dot-1',
  '--dot-2',
  '--dot-3',
  '--dot-4',
  '--dot-5',
  '--dot-6',
  '--hover',
  '--hover-strong',
  '--pressed',
  '--scrim',
  '--selected',
  '--status-blocked',
  '--status-done',
  '--status-error',
  '--status-idle',
  '--status-thinking',
  '--status-waiting',
  '--status-working',
  '--success',
  '--surface',
  '--surface-1',
  '--surface-2',
  '--surface-3',
  '--surface-dropdown',
  '--surface-input-focus',
  '--surface-overlay',
  '--surface-raised',
  '--surface-sunken',
  '--switch-knob',
  '--switch-track-off',
  '--switch-track-on',
  '--text',
  '--text-body',
  '--text-inactive',
  '--text-muted',
  '--text-weak',
  '--update-badge',
  '--warning',
]

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g
const OLD_NAME = new RegExp(`(?<![\\w-])(?:${OLD_NAMES.join('|')})(?![\\w-])`, 'g')
const COLOR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(([^()]*|\([^()]*\))*\)/gi
const NAMED_COLOR =
  /(?<![\w-])(?:white|black|gray|grey|red|blue|green|yellow|orange|purple|pink|cyan|magenta|silver|maroon|navy|teal|olive|lime|aqua|fuchsia)(?![\w-])/gi
const SYSTEM_COLOR =
  /(?<![\w-])(?:Canvas|CanvasText|LinkText|VisitedText|ActiveText|ButtonFace|ButtonText|ButtonBorder|Field|FieldText|Highlight|HighlightText|SelectedItem|SelectedItemText|Mark|MarkText|GrayText|AccentColor|AccentColorText)(?![\w-])/g

const NON_COLOR_PROPERTIES = new Set([
  'animation',
  'animation-name',
  'content',
  'cursor',
  'font-family',
  'grid-area',
  'grid-template',
  'grid-template-areas',
  'transition',
  'transition-property',
])

const ALLOWED_HARDCODED_COLORS: Readonly<Record<string, ReadonlySet<string>>> = {
  'assistant/bot-computer.css': new Set([
    'rgb(24 44 68 / 0.06)',
    'rgb(37 63 83 / 0.1)',
    'rgb(29 47 72 / 0.15)',
  ]),
}

const RUNTIME_AND_LIBRARY_VARS = new Set([
  '--avatar-pointer-x',
  '--avatar-pointer-y',
  '--avatar-stack-ring',
  '--browser-progress',
  '--lg-rim',
  '--lg-ring',
  '--mention-color',
  '--radix-collapsible-content-height',
  '--radix-dropdown-menu-content-transform-origin',
  '--radix-tooltip-content-transform-origin',
  '--radix-dropdown-menu-content-available-height',
  '--radix-dropdown-menu-content-available-width',
  '--radix-dropdown-menu-trigger-width',
  '--radix-tooltip-content-available-width',
  '--rail-bot-color',
  '--settings-segment-count',
  '--settings-segment-position',
  '--split-template',
  '--tab-count',
  '--tab-index',
  '--thread-bottom-fade-opacity',
  '--thread-top-fade-opacity',
  '--titlebar-chat-center-ratio',
])

const rendererRoot = fileURLToPath(new URL('./', import.meta.url))
const tokenSource = join('assistant', 'tokens.css')

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function parseTokensCss(css: string): ReadonlySet<string> {
  const shared = new Set<string>()
  const dark = new Set<string>()
  const light = new Set<string>()
  for (const [, rawSelector = '', body = ''] of stripComments(css).matchAll(
    /([^{}]+)\{([^}]*)\}/g,
  )) {
    const selector = squash(rawSelector)
    const target =
      selector === ':root'
        ? shared
        : selector === ":root, :root[data-theme='dark']"
          ? dark
          : selector === ":root[data-theme='light']"
            ? light
            : null
    if (!target) continue
    for (const decl of body.split(';')) {
      const match = /^(--[\w-]+)\s*:/.exec(squash(decl))
      if (match?.[1]) target.add(match[1])
    }
  }
  const defined = new Set<string>(shared)
  for (const name of dark) {
    if (light.has(name)) defined.add(name)
  }
  return defined
}

function collectLocalCustomProps(files: readonly string[]): ReadonlySet<string> {
  const local = new Set<string>()
  for (const file of files) {
    const source = stripComments(readFileSync(file, 'utf8'))
    for (const match of source.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/gm)) {
      if (match[1]) local.add(match[1])
    }
  }
  return local
}

export function tokenSweepHits(css: string): string[] {
  const source = stripComments(css)
  return [...source.matchAll(HEX), ...source.matchAll(OLD_NAME)].map((match) => match[0])
}

export function hardcodedColorHits(
  css: string,
  allowed: ReadonlySet<string> = new Set(),
): string[] {
  const source = stripComments(css)
  const hits: string[] = []
  let depth = 0
  let forcedColorsDepth = -1
  let pendingProp = ''
  let pendingValue = ''
  let inValue = false

  const flushDecl = () => {
    const prop = pendingProp.trim().toLowerCase()
    const value = pendingValue.trim()
    pendingProp = ''
    pendingValue = ''
    inValue = false
    if (!prop || !value || NON_COLOR_PROPERTIES.has(prop)) return
    const cleaned = value.replace(/url\([^)]*\)/gi, '').replace(/'[^']*'|"[^"]*"/g, '')
    for (const match of cleaned.matchAll(HEX)) {
      if (!allowed.has(match[0])) hits.push(match[0])
    }
    for (const match of cleaned.matchAll(COLOR_FN)) {
      const expr = match[0]
      if (/^[a-z]+\(\s*from\s+var\(--/i.test(expr)) continue
      if (!allowed.has(expr)) hits.push(expr)
    }
    for (const match of cleaned.matchAll(NAMED_COLOR)) {
      if (!allowed.has(match[0])) hits.push(match[0])
    }
    if (forcedColorsDepth < 0) {
      for (const match of cleaned.matchAll(SYSTEM_COLOR)) {
        if (!allowed.has(match[0])) hits.push(match[0])
      }
    }
  }

  let selectorBuf = ''
  for (let i = 0; i < source.length; i++) {
    const ch = source[i] ?? ''
    if (ch === '{') {
      if (/forced-colors\s*:\s*active/i.test(selectorBuf)) forcedColorsDepth = depth + 1
      depth++
      selectorBuf = ''
      pendingProp = ''
      pendingValue = ''
      inValue = false
    } else if (ch === '}') {
      if (inValue) flushDecl()
      if (depth === forcedColorsDepth) forcedColorsDepth = -1
      depth = Math.max(0, depth - 1)
      selectorBuf = ''
    } else if (ch === ';' && depth > 0) {
      if (inValue) flushDecl()
      selectorBuf = ''
    } else if (ch === ':' && depth > 0 && !inValue && !selectorBuf.includes('@')) {
      const lookahead = source.slice(i, i + 2)
      const before = pendingProp.trim()
      if (lookahead === '::' || !/^(--[\w-]+|[a-z-]+)$/i.test(before)) {
        selectorBuf += ch
        pendingProp = ''
      } else {
        inValue = true
      }
    } else if (inValue) {
      pendingValue += ch
    } else {
      selectorBuf += ch
      if (depth > 0) pendingProp += ch
    }
  }
  return hits
}

export function undefinedVarHits(
  css: string,
  definedTokens: ReadonlySet<string>,
  localCustomProps: ReadonlySet<string>,
  allowedVars: ReadonlySet<string> = RUNTIME_AND_LIBRARY_VARS,
): string[] {
  const source = stripComments(css)
  const hits: string[] = []
  for (const match of source.matchAll(/var\(\s*(--[\w-]+)/g)) {
    const name = match[1]
    if (!name) continue
    if (definedTokens.has(name) || localCustomProps.has(name) || allowedVars.has(name)) continue
    hits.push(name)
  }
  return hits
}

function rendererStyles(): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (name.endsWith('.css') && relative(rendererRoot, path) !== tokenSource)
        files.push(path)
    }
  }
  walk(rendererRoot)
  return files.sort()
}

describe('renderer token sweep', () => {
  it('flags a raw hex and an old variable, and keeps semantic names', () => {
    const sample = [
      'color: #fff; background: var(--surface-1);',
      'border-color: var(--danger); color: var(--text);',
      '/* paint over each other (#835) */',
      'color: var(--text-primary); background: var(--bg-pane);',
      'border-color: var(--border-secondary-translucent);',
      'color: var(--text-danger-primary); background: var(--chrome-bar);',
      'background: var(--bg-hover);',
    ].join('\n')
    expect(tokenSweepHits(sample).sort()).toEqual(['#fff', '--danger', '--surface-1', '--text'])
  })

  it('flags hardcoded rgb/hsl/named/system colors and keeps relative token colors and forced-colors', () => {
    const sample = [
      '.bad {',
      '  color: white;',
      '  background: rgb(255 255 255 / 0.5);',
      '  border-color: hsl(210 50% 40%);',
      '  box-shadow: var(--shadow-lg, 0 2px 4px rgba(0, 0, 0, 0.2));',
      '  outline-color: Highlight;',
      '}',
      '.good {',
      '  color: oklch(from var(--accent) 0.6 0.15 h);',
      '  text-shadow: 0 1px 3px rgb(from var(--shadow-ink-primary) r g b / 0.8);',
      '  background: var(--bg-elevated);',
      '}',
      '@media (min-width: 600px) {',
      '  button:hover { background: black }',
      '}',
      '@media (forced-colors: active) {',
      '  .good:focus-visible { background: Highlight; color: HighlightText; }',
      '}',
    ].join('\n')
    expect(hardcodedColorHits(sample)).toEqual([
      'white',
      'rgb(255 255 255 / 0.5)',
      'hsl(210 50% 40%)',
      'rgba(0, 0, 0, 0.2)',
      'Highlight',
      'black',
    ])
  })

  it('flags undefined var(--token) references', () => {
    const tokens = new Set(['--bg-pane', '--text-primary'])
    const local = new Set(['--local-gap'])
    const sample =
      '.a { background: var(--bg-pane); gap: var(--local-gap); line-height: var(--leading-normal); }'
    expect(undefinedVarHits(sample, tokens, local, new Set())).toEqual(['--leading-normal'])
  })

  it('finds no raw hex or pre-#872 variable in renderer CSS', () => {
    const files = rendererStyles()
    expect(files.length).toBeGreaterThan(10)
    expect(files.some((file) => file.endsWith('panel.css'))).toBe(true)

    const hits = files.flatMap((file) =>
      tokenSweepHits(readFileSync(file, 'utf8')).map(
        (hit) => `${relative(rendererRoot, file)}: ${hit}`,
      ),
    )
    expect(hits).toEqual([])
  })

  it('finds no hardcoded colors outside tokens.css and the explicit allowlist', () => {
    const files = rendererStyles()
    const hits = files.flatMap((file) => {
      const rel = relative(rendererRoot, file).replace(/\\/g, '/')
      const allowed = ALLOWED_HARDCODED_COLORS[rel]
      return hardcodedColorHits(readFileSync(file, 'utf8'), allowed).map((hit) => `${rel}: ${hit}`)
    })
    expect(hits).toEqual([])
  })

  it('finds no undefined var(--token) in renderer CSS', () => {
    const files = rendererStyles()
    const definedTokens = parseTokensCss(readFileSync(join(rendererRoot, tokenSource), 'utf8'))
    const localCustomProps = collectLocalCustomProps(files)
    const hits = files.flatMap((file) => {
      const rel = relative(rendererRoot, file).replace(/\\/g, '/')
      return undefinedVarHits(readFileSync(file, 'utf8'), definedTokens, localCustomProps).map(
        (hit) => `${rel}: ${hit}`,
      )
    })
    expect(hits).toEqual([])
  })
})
