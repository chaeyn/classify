import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAvatarCache } from './avatar-cache'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function cache() {
  const dir = mkdtempSync(join(tmpdir(), 'classify-avatars-'))
  dirs.push(dir)
  return createAvatarCache(dir)
}

describe('createAvatarCache', () => {
  it('returns null for a bot whose avatar has not been drawn', () => {
    expect(cache().get('chief')).toBeNull()
  })

  it('stores one png per bot and returns its file', () => {
    const avatars = cache()
    const file = avatars.put('chief', 'ball:1', Buffer.from('first'))
    expect(avatars.get('chief')).toBe(file)
    expect(readFileSync(file, 'utf8')).toBe('first')
  })

  it('replaces the bot avatar when the look changes', () => {
    const avatars = cache()
    const first = avatars.put('chief', 'ball:1', Buffer.from('first'))
    const second = avatars.put('chief', 'star:2', Buffer.from('second'))
    expect(second).not.toBe(first)
    expect(existsSync(first)).toBe(false)
    expect(avatars.get('chief')).toBe(second)
    expect(readFileSync(second, 'utf8')).toBe('second')
  })
})
