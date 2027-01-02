// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'
import { StreamingMarkdown } from './StreamingMarkdown'

afterEach(cleanup)

const DOCUMENTS = [
  'Setext title\n===========\n\nSetext subtitle\n---------------\n\nAfter the headings.',
  'Before.\n\n```ts\nconst total = 1 + 2\n\n// a blank line in the fence\n```\n\nAfter.',
  '| Name | Value |\n| --- | ---: |\n| one | 1 |\n| **two** | 2 |\n\nAfter the table.',
  '> quoted line\nlazy continuation\n\n- list item\n  lazy continuation\n\nAfter the quotes.',
  '<div class="box">\n  <b>bold</b>\n</div>\n\nInline <span>text</span> and <kbd>K</kbd>.\n\nAfter.',
  '- first\n\n- second\n  - nested a\n  - nested b\n\n1. one\n2. two\n   - nested ordering\n\nAfter.',
  '- [ ] todo\n- [x] done\n  - [ ] nested todo\n\nAfter the tasks.',
  'See [the guide][guide] and [guide][].\n\n[guide]: https://example.com/guide "Guide"\n\nInline [link](https://example.com/a?b=1#c) and <https://example.com>.\n\nAfter.',
  'A note[^1] and another[^long].\n\n[^1]: First note.\n[^long]: Second note with **bold**.\n\nAfter the notes.',
  'Line one\r\n\r\n- item\r\n- second\r\n\r\n```\r\ncode\r\n```\r\n\r\nAfter the breaks.',
  '제목은 **「계획 안내」**이에요. 이쪽은 **표준 강조**예요.\n\n- 첫째\n- 둘째\n\n3~5 items and ~~gone~~\n\n```\n코드\n```',
  'Status: **#2488 **: ready\n\n| Key | Value |\n| a | 1 |\n| b | 2 |\n\nAfter the table.',
]

const GENERATED_ID = /radix-[A-Za-z0-9_-]+|«r\d+»|:r[0-9a-z]+:/g

function snapshot(node: Node): unknown {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? ''
    return text.trim() === '' ? ' ' : text
  }
  if (!(node instanceof Element)) return null
  const attributes = [...node.attributes]
    .map(({ name, value }) => [name, value.replace(GENERATED_ID, 'generated-id')])
    .sort(([left], [right]) => String(left).localeCompare(String(right)))
  return [
    node.tagName.toLowerCase(),
    attributes,
    [...node.childNodes].map(snapshot).filter((child) => child !== null),
  ]
}

describe('StreamingMarkdown', () => {
  it.each(DOCUMENTS.map((document, index) => [index, document] as const))(
    'renders the same DOM as Markdown at every prefix of document %i',
    (_index, document) => {
      const view = render(<StreamingMarkdown text="" breaks />)
      const expected = render(<Markdown text="" breaks streaming />)
      for (let end = 0; end <= document.length; end += 1) {
        const prefix = document.slice(0, end)
        view.rerender(<StreamingMarkdown text={prefix} breaks />)
        expected.rerender(<Markdown text={prefix} breaks streaming />)
        expect(snapshot(view.container), JSON.stringify(prefix)).toEqual(
          snapshot(expected.container),
        )
      }
    },
  )

  it('renders the whole draft when it is replaced rather than extended', () => {
    const view = render(<StreamingMarkdown text="" breaks />)
    const expected = render(<Markdown text="" breaks streaming />)
    const first = '# One\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.'
    for (let end = 0; end <= first.length; end += 1) {
      const prefix = first.slice(0, end)
      view.rerender(<StreamingMarkdown text={prefix} breaks />)
      expected.rerender(<Markdown text={prefix} breaks streaming />)
    }
    const replacement = 'Replacement **draft**\n\n- a\n- b\n\nClosing line.'
    for (let end = 0; end <= replacement.length; end += 1) {
      const prefix = replacement.slice(0, end)
      view.rerender(<StreamingMarkdown text={prefix} breaks />)
      expected.rerender(<Markdown text={prefix} breaks streaming />)
      expect(snapshot(view.container), JSON.stringify(prefix)).toEqual(snapshot(expected.container))
    }
    const extended = `${replacement}\n\nMore text after the replacement.`
    view.rerender(<StreamingMarkdown text={extended} breaks />)
    expected.rerender(<Markdown text={extended} breaks streaming />)
    expect(snapshot(view.container)).toEqual(snapshot(expected.container))
  })

  it('renders the whole draft when the live suffix changes under a closed prefix', () => {
    const view = render(<StreamingMarkdown text="" breaks />)
    const expected = render(<Markdown text="" breaks streaming />)
    const start = '# Top\n\nClosed paragraph.\n\nLive paragraph.\n\nLive tail.'
    view.rerender(<StreamingMarkdown text={start} breaks />)
    const changed = '# Top\n\nClosed paragraph.\n\nChanged live paragraph.\n\nAnother tail.'
    view.rerender(<StreamingMarkdown text={changed} breaks />)
    expected.rerender(<Markdown text={changed} breaks streaming />)
    expect(snapshot(view.container)).toEqual(snapshot(expected.container))
  })
})
