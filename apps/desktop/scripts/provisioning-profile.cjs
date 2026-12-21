'use strict'

// oxlint-disable-next-line typescript/no-require-imports
const { createHash } = require('node:crypto')
// oxlint-disable-next-line typescript/no-require-imports
const fs = require('node:fs')
// oxlint-disable-next-line typescript/no-require-imports
const path = require('node:path')
// oxlint-disable-next-line typescript/no-require-imports
const plist = require('plist')

const PLIST_END = '</plist>'

const isRestricted = (key) => !key.startsWith('com.apple.security.')

function readEntitlements(file) {
  return file ? plist.parse(fs.readFileSync(file, 'utf8')) : {}
}

function readProfile(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`provisioning profile not found: ${file}`)
  }
  const bytes = fs.readFileSync(file)
  const start = bytes.indexOf('<?xml')
  const end = bytes.indexOf(PLIST_END)
  if (start < 0 || end < start) throw new Error(`provisioning profile: no plist in ${file}`)
  const data = plist.parse(bytes.subarray(start, end + PLIST_END.length).toString('utf8'))
  return {
    certificates: (data.DeveloperCertificates || []).map((der) =>
      createHash('sha1').update(der).digest('hex').toUpperCase(),
    ),
    entitlements: data.Entitlements || {},
    expires: data.ExpirationDate,
  }
}

function grants(granted, wanted) {
  if (granted === wanted) return true
  return (
    typeof granted === 'string' &&
    typeof wanted === 'string' &&
    granted.endsWith('*') &&
    wanted.startsWith(granted.slice(0, -1))
  )
}

function covers(granted, wanted) {
  if (Array.isArray(wanted)) return wanted.every((item) => covers(granted, item))
  if (Array.isArray(granted)) return granted.some((item) => grants(item, wanted))
  return grants(granted, wanted)
}

function profileProblems({ profile, appEntitlements, helperEntitlements, certificate, now }) {
  const problems = Object.keys(helperEntitlements)
    .filter(isRestricted)
    .map((key) => `helpers claim the restricted entitlement ${key}`)
  const restricted = Object.keys(appEntitlements).filter(isRestricted)
  if (!profile) {
    if (restricted.length > 0) {
      problems.push(
        `the app claims ${restricted.join(', ')} but no provisioning profile is embedded`,
      )
    }
    return problems
  }
  if (!/^[0-9A-F]{40}$/i.test(certificate || '')) {
    problems.push(
      `the signing identity "${certificate}" is not a certificate SHA-1, so it cannot be matched to the profile; set CSC_NAME to the hash`,
    )
  } else if (!profile.certificates.includes(certificate.toUpperCase())) {
    problems.push(
      `the profile does not list the signing certificate ${certificate.toUpperCase()}; it lists ${profile.certificates.join(', ') || 'none'}`,
    )
  }
  if (!(profile.expires instanceof Date) || profile.expires <= now) {
    problems.push(`the profile expired on ${profile.expires}`)
  }
  for (const key of restricted) {
    if (!covers(profile.entitlements[key], appEntitlements[key])) {
      problems.push(`the profile does not grant ${key} = ${JSON.stringify(appEntitlements[key])}`)
    }
  }
  return problems
}

function checkProvisioningProfile(configuration, certificate, now = new Date()) {
  const { app, optionsForFile, provisioningProfile } = configuration
  const problems = profileProblems({
    profile: provisioningProfile ? readProfile(provisioningProfile) : null,
    appEntitlements: readEntitlements(optionsForFile(app).entitlements),
    helperEntitlements: readEntitlements(
      optionsForFile(
        path.join(app, 'Contents', 'Frameworks', `${path.basename(app, '.app')} Helper.app`),
      ).entitlements,
    ),
    certificate,
    now,
  })
  if (problems.length > 0) {
    throw new Error(`provisioning profile check failed:\n- ${problems.join('\n- ')}`)
  }
  if (provisioningProfile) {
    console.log(
      `provisioning-profile: ${provisioningProfile} matches the signing certificate and entitlements`,
    )
  }
}

module.exports = { checkProvisioningProfile }
