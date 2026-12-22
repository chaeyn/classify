const DROP_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'optgroup',
  'audio',
  'video',
  'source',
  'track',
  'template',
  'noscript',
  'foreignobject',
  'animate',
  'animatecolor',
  'animatemotion',
  'animatetransform',
  'set',
  'discard',
])

const DROP_ATTRIBUTES = new Set([
  'target',
  'ping',
  'srcdoc',
  'srcset',
  'imagesrcset',
  'formaction',
  'action',
  'background',
  'poster',
  'form',
  'http-equiv',
  'xml:base',
  'base',
])

const GROUP_AT_RULES = new Set(['media', 'supports', 'layer', 'container'])

function isControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function cleanUrl(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || isControl(trimmed)) return null
  return trimmed
}

function allowedAnchorHref(value: string): string | null {
  const url = cleanUrl(value)
  if (!url) return null
  if (url.startsWith('#')) return url
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) return url
  return null
}

function allowedResourceUrl(value: string): string | null {
  const url = cleanUrl(value)
  if (!url) return null
  if (/^(?:data:|blob:)/i.test(url) || url.startsWith('#')) return url
  return null
}

function urlsSafe(value: string): boolean {
  const lower = value.toLowerCase()
  let index = 0
  while (index < lower.length) {
    const at = lower.indexOf('url(', index)
    if (at === -1) return true
    let cursor = at + 4
    while (cursor < value.length && /\s/.test(value[cursor] ?? '')) cursor += 1
    const quote = value[cursor] === '"' || value[cursor] === "'" ? value[cursor] : ''
    if (quote) cursor += 1
    const start = cursor
    while (cursor < value.length) {
      if (quote) {
        if (value[cursor] === '\\') {
          cursor += 2
          continue
        }
        if (value[cursor] === quote) break
      } else if (value[cursor] === ')') {
        break
      }
      cursor += 1
    }
    const raw = value.slice(start, cursor)
    if (!allowedResourceUrl(raw)) return false
    if (quote) {
      cursor += 1
      while (cursor < value.length && /\s/.test(value[cursor] ?? '')) cursor += 1
      if (value[cursor] !== ')') return false
    }
    index = cursor + 1
  }
  return true
}

function valueSafe(value: string): boolean {
  if (value.includes('\\')) return false
  if (/expression\s*\(/i.test(value)) return false
  if (/(?:^|[^\w])(?:-webkit-)?image-set\s*\(/i.test(value)) return false
  if (!urlsSafe(value)) return false
  return true
}

function safeDeclaration(property: string, value: string): boolean {
  const name = property.trim()
  if (!name || !value.trim()) return false
  if (name.startsWith('--')) return valueSafe(value)
  const lower = name.toLowerCase()
  if (lower === 'behavior' || lower === '-moz-binding') return false
  if (lower === 'position' && /fixed/i.test(value)) return false
  return valueSafe(value)
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let depthParen = 0
  let depthBracket = 0
  let quote = ''
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ''
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = ''
      continue
    }
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '(') depthParen += 1
    else if (char === ')') depthParen = Math.max(0, depthParen - 1)
    else if (char === '[') depthBracket += 1
    else if (char === ']') depthBracket = Math.max(0, depthBracket - 1)
    else if (char === separator && depthParen === 0 && depthBracket === 0) {
      parts.push(text.slice(start, index))
      start = index + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function declarationList(css: string): string[] {
  const kept: string[] = []
  for (const raw of splitTopLevel(css, ';')) {
    let quote = ''
    let depthParen = 0
    let colon = -1
    for (let index = 0; index < raw.length; index += 1) {
      const char = raw[index] ?? ''
      if (quote) {
        if (char === '\\') index += 1
        else if (char === quote) quote = ''
        continue
      }
      if (char === '"' || char === "'") quote = char
      else if (char === '(') depthParen += 1
      else if (char === ')') depthParen = Math.max(0, depthParen - 1)
      else if (char === ':' && depthParen === 0) {
        colon = index
        break
      }
    }
    if (colon <= 0) continue
    const property = raw.slice(0, colon).trim()
    const value = raw.slice(colon + 1).trim()
    if (safeDeclaration(property, value)) kept.push(`${property}: ${value}`)
  }
  return kept
}

function stripComments(css: string): string {
  let out = ''
  let index = 0
  let quote = ''
  while (index < css.length) {
    const char = css[index] ?? ''
    if (quote) {
      out += char
      if (char === '\\' && index + 1 < css.length) {
        out += css[index + 1] ?? ''
        index += 2
        continue
      }
      if (char === quote) quote = ''
      index += 1
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      out += char
      index += 1
      continue
    }
    if (char === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      if (end === -1) break
      index = end + 2
      continue
    }
    out += char
    index += 1
  }
  return out
}

function scanner(text: string, start: number, stops: string): number {
  let index = start
  let quote = ''
  let depthParen = 0
  let depthBracket = 0
  while (index < text.length) {
    const char = text[index] ?? ''
    if (quote) {
      if (char === '\\') index += 2
      else {
        if (char === quote) quote = ''
        index += 1
      }
      continue
    }
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      index += 1
      continue
    }
    if (char === '(') depthParen += 1
    else if (char === ')') depthParen = Math.max(0, depthParen - 1)
    else if (char === '[') depthBracket += 1
    else if (char === ']') depthBracket = Math.max(0, depthBracket - 1)
    else if (depthParen === 0 && depthBracket === 0 && stops.includes(char)) {
      return index
    }
    index += 1
  }
  return -1
}

function matchingBrace(text: string, open: number): number {
  let depth = 1
  let index = open + 1
  let quote = ''
  while (index < text.length) {
    const char = text[index] ?? ''
    if (quote) {
      if (char === '\\') index += 2
      else {
        if (char === quote) quote = ''
        index += 1
      }
      continue
    }
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      index += 1
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
    index += 1
  }
  return -1
}

function scopeCss(css: string, scope: string): string {
  let out = ''
  let index = 0
  while (index < css.length) {
    while (index < css.length && /\s/.test(css[index] ?? '')) index += 1
    if (index >= css.length) break
    if (css[index] === '}') {
      index += 1
      continue
    }
    if (css[index] === '@') {
      const stop = scanner(css, index + 1, '{;')
      if (stop === -1) break
      if (css[stop] === ';') {
        index = stop + 1
        continue
      }
      const header = css.slice(index, stop).trim()
      const close = matchingBrace(css, stop)
      if (close === -1) break
      const name = /^@([\w-]+)/.exec(header)?.[1]?.toLowerCase() ?? ''
      if (GROUP_AT_RULES.has(name) && !/url\s*\(/i.test(header)) {
        const inner = scopeCss(css.slice(stop + 1, close), scope)
        if (inner.trim()) out += `${header} {\n${inner}}\n`
      }
      index = close + 1
      continue
    }
    const open = scanner(css, index, '{}')
    if (open === -1 || css[open] === '}') {
      if (open === -1) break
      index = open + 1
      continue
    }
    const selector = css.slice(index, open).trim()
    const close = matchingBrace(css, open)
    if (close === -1) break
    const declarations = declarationList(css.slice(open + 1, close))
    if (selector && declarations.length > 0) {
      const selectors = splitTopLevel(selector, ',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => `${scope} ${part}`)
      if (selectors.length > 0) {
        out += `${selectors.join(', ')} {\n${declarations.map((decl) => `  ${decl};`).join('\n')}\n}\n`
      }
    }
    index = close + 1
  }
  return out
}

export function sanitizeDocxCss(css: string, scope = '.file-docx-pages'): string {
  return scopeCss(stripComments(css), scope)
}

function sanitizeAttributes(element: Element, tag: string): void {
  for (const attribute of Array.from(element.attributes)) {
    const name = attribute.name.toLowerCase()
    const value = attribute.value
    if (name.startsWith('on') || DROP_ATTRIBUTES.has(name)) {
      element.removeAttribute(attribute.name)
      continue
    }
    if (name === 'style') {
      const declarations = declarationList(value)
      if (declarations.length > 0) element.setAttribute('style', declarations.join('; '))
      else element.removeAttribute('style')
      continue
    }
    if (name === 'href' || name === 'xlink:href') {
      const allowed = tag === 'a' ? allowedAnchorHref(value) : allowedResourceUrl(value)
      if (allowed === null) element.removeAttribute(attribute.name)
      else if (allowed !== value) element.setAttribute(attribute.name, allowed)
      continue
    }
    if (name === 'src') {
      const allowed = allowedResourceUrl(value)
      if (allowed === null) element.removeAttribute(attribute.name)
      else if (allowed !== value) element.setAttribute(attribute.name, allowed)
      continue
    }
    if (/url\s*\(/i.test(value) && !valueSafe(value)) {
      element.removeAttribute(attribute.name)
    }
  }
}

export function sanitizeDocxTree(root: ParentNode, scope = '.file-docx-pages'): void {
  const walk = (parent: ParentNode) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType !== 1) continue
      const element = node as Element
      const tag = element.localName.toLowerCase()
      if (DROP_TAGS.has(tag)) {
        element.remove()
        continue
      }
      if (tag === 'style') {
        const css = sanitizeDocxCss(element.textContent ?? '', scope)
        if (css.trim()) element.textContent = css
        else element.remove()
        continue
      }
      sanitizeAttributes(element, tag)
      walk(element)
    }
  }
  walk(root)
}
