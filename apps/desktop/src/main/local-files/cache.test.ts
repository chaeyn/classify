import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openCopyName, placeOpenCopy } from './cache'

const dirs: string[] = []

async function cacheDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'classify-open-copy-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('openCopyName', () => {
  it('keeps the original name and strips folders and control characters', () => {
    expect(openCopyName('../../report final.pdf', '/c/abc.pdf')).toBe('report final.pdf')
    expect(openCopyName('a\u0000b.txt', '/c/abc.txt')).toBe('ab.txt')
  })

  it('falls back to the cached name when there is no usable name', () => {
    expect(openCopyName(undefined, '/c/abc.pdf')).toBe('abc.pdf')
    expect(openCopyName('..', '/c/abc.pdf')).toBe('abc.pdf')
  })
})

describe('placeOpenCopy', () => {
  it('opens a read-only copy under its real name inside the cache', async () => {
    const dir = await cacheDir()
    const cached = join(dir, `${'a'.repeat(64)}.png`)
    await writeFile(cached, 'png-bytes')

    const path = await placeOpenCopy(dir, cached, 'photo.png')

    expect(basename(path)).toBe('photo.png')
    expect(path.startsWith(join(dir, 'open'))).toBe(true)
    expect(await readFile(path, 'utf8')).toBe('png-bytes')
    expect((await stat(path)).mode & 0o222).toBe(0)
  })

  it('removes open copies older than a day and keeps fresh ones', async () => {
    const dir = await cacheDir()
    const cached = join(dir, 'abc.txt')
    await writeFile(cached, 'x')
    const stale = await placeOpenCopy(dir, cached, 'old.txt')
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
    await utimes(dirname(stale), old, old)
    const fresh = await placeOpenCopy(dir, cached, 'new.txt')

    await placeOpenCopy(dir, cached, 'third.txt')

    await expect(stat(stale)).rejects.toThrow()
    await expect(stat(fresh)).resolves.toBeTruthy()
    expect(await readdir(join(dir, 'open'))).toHaveLength(2)
  })
})
