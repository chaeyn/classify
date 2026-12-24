import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeAtomic } from './files'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('writeAtomic', () => {
  it('leaves the previous file when the process dies before the rename', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-documents-files-'))
    dirs.push(dir)
    const path = join(dir, 'document-1.state')
    await writeAtomic(path, Buffer.from('alpha'))

    await expect(
      writeAtomic(path, Buffer.from('beta'), {
        beforeRename: () => {
          throw new Error('killed')
        },
      }),
    ).rejects.toThrow('killed')

    expect(await readFile(path, 'utf8')).toBe('alpha')
  })
})
