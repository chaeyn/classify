import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type AvatarCache = {
  get(botId: string): string | null
  put(botId: string, key: string, png: Buffer): string
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

export function createAvatarCache(dir: string): AvatarCache {
  const entries = new Map<string, { key: string; file: string }>()
  return {
    get(botId) {
      const entry = entries.get(botId)
      return entry && existsSync(entry.file) ? entry.file : null
    },
    put(botId, key, png) {
      const previous = entries.get(botId)
      if (previous?.key === key && existsSync(previous.file)) return previous.file
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const file = join(dir, `${digest(botId)}-${digest(key)}.png`)
      writeFileSync(file, png, { mode: 0o600 })
      if (previous && previous.file !== file) rmSync(previous.file, { force: true })
      entries.set(botId, { key, file })
      return file
    },
  }
}
