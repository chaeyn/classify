import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computerRoot, defaultCodexRoot, missingSourceMessage } from './roots.js'

const AGENT = '00000000-0000-4000-8000-000000000001'
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('computer roots', () => {
  it('uses CODEX_HOME and CLAUDE_CONFIG_DIR when they are set', async () => {
    const home = scratch()
    const codex = join(home, 'codex-data')
    const claude = join(home, 'claude-data')
    const env = { CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude }
    expect(defaultCodexRoot(env, home, 'linux')).toBe(codex)
    expect(await computerRoot('codex', env, home, 'linux')).toBe(codex)
    expect(await computerRoot('claude-code', env, home, 'linux')).toBe(claude)
    expect(defaultCodexRoot({}, home, 'linux')).toBe(join(home, '.codex'))
  })

  it('finds one Grok Bot folder and refuses two', async () => {
    const home = scratch()
    const config = join(home, 'config')
    grok(config, 'One')
    const env = { XDG_CONFIG_HOME: config, HOME: home }
    expect(await computerRoot('grok-bot', env, home, 'linux')).toBe(join(config, 'One'))
    grok(config, 'Two')
    expect(await computerRoot('grok-bot', env, home, 'linux')).toBeNull()
  })

  it('skips a linked Grok Bot folder', async () => {
    const home = scratch()
    const config = join(home, 'config')
    grok(config, 'Real')
    symlinkSync(join(config, 'Real'), join(config, 'Link'))
    expect(await computerRoot('grok-bot', { XDG_CONFIG_HOME: config }, home, 'linux')).toBe(
      join(config, 'Real'),
    )
  })

  it('names a missing source without a path', () => {
    expect(missingSourceMessage('codex')).toBe('Codex data was not found on this computer.')
    expect(missingSourceMessage('claude-code')).toBe(
      'Claude Code data was not found on this computer.',
    )
    expect(missingSourceMessage('grok-bot')).toContain('bundle zip')
  })
})

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'classify-root-'))
  roots.push(root)
  return root
}

function grok(config: string, name: string): void {
  const dir = join(config, name)
  mkdirSync(join(dir, 'agents', AGENT), { recursive: true })
  writeFileSync(join(dir, 'deleted-agents.json'), '{}\n')
  writeFileSync(join(dir, 'agents', AGENT, 'profile.json'), `{"name":"${name}"}\n`)
}
