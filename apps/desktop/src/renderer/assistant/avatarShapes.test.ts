import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AVATAR_IDS } from '../../shared/bot-appearance'
import { AVATAR_SHAPES } from './avatarShapes'

const dir = join(__dirname, 'bot-avatars')

describe('bot avatar shapes', () => {
  it('loads one traced shape per avatar id from the twelve source SVGs', () => {
    const files = readdirSync(dir).filter((name) => name.endsWith('.svg'))
    expect(files).toHaveLength(12)
    expect(Object.keys(AVATAR_SHAPES)).toEqual([...AVATAR_IDS])
    for (const id of AVATAR_IDS) {
      const shape = AVATAR_SHAPES[id]
      expect(shape.body, id).toMatch(/^M[\d.]+ [\d.]+C.*Z$/)
      expect(shape.eyes, id).toHaveLength(2)
      expect(shape.highlights, id).toHaveLength(2)
      for (const eye of shape.eyes) expect(eye.ry, id).toBeGreaterThan(eye.rx)
    }
  })

  it('records provenance in every source SVG', () => {
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.svg'))) {
      expect(readFileSync(join(dir, name), 'utf8')).toContain(
        'Generated for Classify with Grok image generation, owner-approved.',
      )
    }
  })
})
