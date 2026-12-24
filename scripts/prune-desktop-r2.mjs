#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { feedReferences } from './release-feed-files.mjs'

const PRERELEASE = /^v(\d+)\.(\d+)\.(\d+)-([a-z]+)\.(\d+)$/
const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/
const VERSION_FIELD = /^version:[ \t]*['"]?([^'"\s#]+)['"]?[ \t]*$/m
const PRERELEASE_IN_TEXT = /\d+\.\d+\.\d+-[a-z]+\.\d+/g
const FEED_YML = /^desktop\/0\/[^/]+\/[^/]+\.yml$/
const LIVE_FEEDS = ['latest', 'beta']
const LIVE_PRERELEASES = ['beta']
const FEED_OBJECT = /^desktop\/0\/([^/]+)\/([^/]+)$/
const VERSION_OBJECT = /^desktop\/(v\d+\.\d+\.\d+(?:-([a-z]+)\.\d+)?)\/([^/]+)$/
const FEED_FILE = /^(?:(?:latest|beta)-mac\.yml|support\.json)$/
const VERSION_FILE = /^(?:Maru-[^/]+-mac\.zip(?:\.blockmap)?|(?:latest|beta)-mac\.yml|support\.json|(?:maru-server|classify-server)-[^/]+\.tar\.gz)$/
const SERVER_ARCHIVE = /^maru-server-[^/]+\.tar\.gz$/
const DMG = /\.dmg(?:\.sha256|\.blockmap)?$/
const INSTALLER_ASSET = /^\s*ASSET_NAME="([^"/]+)"/m

export function parseFolder(name) {
  const stable = STABLE.exec(name)
  if (stable) return { name, channel: 'stable', order: [stable[1], stable[2], stable[3], 0].map(Number) }
  const match = PRERELEASE.exec(name)
  if (!match) return null
  return {
    name,
    channel: match[4],
    order: [match[1], match[2], match[3], match[5]].map(Number),
  }
}

function newerFirst(a, b) {
  for (let i = 0; i < a.order.length; i++) {
    if (a.order[i] !== b.order[i]) return b.order[i] - a.order[i]
  }
  return 0
}

export function referencedFolders(feeds) {
  const referenced = new Set()
  for (const { key, text } of feeds) {
    const version = VERSION_FIELD.exec(String(text))
    if (!version) throw new Error(`${key} has no version field`)
    referenced.add(`v${version[1].replace(/^v/, '')}`)
    for (const match of String(text).matchAll(PRERELEASE_IN_TEXT)) {
      referenced.add(`v${match[0]}`)
    }
  }
  return referenced
}

export function selectPrunable({ folders, referenced, keep = 3, channel }) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error(`keep must be a whole number of at least 1 (got ${keep})`)
  const groups = new Map()
  for (const name of folders) {
    const folder = parseFolder(name)
    if (!folder) continue
    if (channel ? folder.channel !== channel : folder.channel === 'stable') continue
    const group = groups.get(folder.channel) ?? []
    group.push(folder)
    groups.set(folder.channel, group)
  }
  const prunable = []
  for (const group of groups.values()) {
    for (const folder of group.sort(newerFirst).slice(keep)) {
      if (!referenced.has(folder.name)) prunable.push(folder.name)
    }
  }
  return prunable.sort()
}

export function legacyReason(key, namedArchives) {
  const feed = FEED_OBJECT.exec(key)
  if (feed) {
    const [, channel, name] = feed
    if (!LIVE_FEEDS.includes(channel)) return 'retired feed'
    if (FEED_FILE.test(name) || namedArchives.has(key)) return null
    if (SERVER_ARCHIVE.test(name)) return 'server archive no feed names'
    if (DMG.test(name)) return 'DMG'
    return 'binary copy in a feed folder'
  }
  const version = VERSION_OBJECT.exec(key)
  if (version) {
    const [, , channel, name] = version
    if (name.endsWith('.dmg')) return null
    if (channel && !LIVE_PRERELEASES.includes(channel)) return 'build of a retired channel'
    if (VERSION_FILE.test(name)) return null
    if (DMG.test(name)) return 'DMG blockmap or checksum'
    return 'file no release produces'
  }
  return 'outside the release layout'
}

export function keysInUse({ feeds, supports, installer }) {
  const keys = new Set()
  for (const { key, text } of feeds) {
    const folder = key.slice(0, key.lastIndexOf('/'))
    for (const { tag, name } of feedReferences(text)) {
      const target = tag ? `desktop/${tag}/${name}` : `${folder}/${name}`
      keys.add(target)
      keys.add(`${target}.blockmap`)
    }
  }
  const namedArchives = new Set()
  for (const { key, text } of supports) {
    const archive = JSON.parse(text).serverArchive
    if (typeof archive === 'string' && SERVER_ARCHIVE.test(archive)) {
      namedArchives.add(`${key.slice(0, key.lastIndexOf('/'))}/${archive}`)
    }
  }
  const asset = INSTALLER_ASSET.exec(String(installer ?? ''))?.[1]
  const installerNames = asset ? [asset, `${asset}.sha256`] : []
  const installerReads = (key) => {
    const feed = FEED_OBJECT.exec(key)
    const name = feed ? feed[2] : VERSION_OBJECT.exec(key)?.[3]
    return installerNames.includes(name) && (!feed || LIVE_FEEDS.includes(feed[1]))
  }
  return {
    namedArchives,
    has: (key) => keys.has(key) || namedArchives.has(key) || installerReads(key),
  }
}

export function planLegacy({ objects, feeds, supports, installer }) {
  const inUse = keysInUse({ feeds, supports, installer })
  const remove = []
  const held = []
  for (const object of [...objects].sort((a, b) => a.key.localeCompare(b.key))) {
    const reason = legacyReason(object.key, inUse.namedArchives)
    if (!reason) continue
    ;(inUse.has(object.key) ? held : remove).push({ ...object, reason })
  }
  return { remove, held }
}

export function staleArchives({ objects, supports }) {
  const named = new Map()
  for (const { key, text } of supports) {
    const archive = JSON.parse(text).serverArchive
    named.set(key.slice(0, key.lastIndexOf('/')), typeof archive === 'string' ? archive : null)
  }
  const stale = []
  for (const object of objects) {
    const feed = FEED_OBJECT.exec(object.key)
    if (!feed || !LIVE_FEEDS.includes(feed[1]) || !SERVER_ARCHIVE.test(feed[2])) continue
    const folder = `desktop/0/${feed[1]}`
    if (!named.has(folder) || named.get(folder) === null || named.get(folder) === feed[2]) continue
    stale.push(object)
  }
  return stale.sort((a, b) => a.key.localeCompare(b.key))
}

export function parseArgs(argv) {
  const options = { apply: false, keep: 3, channel: undefined, legacy: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') options.apply = true
    else if (arg === '--legacy') options.legacy = true
    else if (arg === '--keep') options.keep = Number(argv[++i])
    else if (arg === '--channel') {
      options.channel = argv[++i]
      if (!/^[a-z]+$/.test(options.channel ?? '')) throw new Error(`invalid channel: ${options.channel}`)
    } else throw new Error(`unknown argument: ${arg}\nusage: prune-desktop-r2.mjs [--channel <name>] [--keep N] [--apply]\n       prune-desktop-r2.mjs --legacy [--apply]`)
  }
  return options
}

function required(name) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

function r2() {
  const endpoint = `https://${required('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`
  const bucket = process.env.R2_BUCKET || 'maru-releases'
  const env = {
    ...process.env,
    AWS_ACCESS_KEY_ID: required('R2_ACCESS_KEY_ID'),
    AWS_SECRET_ACCESS_KEY: required('R2_SECRET_ACCESS_KEY'),
    AWS_DEFAULT_REGION: process.env.AWS_DEFAULT_REGION || 'auto',
  }
  const aws = (args) => {
    const result = spawnSync('aws', [...args, '--endpoint-url', endpoint], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
    if (result.error) throw new Error(`aws: ${result.error.message}`)
    if (result.status !== 0) throw new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${result.stderr.trim()}`)
    return result.stdout
  }
  const list = (args) => {
    const out = aws(['s3api', 'list-objects-v2', '--bucket', bucket, ...args, '--output', 'json']).trim()
    return out ? JSON.parse(out) : {}
  }
  return {
    bucket,
    folders: () =>
      (list(['--prefix', 'desktop/', '--delimiter', '/']).CommonPrefixes ?? []).map((p) =>
        p.Prefix.slice('desktop/'.length).replace(/\/$/, ''),
      ),
    feedKeys: () => (list(['--prefix', 'desktop/0/']).Contents ?? []).map((o) => o.Key).filter((key) => FEED_YML.test(key)),
    objects: (prefix) => (list(['--prefix', prefix]).Contents ?? []).map((o) => ({ key: o.Key, size: Number(o.Size ?? 0) })),
    read: (key) => aws(['s3', 'cp', `s3://${bucket}/${key}`, '-']),
    remove: (name) => aws(['s3', 'rm', `s3://${bucket}/desktop/${name}/`, '--recursive']),
    removeKey: (key) => aws(['s3', 'rm', `s3://${bucket}/${key}`]),
  }
}

export function prune(options, store, log = console.log) {
  const keys = store.feedKeys()
  if (keys.length === 0) throw new Error('no feed yml under desktop/0/; refusing to prune without the feed guard')
  const referenced = referencedFolders(keys.map((key) => ({ key, text: store.read(key) })))
  const folders = store.folders()
  const prunable = selectPrunable({ folders, referenced, keep: options.keep, channel: options.channel })
  log(`feeds reference: ${[...referenced].sort().join(', ')}`)
  if (prunable.length === 0) log('no version folder to prune')
  for (const name of prunable) {
    if (!parseFolder(name) || referenced.has(name)) throw new Error(`refusing to delete ${name}`)
    if (options.apply) {
      store.remove(name)
      log(`deleted s3://${store.bucket}/desktop/${name}/`)
    } else {
      log(`would delete s3://${store.bucket}/desktop/${name}/`)
    }
  }
  const feedObjects = store.objects('desktop/0/')
  const supports = feedObjects
    .map(({ key }) => key)
    .filter((key) => /^desktop\/0\/[^/]+\/support\.json$/.test(key) && LIVE_FEEDS.includes(FEED_OBJECT.exec(key)[1]))
    .map((key) => ({ key, text: store.read(key) }))
  for (const { key, size } of staleArchives({ objects: feedObjects, supports })) {
    if (options.apply) {
      store.removeKey(key)
      log(`deleted s3://${store.bucket}/${key} ${size}`)
    } else {
      log(`would delete s3://${store.bucket}/${key} ${size}`)
    }
  }
  if (!options.apply) log('dry run; pass --apply to delete')
  return prunable
}

export function pruneLegacy(options, store, log = console.log) {
  const objects = store.objects('desktop/')
  const live = (pattern) =>
    objects
      .map(({ key }) => key)
      .filter((key) => pattern.test(key) && LIVE_FEEDS.includes(FEED_OBJECT.exec(key)[1]))
      .map((key) => ({ key, text: store.read(key) }))
  const feeds = live(FEED_YML)
  if (feeds.length === 0) throw new Error('no live feed yml under desktop/0/; refusing to list without the feed guard')
  let installer = ''
  try {
    installer = store.read('install.sh')
  } catch {
    log('no install.sh at the bucket root; nothing is held for it')
  }
  const plan = planLegacy({ objects, feeds, supports: live(/^desktop\/0\/[^/]+\/support\.json$/), installer })
  const bytes = (list) => list.reduce((sum, { size }) => sum + size, 0)
  for (const { key, size, reason } of plan.held) log(`held s3://${store.bucket}/${key} ${size} (${reason}; a live feed or install.sh needs it)`)
  for (const { key, size, reason } of plan.remove) {
    if (options.apply) {
      store.removeKey(key)
      log(`deleted s3://${store.bucket}/${key} ${size} (${reason})`)
    } else {
      log(`would delete s3://${store.bucket}/${key} ${size} (${reason})`)
    }
  }
  log(`${plan.remove.length} objects, ${bytes(plan.remove)} bytes no longer produced; ${plan.held.length} held, ${bytes(plan.held)} bytes`)
  if (!options.apply) log('dry run; pass --apply to delete')
  return plan
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.legacy) pruneLegacy(options, r2())
    else prune(options, r2())
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
