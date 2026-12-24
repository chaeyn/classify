import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildImportTar } from './archive.js'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('import tar', () => {
  it('packs the allowlist, a bundle zip, and export files', async () => {
    const root = scratch()
    write(root, 'AGENTS.md', 'instructions\n')
    write(root, 'auth.json', 'secret\n')
    write(root, 'memories/note.md', 'note\n')
    write(root, 'sessions/2026/01/02/rollout-demo.jsonl', '{}\n')
    const bundle = join(root, 'outside.zip')
    writeFileSync(bundle, 'zip-bytes')
    const exportDir = join(root, 'chosen-export')
    write(exportDir, 'grok-bot-export-demo.json', '{}\n')
    write(exportDir, 'notes.txt', 'nope\n')
    const packed = await buildImportTar({
      source: 'codex',
      root,
      bundlePath: bundle,
      exportPath: exportDir,
    })
    expect(packed.ok).toBe(true)
    if (!packed.ok) return
    roots.push(join(packed.tarPath, '..'))
    expect(packed.bundle).toBe(true)
    expect(packed.exportDir).toBe(true)
    expect(members(packed.tarPath).sort()).toEqual([
      'AGENTS.md',
      'bundle.zip',
      'export',
      'export/grok-bot-export-demo.json',
      'memories/note.md',
      'sessions/2026/01/02/rollout-demo.jsonl',
    ])
    await packed.cleanup()
  })

  it('refuses a linked bundle and an empty root', async () => {
    const root = scratch()
    write(root, 'AGENTS.md', 'instructions\n')
    const link = join(root, 'link.zip')
    symlinkSync(join(root, 'AGENTS.md'), link)
    const linked = await buildImportTar({
      source: 'codex',
      root,
      bundlePath: link,
      exportPath: null,
    })
    expect(linked).toEqual({ ok: false, error: 'Choose a bundle zip.' })

    const empty = scratch()
    const none = await buildImportTar({
      source: 'codex',
      root: empty,
      bundlePath: null,
      exportPath: null,
    })
    expect(none).toEqual({ ok: false, error: 'Nothing to import was found on this computer.' })
  })
})

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'classify-tar-'))
  roots.push(root)
  return root
}

function write(root: string, relativePath: string, body: string): void {
  const absolute = join(root, ...relativePath.split('/'))
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, body)
}

function members(archive: string): string[] {
  const result = spawnSync('tar', ['-tf', archive], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error('tar could not list the archive')
  return result.stdout
    .split('\n')
    .map((line) => line.replace(/^\.\//, '').replace(/\/$/, ''))
    .filter((line) => line.length > 0 && !line.endsWith('/'))
}
