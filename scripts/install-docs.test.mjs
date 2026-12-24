import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const desktopCmd = 'curl -fsSL https://classify.chaeyn.com/install.sh | sh'
const serverCmd = 'curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server --service'

const docs = {
  'README.md': read('README.md'),
  'docs/install.md': read('docs/install.md'),
  'INSTALL_FOR_AGENTS.md': read('INSTALL_FOR_AGENTS.md'),
  'llms.txt': read('llms.txt'),
}
const landing = read('apps/web/index.html').replace(/\s+/g, ' ')
const landingKo = read('apps/web/ko.html').replace(/\s+/g, ' ')

test('every install doc uses the same desktop and server commands', () => {
  for (const [name, text] of Object.entries(docs)) {
    assert.ok(text.includes(desktopCmd), `${name} lacks the desktop install command`)
    assert.ok(text.includes(serverCmd), `${name} lacks the server install command`)
  }
  for (const [name, html] of Object.entries({ landing, landingKo })) {
    assert.ok(html.includes(`data-copy-text="${desktopCmd}"`), `${name} lacks the desktop install command`)
    assert.ok(html.includes(`data-copy-text="${serverCmd}"`), `${name} lacks the server install command`)
  }
})

test('the install commands that remain are the two the installer accepts', () => {
  for (const [name, text] of Object.entries({ ...docs, landing, landingKo })) {
    for (const match of text.matchAll(/curl -fsSL https:\/\/classify\.chaeyn\.com\/install\.sh \| (?:MARU_CHANNEL=\w+ )?sh(?: -s --)?((?: --[a-z-]+)*)/g)) {
      assert.ok(['', ' --server --service', ' --dry-run'].includes(match[1]), `${name}: unexpected flags${match[1]}`)
    }
  }
})

test('the Mac path never asks for Node, npm, or brew install node', () => {
  assert.ok(!/brew install[^\n]*\bnode\b/.test(docs['docs/install.md']))
  assert.ok(!/brew install[^\n]*\bnode\b/.test(docs['INSTALL_FOR_AGENTS.md']))
  const readmeInstall = docs['README.md'].slice(docs['README.md'].indexOf('## Install'), docs['README.md'].indexOf("## How it's built"))
  const macPart = readmeInstall.slice(0, readmeInstall.indexOf('**On a Linux server**'))
  assert.ok(!macPart.includes('--server'))
  assert.ok(!/Node 24/.test(macPart.replace('so you need no Node or npm', '')))
})

test('INSTALL_FOR_AGENTS.md matches the public repo and the current installer', () => {
  const text = docs['INSTALL_FOR_AGENTS.md']
  assert.ok(!/gh auth login|gh repo (clone|view)|\bprivate\b|pre-alpha/i.test(text.replace(/Do not run `gh auth login`[^\n]*/, '')))
  assert.ok(!text.includes('MARU_CHANNEL=beta sh "'))
  assert.ok(text.includes('classify install: done (channel=0/latest)'))
})

test('the install docs and landing page name Classify.app, not Maru.app', () => {
  for (const [name, text] of Object.entries({ ...docs, landing, landingKo })) {
    assert.ok(!text.includes('Maru.app'), `${name} still names Maru.app`)
    assert.ok(!text.includes('https://maru.chaeyn.com'), `${name} still uses the maru.chaeyn.com site host`)
  }
  for (const [name, text] of Object.entries({
    'docs/install.md': docs['docs/install.md'],
    'INSTALL_FOR_AGENTS.md': docs['INSTALL_FOR_AGENTS.md'],
    landing,
    landingKo,
  })) {
    assert.ok(text.includes('Classify.app'), `${name} does not name Classify.app`)
  }
})

test('one install time estimate', () => {
  assert.ok(docs['docs/install.md'].includes('about 5 minutes'))
  assert.ok(docs['INSTALL_FOR_AGENTS.md'].includes('about 5 minutes'))
  assert.ok(docs['README.md'].includes('About 5 minutes'))
  assert.ok(landing.includes('Try it in 5 minutes'))
  assert.ok(landingKo.includes('5분이면'))
  assert.ok(!/(?<!\d)(?:3|15)분(?!기)/.test(landingKo), 'landingKo has another install time')
  for (const [name, text] of Object.entries({ ...docs, landing, landingKo })) {
    assert.ok(!/\b(3|15) minutes\b/.test(text), `${name} has another install time`)
  }
})

test('the installer behavior the docs describe', () => {
  const sh = read('scripts/install.sh')
  assert.ok(sh.includes('On a Mac, Classify Server comes with the Classify app'))
  assert.ok(sh.includes('SERVER_NODE_MAJOR=24'))
})
