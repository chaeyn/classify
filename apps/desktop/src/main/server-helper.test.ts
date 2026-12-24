import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const { buildServerHelper, pinnedNode, helperOptionsForFile, nodeArchive, ENTITLEMENTS } =
  createRequire(import.meta.url)('../../scripts/server-helper.cjs') as {
    buildServerHelper: (options: { resources: string; node: string }) => string
    pinnedNode: (
      arch: string,
      cacheDir: string,
      fetchBytes: (url: string) => Promise<Buffer>,
    ) => Promise<string>
    helperOptionsForFile: (
      previous?: (file: string) => object | undefined,
    ) => (
      file: string,
    ) => { entitlements?: string; hardenedRuntime?: boolean; kept?: boolean } | undefined
    nodeArchive: (arch: string) => { file: string; expected: string }
    ENTITLEMENTS: string
  }

let root: string | null = null

function temp(): string {
  root = mkdtempSync(join(tmpdir(), 'classify-server-helper-'))
  return root
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

describe('server helper in the desktop bundle', () => {
  it('pins a node version with a sha256 for each mac arch', () => {
    for (const arch of ['arm64', 'x64']) {
      expect(nodeArchive(arch).expected).toMatch(/^[0-9a-f]{64}$/)
      expect(nodeArchive(arch).file).toMatch(/^node-v24\.\d+\.\d+-darwin-/)
    }
    expect(() => nodeArchive('ia32')).toThrow(/no pinned node/)
  })

  it('refuses a node download whose sha256 differs from the pin and keeps nothing', async () => {
    const cache = join(temp(), 'cache')
    await expect(
      pinnedNode('arm64', cache, () => Promise.resolve(Buffer.from('not node'))),
    ).rejects.toThrow(/pinned/)
    expect(existsSync(join(cache, nodeArchive('arm64').file))).toBe(false)
  })

  it('lays out Maru Server.app with the pinned node, the shared Info.plist, and an icon', () => {
    const dir = temp()
    const node = join(dir, 'node')
    writeFileSync(node, 'pinned-node')
    const resources = join(dir, 'Maru.app', 'Contents', 'Resources')
    mkdirSync(resources, { recursive: true })
    writeFileSync(
      join(resources, '..', 'Info.plist'),
      '<key>CFBundleIconFile</key>\n<string>Maru.icns</string>',
    )
    writeFileSync(join(resources, 'Maru.icns'), 'app-icon')
    const bundle = buildServerHelper({ resources, node })
    const executable = join(bundle, 'Contents', 'MacOS', 'Maru Server')
    expect(bundle).toBe(join(resources, 'Maru Server.app'))
    expect(readFileSync(executable, 'utf8')).toBe('pinned-node')
    expect(statSync(executable).mode & 0o111).toBe(0o111)
    const plist = readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8')
    expect(plist).toContain('<string>com.chaeyn.maru.server</string>')
    expect(plist).toBe(
      readFileSync(join(__dirname, '../../../server/assets/classify-server-Info.plist'), 'utf8'),
    )
    expect(readFileSync(join(bundle, 'Contents', 'Resources', 'AppIcon.icns'), 'utf8')).toBe(
      'app-icon',
    )
  })

  it('gives only files inside Maru Server.app the node entitlements', () => {
    const options = helperOptionsForFile(() => ({ kept: true }))
    const inside = options(
      '/x/Maru.app/Contents/Resources/Maru Server.app/Contents/MacOS/Maru Server',
    )
    expect(inside).toMatchObject({ entitlements: ENTITLEMENTS, hardenedRuntime: true, kept: true })
    expect(options('/x/Maru.app/Contents/MacOS/Maru')).toEqual({ kept: true })
    expect(helperOptionsForFile()('/x/Maru.app/Contents/MacOS/Maru')).toBeUndefined()
    expect(readFileSync(ENTITLEMENTS, 'utf8')).toContain(
      'com.apple.security.cs.disable-library-validation',
    )
  })
})
