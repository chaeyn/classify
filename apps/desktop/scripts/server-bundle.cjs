'use strict'

// oxlint-disable-next-line typescript/no-require-imports
const fs = require('node:fs')
// oxlint-disable-next-line typescript/no-require-imports
const path = require('node:path')
// oxlint-disable-next-line typescript/no-require-imports
const { execFileSync } = require('node:child_process')

const WORKSPACE = '@chaeyn/classify-server'
const REPO = path.join(__dirname, '..', '..', '..')
const BIN = path.join('apps', 'server', 'dist', 'cli', 'bin.js')
const EXCLUDED_PREFIXES = ['apps/server/bench/']

function defaultRun(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  })
}

function serverVersionText(version, commit) {
  if (!version.includes('-')) return `release v${version}`
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`server-bundle: a Beta build needs a commit hash, got '${commit}'`)
  }
  return `beta ${version} (commit ${commit})`
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function workspaceDirs(repo) {
  const dirs = new Map()
  for (const pattern of readJson(path.join(repo, 'package.json')).workspaces ?? []) {
    const parent = pattern.endsWith('/*') ? pattern.slice(0, -2) : null
    const candidates =
      parent === null
        ? [pattern]
        : fs.existsSync(path.join(repo, parent))
          ? fs.readdirSync(path.join(repo, parent)).map((name) => `${parent}/${name}`)
          : []
    for (const dir of candidates) {
      const manifest = path.join(repo, dir, 'package.json')
      if (fs.existsSync(manifest)) dirs.set(readJson(manifest).name, dir)
    }
  }
  return dirs
}

function serverWorkspaces(repo) {
  const dirs = workspaceDirs(repo)
  const found = []
  const queue = [WORKSPACE]
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const dir = dirs.get(name)
    if (dir === undefined || found.includes(dir)) continue
    found.push(dir)
    queue.push(...Object.keys(readJson(path.join(repo, dir, 'package.json')).dependencies ?? {}))
  }
  return found
}

function copyTracked(repo, app, run) {
  const files = run('git', ['ls-files', '-z'], repo).split('\0').filter(Boolean)
  for (const file of files) {
    if (EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))) continue
    const from = path.join(repo, file)
    if (!fs.existsSync(from)) continue
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true })
    fs.copyFileSync(from, path.join(app, file))
  }
}

function extraneousPaths(tree) {
  const found = []
  const walk = (deps) => {
    for (const dep of Object.values(deps ?? {})) {
      if (dep.extraneous) found.push(dep.path)
      else walk(dep.dependencies)
    }
  }
  walk(tree.dependencies)
  return found
}

function pruneNodeModules(app, target, run) {
  const modules = path.join(app, 'node_modules')
  const prebuilds = path.join(modules, 'node-pty', 'prebuilds')
  if (fs.existsSync(prebuilds)) {
    for (const dir of fs.readdirSync(prebuilds)) {
      if (dir !== target) fs.rmSync(path.join(prebuilds, dir), { recursive: true, force: true })
    }
  }
  const listed = run(
    'npm',
    ['ls', '--workspace', WORKSPACE, '--omit=dev', '--all', '--json', '--long'],
    app,
  )
  for (const dir of extraneousPaths(JSON.parse(listed))) {
    const resolved = path.resolve(dir ?? '')
    if (!resolved.startsWith(`${modules}${path.sep}`)) {
      throw new Error(`server-bundle: npm ls names ${dir} outside ${modules}`)
    }
    fs.rmSync(resolved, { recursive: true, force: true })
    const scope = path.dirname(resolved)
    if (path.basename(scope).startsWith('@') && fs.readdirSync(scope).length === 0) {
      fs.rmdirSync(scope)
    }
  }
}

function buildServerBundle({ resources, version, target, repo = REPO, run = defaultRun }) {
  const server = path.join(resources, 'server')
  const app = path.join(server, 'app')
  fs.rmSync(server, { recursive: true, force: true })
  fs.mkdirSync(app, { recursive: true })
  run('npm', ['run', 'build', '--workspace', WORKSPACE], repo)
  copyTracked(repo, app, run)
  for (const dir of serverWorkspaces(repo)) {
    fs.cpSync(path.join(repo, dir, 'dist'), path.join(app, dir, 'dist'), { recursive: true })
  }
  fs.writeFileSync(path.join(app, 'apps', 'server', 'release-version'), `${version}\n`)
  run('npm', ['ci', '--workspace', WORKSPACE, '--omit=dev', '--no-audit', '--no-fund'], app)
  pruneNodeModules(app, target, run)
  run(process.execPath, [path.join(app, BIN), '--help'], app)
  const commit = run('git', ['rev-parse', 'HEAD'], repo).trim()
  fs.writeFileSync(path.join(server, 'version'), `${serverVersionText(version, commit)}\n`)
  return server
}

module.exports = { buildServerBundle }
