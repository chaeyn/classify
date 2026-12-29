// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { Markdown } from './Markdown'
import { StreamingMarkdown } from './StreamingMarkdown'
import {
  readVisualizePalette,
  VISUALIZE_MAX_HEIGHT,
  VISUALIZE_MIN_HEIGHT,
  VISUALIZE_PLACEHOLDER_HEIGHT,
} from './VisualizeFigure'

class StubResizeObserver {
  static instances: StubResizeObserver[] = []
  readonly observed: Element[] = []
  private readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    StubResizeObserver.instances.push(this)
  }
  observe(element: Element): void {
    this.observed.push(element)
  }
  unobserve(): void {}
  disconnect(): void {}
  trigger(): void {
    this.callback([], this as unknown as ResizeObserver)
  }
}

const fenced = (language: string, body: string): string => `\`\`\`${language}\n${body}\n\`\`\``

beforeEach(() => {
  StubResizeObserver.instances = []
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setCurrentLanguage('en', [])
})

describe('inline visualize blocks in Markdown', () => {
  it('renders a visualize fence as a figure with a sandboxed iframe', () => {
    const source = '<div class="flow">Build -> Test</div><script>window.__pwned = 1</script>'
    const { container } = render(<Markdown text={fenced('visualize', source)} breaks />)
    const figure = container.querySelector('figure.md-visualize')
    const iframe = container.querySelector('figure.md-visualize iframe')
    expect(figure).not.toBeNull()
    expect(iframe).not.toBeNull()
    expect(container.querySelector('.markdown pre')).toBeNull()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-same-origin')
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-scripts')
    expect(iframe?.getAttribute('title')).toBe('Visualization')
    expect(iframe?.getAttribute('referrerpolicy')).toBe('no-referrer')
    const srcdoc = iframe?.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('<div class="flow">Build -&gt; Test</div>')
    expect(srcdoc).not.toContain('<script')
    expect(srcdoc).not.toContain('__pwned')
    expect(srcdoc).toContain("script-src 'none'")
    expect(srcdoc).toContain("default-src 'none'")
    expect(srcdoc).toContain('--viz-card:')
    expect(iframe?.getAttribute('height')).toBe(String(VISUALIZE_PLACEHOLDER_HEIGHT))
  })

  it('renders more than one visualize block in one message', () => {
    const text = [
      'First.',
      fenced('visualize', '<div class="one">One</div>'),
      'Second.',
      fenced('visualize', '<div class="two">Two</div>'),
    ].join('\n\n')
    const { container } = render(<Markdown text={text} breaks />)
    const figures = container.querySelectorAll('figure.md-visualize')
    expect(figures).toHaveLength(2)
    const frames = container.querySelectorAll('figure.md-visualize iframe')
    expect(frames).toHaveLength(2)
    expect(frames[0]?.getAttribute('srcdoc')).toContain('class="one"')
    expect(frames[1]?.getAttribute('srcdoc')).toContain('class="two"')
    expect(frames[0]?.getAttribute('srcdoc')).not.toContain('class="two"')
  })

  it('matches the language after trimming and ignoring case', () => {
    const { container } = render(
      <Markdown text={'```   Visualize  \n<div>Hello</div>\n```'} breaks />,
    )
    expect(container.querySelector('figure.md-visualize iframe')).not.toBeNull()
    expect(container.querySelector('pre')).toBeNull()
  })

  it('keeps html, plain, indented, inline, and extra-info code as code', () => {
    const text = [
      fenced('html', '<div class="kept">HTML</div>'),
      fenced('text', 'plain text'),
      fenced('visualize title=Example', '<div class="extra">Extra</div>'),
      '    <div class="indented">Indented</div>',
      'Inline `visualize` stays inline.',
    ].join('\n\n')
    const { container } = render(<Markdown text={text} breaks />)
    expect(container.querySelector('figure.md-visualize')).toBeNull()
    expect(container.querySelectorAll('pre').length).toBeGreaterThanOrEqual(4)
    expect(container.querySelector('pre code')?.textContent).toBe('<div class="kept">HTML</div>\n')
    expect(container.textContent).toContain('visualize')
    expect(container.querySelector('p code')?.textContent).toBe('visualize')
  })

  it('falls back to the code block for empty, oversized, and stripped blocks', () => {
    const oversized = `<div>${'a'.repeat(70 * 1024)}</div>`
    const onlyScript = '<script>window.__bad = 1</script>'
    for (const body of ['', '   ', onlyScript, oversized]) {
      cleanup()
      const text = fenced('visualize', body)
      const { container } = render(<Markdown text={text} breaks />)
      expect(container.querySelector('figure.md-visualize')).toBeNull()
      expect(container.querySelector('pre code')?.className).toContain('language-visualize')
      expect(container.querySelector('pre code')?.textContent?.trim()).toBe(body.trim())
    }
  })

  it('localizes the iframe title in Korean', () => {
    setCurrentLanguage('ko', [])
    const { container } = render(<Markdown text={fenced('visualize', '<div>안내</div>')} breaks />)
    expect(container.querySelector('iframe')?.getAttribute('title')).toBe('시각화')
  })
})

describe('VisualizeFigure height and theme', () => {
  it('measures height on load and on resize, clamping to 24-640 px', () => {
    const { container } = render(
      <Markdown text={fenced('visualize', '<div class="tall">Tall</div>')} breaks />,
    )
    const iframe = container.querySelector('iframe')
    if (iframe === null) throw new Error('no iframe')
    expect(iframe.style.height).toBe(`${VISUALIZE_PLACEHOLDER_HEIGHT}px`)

    const doc = { html: 100, body: 200 }
    Object.defineProperty(iframe, 'contentDocument', {
      configurable: true,
      get: () => ({
        documentElement: {
          get scrollHeight() {
            return doc.html
          },
        },
        body: {
          get scrollHeight() {
            return doc.body
          },
        },
      }),
    })

    fireEvent.load(iframe)
    expect(iframe.style.height).toBe('200px')
    expect(iframe.getAttribute('height')).toBe('200')

    doc.html = 1000
    doc.body = 120
    fireEvent.load(iframe)
    expect(iframe.style.height).toBe(`${VISUALIZE_MAX_HEIGHT}px`)

    doc.html = 5
    doc.body = 4
    fireEvent.load(iframe)
    expect(iframe.style.height).toBe(`${VISUALIZE_MIN_HEIGHT}px`)

    doc.html = 400
    doc.body = 0
    const observer = StubResizeObserver.instances.at(-1)
    expect(observer?.observed).toContain(container.querySelector('figure.md-visualize'))
    act(() => observer?.trigger())
    expect(iframe.style.height).toBe('400px')
  })

  it('rounds fractional content height up so short visuals never scroll', () => {
    const { container } = render(
      <Markdown text={fenced('visualize', '<div class="fractional">Fractional</div>')} breaks />,
    )
    const iframe = container.querySelector('iframe')
    if (iframe === null) throw new Error('no iframe')
    Object.defineProperty(iframe, 'contentDocument', {
      configurable: true,
      get: () => ({
        documentElement: {
          scrollHeight: 111,
          getBoundingClientRect: () => ({ height: 111.4 }),
        },
        body: {
          scrollHeight: 111,
          getBoundingClientRect: () => ({ height: 111.4 }),
        },
      }),
    })

    fireEvent.load(iframe)
    expect(iframe.style.height).toBe('112px')
    expect(iframe.getAttribute('height')).toBe('112')
  })

  it('re-reads palette tokens from the nearest themed container and rebuilds on theme change', async () => {
    const style = document.createElement('style')
    style.textContent =
      '[data-theme="dark"] { --surface-raised: #111111; --text: #eeeeee; --accent: #0000ff; --font-size-md: 14px; } [data-theme="light"] { --surface-raised: #fafafa; --text: #222222; --accent: #ff0000; --font-size-md: 15px; }'
    document.head.appendChild(style)
    try {
      const { container } = render(
        <div data-theme="dark">
          <Markdown text={fenced('visualize', '<div>Themed</div>')} breaks />
        </div>,
      )
      const wrapper = container.querySelector('[data-theme="dark"]')
      if (wrapper === null) throw new Error('no wrapper')
      const iframe = container.querySelector('iframe')
      const srcdoc = () => container.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
      expect(srcdoc()).toContain('--viz-card:#111111')
      expect(srcdoc()).toContain('--viz-fg:#eeeeee')
      expect(srcdoc()).toContain('--viz-accent:#0000ff')
      expect(srcdoc()).toContain('--viz-font-size:14px')
      expect(iframe).not.toBeNull()

      act(() => wrapper.setAttribute('data-theme', 'light'))
      await waitFor(() => expect(srcdoc()).toContain('--viz-card:#fafafa'))
      expect(srcdoc()).toContain('--viz-fg:#222222')
      expect(srcdoc()).toContain('--viz-accent:#ff0000')
      expect(srcdoc()).toContain('--viz-font-size:15px')
      expect(container.querySelector('iframe')).toBe(iframe)
    } finally {
      style.remove()
    }
  })

  it('reads the palette from the nearest themed container', () => {
    const host = document.createElement('div')
    host.setAttribute('data-theme', 'dark')
    host.style.setProperty('--surface-raised', '#123456')
    host.style.setProperty('--text', '#abcdef')
    document.body.appendChild(host)
    try {
      const palette = readVisualizePalette(host)
      expect(palette.card).toBe('#123456')
      expect(palette.fg).toBe('#abcdef')
    } finally {
      host.remove()
    }
  })

  it('does not remount the iframe on unrelated re-renders', () => {
    const text = fenced('visualize', '<div>Stable</div>')
    const member = { id: 'bot-a', name: 'Bot A', displayName: 'Bot A' }
    const view = render(<Markdown text={text} breaks />)
    const first = view.container.querySelector('iframe')
    if (first === null) throw new Error('no iframe')
    const srcdoc = first.getAttribute('srcdoc')
    view.rerender(<Markdown text={text} breaks mentionMembers={[member]} />)
    expect(view.container.querySelector('iframe')).toBe(first)
    expect(view.container.querySelector('iframe')?.getAttribute('srcdoc')).toBe(srcdoc)
    view.rerender(<Markdown text={`${text}\n\nMore text.`} breaks mentionMembers={[member]} />)
    expect(view.container.querySelector('iframe')).toBe(first)
    expect(view.container.querySelector('iframe')?.getAttribute('srcdoc')).toBe(srcdoc)
  })
})

describe('streaming visualize blocks', () => {
  it('shows a placeholder while streaming and no iframe or code dump', () => {
    const text = fenced('visualize', '<div class="live">Live</div>')
    const { container } = render(<StreamingMarkdown text={text} breaks />)
    const figure = container.querySelector('figure.md-visualize')
    expect(figure?.getAttribute('data-streaming')).toBe('true')
    expect(container.textContent).toBe('Drawing visualization…')
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('pre')).toBeNull()
    expect(container.querySelector('code')).toBeNull()
  })

  it('shows the placeholder for a partially streamed fence', () => {
    const { container } = render(
      <StreamingMarkdown text={'```visualize\n<div class="live">Li'} breaks />,
    )
    expect(container.querySelector('figure.md-visualize')?.getAttribute('data-streaming')).toBe(
      'true',
    )
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('pre')).toBeNull()
  })

  it('keeps extra-info and other language fences as code while streaming', () => {
    const text = [
      fenced('visualize title=Example', '<div>Extra</div>'),
      fenced('html', '<div>HTML</div>'),
    ].join('\n\n')
    const { container } = render(<StreamingMarkdown text={text} breaks />)
    expect(container.querySelector('figure.md-visualize')).toBeNull()
    expect(container.querySelectorAll('pre')).toHaveLength(2)
  })

  it('renders the iframe when the message is final', () => {
    const text = fenced('visualize', '<div class="final">Final</div>')
    const { container } = render(<Markdown text={text} breaks />)
    expect(container.querySelector('figure.md-visualize iframe')).not.toBeNull()
    expect(container.textContent).not.toContain('Drawing visualization')
    expect(
      container.querySelector('figure.md-visualize')?.getAttribute('data-streaming'),
    ).toBeNull()
  })
})
