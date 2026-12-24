import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { watchRunsRoot } from './watch.js'

const dirs: string[] = []

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('watchRunsRoot', () => {
  it('fires once for a burst of writes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'classify-watch-'))
    dirs.push(root)
    let count = 0
    const stop = watchRunsRoot(root, () => {
      count += 1
    })
    await writeFile(join(root, 'a'), '1')
    await writeFile(join(root, 'b'), '2')
    await new Promise((resolve) => setTimeout(resolve, 400))
    stop()
    expect(count).toBeGreaterThanOrEqual(1)
    expect(count).toBeLessThanOrEqual(2)
  })

  it('returns a no-op for a missing folder', () => {
    expect(() => watchRunsRoot(join(tmpdir(), 'missing-maru-runs'), () => undefined)).not.toThrow()
  })
})
