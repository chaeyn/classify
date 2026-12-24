import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { compileCacheDir, enableCompileCacheFor, runWithCompileCache } from './compileCache'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function blockedDataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'classify-cache-test-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'compile-cache'), 'not a directory')
  return dir
}

describe('compile cache', () => {
  it('places each app version in its own directory under the data folder', () => {
    expect(compileCacheDir('/data/maru', '20261214.0.0')).toBe(
      '/data/maru/compile-cache/20261214.0.0',
    )
  })

  it('ignores an unwritable cache folder and still loads the bundle', () => {
    const dir = blockedDataDir()
    expect(enableCompileCacheFor(dir, '1.0.0')).toBe(false)
    let loaded = false
    expect(() =>
      runWithCompileCache(dir, '1.0.0', () => {
        loaded = true
      }),
    ).not.toThrow()
    expect(loaded).toBe(true)
  })
})
