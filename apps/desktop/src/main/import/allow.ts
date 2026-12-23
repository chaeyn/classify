import { lstat, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import {
  CLAUDE_CODE_ALLOW,
  CODEX_ALLOW,
  GROK_BOT_ALLOW,
  matchesAllowlist,
  type AllowRule,
} from '@chaeyn/classify-protocol'
import type { ImportSourceId } from '../../shared/import.js'

export { CLAUDE_CODE_ALLOW, CODEX_ALLOW, GROK_BOT_ALLOW, matchesAllowlist }

export function allowFor(source: ImportSourceId): readonly AllowRule[] {
  if (source === 'claude-code') return CLAUDE_CODE_ALLOW
  if (source === 'codex') return CODEX_ALLOW
  return GROK_BOT_ALLOW
}

export async function listAllowlisted(
  root: string,
  rules: readonly AllowRule[],
): Promise<string[]> {
  const info = await lstat(root)
  if (info.isSymbolicLink() || !info.isDirectory()) return []
  const found: string[] = []
  await walk(root, root, rules, found)
  found.sort()
  return found
}

async function walk(
  root: string,
  dir: string,
  rules: readonly AllowRule[],
  found: string[],
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const absolute = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(root, absolute, rules, found)
      continue
    }
    if (!entry.isFile()) continue
    const info = await lstat(absolute)
    if (info.isSymbolicLink() || !info.isFile()) continue
    const relativePath = relativePosix(root, absolute)
    if (relativePath === null || !matchesAllowlist(relativePath, rules)) continue
    found.push(relativePath)
  }
}

function relativePosix(root: string, target: string): string | null {
  const rel = relative(root, target)
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) return null
  const posix = rel.split(sep).join('/')
  if (posix.split('/').some((part) => part.length === 0 || part === '.' || part === '..'))
    return null
  return posix
}
