import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import test from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { requireSiteVersion } from './check-site-version.mjs'

const run = promisify(execFile)
const script = fileURLToPath(new URL('./check-site-version.mjs', import.meta.url))
const web = (name) => readFileSync(fileURLToPath(new URL(`../apps/web/${name}`, import.meta.url)), 'utf8')

function serve(body, status = 200) {
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    res.writeHead(status, { 'content-type': 'text/plain' })
    res.end(body)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() })
    })
  })
}

test('accepts a site that shows the release version, with or without the v', async () => {
  const site = await serve('1.2.3\n')
  try {
    assert.equal(await requireSiteVersion('1.2.3', site.url, 'n1'), '1.2.3')
    assert.equal(await requireSiteVersion('v1.2.3', site.url, 'n2'), '1.2.3')
    assert.deepEqual(site.requests, ['/version.txt?v=n1', '/version.txt?v=n2'])
  } finally {
    site.close()
  }
})

test('a date version is checked against the short form the site shows', async () => {
  const site = await serve('20261204.0\n')
  try {
    assert.equal(await requireSiteVersion('v20261204.0.0', site.url, 'n1'), '20261204.0')
  } finally {
    site.close()
  }
  const stored = await serve('20261204.0.0\n')
  try {
    await assert.rejects(requireSiteVersion('v20261204.0.0', stored.url, 'n2'), /shows 20261204\.0\.0, not 20261204\.0\b/)
  } finally {
    stored.close()
  }
})

test('refuses a site that still shows the previous version and says what to do', async () => {
  const site = await serve('1.2.2\n')
  try {
    await assert.rejects(requireSiteVersion('1.2.3', site.url, 'n'), /shows 1\.2\.2, not 1\.2\.3.*Site publish/s)
  } finally {
    site.close()
  }
})

test('refuses a site that answers an error', async () => {
  const site = await serve('nope', 404)
  try {
    await assert.rejects(requireSiteVersion('1.2.3', site.url, 'n'), /HTTP 404/)
  } finally {
    site.close()
  }
})

test('refuses a prerelease version', async () => {
  await assert.rejects(requireSiteVersion('1.2.3-beta.1', 'http://127.0.0.1:1', 'n'), /not a stable version/)
})

test('the command exits 1 on a mismatch and 0 on a match', async () => {
  const site = await serve('1.2.3\n')
  try {
    const env = { ...process.env, SITE_URL: site.url }
    const bad = await run(process.execPath, [script, 'v1.2.4'], { env }).catch((error) => error)
    assert.equal(bad.code, 1)
    assert.match(bad.stderr, /not 1\.2\.4/)
    const good = await run(process.execPath, [script, 'v1.2.3'], { env })
    assert.match(good.stdout, /shows 1\.2\.3/)
  } finally {
    site.close()
  }
})

for (const [page, notes] of [['index.html', 'release notes'], ['ko.html', '릴리스 노트']]) test(`${page} names the version in version.txt in every place it shows one`, () => {
  const version = web('version.txt').trim()
  const html = web(page)
  if (/^\d{8}\.\d+$/.test(version)) {
    assert.ok(html.includes(`releases/tag/v${version}.0"`))
    assert.ok(html.includes(`<span>${version} ${notes}</span>`))
    assert.ok(html.includes(`<span>Classify ${version}</span>`))
    return
  }
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const [major, minor] = version.split('.')
  assert.ok(html.includes(`releases/tag/v${version}"`))
  assert.ok(html.includes(`<span>v${version} ${notes}</span>`))
  assert.ok(html.includes(`<h3>${major}.${minor}.x line (v${version})</h3>`))
  assert.ok(html.includes(`<span>Classify v${version}</span>`))
})
