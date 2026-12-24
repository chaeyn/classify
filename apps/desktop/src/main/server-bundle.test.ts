import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

type Run = (command: string, args: readonly string[], cwd: string) => string

const require = createRequire(import.meta.url)
const { buildServerBundle } = require('../../scripts/server-bundle.cjs') as {
  buildServerBundle: (options: {
    resources: string
    version: string
    target: string
    repo: string
    run: Run
  }) => string
}
const { helperOptionsForFile, ENTITLEMENTS } = require('../../scripts/server-helper.cjs') as {
  helperOptionsForFile: () => (file: string) => { entitlements?: string } | undefined
  ENTITLEMENTS: string
}

let root: string | null = null

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function git(repo: string, args: readonly string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.com', ...args],
    { cwd: repo, encoding: 'utf8' },
  )
}

function checkout(): { repo: string; resources: string; commit: string } {
  root = mkdtempSync(join(tmpdir(), 'classify-server-bundle-'))
  const repo = join(root, 'repo')
  const json = (file: string, value: object) =>
    write(join(repo, file), `${JSON.stringify(value)}\n`)
  json('package.json', { name: 'classify', workspaces: ['apps/*', 'packages/*', 'workers/*'] })
  json('package-lock.json', { lockfileVersion: 3 })
  json('apps/server/package.json', {
    name: '@chaeyn/classify-server',
    dependencies: { '@chaeyn/classify-protocol': '0.1.0', ws: '8.0.0' },
  })
  write(join(repo, 'apps/server/src/cli/bin.ts'), 'committed\n')
  json('packages/protocol/package.json', { name: '@chaeyn/classify-protocol' })
  json('packages/classify-jobs/package.json', { name: '@chaeyn/classify-jobs' })
  json('apps/desktop/package.json', { name: '@chaeyn/classify-desktop' })
  write(join(repo, 'catalog/models.json'), '{}\n')
  write(join(repo, 'scripts/install.sh'), '# Maru one-line installer\n')
  write(join(repo, 'apps/server/bench/run.mjs'), 'console.log("bench")\n')
  write(join(repo, 'apps/server/bench/vault-compare/notes/고객 보고서.md'), 'note\n')
  write(join(repo, '.gitignore'), '.env\nnode_modules/\ndist/\napps/desktop/release/\n')
  git(repo, ['init', '-q'])
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'source'])
  write(join(repo, 'apps/server/src/cli/bin.ts'), 'changed in the checkout\n')
  write(join(repo, '.env'), 'SECRET=never-shipped\n')
  write(join(repo, 'notes.txt'), 'untracked\n')
  write(join(repo, 'node_modules/dev-only/index.js'), '')
  write(join(repo, 'apps/desktop/release/mac-arm64/Maru.app/Contents/Info.plist'), '')
  write(join(repo, 'packages/classify-jobs/dist/index.js'), '')
  const resources = join(root, 'Maru.app', 'Contents', 'Resources')
  mkdirSync(resources, { recursive: true })
  return { repo, resources, commit: git(repo, ['rev-parse', 'HEAD']).trim() }
}

function fakeNpm(
  repo: string,
  extraneous: (app: string) => string = (app) => app,
): {
  run: Run
  calls: string[]
} {
  const calls: string[] = []
  const run: Run = (command, args, cwd) => {
    if (command === 'git' || command === process.execPath) {
      return execFileSync(command, [...args], { cwd, encoding: 'utf8' })
    }
    calls.push(`${cwd === repo ? 'repo' : 'app'}: ${command} ${args.join(' ')}`)
    if (args[0] === 'run') {
      write(join(cwd, 'apps/server/dist/cli/bin.js'), 'console.log("maru-stub")\n')
      write(join(cwd, 'packages/protocol/dist/index.js'), 'export {}\n')
    }
    if (args[0] === 'ci') {
      for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
        write(join(cwd, `node_modules/node-pty/prebuilds/${target}/pty.node`), '')
        write(join(cwd, `node_modules/node-pty/prebuilds/${target}/spawn-helper`), '')
        chmodSync(join(cwd, `node_modules/node-pty/prebuilds/${target}/spawn-helper`), 0o644)
      }
      write(join(cwd, 'node_modules/ws/index.js'), '')
      write(join(cwd, 'node_modules/@napi-rs/canvas/index.js'), '')
      mkdirSync(join(cwd, 'node_modules/@chaeyn'), { recursive: true })
      symlinkSync('../../packages/protocol', join(cwd, 'node_modules/@chaeyn/classify-protocol'))
    }
    if (args[0] === 'ls') {
      return JSON.stringify({
        dependencies: {
          '@chaeyn/classify-server': {
            dependencies: { ws: { path: join(cwd, 'node_modules/ws') } },
          },
          '@napi-rs/canvas': {
            extraneous: true,
            path: join(extraneous(cwd), 'node_modules/@napi-rs/canvas'),
          },
        },
      })
    }
    return ''
  }
  return { run, calls }
}

describe('Classify Server inside Maru.app', () => {
  it('lays out the tree install.sh places in app/, built and with production modules', () => {
    const { repo, resources } = checkout()
    const npm = fakeNpm(repo)
    const server = buildServerBundle({
      resources,
      version: '20261207.1.0',
      target: 'darwin-arm64',
      repo,
      run: npm.run,
    })
    const app = join(server, 'app')

    expect(server).toBe(join(resources, 'server'))
    expect(readdirSync(server).sort()).toEqual(['app', 'version'])
    expect(readFileSync(join(server, 'version'), 'utf8')).toBe('release v20261207.1.0\n')
    expect(readFileSync(join(app, 'apps/server/release-version'), 'utf8')).toBe('20261207.1.0\n')
    expect(readFileSync(join(app, 'apps/server/dist/cli/bin.js'), 'utf8')).toContain('maru-stub')
    expect(existsSync(join(app, 'packages/protocol/dist/index.js'))).toBe(true)
    expect(readFileSync(join(app, 'apps/server/src/cli/bin.ts'), 'utf8')).toBe(
      'changed in the checkout\n',
    )
    expect(existsSync(join(app, 'scripts/install.sh'))).toBe(true)
    expect(existsSync(join(app, 'catalog/models.json'))).toBe(true)
    expect(npm.calls).toEqual([
      'repo: npm run build --workspace @chaeyn/classify-server',
      'app: npm ci --workspace @chaeyn/classify-server --omit=dev --no-audit --no-fund',
      'app: npm ls --workspace @chaeyn/classify-server --omit=dev --all --json --long',
    ])
  })

  it('leaves out what the server does not ship: untracked files, other builds, other prebuilds, extraneous modules', () => {
    const { repo, resources } = checkout()
    const server = buildServerBundle({
      resources,
      version: '20261207.1.0',
      target: 'darwin-arm64',
      repo,
      run: fakeNpm(repo).run,
    })
    const app = join(server, 'app')

    for (const path of [
      '.env',
      '.git',
      'notes.txt',
      'node_modules/dev-only',
      'apps/desktop/release',
      'packages/classify-jobs/dist',
      'node_modules/@napi-rs',
    ]) {
      expect(existsSync(join(app, path)), path).toBe(false)
    }
    expect(readdirSync(join(app, 'node_modules/node-pty/prebuilds'))).toEqual(['darwin-arm64'])
    expect(existsSync(join(app, 'node_modules/ws/index.js'))).toBe(true)
    expect(existsSync(join(app, 'node_modules/@chaeyn/classify-protocol/dist/index.js'))).toBe(true)
  })

  it('leaves out the server bench fixtures, including non-ASCII filenames HFS+ decomposes', () => {
    const { repo, resources } = checkout()
    const server = buildServerBundle({
      resources,
      version: '20261207.1.0',
      target: 'darwin-arm64',
      repo,
      run: fakeNpm(repo).run,
    })
    const app = join(server, 'app')

    expect(existsSync(join(app, 'apps/server/bench'))).toBe(false)
    const nonAscii = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((file) =>
      [...file].some((char) => (char.codePointAt(0) ?? 0) > 0x7f),
    )
    expect(nonAscii).toEqual([])
  })

  it('writes the Beta label install.sh writes, with the commit it was built from', () => {
    const { repo, resources, commit } = checkout()
    const server = buildServerBundle({
      resources,
      version: '20261210.1.0-beta.2',
      target: 'darwin-arm64',
      repo,
      run: fakeNpm(repo).run,
    })

    expect(readFileSync(join(server, 'version'), 'utf8')).toBe(
      `beta 20261210.1.0-beta.2 (commit ${commit})\n`,
    )
    expect(readFileSync(join(server, 'app/apps/server/release-version'), 'utf8')).toBe(
      '20261210.1.0-beta.2\n',
    )
  })

  it('replaces the tree of an earlier pack', () => {
    const { repo, resources } = checkout()
    write(join(resources, 'server/app/stale.js'), '')
    const server = buildServerBundle({
      resources,
      version: '20261207.1.0',
      target: 'darwin-arm64',
      repo,
      run: fakeNpm(repo).run,
    })
    expect(existsSync(join(server, 'app/stale.js'))).toBe(false)
  })

  it('refuses to delete a module npm names outside the bundle', () => {
    const { repo, resources } = checkout()
    const outside = join(repo, 'elsewhere')
    write(join(outside, 'node_modules/@napi-rs/canvas/index.js'), '')
    const npm = fakeNpm(repo, () => outside)
    expect(() =>
      buildServerBundle({
        resources,
        version: '20261207.1.0',
        target: 'darwin-arm64',
        repo,
        run: npm.run,
      }),
    ).toThrow(/outside/)
    expect(existsSync(join(outside, 'node_modules/@napi-rs/canvas/index.js'))).toBe(true)
  })

  it('signs the native files of the bundled server with the helper entitlements', () => {
    const options = helperOptionsForFile()
    const server = '/x/Maru.app/Contents/Resources/server/app/node_modules/node-pty/prebuilds'
    expect(options(`${server}/darwin-arm64/pty.node`)).toMatchObject({
      entitlements: ENTITLEMENTS,
      hardenedRuntime: true,
    })
    expect(options(`${server}/darwin-arm64/spawn-helper`)).toMatchObject({
      entitlements: ENTITLEMENTS,
    })
    expect(options('/x/Maru.app/Contents/Resources/app.asar.unpacked/x.node')).toBeUndefined()
    expect(statSync(ENTITLEMENTS).isFile()).toBe(true)
  })
})
