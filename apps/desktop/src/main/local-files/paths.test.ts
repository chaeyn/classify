import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveLocalFile, resolveLocalPath } from './paths'

const dirs: string[] = []

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('resolveLocalFile', () => {
  it('resolves an existing regular file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-'))
    dirs.push(dir)
    const file = join(dir, 'note.txt')
    await writeFile(file, 'hi')
    expect(resolveLocalFile(file)).toEqual({ path: realpathSync(file), size: 2 })
  })

  it('rejects missing paths, directories, and relative paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-'))
    dirs.push(dir)
    await mkdir(join(dir, 'nested'))
    expect(resolveLocalFile(join(dir, 'missing.txt'))).toBe('File not found.')
    expect(resolveLocalFile(join(dir, 'nested'))).toBe('Path is not a file.')
    expect(resolveLocalFile('relative.txt')).toBe('Path must be an absolute local file path.')
  })
})

describe('resolveLocalPath', () => {
  it('normalizes absolute paths without requiring the file to exist', () => {
    const result = resolveLocalPath('/tmp/does-not-exist-yet.txt')
    expect(result).toBe('/tmp/does-not-exist-yet.txt')
  })
})
