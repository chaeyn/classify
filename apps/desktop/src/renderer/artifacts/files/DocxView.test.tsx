/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UiProvider } from '../../assistant/ui'
import { DocxView } from './DocxView'
import { sanitizeDocxTree } from './docxSanitize'
import {
  anchorRun,
  buildDocx,
  externalLinkRel,
  hyperlinkRun,
  imageRun,
  paragraph,
} from './docx.test-util'

const workspace = vi.hoisted(() => ({
  openUrlInPane: vi.fn(),
  getWorkspaceState: vi.fn(() => ({ focusedPaneId: null, tree: null })),
}))

vi.mock('../../workspace/workspaceStore', () => workspace)

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const objectUrls = { made: 0, revoked: [] as string[] }
URL.createObjectURL = () => {
  objectUrls.made += 1
  return `blob:test/${String(objectUrls.made)}`
}
URL.revokeObjectURL = (url: string) => {
  objectUrls.revoked.push(url)
}

const openExternal = vi.fn(async () => {})

let scrollWidth = 600
let originalClientWidth: PropertyDescriptor | undefined
const FIT_SCALE = 600 / (816 + 24)

function percent(scale: number): string {
  return `${String(Math.round(scale * 100))}%`
}

function scaleButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('.file-docx-scale')
  if (!button) throw new Error('missing scale button')
  return button
}

function scroll(): HTMLDivElement {
  const element = document.querySelector<HTMLDivElement>('.file-docx-scroll')
  if (!element) throw new Error('missing scroll container')
  return element
}

function show(bytes: Uint8Array, { focused = true }: { focused?: boolean } = {}) {
  const outside = document.createElement('button')
  outside.textContent = 'outside'
  document.body.appendChild(outside)
  const onError = vi.fn()
  const onText = vi.fn()
  const view = render(
    <UiProvider container={null}>
      <section className="workspace-pane" data-focused={focused || undefined} tabIndex={-1}>
        <DocxView bytes={bytes} onError={onError} onText={onText} />
      </section>
    </UiProvider>,
  )
  return { ...view, outside, onError, onText }
}

async function ready() {
  await waitFor(() => expect(scaleButton().textContent).toBe(percent(FIT_SCALE)))
}

const richBody = [
  paragraph('Quarterly plan', 'Heading1'),
  '<w:p><w:r><w:t xml:space="preserve">Owner: </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Test Person</w:t></w:r></w:p>',
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Budget</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Design</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12,000</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  `<w:p>${imageRun('rIdImage')}</w:p>`,
].join('')

beforeEach(() => {
  scrollWidth = 600
  originalClientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')
  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return this.classList?.contains('file-docx-scroll') ? scrollWidth : 0
    },
  })
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: { browser: { openExternal } },
  })
  workspace.openUrlInPane.mockClear()
  workspace.getWorkspaceState.mockClear()
  workspace.getWorkspaceState.mockImplementation(() => ({ focusedPaneId: null, tree: null }))
  openExternal.mockClear()
  objectUrls.made = 0
  objectUrls.revoked.length = 0
})

afterEach(() => {
  cleanup()
  document.querySelectorAll('body > button').forEach((element) => element.remove())
  if (originalClientWidth) {
    Object.defineProperty(Element.prototype, 'clientWidth', originalClientWidth)
  } else {
    Reflect.deleteProperty(Element.prototype, 'clientWidth')
  }
  Reflect.deleteProperty(window, 'classify')
  vi.restoreAllMocks()
})

describe('DocxView', () => {
  it('renders headings, bold runs, tables, and embedded images', async () => {
    const bytes = buildDocx({
      body: richBody,
      media: { 'image1.bmp': new Uint8Array([0x42, 0x4d, 1, 2, 3]) },
      rels: `<Relationship Id="rIdImage" Type="${R}/image" Target="media/image1.bmp"/>`,
    })
    const { container, onText, onError } = show(bytes)
    expect(await screen.findByText('Quarterly plan')).toBeTruthy()
    expect(screen.getByText('Test Person').style.fontWeight).toBe('bold')
    expect(container.querySelector('.file-docx-pages table')).toBeTruthy()
    expect(screen.getByText('Design')).toBeTruthy()
    await waitFor(() => {
      expect(container.querySelector('.file-docx-pages img')?.getAttribute('src')).toMatch(
        /^(?:blob:|data:)/,
      )
    })
    expect(onError).not.toHaveBeenCalled()
    expect(onText).toHaveBeenCalledWith(expect.stringContaining('Quarterly plan'))
    expect(container.querySelector('.file-office')).toBeNull()
    const styles = Array.from(container.querySelectorAll('.file-docx-styles style'))
      .map((style) => style.textContent ?? '')
      .join('\n')
    expect(styles).toContain('.file-docx-pages .docx-wrapper')
    expect(styles).toContain('.file-docx-pages .docx')
    expect(styles).not.toMatch(/(?:^|[},])\s*(?:body|html|:root)\s*\{/)
  })

  it('renders headers, footers, and page breaks as pages', async () => {
    const bytes = buildDocx({
      body: `${paragraph('First page')}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${paragraph('Second page')}`,
      header: paragraph('Header note'),
      footer: paragraph('Footer note'),
    })
    const { container } = show(bytes)
    expect(await screen.findByText('Second page')).toBeTruthy()
    expect(container.querySelectorAll('.file-docx-pages section.docx').length).toBe(2)
    expect(screen.getAllByText('Header note').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Footer note').length).toBeGreaterThan(0)
  })

  it('sanitizes scripts, frames, event handlers, remote images, and remote CSS', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<p onclick="alert(1)" onmouseover="alert(2)">text</p>',
      '<script>alert(1)</script>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<object data="https://example.com/x"></object><embed src="https://example.com/x">',
      '<link rel="stylesheet" href="https://example.com/a.css"><meta http-equiv="refresh" content="0">',
      '<base href="https://example.com/"><form action="https://example.com"><input></form>',
      '<img src="https://example.com/x.png"><img src="//example.com/y.png">',
      '<img src="data:image/png;base64,AA"><img src="blob:local">',
      '<a href="javascript:alert(1)">bad</a><a href="https://example.com" ping="https://example.com/p">good</a>',
      '<div style="background: url(https://example.com/bg.png); color: red">styled</div>',
      '<div style="background: url(data:image/png;base64,AA)">safe</div>',
      '<style>@import url(https://example.com/a.css); body { color: red } .safe { background: url(https://example.com/x.png) } .ok { background: url(data:image/png;base64,AA) }</style>',
    ].join('')
    sanitizeDocxTree(root)
    expect(root.querySelector('script, iframe, object, embed, link, meta, base, form, input')).toBe(
      null,
    )
    expect(root.querySelector('[onclick], [onmouseover]')).toBeNull()
    expect(root.querySelector('img[src^="https:"], img[src^="//"]')).toBeNull()
    expect(root.querySelectorAll('img[src]').length).toBe(2)
    expect(root.querySelector('a[href^="javascript:"]')).toBeNull()
    expect(root.querySelector('a')?.getAttribute('href')).toBeNull()
    expect(root.querySelector('a[href="https://example.com"]')?.hasAttribute('ping')).toBe(false)
    const styled = [...root.querySelectorAll('div')]
    expect(styled[0]?.getAttribute('style') ?? '').not.toContain('https://')
    expect(styled[1]?.getAttribute('style')).toContain('url(data:')
    const style = root.querySelector('style')?.textContent ?? ''
    expect(style).toContain('.file-docx-pages body')
    expect(style).not.toContain('.safe')
    expect(style).toContain('.file-docx-pages .ok')
    expect(style).not.toContain('@import')
    expect(style).not.toContain('https://')
    expect(style).not.toContain('//example.com')
    expect(style).toContain('data:image/png')
  })

  it('drops alt chunks and javascript links from a rendered document', async () => {
    const bytes = buildDocx({
      body: `<w:altChunk r:id="rIdAlt"/>${paragraph('Safe text')}<w:p>${hyperlinkRun('rIdBad', 'Bad link')}</w:p>`,
      rels: [
        `<Relationship Id="rIdAlt" Type="${R}/aFChunk" Target="alt.html"/>`,
        externalLinkRel('rIdBad', 'javascript:alert(1)'),
      ].join(''),
      extraParts: {
        'word/alt.html':
          '<html><body><script>window.__docxPwned = true</script><img src="https://example.com/x.png"></body></html>',
      },
    })
    const { container } = show(bytes)
    expect(await screen.findByText('Safe text')).toBeTruthy()
    expect(container.querySelector('iframe, script')).toBeNull()
    expect(container.querySelector('img[src^="http"]')).toBeNull()
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull()
    expect((window as unknown as Record<string, unknown>)['__docxPwned']).toBeUndefined()
  })

  it('opens web links in a browser pane and mail links outside', async () => {
    const bytes = buildDocx({
      body: [
        `<w:p>${hyperlinkRun('rIdWeb', 'Project page')}${hyperlinkRun('rIdMail', 'Mail us')}${anchorRun('appendix', 'Appendix link')}</w:p>`,
        '<w:p><w:bookmarkStart w:id="1" w:name="appendix"/><w:r><w:t>Appendix</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>',
      ].join(''),
      rels: [
        externalLinkRel('rIdWeb', 'https://example.com/launch'),
        externalLinkRel('rIdMail', 'mailto:test@example.com'),
      ].join(''),
    })
    show(bytes)
    const web = (await screen.findByText('Project page')).closest('a')
    if (!web) throw new Error('missing web link')
    const before = window.location.href
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    web.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(workspace.openUrlInPane).toHaveBeenCalledWith('https://example.com/launch')
    expect(window.location.href).toBe(before)

    workspace.openUrlInPane.mockClear()
    const shift = new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true })
    web.dispatchEvent(shift)
    expect(shift.defaultPrevented).toBe(true)
    expect(workspace.openUrlInPane).not.toHaveBeenCalled()
    expect(openExternal).toHaveBeenCalledWith('https://example.com/launch')

    openExternal.mockClear()
    const mail = screen.getByText('Mail us').closest('a')
    if (!mail) throw new Error('missing mail link')
    const mailClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    mail.dispatchEvent(mailClick)
    expect(mailClick.defaultPrevented).toBe(true)
    expect(openExternal).toHaveBeenCalledWith('mailto:test@example.com')
    expect(workspace.openUrlInPane).not.toHaveBeenCalled()

    openExternal.mockClear()
    const anchor = screen.getByText('Appendix link').closest('a')
    if (!anchor) throw new Error('missing anchor link')
    const anchorClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    anchor.dispatchEvent(anchorClick)
    expect(anchorClick.defaultPrevented).toBe(true)
    expect(workspace.openUrlInPane).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('fits the pane width on open and resize until the person zooms', async () => {
    const bytes = buildDocx({ body: paragraph('Zoomable') })
    show(bytes)
    expect(await screen.findByText('Zoomable')).toBeTruthy()
    await ready()
    expect(scaleButton().textContent).toBe('71%')

    act(() => {
      scrollWidth = 800
      window.dispatchEvent(new Event('resize'))
    })
    await waitFor(() => expect(scaleButton().textContent).toBe('95%'))

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    await waitFor(() => expect(scaleButton().textContent).toBe('114%'))

    act(() => {
      scrollWidth = 600
      window.dispatchEvent(new Event('resize'))
    })
    expect(scaleButton().textContent).toBe('114%')

    fireEvent.click(scaleButton())
    await waitFor(() => expect(scaleButton().textContent).toBe('71%'))

    act(() => {
      for (let tick = 0; tick < 10; tick += 1) {
        scroll().dispatchEvent(
          new WheelEvent('wheel', { deltaY: -4, ctrlKey: true, bubbles: true, cancelable: true }),
        )
      }
    })
    await waitFor(() =>
      expect(scaleButton().textContent).toBe(percent(FIT_SCALE * Math.exp(40 / 300))),
    )
  })

  it('zooms from the shortcut only when the DOCX pane is focused', async () => {
    const bytes = buildDocx({ body: paragraph('Focused') })
    const { outside } = show(bytes, { focused: false })
    expect(await screen.findByText('Focused')).toBeTruthy()
    await ready()
    outside.focus()
    act(() => {
      outside.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '=',
          code: 'Equal',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(scaleButton().textContent).toBe('71%')
    cleanup()

    const focusedBytes = buildDocx({ body: paragraph('Focused again') })
    show(focusedBytes)
    expect(await screen.findByText('Focused again')).toBeTruthy()
    await ready()
    const bubble = vi.fn()
    window.addEventListener('keydown', bubble)
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '=',
          code: 'Equal',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(scaleButton().textContent).toBe(percent(FIT_SCALE * 1.2))
    expect(bubble).not.toHaveBeenCalled()
    window.removeEventListener('keydown', bubble)
  })
})
