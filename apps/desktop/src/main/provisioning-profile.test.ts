import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const plist = require('plist') as { build: (value: unknown) => string }

type SignOptions = {
  app: string
  provisioningProfile?: string
  optionsForFile: (file: string) => { entitlements?: string }
}

const { checkProvisioningProfile } = require('../../scripts/provisioning-profile.cjs') as {
  checkProvisioningProfile: (configuration: SignOptions, certificate: string, now?: Date) => void
}

const APP = '/test-box/release/mac-arm64/Maru.app'
const NOW = new Date('2026-12-14T00:00:00Z')
const SIGNING_CERT = Buffer.from('test signing certificate')
const OTHER_CERT = Buffer.from('test other certificate')
const sha1 = (bytes: Buffer) => createHash('sha1').update(bytes).digest('hex').toUpperCase()

const APP_ENTITLEMENTS = {
  'com.apple.security.cs.allow-jit': true,
  'com.apple.application-identifier': 'TEAM123456.com.example.app',
  'com.apple.developer.team-identifier': 'TEAM123456',
  'com.apple.developer.usernotifications.communication': true,
}
const HELPER_ENTITLEMENTS = { 'com.apple.security.cs.allow-jit': true }
const PROFILE_ENTITLEMENTS = {
  'com.apple.application-identifier': 'TEAM123456.com.example.app',
  'keychain-access-groups': ['TEAM123456.*'],
  'com.apple.developer.team-identifier': 'TEAM123456',
  'com.apple.developer.usernotifications.communication': true,
}

let root: string | null = null

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

function file(name: string, contents: string | Buffer): string {
  root ??= mkdtempSync(join(tmpdir(), 'classify-profile-'))
  const target = join(root, name)
  writeFileSync(target, contents)
  return target
}

function profileFile({
  certificates = [SIGNING_CERT],
  entitlements = PROFILE_ENTITLEMENTS as Record<string, unknown>,
  expires = new Date('2044-12-09T00:00:00Z'),
} = {}): string {
  const xml = plist.build({
    Name: 'Test Profile',
    DeveloperCertificates: certificates,
    Entitlements: entitlements,
    ExpirationDate: expires,
  })
  const envelope = Buffer.from([0x30, 0x82, 0x3c, 0x00, 0x06, 0x09])
  return file('test.provisionprofile', Buffer.concat([envelope, Buffer.from(xml), envelope]))
}

function signOptions({
  app = APP_ENTITLEMENTS as Record<string, unknown>,
  helper = HELPER_ENTITLEMENTS as Record<string, unknown>,
  profile = profileFile() as string | null,
} = {}): SignOptions {
  const appPlist = file('app.plist', plist.build(app))
  const helperPlist = file('helper.plist', plist.build(helper))
  return {
    app: APP,
    provisioningProfile: profile ?? undefined,
    optionsForFile: (target) => ({ entitlements: target === APP ? appPlist : helperPlist }),
  }
}

const check =
  (options: SignOptions, certificate = sha1(SIGNING_CERT)) =>
  () =>
    checkProvisioningProfile(options, certificate, NOW)

describe('provisioning profile check', () => {
  it('passes when the profile lists the signing certificate and grants every restricted entitlement', () => {
    expect(check(signOptions())).not.toThrow()
    expect(check(signOptions(), sha1(SIGNING_CERT).toLowerCase())).not.toThrow()
  })

  it('fails when the profile lists another certificate', () => {
    expect(check(signOptions({ profile: profileFile({ certificates: [OTHER_CERT] }) }))).toThrow(
      `does not list the signing certificate ${sha1(SIGNING_CERT)}; it lists ${sha1(OTHER_CERT)}`,
    )
  })

  it('fails when the signing identity is a name, not a hash', () => {
    expect(check(signOptions(), 'Developer ID Application: Test Person (TEAM123456)')).toThrow(
      'is not a certificate SHA-1',
    )
  })

  it('fails when the app claims a restricted entitlement the profile does not grant', () => {
    const { 'com.apple.developer.usernotifications.communication': _, ...rest } =
      PROFILE_ENTITLEMENTS
    expect(check(signOptions({ profile: profileFile({ entitlements: rest }) }))).toThrow(
      'does not grant com.apple.developer.usernotifications.communication',
    )
    const otherApp = {
      ...APP_ENTITLEMENTS,
      'com.apple.application-identifier': 'TEAM123456.com.example.other',
    }
    expect(check(signOptions({ app: otherApp }))).toThrow(
      'does not grant com.apple.application-identifier',
    )
  })

  it('accepts a wildcard grant for a matching value and refuses one outside it', () => {
    const inGroup = {
      ...APP_ENTITLEMENTS,
      'keychain-access-groups': ['TEAM123456.com.example.app'],
    }
    expect(check(signOptions({ app: inGroup }))).not.toThrow()
    const outside = { ...APP_ENTITLEMENTS, 'keychain-access-groups': ['OTHER12345.shared'] }
    expect(check(signOptions({ app: outside }))).toThrow('does not grant keychain-access-groups')
  })

  it('fails when the profile has expired', () => {
    const profile = profileFile({ expires: new Date('2026-01-01T00:00:00Z') })
    expect(check(signOptions({ profile }))).toThrow('the profile expired')
  })

  it('fails when restricted entitlements are claimed without a profile', () => {
    expect(check(signOptions({ profile: null }))).toThrow('no provisioning profile is embedded')
    expect(check(signOptions({ app: HELPER_ENTITLEMENTS, profile: null }))).not.toThrow()
  })

  it('fails when helpers inherit a restricted entitlement', () => {
    expect(check(signOptions({ helper: APP_ENTITLEMENTS }))).toThrow(
      'helpers claim the restricted entitlement com.apple.application-identifier',
    )
  })

  it('passes for the committed release profile and entitlements', () => {
    const build = join(__dirname, '..', '..', 'build')
    const profile = join(build, 'classify-developer-id.provisionprofile')
    const options: SignOptions = {
      app: APP,
      provisioningProfile: profile ?? undefined,
      optionsForFile: (target) => ({
        entitlements: join(
          build,
          target === APP ? 'entitlements.mac.app.plist' : 'entitlements.mac.plist',
        ),
      }),
    }
    expect(() => checkProvisioningProfile(options, 'not-a-hash', NOW)).toThrow(
      'is not a certificate SHA-1',
    )
    const listed = /lists ([0-9A-F]{40})/
    let certificate = ''
    try {
      checkProvisioningProfile(options, '0'.repeat(40), NOW)
    } catch (error) {
      certificate = listed.exec(String(error))?.[1] ?? ''
    }
    expect(certificate).toMatch(/^8C5FEEB284F7/)
    expect(() => checkProvisioningProfile(options, certificate, NOW)).not.toThrow()
  })
})
