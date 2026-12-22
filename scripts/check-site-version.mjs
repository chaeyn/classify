#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { displayVersion } from './release-version.mjs'

const SITE = 'https://maru.chaeyn.com'
const VERSION = /^\d+\.\d+\.\d+$/

export async function liveSiteVersion(site = SITE, nonce = String(Date.now()), fetchImpl = fetch) {
  const response = await fetchImpl(`${site}/version.txt?v=${encodeURIComponent(nonce)}`, { redirect: 'error' })
  if (!response.ok) throw new Error(`${site}/version.txt answered HTTP ${response.status}`)
  return (await response.text()).trim()
}

export async function requireSiteVersion(version, site = SITE, nonce = String(Date.now()), fetchImpl = fetch) {
  const stored = String(version).replace(/^v/, '')
  if (!VERSION.test(stored)) throw new Error(`not a stable version: ${version}`)
  const want = displayVersion(stored)
  const live = await liveSiteVersion(site, nonce, fetchImpl)
  if (live !== want) {
    throw new Error(
      `${site} shows ${live || 'no version'}, not ${want}. Update apps/web (version.txt, index.html, and ko.html), merge it, run the Site publish workflow, then re-run this job.`,
    )
  }
  return live
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version] = process.argv.slice(2)
  if (!version) {
    console.error('usage: check-site-version.mjs <version|tag>')
    process.exit(2)
  }
  try {
    const live = await requireSiteVersion(version, process.env.SITE_URL || SITE, process.env.GITHUB_RUN_ID || undefined)
    console.log(`${process.env.SITE_URL || SITE} shows ${live}`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
