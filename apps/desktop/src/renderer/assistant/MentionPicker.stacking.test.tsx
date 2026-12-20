// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer, type ComposerUploads } from './Composer'
import { UiProvider } from './ui'

const here = dirname(fileURLToPath(import.meta.url))
const panelCss = readFileSync(resolve(here, 'panel.css'), 'utf8')
const tokensCss = readFileSync(resolve(here, 'tokens.css'), 'utf8')

type Decls = Map<string, string>
type Rules = Map<string, Decls>

function cssRules(css: string): Rules {
  const rules: Rules = new Map()
  const squashed = css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(squashed)) !== null) {
    const body = match[2] ?? ''
    for (const selector of (match[1] ?? '').split(',').map((part) => part.trim())) {
      if (!selector) continue
      let decls = rules.get(selector)
      if (!decls) {
        decls = new Map()
        rules.set(selector, decls)
      }
      for (const declaration of body.split(';')) {
        const colon = declaration.indexOf(':')
        if (colon < 0) continue
        const property = declaration.slice(0, colon).trim()
        const value = declaration.slice(colon + 1).trim()
        if (property) decls.set(property, value)
      }
    }
  }
  return rules
}

function tokens(css: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (match[1] && match[2]) values.set(match[1], match[2].trim())
  }
  return values
}

const rules = cssRules(panelCss)
const tokenValues = tokens(tokensCss)

function resolveValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  let resolved = value
  for (let pass = 0; pass < 4 && resolved.includes('var('); pass += 1) {
    resolved = resolved.replace(
      /var\((--[\w-]+)(?:\s*,\s*([^)]+))?\)/g,
      (_whole, name: string, fallback: string | undefined) =>
        tokenValues.get(name) ?? fallback?.trim() ?? '',
    )
  }
  return resolved
}

function declsOf(element: Element): Decls {
  const merged: Decls = new Map()
  for (const name of element.classList) {
    const block = rules.get(`.${name}`)
    if (!block) continue
    for (const [property, value] of block) merged.set(property, value)
  }
  return merged
}

function zIndexOf(selector: string): number {
  const value = declsOfSelector(selector).get('z-index')
  const resolved = resolveValue(value)
  const number = Number(resolved)
  if (!Number.isFinite(number)) {
    throw new Error(`z-index for ${selector} is not a number: ${String(value)}`)
  }
  return number
}

function declsOfSelector(selector: string): Decls {
  const block = rules.get(selector)
  if (!block) throw new Error(`missing selector ${selector}`)
  return block
}

function createsStackingContext(decls: Decls): boolean {
  const position = decls.get('position') ?? 'static'
  const zIndex = decls.get('z-index')
  if (position === 'fixed' || position === 'sticky') return true
  if (position !== 'static' && zIndex !== undefined && zIndex !== 'auto') return true
  const willChange = decls.get('will-change')
  if (
    willChange &&
    /transform|opacity|filter|backdrop-filter|perspective|clip-path|mask|isolation/.test(willChange)
  ) {
    return true
  }
  if (decls.get('isolation') === 'isolate') return true
  if ((decls.get('transform') ?? 'none') !== 'none') return true
  if ((decls.get('filter') ?? 'none') !== 'none') return true
  if ((decls.get('backdrop-filter') ?? 'none') !== 'none') return true
  if ((decls.get('mix-blend-mode') ?? 'normal') !== 'normal') return true
  if (/paint|layout|strict|content/.test(decls.get('contain') ?? '')) return true
  const opacity = decls.get('opacity')
  if (opacity !== undefined && Number(opacity) < 1) return true
  return false
}

function effectiveLayer(element: Element): number {
  const chain: Element[] = []
  for (
    let current: Element | null = element;
    current && current !== document.body && current !== document.documentElement;
    current = current.parentElement
  ) {
    chain.push(current)
  }
  for (const node of chain.reverse()) {
    const decls = declsOf(node)
    if (!createsStackingContext(decls)) continue
    const zIndex = resolveValue(decls.get('z-index'))
    return zIndex === undefined || zIndex === 'auto' ? 0 : Number(zIndex)
  }
  return 0
}

function mentionMembers() {
  return [
    { id: 'field-notes', name: 'Field Notes', displayName: 'Field Notes' },
    { id: 'morning-brief', name: 'Morning brief', displayName: 'Morning brief' },
  ]
}

function renderComposer({
  notice = null,
  uploads = null,
}: {
  notice?: string | null
  uploads?: ComposerUploads | null
} = {}) {
  const view = render(
    <Composer
      placeholder="Message Team"
      running={false}
      disabled={false}
      notice={notice}
      uploads={uploads}
      mentionMembers={mentionMembers()}
      onSend={vi.fn()}
      onAbort={vi.fn()}
    />,
    { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Team' })
  return { input, ...view }
}

function openMentionPicker(input: HTMLTextAreaElement): HTMLElement {
  fireEvent.change(input, { target: { value: '@' } })
  input.setSelectionRange(1, 1)
  fireEvent.select(input)
  return screen.getByRole('listbox')
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
})

describe('mention picker stacking', () => {
  it('paints above the thread fade and scroll-to-bottom bar while keeping the bar on its own paint layer', () => {
    const { input } = renderComposer()
    const picker = openMentionPicker(input)
    const bar = document.querySelector('.composer-bar')
    expect(bar).toBeTruthy()
    if (!bar) return

    const fadeLayer = zIndexOf(
      '.assistant:not([data-popout]) .conversation-main > .thread-frame:has(+ .composer-dock)::after',
    )
    const scrollLayer = zIndexOf('.scroll-to-bottom-bar')
    const dropLayer = zIndexOf('.drop-overlay')
    const pickerLayer = effectiveLayer(picker)

    expect(fadeLayer).toBe(1)
    expect(scrollLayer).toBe(2)
    expect(picker.getAttribute('role')).toBe('listbox')
    expect(effectiveLayer(picker)).toBe(zIndexOf('.mention-picker'))
    expect(pickerLayer).toBeGreaterThan(Math.max(fadeLayer, scrollLayer))
    expect(zIndexOf('.mention-picker')).toBe(Number(tokenValues.get('--z-menu')))

    expect(effectiveLayer(bar)).toBe(0)
    expect(effectiveLayer(bar)).toBeLessThan(dropLayer)
    expect(zIndexOf('.mention-picker')).toBeLessThan(Number(tokenValues.get('--z-rail')))
    expect(zIndexOf('.mention-picker')).toBeLessThan(Number(tokenValues.get('--z-overlay')))
    expect(zIndexOf('.mention-picker')).toBeLessThan(Number(tokenValues.get('--z-tooltip')))

    expect(declsOf(bar).get('will-change')).toBe('transform')
    expect(picker.closest('.composer-bar')).toBeNull()
    expect(picker.parentElement).toBe(bar.parentElement)
  })

  it('anchors the picker to the composer bar box when an error or upload hint is visible', () => {
    const uploads: ComposerUploads = {
      upload: () => new Promise(() => undefined),
      cancelUpload: vi.fn(),
    }
    const { input } = renderComposer({ notice: 'Could not send', uploads })
    fireEvent.change(screen.getByTestId('composer-file-input'), {
      target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] },
    })
    const picker = openMentionPicker(input)
    const bar = document.querySelector('.composer-bar')
    const error = document.querySelector('.composer-error')
    const hint = document.querySelector('.composer-hint')
    expect(bar).toBeTruthy()
    expect(error).toBeTruthy()
    expect(hint).toBeTruthy()
    if (!bar) return

    expect(picker.parentElement).toBe(bar.parentElement)
    expect(picker.parentElement?.contains(error as Node)).toBe(false)
    expect(picker.parentElement?.contains(hint as Node)).toBe(false)

    const containingBlock = declsOf(bar.parentElement as Element)
    expect(containingBlock.get('position')).toBe('relative')
    expect(createsStackingContext(containingBlock)).toBe(false)

    const pickerDecls = declsOf(picker)
    expect(pickerDecls.get('position')).toBe('absolute')
    expect(pickerDecls.get('left')).toBe('0')
    expect(pickerDecls.get('bottom')).toBe('calc(100% + var(--space-1-5))')
    expect(pickerDecls.get('width')).toBe('min(var(--menu-width), 100%)')
  })
})
