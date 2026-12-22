import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const root = new URL('..', import.meta.url).pathname
const read = (path) => readFileSync(join(root, path), 'utf8')
const guides = readdirSync(join(root, 'docs/guide')).filter((name) => name.endsWith('.md'))
const english = ['docs/how-classify-works.md', ...guides.map((name) => `docs/guide/${name}`)]
const korean = english.map((path) => path.replace('docs/', 'docs/ko/'))

test('every guide has a Korean twin that links back to it', () => {
  assert.ok(guides.includes('README.md'))
  for (const [i, path] of english.entries()) {
    assert.ok(existsSync(join(root, korean[i])), `${korean[i]} is missing`)
    assert.ok(read(korean[i]).includes('[English]'), `${korean[i]} lacks a link to the English page`)
    assert.ok(read(path).includes('[한국어]') || path.endsWith('how-classify-works.md'), `${path} lacks a link to the Korean page`)
  }
})

test('every relative link in the user docs points at a file', () => {
  for (const path of [...english, ...korean]) {
    const text = read(path).replace(/```[\s\S]*?```/g, '')
    for (const [, target] of text.matchAll(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g)) {
      const file = target.split('#')[0]
      assert.ok(existsSync(resolve(root, dirname(path), file)), `${path} links to missing ${target}`)
    }
  }
})

test('the concept page names every part the issue lists', () => {
  const text = read('docs/how-classify-works.md')
  for (const word of ['Classify Server', 'main device', 'Bots', 'SOUL', 'Memory', 'Connectors', 'Workers', 'Teams', 'Routines', 'Approvals', 'mermaid']) {
    assert.ok(text.includes(word), `how-classify-works.md lacks ${word}`)
  }
})

test('every common task has a page that the README, the landing page, and llms.txt reach', () => {
  const readme = read('README.md')
  const landing = read('apps/web/index.html')
  assert.ok(readme.includes('docs/how-classify-works.md') && readme.includes('docs/guide/README.md'))
  assert.ok(read('llms.txt').includes('docs/guide/README.md'))
  for (const name of ['connect-gmail', 'make-a-routine', 'run-a-worker', 'use-a-team', 'quick-chat', 'web-search-keys']) {
    assert.ok(guides.includes(`${name}.md`), `${name}.md is missing`)
    assert.ok(read('docs/guide/README.md').includes(`${name}.md`), `${name}.md is not in the guide index`)
  }
  assert.ok(landing.includes('docs/how-classify-works.md') && landing.includes('docs/guide/'))
})

test('the landing pages link to user docs, not specs or pull requests', () => {
  for (const page of ['apps/web/index.html', 'apps/web/ko.html']) {
    const landing = read(page)
    assert.ok(!/docs\/specs\/\d{4}/.test(landing), `${page} links to a numbered spec`)
    assert.ok(!/\/pull\/\d+/.test(landing), `${page} links to a pull request`)
  }
})

test('the Korean landing page links to the Korean twin of every user doc that has one', () => {
  const landing = read('apps/web/ko.html')
  const linked = [...landing.matchAll(/\/blob\/main\/([^"#<]+)"/g)].map((match) => match[1])
  for (const path of linked) {
    assert.ok(existsSync(join(root, path)), `ko.html links to missing ${path}`)
    assert.ok(!english.includes(path), `ko.html links to ${path}, which has a Korean twin`)
  }
  assert.ok(linked.includes('docs/ko/how-classify-works.md') && linked.includes('docs/ko/guide/README.md'))
})

test('README.ko.md keeps the section headings of README.md and links both ways', () => {
  const headings = (text) => [...text.replace(/```[\s\S]*?```/g, '').matchAll(/^## (.+)$/gm)].map((m) => m[1])
  const en = read('README.md')
  const ko = read('README.ko.md')
  assert.deepEqual(headings(ko), headings(en))
  assert.ok(en.includes('(README.ko.md)'))
  assert.ok(ko.includes('(README.md)'))
  assert.equal((en.match(/```mermaid/g) ?? []).length, (ko.match(/```mermaid/g) ?? []).length)
})

test('both READMEs show the demo GIF, and it stays small', () => {
  for (const path of ['README.md', 'README.ko.md'])
    assert.ok(read(path).includes('](docs/assets/demo.gif)'), `${path} does not show the demo GIF`)
  assert.ok(statSync(join(root, 'docs/assets/demo.gif')).size < 3 * 1024 * 1024)
})
