'use strict'

// oxlint-disable-next-line typescript/no-require-imports
const { createHash } = require('node:crypto')
// oxlint-disable-next-line typescript/no-require-imports
const fs = require('node:fs')
// oxlint-disable-next-line typescript/no-require-imports
const { execFileSync } = require('node:child_process')
// oxlint-disable-next-line typescript/no-require-imports
const path = require('node:path')

const NAME = 'Maru Server'
// oxlint-disable-next-line typescript/no-require-imports
const PIN = require('../build/server-helper-node.json')
const SERVER_ASSETS = path.join(__dirname, '..', '..', 'server', 'assets')
const ENTITLEMENTS = path.join(__dirname, '..', 'build', 'entitlements.server-helper.plist')
const SERVER_TREE = `${path.sep}Contents${path.sep}Resources${path.sep}server${path.sep}`

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function nodeArchive(arch) {
  const expected = PIN.sha256[arch]
  if (!expected) throw new Error(`server-helper: no pinned node for ${arch}`)
  return { file: `node-v${PIN.version}-darwin-${arch}.tar.gz`, expected }
}

async function pinnedDownload({ url, file, expected, cacheDir, fetchBytes = defaultFetch, label }) {
  const archive = path.join(cacheDir, file)
  if (!fs.existsSync(archive) || sha256(fs.readFileSync(archive)) !== expected) {
    fs.mkdirSync(cacheDir, { recursive: true })
    const bytes = await fetchBytes(url)
    const actual = sha256(bytes)
    if (actual !== expected) {
      throw new Error(`${label}: ${file} has sha256 ${actual}, pinned ${expected}`)
    }
    fs.writeFileSync(archive, bytes)
  }
  return archive
}

async function pinnedNode(arch, cacheDir, fetchBytes = defaultFetch) {
  const { file, expected } = nodeArchive(arch)
  const archive = await pinnedDownload({
    url: `https://nodejs.org/dist/v${PIN.version}/${file}`,
    file,
    expected,
    cacheDir,
    fetchBytes,
    label: 'server-helper',
  })
  const out = fs.mkdtempSync(path.join(cacheDir, 'extract-'))
  execFileSync('tar', [
    '-xzf',
    archive,
    '-C',
    out,
    '--strip-components=2',
    file.replace('.tar.gz', '/bin/node'),
  ])
  return path.join(out, 'node')
}

async function defaultFetch(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`server-helper: ${url} answered ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

function parentIconFile(resources) {
  const plist = path.join(resources, '..', 'Info.plist')
  const text = fs.existsSync(plist) ? fs.readFileSync(plist, 'utf8') : ''
  const name =
    /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1] ?? 'icon.icns'
  return name.endsWith('.icns') ? name : `${name}.icns`
}

function buildServerHelper({ resources, node }) {
  const bundle = path.join(resources, `${NAME}.app`)
  const macos = path.join(bundle, 'Contents', 'MacOS')
  const res = path.join(bundle, 'Contents', 'Resources')
  fs.rmSync(bundle, { recursive: true, force: true })
  fs.mkdirSync(macos, { recursive: true })
  fs.mkdirSync(res, { recursive: true })
  fs.copyFileSync(node, path.join(macos, NAME))
  fs.chmodSync(path.join(macos, NAME), 0o755)
  fs.copyFileSync(
    path.join(SERVER_ASSETS, 'classify-server-Info.plist'),
    path.join(bundle, 'Contents', 'Info.plist'),
  )
  const appIcon = path.join(resources, parentIconFile(resources))
  if (fs.existsSync(appIcon)) fs.copyFileSync(appIcon, path.join(res, 'AppIcon.icns'))
  else console.warn(`  • server helper  no ${appIcon}; the helper has no icon`)
  return bundle
}

function helperOptionsForFile(previous) {
  return (filePath) => {
    const base = previous ? previous(filePath) : undefined
    if (!filePath.includes(`${NAME}.app`) && !filePath.includes(SERVER_TREE)) return base
    return { ...base, entitlements: ENTITLEMENTS, hardenedRuntime: true }
  }
}

module.exports = {
  buildServerHelper,
  pinnedNode,
  pinnedDownload,
  helperOptionsForFile,
  nodeArchive,
  ENTITLEMENTS,
}
