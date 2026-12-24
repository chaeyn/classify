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

type FileOptions = {
  entitlements?: string
  hardenedRuntime?: boolean
  additionalArguments?: string[]
  kept?: boolean
}

const {
  PIN,
  IDENTIFIER,
  ENTITLEMENTS,
  cuaDriverArchive,
  pinnedCuaDriver,
  placeCuaDriver,
  cuaDriverOptionsForFile,
} = createRequire(import.meta.url)('../../scripts/cua-driver.cjs') as {
  PIN: { version: string; sha256: Record<string, string> }
  IDENTIFIER: string
  ENTITLEMENTS: string
  cuaDriverArchive: (arch: string) => { file: string; expected: string; url: string }
  pinnedCuaDriver: (
    arch: string,
    cacheDir: string,
    fetchBytes: (url: string) => Promise<Buffer>,
  ) => Promise<string>
  placeCuaDriver: (options: { resources: string; extracted: string }) => string
  cuaDriverOptionsForFile: (
    previous?: (file: string) => FileOptions | undefined,
  ) => (file: string) => FileOptions | undefined
}

let root: string | null = null

function temp(): string {
  root = mkdtempSync(join(tmpdir(), 'classify-cua-driver-'))
  return root
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

describe('cua-driver in the desktop bundle', () => {
  it('pins the upstream arm64 release archive of the pinned version by sha256', () => {
    const archive = cuaDriverArchive('arm64')
    expect(archive.file).toBe(`cua-driver-rs-${PIN.version}-darwin-arm64.tar.gz`)
    expect(archive.url).toBe(
      `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${PIN.version}/${archive.file}`,
    )
    expect(archive.expected).toMatch(/^[0-9a-f]{64}$/)
    expect(() => cuaDriverArchive('x64')).toThrow(/pins no sha256/)
  })

  it('refuses a download whose sha256 differs from the pin and keeps nothing', async () => {
    const cache = join(temp(), 'cache')
    const urls: string[] = []
    const tampered = (url: string) => {
      urls.push(url)
      return Promise.resolve(Buffer.from('not cua-driver'))
    }
    await expect(pinnedCuaDriver('arm64', cache, tampered)).rejects.toThrow(/pinned/)
    expect(urls).toEqual([cuaDriverArchive('arm64').url])
    expect(existsSync(join(cache, cuaDriverArchive('arm64').file))).toBe(false)
  })

  it('places the executable with its license and notices under Resources/cua-driver', () => {
    const dir = temp()
    const extracted = join(dir, 'extracted')
    mkdirSync(extracted)
    for (const name of ['cua-driver', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      writeFileSync(join(extracted, name), name)
    }
    const resources = join(dir, 'Maru.app', 'Contents', 'Resources')
    mkdirSync(join(resources, 'cua-driver'), { recursive: true })
    writeFileSync(join(resources, 'cua-driver', 'stale'), '')
    const placed = placeCuaDriver({ resources, extracted })
    expect(placed).toBe(join(resources, 'cua-driver'))
    expect(readFileSync(join(placed, 'LICENSE'), 'utf8')).toBe('LICENSE')
    expect(readFileSync(join(placed, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toBe(
      'THIRD_PARTY_NOTICES.md',
    )
    expect(statSync(join(placed, 'cua-driver')).mode & 0o111).toBe(0o111)
    expect(existsSync(join(placed, 'stale'))).toBe(false)
  })

  it('stops the build when the archive lacks the license', () => {
    const dir = temp()
    const extracted = join(dir, 'extracted')
    mkdirSync(extracted)
    writeFileSync(join(extracted, 'cua-driver'), '')
    expect(() => placeCuaDriver({ resources: join(dir, 'Resources'), extracted })).toThrow(
      /no LICENSE/,
    )
  })

  it('signs only the bundled executable with its identifier, hardened runtime, and entitlements', () => {
    const options = cuaDriverOptionsForFile(() => ({ kept: true }))
    expect(options('/x/Maru.app/Contents/Resources/cua-driver/cua-driver')).toEqual({
      kept: true,
      entitlements: ENTITLEMENTS,
      hardenedRuntime: true,
      additionalArguments: ['--identifier', IDENTIFIER],
    })
    expect(options('/x/Maru.app/Contents/MacOS/Maru')).toEqual({ kept: true })
    expect(cuaDriverOptionsForFile()('/x/Maru.app/Contents/MacOS/Maru')).toBeUndefined()
    expect(IDENTIFIER).toBe('com.chaeyn.maru.cua-driver')
    expect(readFileSync(ENTITLEMENTS, 'utf8')).toContain(
      'com.apple.security.automation.apple-events',
    )
  })
})
