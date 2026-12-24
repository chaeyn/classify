import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { REQUIRED_TOOLS } from '../../shared/required-tools'
import {
  INSTALL_SCRIPT_NAME,
  installScriptPath,
  serverPairCommand,
  SERVER_INSTALL_ARGS,
  SERVER_PROBE_SCRIPT,
} from './server-install'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(here, '../../..')
const installShPath = resolve(desktopDir, '../../scripts/install.sh')
const installSh = readFileSync(installShPath, 'utf8')

const { checkInstaller } = createRequire(import.meta.url)('../../../scripts/after-pack.cjs') as {
  checkInstaller: (resources: string, source: string) => string
}

const backgroundSource = readFileSync(
  resolve(desktopDir, '../server/src/deps/background.ts'),
  'utf8',
)

describe('install.sh sync', () => {
  it('leaves package installs to the daemon, which embeds every package recipe from the catalog', () => {
    for (const tool of REQUIRED_TOOLS) {
      for (const [manager, command] of Object.entries(tool.install)) {
        if (!command || command.includes('curl') || manager === 'brew') continue
        const args = command
          .replace(/^sudo /, '')
          .split(' ')
          .map((part: string) => `"${part}"`)
          .join(', ')
        expect(backgroundSource, `missing ${tool.id} recipe: ${command}`).toContain(args)
        expect(installSh, `install.sh still runs: ${command}`).not.toContain(command)
      }
      if (tool.install.brew) {
        expect(backgroundSource).toContain(`command: "${tool.install.brew}"`)
        expect(installSh).not.toContain(tool.install.brew)
      }
    }
  })

  it('documents --no-deps as the switch that turns the background install off', () => {
    expect(installSh).toContain('--no-deps')
    expect(installSh).toContain('/deps"')
    expect(installSh).not.toContain('Homebrew/install/HEAD/install.sh')
  })
})

describe('shipped install.sh', () => {
  it('ships scripts/install.sh as a packaged resource', () => {
    const builder = readFileSync(join(desktopDir, 'electron-builder.yml'), 'utf8')
    expect(builder).toMatch(
      new RegExp(`- from: \\.\\./\\.\\./scripts/install\\.sh\\n\\s+to: ${INSTALL_SCRIPT_NAME}\\n`),
    )
  })

  it('reads the repository script in development and the resource when packaged', () => {
    expect(installScriptPath(false, '/resources', desktopDir)).toBe(installShPath)
    expect(installScriptPath(true, '/resources', desktopDir)).toBe('/resources/install.sh')
  })

  it('accepts the flags and paths the app relies on', () => {
    for (const flag of SERVER_INSTALL_ARGS) expect(installSh).toContain(`    ${flag})`)
    expect(installSh).toContain(
      'MARU_SERVER_DIR="${MARU_SERVER_DIR:-${XDG_DATA_HOME:-${HOME}/.local/share}/maru-server}"',
    )
    expect(installSh).toContain('SERVER_LAUNCHER="${SERVER_DIR}/bin/maru"')
    expect(installSh).toContain('SERVER_APP="${SERVER_DIR}/app"')
    expect(installSh).toContain('>"${SERVER_DIR}/version"')
    expect(installSh).toContain('printf \'classify install: %s\\n\' "$*" >&2')
    expect(SERVER_PROBE_SCRIPT).toContain(
      '${MARU_SERVER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/maru-server}',
    )
    expect(serverPairCommand('Maru (desktop)')).toContain(
      "/bin/maru\" device pair 'Maru (desktop)'",
    )
  })

  it('fails the package build when the shipped copy is missing or stale', () => {
    const root = mkdtempSync(join(tmpdir(), 'classify-installer-'))
    try {
      expect(() => checkInstaller(root, installShPath)).toThrow(/missing/)
      writeFileSync(join(root, 'install.sh'), `${installSh}\n# stale\n`)
      expect(() => checkInstaller(root, installShPath)).toThrow(/differs/)
      writeFileSync(join(root, 'install.sh'), installSh)
      expect(checkInstaller(root, installShPath)).toBe(join(root, 'install.sh'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
