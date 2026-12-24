import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildSupportManifest,
  describeArchive,
  floorFromReleaseBody,
  manifestText,
  stripTag,
} from './write-update-manifest.mjs'

test('a release body line replaces the floor and leaves the text', () => {
  const body = 'Fixes the installer.\nminSupported: 0.1.1\n'
  assert.equal(floorFromReleaseBody(body), '0.1.1')
  assert.equal(manifestText(body), 'Fixes the installer.')
  assert.deepEqual(buildSupportManifest({ latest: 'v0.1.2', floor: '0.1.0', body }), {
    latest: '0.1.2',
    minSupported: '0.1.1',
    notes: 'Fixes the installer.',
  })
})

test('without that line the saved floor stays', () => {
  assert.equal(floorFromReleaseBody('hello'), null)
  assert.equal(stripTag('0.1.2'), '0.1.2')
  assert.deepEqual(buildSupportManifest({ latest: '0.1.2', floor: '0.1.0', body: 'hello' }), {
    latest: '0.1.2',
    minSupported: '0.1.0',
    notes: 'hello',
  })
})

test('a prerelease floor line is kept', () => {
  assert.equal(floorFromReleaseBody('minSupported: 0.2.0-beta.1\n'), '0.2.0-beta.1')
})

test('a Beta manifest names the commit the server is built from', () => {
  const commit = 'a'.repeat(40)
  assert.deepEqual(buildSupportManifest({ latest: '0.1.0-beta.5', floor: '0.1.0', body: '', commit }), {
    latest: '0.1.0-beta.5',
    minSupported: '0.1.0',
    notes: '',
    commit,
  })
})

test('a Beta manifest names the server source archive and its sha256', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-manifest-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const archive = join(dir, 'maru-server-0.1.0-beta.5.tar.gz')
  writeFileSync(archive, 'source')
  const commit = 'a'.repeat(40)
  const server = describeArchive(archive)
  assert.deepEqual(buildSupportManifest({ latest: '0.1.0-beta.5', floor: '0.1.0', body: '', commit, server }), {
    latest: '0.1.0-beta.5',
    minSupported: '0.1.0',
    notes: '',
    commit,
    serverArchive: 'maru-server-0.1.0-beta.5.tar.gz',
    serverSha256: createHash('sha256').update('source').digest('hex'),
  })
})

test('a stable release names its commit and server source, with a floor every Beta of its line clears', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-manifest-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const archive = join(dir, 'maru-server-0.1.0.tar.gz')
  writeFileSync(archive, 'stable source')
  const commit = 'b'.repeat(40)
  const out = join(dir, 'support.json')
  const script = fileURLToPath(new URL('./write-update-manifest.mjs', import.meta.url))
  const run = (args) =>
    spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, RELEASE_BODY: '' } })

  const res = run(['--version', 'v0.1.0', '--commit', commit, '--server-archive', archive, '--out', out])
  assert.equal(res.status, 0, res.stderr)
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), {
    latest: '0.1.0',
    minSupported: '0.1.0-beta.1',
    notes: '',
    commit,
    serverArchive: 'maru-server-0.1.0.tar.gz',
    serverSha256: createHash('sha256').update('stable source').digest('hex'),
  })

  const wrongName = run(['--version', 'v0.1.1', '--commit', commit, '--server-archive', archive, '--out', out])
  assert.notEqual(wrongName.status, 0)
  assert.match(wrongName.stderr, /maru-server-0\.1\.0\.tar\.gz is not maru-server-0\.1\.1\.tar\.gz/)
})

test('manifestText keeps the summary above the release-please changelog', () => {
  const body = "## What's new in 9.9.9\n\n- One thing.\n\n## [9.9.9](https://example.com) (2026-01-01)\n\n### Features\n\n* detail"
  assert.equal(manifestText(body), "## What's new in 9.9.9\n\n- One thing.")
  assert.equal(manifestText('## [9.9.9](https://example.com)\n\n* detail'), '## [9.9.9](https://example.com)\n\n* detail')
})
