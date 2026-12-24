import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const { prepareNodePty, prepareNodeDatachannel } = createRequire(import.meta.url)(
  '../../scripts/after-pack.cjs',
) as {
  prepareNodePty: (dir: string, platform: string, arch: string) => { native: string }
  prepareNodeDatachannel: (
    modulesDir: string,
    platform: string,
    arch: string,
  ) => { root: string; native: string; target: string }
}

let root: string | null = null

function ptyDir(files: readonly string[]): string {
  root = mkdtempSync(join(tmpdir(), 'classify-after-pack-'))
  const dir = join(root, 'app.asar.unpacked', 'node_modules', 'node-pty')
  for (const file of files) {
    mkdirSync(join(dir, file, '..'), { recursive: true })
    writeFileSync(join(dir, file), '')
    chmodSync(join(dir, file), 0o644)
  }
  return dir
}

const executable = (file: string) => (statSync(file).mode & 0o111) === 0o111

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

function datachannelDir(files: readonly string[]): string {
  root = mkdtempSync(join(tmpdir(), 'classify-after-pack-ndc-'))
  const modules = join(root, 'app.asar.unpacked', 'node_modules')
  for (const file of files) {
    mkdirSync(join(modules, file, '..'), { recursive: true })
    writeFileSync(join(modules, file), '')
  }
  return modules
}

describe('after-pack node-datachannel check', () => {
  it('finds the platform package that node-datachannel loads', () => {
    const modules = datachannelDir([
      'node-datachannel/package.json',
      '@node-datachannel/darwin-arm64/node_datachannel.node',
    ])
    const found = prepareNodeDatachannel(modules, 'darwin', 'arm64')
    expect(found.target).toBe('darwin-arm64')
    expect(found.root).toBe(join(modules, 'node-datachannel'))
    expect(found.native).toBe(
      join(modules, '@node-datachannel', 'darwin-arm64', 'node_datachannel.node'),
    )
  })

  it('fails when the package was left inside app.asar or the binary is missing', () => {
    expect(() => prepareNodeDatachannel('/nonexistent/modules', 'darwin', 'arm64')).toThrow(
      /unpacked|missing/,
    )
    const modules = datachannelDir(['node-datachannel/package.json'])
    expect(() => prepareNodeDatachannel(modules, 'darwin', 'arm64')).toThrow(/must be installed/)
  })
})

describe('after-pack node-pty check', () => {
  it('makes every spawn-helper executable, prebuilds included', () => {
    const dir = ptyDir([
      'build/Release/pty.node',
      'build/Release/spawn-helper',
      'prebuilds/darwin-arm64/pty.node',
      'prebuilds/darwin-arm64/spawn-helper',
    ])
    const { native } = prepareNodePty(dir, 'darwin', 'arm64')
    expect(native).toBe(join(dir, 'build/Release'))
    expect(executable(join(dir, 'build/Release/spawn-helper'))).toBe(true)
    expect(executable(join(dir, 'prebuilds/darwin-arm64/spawn-helper'))).toBe(true)
  })

  it('falls back to the prebuild node-pty itself would load', () => {
    const dir = ptyDir(['prebuilds/darwin-arm64/pty.node', 'prebuilds/darwin-arm64/spawn-helper'])
    expect(prepareNodePty(dir, 'darwin', 'arm64').native).toBe(join(dir, 'prebuilds/darwin-arm64'))
  })

  it('fails the build when node-pty was not unpacked or has no binary for the target', () => {
    expect(() => prepareNodePty('/nonexistent/node-pty', 'darwin', 'arm64')).toThrow(/unpacked/)
    const dir = ptyDir(['prebuilds/darwin-x64/pty.node'])
    expect(() => prepareNodePty(dir, 'darwin', 'arm64')).toThrow(/no pty.node for darwin-arm64/)
  })

  it('fails on macOS when the loaded binary has no spawn-helper beside it', () => {
    const dir = ptyDir(['build/Release/pty.node'])
    expect(() => prepareNodePty(dir, 'darwin', 'arm64')).toThrow(/no spawn-helper/)
    expect(prepareNodePty(dir, 'linux', 'x64').native).toBe(join(dir, 'build/Release'))
  })
})
