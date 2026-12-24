import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_CODE_ALLOW,
  CODEX_ALLOW,
  GROK_BOT_ALLOW,
  listAllowlisted,
  matchesAllowlist,
} from './allow.js'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('allowlist copy', () => {
  it('matches the same paths the server walker keeps', () => {
    expect(matchesAllowlist('CLAUDE.md', CLAUDE_CODE_ALLOW)).toBe(true)
    expect(matchesAllowlist('projects/demo/session.jsonl', CLAUDE_CODE_ALLOW)).toBe(true)
    expect(matchesAllowlist('projects/demo/memory/note.md', CLAUDE_CODE_ALLOW)).toBe(true)
    expect(matchesAllowlist('commands/foo.md', CLAUDE_CODE_ALLOW)).toBe(true)
    expect(matchesAllowlist('skills/demo/SKILL.md', CLAUDE_CODE_ALLOW)).toBe(true)
    expect(matchesAllowlist('skills/synced/demo/SKILL.md', CLAUDE_CODE_ALLOW)).toBe(false)
    expect(matchesAllowlist('auth.json', CLAUDE_CODE_ALLOW)).toBe(false)
    expect(matchesAllowlist('../secret.md', CLAUDE_CODE_ALLOW)).toBe(false)

    expect(matchesAllowlist('AGENTS.md', CODEX_ALLOW)).toBe(true)
    expect(matchesAllowlist('sessions/2026/01/02/rollout-demo.jsonl', CODEX_ALLOW)).toBe(true)
    expect(matchesAllowlist('memories/note.md', CODEX_ALLOW)).toBe(true)
    expect(matchesAllowlist('skills/.system/hidden/SKILL.md', CODEX_ALLOW)).toBe(false)
    expect(matchesAllowlist('prompts/hello.md', CODEX_ALLOW)).toBe(true)
    expect(matchesAllowlist('prompts/nested/nope.md', CODEX_ALLOW)).toBe(false)

    expect(matchesAllowlist('deleted-agents.json', GROK_BOT_ALLOW)).toBe(true)
    expect(
      matchesAllowlist('agents/00000000-0000-4000-8000-000000000001/profile.json', GROK_BOT_ALLOW),
    ).toBe(true)
    expect(matchesAllowlist('workflows/demo/SKILL.md', GROK_BOT_ALLOW)).toBe(true)
    expect(matchesAllowlist('bundle.zip', GROK_BOT_ALLOW)).toBe(false)
  })

  it('lists regular allowlisted files and skips links', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classify-allow-'))
    roots.push(root)
    write(root, 'AGENTS.md', 'instructions\n')
    write(root, 'auth.json', 'secret\n')
    write(root, 'memories/note.md', 'note\n')
    write(root, 'skills/.system/hidden/SKILL.md', 'hidden\n')
    symlinkSync(join(root, 'AGENTS.md'), join(root, 'memories', 'link.md'))
    expect(await listAllowlisted(root, CODEX_ALLOW)).toEqual(['AGENTS.md', 'memories/note.md'])
  })
})

function write(root: string, relativePath: string, body: string): void {
  const absolute = join(root, ...relativePath.split('/'))
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, body)
}
