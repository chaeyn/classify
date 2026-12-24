import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./install.sh', import.meta.url))
const skip = process.platform === 'win32' ? 'POSIX shell installer' : false
const linuxDesktop = process.platform === 'linux' && process.arch === 'x64'

const npmStub = `#!/bin/sh
set -eu
verb="$1"
printf '%s\\n' "$*" >> "$HOME/.npm-stub-calls"
shift
expected="$(node -e 'const fs = require("fs"); const pkg = JSON.parse(fs.readFileSync("apps/server/package.json", "utf8")); process.stdout.write(typeof pkg.name === "string" ? pkg.name : "")')"
workspace=""
previous=""
for arg in "$@"; do
  if [ "$previous" = "--workspace" ]; then
    workspace="$arg"
    previous=""
  else
    case "$arg" in
      --workspace) previous="--workspace" ;;
      --workspace=*) workspace="\${arg#--workspace=}" ;;
    esac
  fi
done
if [ -z "$expected" ] || [ "$workspace" != "$expected" ]; then
  printf 'npm stub: workspace "%s" does not match apps/server/package.json name "%s"\\n' "$workspace" "$expected" >&2
  exit 1
fi
case "$verb" in
  ci)
    for arch in darwin-arm64 darwin-x64; do
      mkdir -p "node_modules/node-pty/prebuilds/$arch"
      printf 'helper\\n' > "node_modules/node-pty/prebuilds/$arch/spawn-helper"
      chmod 0644 "node_modules/node-pty/prebuilds/$arch/spawn-helper"
    done
    exit 0
    ;;
  run)
    mkdir -p apps/server/dist/cli
    printf '%s\\n' 'console.log(["classify-stub", ...process.argv.slice(2)].join(" "))' > apps/server/dist/cli/bin.js
    exit 0
    ;;
esac
exit 1
`

function unameStub(os, arch) {
  return `#!/bin/sh\ncase "$1" in -s) echo ${os};; -m) echo ${arch};; *) echo ${os};; esac\n`
}

function writeExecutable(path, content) {
  writeFileSync(path, content)
  chmodSync(path, 0o755)
}

function writeSource(root, version, packageJson = '{"name":"@chaeyn/classify-server"}\n') {
  mkdirSync(join(root, 'apps', 'server'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'left-behind'), { recursive: true })
  writeFileSync(join(root, 'apps', 'server', 'package.json'), packageJson)
  writeFileSync(join(root, '.release-please-manifest.json'), `{\n  ".": "${version}"\n}\n`)
}

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'classify-install-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const stubs = join(root, 'stubs')
  const source = join(root, 'source')
  mkdirSync(home)
  mkdirSync(stubs)
  writeExecutable(join(stubs, 'npm'), npmStub)
  writeExecutable(join(stubs, 'uname'), unameStub('Linux', 'x86_64'))
  writeSource(source, '1.2.3')
  return {
    root,
    home,
    stubs,
    source,
    serverDir: join(home, '.local', 'share', 'maru-server'),
    binDir: join(home, '.local', 'bin'),
    link: join(home, '.local', 'bin', 'maru'),
    classifyLink: join(home, '.local', 'bin', 'classify'),
  }
}

function install(box, args, env = {}) {
  return spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    env: {
      HOME: box.home,
      PATH: [box.stubs, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      ...env,
    },
  })
}

test('server dry-run prints the plan and writes nothing', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--server', '--dry-run'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /target=server/)
  assert.match(res.stdout, /dry-run: would link .*\.local\/bin\/classify -> .*maru-server\/bin\/maru/)
  assert.match(res.stdout, /dry-run: would link .*\.local\/bin\/maru -> .*maru-server\/bin\/maru/)
  assert.match(res.stdout, /dry-run: would print the next step: classify service install/)
  assert.match(res.stdout, /dry-run: would build the server workspace from apps\/server with npm/)
  assert.doesNotMatch(res.stdout, /@chaeyn\//)
  assert.equal(existsSync(box.serverDir), false)
  assert.equal(existsSync(box.link), false)
  assert.equal(existsSync(box.classifyLink), false)
})

for (const workspace of ['@chaeyn/classify-server', '@chaeyn/maru-server']) {
  test(`server install builds the workspace named in apps/server/package.json (${workspace})`, { skip }, (t) => {
    const box = sandbox(t)
    writeSource(box.source, '1.2.3', `{\n  "name": "${workspace}",\n  "version": "1.2.3"\n}\n`)
    const res = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
    assert.equal(res.status, 0, res.stderr)
    const calls = readFileSync(join(box.home, '.npm-stub-calls'), 'utf8').trim().split('\n')
    assert.deepEqual(
      calls.map((call) => call.split(' ')[0]),
      ['ci', 'run', 'ci'],
    )
    assert.ok(calls[1].startsWith('run build --workspace '), calls[1])
    for (const call of calls) {
      assert.ok(call.split(' ').includes('--workspace'), call)
      assert.ok(call.includes(`--workspace ${workspace}`), call)
    }
  })
}

for (const [label, packageJson, error] of [
  ['no package name', '{"version":"1.2.3"}\n', /could not read the server workspace name from .*apps\/server\/package\.json/],
  ['an invalid package name', '{"name":"not a package"}\n', /invalid server workspace name in .*apps\/server\/package\.json: not a package/],
]) {
  test(`server install stops clearly when apps/server/package.json has ${label}`, { skip }, (t) => {
    const box = sandbox(t)
    writeFileSync(join(box.source, 'apps', 'server', 'package.json'), packageJson)
    const res = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, error)
    assert.equal(existsSync(join(box.serverDir, 'app')), false)
    assert.equal(existsSync(box.link), false)
    assert.equal(existsSync(join(box.home, '.npm-stub-calls')), false)
  })
}

test('server install from a local source is idempotent and leaves classify and maru commands', { skip }, (t) => {
  const box = sandbox(t)
  const first = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /next: classify service install/)
  const second = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /replacing the installed local source/)

  assert.deepEqual(readdirSync(box.binDir).sort(), ['classify', 'maru'])
  assert.deepEqual(readdirSync(box.serverDir).sort(), ['app', 'bin', 'install.sh', 'version'])
  assert.equal(readFileSync(join(box.serverDir, 'install.sh'), 'utf8'), readFileSync(script, 'utf8'))
  assert.equal(lstatSync(box.link).isSymbolicLink(), true)
  assert.equal(readlinkSync(box.link), join(box.serverDir, 'bin', 'maru'))
  assert.equal(lstatSync(box.classifyLink).isSymbolicLink(), true)
  assert.equal(readlinkSync(box.classifyLink), join(box.serverDir, 'bin', 'maru'))
  assert.equal(existsSync(join(box.serverDir, 'app', 'node_modules', 'left-behind')), false)

  for (const link of [box.link, box.classifyLink]) {
    const run = spawnSync(link, ['status'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout.trim(), 'classify-stub status')
  }
})

test('server install makes every node-pty spawn-helper executable', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(res.status, 0, res.stderr)
  for (const arch of ['darwin-arm64', 'darwin-x64']) {
    const helper = join(box.serverDir, 'app', 'node_modules', 'node-pty', 'prebuilds', arch, 'spawn-helper')
    assert.equal(statSync(helper).mode & 0o777, 0o755, `${arch} spawn-helper`)
  }
})

test('server install keeps the replaced build when MARU_SERVER_KEEP_PREVIOUS=1', { skip }, (t) => {
  const box = sandbox(t)
  const first = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(first.status, 0, first.stderr)
  writeFileSync(join(box.serverDir, 'app', 'old-build'), 'old\n')
  const second = install(box, ['--server'], {
    MARU_SERVER_SOURCE: box.source,
    MARU_SERVER_KEEP_PREVIOUS: '1',
  })
  assert.equal(second.status, 0, second.stderr)
  assert.deepEqual(readdirSync(box.serverDir).sort(), [
    'app',
    'app.previous',
    'bin',
    'install.sh',
    'version',
  ])
  assert.equal(existsSync(join(box.serverDir, 'app.previous', 'old-build')), true)
  assert.equal(existsSync(join(box.serverDir, 'app', 'old-build')), false)
})

test('--server --service hands the service file to classify service install', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--server', '--service'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /running: .*classify service install/)
  assert.match(res.stdout, /^classify-stub service install$/m)
  assert.doesNotMatch(res.stdout, /next: classify service install/)
})

test('server install refuses a Node older than 24', { skip }, (t) => {
  const box = sandbox(t)
  writeExecutable(join(box.stubs, 'node'), '#!/bin/sh\necho 22.11.0\n')
  const res = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /needs Node 24 or newer; .* is 22\.11\.0/)
  assert.equal(existsSync(box.serverDir), false)
})

test('server install refuses to replace a maru it did not write', { skip }, (t) => {
  const box = sandbox(t)
  mkdirSync(box.binDir, { recursive: true })
  writeExecutable(box.link, '#!/bin/sh\necho desktop\n')
  const res = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /is not the Classify Server command/)
  assert.equal(readFileSync(box.link, 'utf8'), '#!/bin/sh\necho desktop\n')
  assert.equal(existsSync(box.serverDir), false)
})

test('server install refuses to replace a classify it did not write', { skip }, (t) => {
  const box = sandbox(t)
  mkdirSync(box.binDir, { recursive: true })
  writeExecutable(box.classifyLink, '#!/bin/sh\necho other\n')
  const res = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /is not the Classify Server command/)
  assert.equal(readFileSync(box.classifyLink, 'utf8'), '#!/bin/sh\necho other\n')
  assert.equal(existsSync(box.serverDir), false)
  assert.equal(existsSync(box.link), false)
})

test('desktop install on Linux points at Classify Server', { skip: skip || !linuxDesktop }, (t) => {
  const box = sandbox(t)
  const server = install(box, ['--server'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(server.status, 0, server.stderr)
  const res = install(box, ['--dry-run', '--no-deps'])
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /macOS arm64 only/)
  assert.match(res.stderr, /--server/)
  assert.equal(readlinkSync(box.link), join(box.serverDir, 'bin', 'maru'))
  assert.equal(readlinkSync(box.classifyLink), join(box.serverDir, 'bin', 'maru'))
})

const ZIP = 'Maru-0.1.0-arm64-mac.zip'
const ZIP_BYTES = 'signed app zip'

function macBox(t, { sha512 = createHash('sha512').update(ZIP_BYTES).digest('base64'), feedPath, app = 'Classify.app' } = {}) {
  const box = sandbox(t)
  writeExecutable(join(box.stubs, 'uname'), unameStub('Darwin', 'arm64'))
  writeExecutable(
    join(box.stubs, 'ditto'),
    `#!/bin/sh\n[ "$1" = -x ] && [ "$2" = -k ] || exit 2\nmkdir -p "$4/${app}/Contents" && cp "$3" "$4/${app}/Contents/payload"\n`,
  )
  const releases = join(box.root, 'releases')
  const feed = (path) =>
    `version: 0.1.0\nfiles:\n  - url: ${path}\n    sha512: ${sha512}\n    size: ${ZIP_BYTES.length}\npath: ${path}\nsha512: ${sha512}\nreleaseDate: '2026-11-30T00:00:00.000Z'\n`
  mkdirSync(join(releases, 'v0.1.0'), { recursive: true })
  mkdirSync(join(releases, '0', 'latest'), { recursive: true })
  writeFileSync(join(releases, 'v0.1.0', ZIP), ZIP_BYTES)
  writeFileSync(join(releases, 'v0.1.0', 'latest-mac.yml'), feed(ZIP))
  writeFileSync(join(releases, '0', 'latest', 'latest-mac.yml'), feed(feedPath ?? `../../v0.1.0/${ZIP}`))
  return {
    ...box,
    base: `file://${releases}`,
    apps: join(box.root, 'Applications'),
  }
}

test('desktop dry-run reads the zip from the version folder for 0.1.0, v0.1.0, and latest', { skip }, (t) => {
  const box = macBox(t)
  const zipUrl = `${box.base}/v0.1.0/${ZIP}`
  for (const version of ['0.1.0', 'v0.1.0']) {
    const res = install(box, ['--dry-run', '--no-deps'], { MARU_VERSION: version, MARU_RELEASES_BASE: box.base })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /path=v0\.1\.0/)
    assert.ok(res.stdout.includes(`feed=${box.base}/v0.1.0/latest-mac.yml`), res.stdout)
    assert.ok(res.stdout.includes(`would download ${zipUrl}\n`), res.stdout)
  }
  const latest = install(box, ['--dry-run', '--no-deps'], { MARU_VERSION: 'latest', MARU_RELEASES_BASE: box.base })
  assert.equal(latest.status, 0, latest.stderr)
  assert.match(latest.stdout, /path=0\/latest/)
  assert.ok(latest.stdout.includes(`feed=${box.base}/0/latest/latest-mac.yml`), latest.stdout)
  assert.ok(latest.stdout.includes(`would download ${zipUrl}\n`), latest.stdout)
  assert.doesNotMatch(latest.stdout, /dmg/i)

  const offline = install(box, ['--dry-run', '--no-deps'], { MARU_RELEASES_BASE: 'http://127.0.0.1:1' })
  assert.equal(offline.status, 0, offline.stderr)
  assert.match(offline.stdout, /could not read http:\/\/127\.0\.0\.1:1\/0\/latest\/latest-mac\.yml/)
})

test('desktop install unpacks the zip the stable feed points at', { skip }, (t) => {
  const box = macBox(t)
  const res = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.equal(res.status, 0, res.stderr)
  assert.ok(res.stdout.includes(`downloading ${box.base}/v0.1.0/${ZIP}\n`), res.stdout)
  assert.match(res.stdout, /checksum ok/)
  assert.equal(readFileSync(join(box.apps, 'Classify.app', 'Contents', 'payload'), 'utf8'), ZIP_BYTES)
  assert.match(res.stdout, /open with: open -a Classify/)

  const again = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(readdirSync(box.apps), ['Classify.app'])
})

test('desktop install falls back to Maru.app in an older zip', { skip }, (t) => {
  const box = macBox(t, { app: 'Maru.app' })
  const res = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.equal(res.status, 0, res.stderr)
  assert.equal(readFileSync(join(box.apps, 'Maru.app', 'Contents', 'payload'), 'utf8'), ZIP_BYTES)
  assert.match(res.stdout, /open with: open -a Maru/)
  assert.deepEqual(readdirSync(box.apps), ['Maru.app'])
})

test('desktop install refuses a zip with neither Classify.app nor Maru.app', { skip }, (t) => {
  const box = macBox(t, { app: 'Other.app' })
  const res = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /Classify\.app not found inside Maru-0\.1\.0-arm64-mac\.zip/)
  assert.equal(existsSync(box.apps), false)
})

test('install --help names the Classify release feed default', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--help'])
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /MARU_RELEASES_BASE\s+release root \(default: https:\/\/releases\.classify\.chaeyn\.com\/desktop\)/)
})

test('desktop install leaves host tools to the daemon and never runs a package manager', { skip }, (t) => {
  const box = macBox(t)
  const calls = join(box.root, 'calls')
  for (const name of ['brew', 'sudo', 'apt-get']) writeExecutable(join(box.stubs, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\nexit 0\n`)
  const res = install(box, [], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /host tools: Classify installs tmux \(and cua-driver on a Mac\) in the background/)
  assert.equal(existsSync(calls), false)
  assert.equal(existsSync(join(box.home, '.maru', 'deps', 'settings.json')), false)
})

test('--no-deps turns the background install off for the daemon, and a later plain install turns it back on', { skip }, (t) => {
  const box = macBox(t)
  const settings = join(box.home, '.maru', 'deps', 'settings.json')
  const off = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.equal(off.status, 0, off.stderr)
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { background: false })
  assert.equal(statSync(join(box.home, '.maru', 'deps')).mode & 0o077, 0)
  const on = install(box, [], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.equal(on.status, 0, on.stderr)
  assert.equal(existsSync(settings), false)
  const custom = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps, MARU_HOME: join(box.root, 'data') })
  assert.equal(custom.status, 0, custom.stderr)
  assert.equal(existsSync(join(box.root, 'data', 'deps', 'settings.json')), true)
})

test('server install with --no-deps writes the setting before the service starts, and a dry run writes nothing', { skip }, (t) => {
  const box = sandbox(t)
  const dry = install(box, ['--server', '--no-deps', '--dry-run'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /dry-run: would turn the background tool install off/)
  assert.equal(existsSync(join(box.home, '.maru')), false)
  const res = install(box, ['--server', '--no-deps'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(res.status, 0, res.stderr)
  assert.deepEqual(JSON.parse(readFileSync(join(box.home, '.maru', 'deps', 'settings.json'), 'utf8')), { background: false })
})

test('desktop install refuses a zip that does not match the feed sha512', { skip }, (t) => {
  const box = macBox(t, { sha512: createHash('sha512').update('other').digest('base64') })
  const res = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /checksum mismatch for Maru-0\.1\.0-arm64-mac\.zip/)
  assert.equal(existsSync(box.apps), false)
})

for (const feedPath of ['../../0/beta/Maru.zip', `../../v0.1.0/../${ZIP}`, `../${ZIP}`, 'Maru-0.1.0-arm64.dmg']) {
  test(`desktop install refuses a feed path of ${feedPath}`, { skip }, (t) => {
    const box = macBox(t, { feedPath })
    const res = install(box, ['--no-deps'], { MARU_RELEASES_BASE: box.base, MARU_INSTALL_DIR: box.apps })
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /names (an invalid|no zip)/)
    assert.equal(existsSync(box.apps), false)
  })
}

const packScript = fileURLToPath(new URL('./pack-server-source.sh', import.meta.url))
const manifestScript = fileURLToPath(new URL('./write-update-manifest.mjs', import.meta.url))

function git(cwd, args) {
  const res = spawnSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim()
}

function publishRelease(box, { version, feed = '0/beta', manifestCommit }) {
  const repo = join(box.root, 'release-repo')
  rmSync(repo, { recursive: true, force: true })
  writeSource(repo, '0.1.0')
  rmSync(join(repo, 'node_modules'), { recursive: true })
  writeFileSync(join(repo, '.env'), 'SECRET=never-published\n')
  writeFileSync(join(repo, '.gitignore'), '.env\n')
  git(repo, ['init', '-q'])
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'release'])
  const commit = git(repo, ['rev-parse', 'HEAD'])

  const dir = join(box.root, 'releases', ...feed.split('/'))
  const packed = spawnSync('sh', [packScript, version, commit, dir], { cwd: repo, encoding: 'utf8' })
  assert.equal(packed.status, 0, packed.stderr)
  const written = spawnSync(
    process.execPath,
    [
      manifestScript,
      '--version',
      version,
      '--commit',
      manifestCommit ?? commit,
      '--server-archive',
      packed.stdout.trim(),
      '--out',
      join(dir, 'support.json'),
    ],
    { encoding: 'utf8' },
  )
  assert.equal(written.status, 0, written.stderr)
  return {
    commit,
    feed: dir,
    env: {
      ...(feed === '0/beta' ? { MARU_CHANNEL: 'beta' } : {}),
      MARU_RELEASES_BASE: `file://${join(box.root, 'releases')}`,
    },
  }
}

const publishBeta = (box, options) => publishRelease(box, { ...options, feed: '0/beta' })
const publishStable = (box, options) => publishRelease(box, { ...options, feed: '0/latest' })

test('--server on a Mac points to the app and installs nothing', { skip }, (t) => {
  const box = sandbox(t)
  writeExecutable(join(box.stubs, 'uname'), unameStub('Darwin', 'arm64'))
  const { env } = publishStable(box, { version: '0.1.0' })
  for (const args of [['--server'], ['--server', '--service'], ['--server', '--dry-run']]) {
    const res = install(box, args, env)
    assert.equal(res.status, 0, res.stderr)
    assert.equal(
      res.stdout,
      'classify install: On a Mac, Classify Server comes with the Classify app. Install it with: sh install.sh\n',
      args.join(' '),
    )
  }
  assert.equal(existsSync(box.serverDir), false)
  assert.equal(existsSync(box.link), false)
})

test('--server on a Mac still self-updates and still builds a local source', { skip }, (t) => {
  const box = sandbox(t)
  writeExecutable(join(box.stubs, 'uname'), unameStub('Darwin', 'arm64'))
  const { env } = publishStable(box, { version: '0.1.0' })
  const update = install(box, ['--server'], { ...env, MARU_SERVER_KEEP_PREVIOUS: '1' })
  assert.equal(update.status, 0, update.stderr)
  assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), 'release v0.1.0\n')
  const local = install(box, ['--server', '--service'], { MARU_SERVER_SOURCE: box.source })
  assert.equal(local.status, 0, local.stderr)
  assert.match(local.stdout, /^classify-stub service install$/m)
  assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), `local source ${box.source}\n`)
})

test('server install on the stable line builds the source on the releases host, not GitHub', { skip }, (t) => {
  const box = sandbox(t)
  const { env } = publishStable(box, { version: '0.1.0' })

  const wrongPin = install(box, ['--server'], { ...env, MARU_SERVER_SHA256: '00' })
  assert.notEqual(wrongPin.status, 0)
  assert.match(wrongPin.stderr, /checksum mismatch for the source archive/)
  assert.equal(existsSync(box.link), false)

  const res = install(box, ['--server'], env)
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /0\/latest\/maru-server-0\.1\.0\.tar\.gz/)
  assert.match(res.stdout, /checksum ok/)
  assert.doesNotMatch(res.stdout + res.stderr, /github/i)
  const app = join(box.serverDir, 'app')
  assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), 'release v0.1.0\n')
  assert.equal(readFileSync(join(app, 'apps', 'server', 'release-version'), 'utf8'), '0.1.0\n')
  assert.equal(existsSync(join(app, '.env')), false)
  assert.deepEqual(readdirSync(box.serverDir).sort(), ['app', 'bin', 'install.sh', 'version'])

  for (const version of ['v0.1.0', '0.1.0']) {
    const joint = install(box, ['--server'], {
      ...env,
      MARU_CHANNEL: 'stable',
      MARU_VERSION: version,
      MARU_SERVER_KEEP_PREVIOUS: '1',
    })
    assert.equal(joint.status, 0, joint.stderr)
    assert.equal(existsSync(join(box.serverDir, 'app.previous')), true)
  }

  const older = install(box, ['--server'], { ...env, MARU_VERSION: 'v0.0.9' })
  assert.notEqual(older.status, 0)
  assert.match(older.stderr, /MARU_VERSION=v0\.0\.9 is not the newest stable release \(0\.1\.0\)/)
  assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), 'release v0.1.0\n')
})

test('server install takes a date version in its short or stored form', { skip }, (t) => {
  const box = sandbox(t)
  const { env } = publishStable(box, { version: '20261204.0.0' })
  for (const version of ['20261204.0', 'v20261204.0', '20261204.0.0', 'v20261204.0.0']) {
    const res = install(box, ['--server'], { ...env, MARU_CHANNEL: 'stable', MARU_VERSION: version })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), 'release v20261204.0.0\n')
  }
  const older = install(box, ['--server'], { ...env, MARU_VERSION: '20261203.0' })
  assert.notEqual(older.status, 0)
  assert.match(older.stderr, /MARU_VERSION=v20261203\.0\.0 is not the newest stable release \(20261204\.0\.0\)/)
})

test('server dry-run on the stable line names the archive from the feed', { skip }, (t) => {
  const box = sandbox(t)
  const { env } = publishStable(box, { version: '0.1.0' })
  const res = install(box, ['--server', '--dry-run'], env)
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /source=release v0\.1\.0/)
  assert.match(res.stdout, /source-archive=file:\/\/.*\/0\/latest\/maru-server-0\.1\.0\.tar\.gz/)
  assert.equal(existsSync(box.serverDir), false)
})

test('server install on the stable line refuses a prerelease in the stable feed', { skip }, (t) => {
  const box = sandbox(t)
  const { env } = publishStable(box, { version: '0.1.0-beta.6' })
  const res = install(box, ['--server'], env)
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /names 0\.1\.0-beta\.6, which is not on the stable line/)
})

test('server install on the stable line stops when the feed has no server source', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--server'], { MARU_RELEASES_BASE: 'file:///nonexistent-releases' })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /could not read the stable line at file:\/\/\/nonexistent-releases\/0\/latest\/support\.json/)

  const feed = join(box.root, 'releases', '0', 'latest')
  mkdirSync(feed, { recursive: true })
  const manifest = { latest: '0.1.0', minSupported: '0.1.0', notes: '', commit: 'c'.repeat(40) }
  writeFileSync(join(feed, 'support.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const bare = install(box, ['--server'], { MARU_RELEASES_BASE: `file://${join(box.root, 'releases')}` })
  assert.notEqual(bare.status, 0)
  assert.match(bare.stderr, /stable 0\.1\.0 has no Classify Server source at .*Wait for the next stable build/)
})

test('server install on the Beta line takes a stable release that fell through to the Beta feed', { skip }, (t) => {
  const box = sandbox(t)
  const { env } = publishBeta(box, { version: '0.1.0' })
  const res = install(box, ['--server'], env)
  assert.equal(res.status, 0, res.stderr)
  assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), 'release v0.1.0\n')
  assert.equal(readFileSync(join(box.serverDir, 'app', 'apps', 'server', 'release-version'), 'utf8'), '0.1.0\n')
})

test('server install on the Beta line builds the source on the releases host and stamps its version', { skip }, (t) => {
  const box = sandbox(t)
  const { commit, env } = publishBeta(box, { version: '0.1.0-beta.5' })

  const res = install(box, ['--server'], env)
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stderr + res.stdout, /0\/beta\/maru-server-0\.1\.0-beta\.5\.tar\.gz/)
  assert.match(res.stderr + res.stdout, /checksum ok/)
  const app = join(box.serverDir, 'app')
  assert.equal(readFileSync(join(app, 'apps', 'server', 'release-version'), 'utf8'), '0.1.0-beta.5\n')
  assert.equal(readFileSync(join(box.serverDir, 'version'), 'utf8'), `beta 0.1.0-beta.5 (commit ${commit})\n`)
  assert.equal(existsSync(join(app, '.env')), false)

  const joint = install(box, ['--server'], { ...env, MARU_VERSION: 'v0.1.0-beta.5', MARU_SERVER_KEEP_PREVIOUS: '1' })
  assert.equal(joint.status, 0, joint.stderr)
  assert.equal(existsSync(join(box.serverDir, 'app.previous')), true)

  const older = install(box, ['--server'], { ...env, MARU_VERSION: 'v0.1.0-beta.4' })
  assert.notEqual(older.status, 0)
  assert.match(older.stderr, /not the newest Beta release \(0\.1\.0-beta\.5\)/)
})

test('server install on the Beta line refuses an archive that does not match the feed', { skip }, (t) => {
  const box = sandbox(t)
  const { feed, env } = publishBeta(box, { version: '0.1.0-beta.5' })
  writeFileSync(join(feed, 'maru-server-0.1.0-beta.5.tar.gz'), 'tampered')
  const res = install(box, ['--server'], env)
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /checksum mismatch for the source archive/)
  assert.equal(existsSync(join(box.serverDir, 'app')), false)
})

test('server install on the Beta line refuses an archive of another commit', { skip }, (t) => {
  const box = sandbox(t)
  const other = 'b'.repeat(40)
  const { env } = publishBeta(box, { version: '0.1.0-beta.5', manifestCommit: other })
  const res = install(box, ['--server'], env)
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, new RegExp(`not 0\\.1\\.0-beta\\.5 at commit ${other}`))
  assert.equal(existsSync(join(box.serverDir, 'app')), false)
})

test('server install on the Beta line stops when the feed has no server source yet', { skip }, (t) => {
  const box = sandbox(t)
  const feed = join(box.root, 'releases', '0', 'beta')
  mkdirSync(feed, { recursive: true })
  const manifest = { latest: '0.1.0-beta.5', minSupported: '0.1.0', notes: '', commit: 'c'.repeat(40) }
  writeFileSync(join(feed, 'support.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const res = install(box, ['--server'], {
    MARU_CHANNEL: 'beta',
    MARU_RELEASES_BASE: `file://${join(box.root, 'releases')}`,
  })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /Beta 0\.1\.0-beta\.5 has no Classify Server source at .*Wait for the next Beta build/)
})

test('the source pack refuses a commit that tracks a secret', { skip }, (t) => {
  const box = sandbox(t)
  const repo = join(box.root, 'leaky')
  mkdirSync(join(repo, 'config'), { recursive: true })
  writeFileSync(join(repo, 'config', 'server.pem'), 'not a real key\n')
  writeFileSync(join(repo, '.env.example'), 'TOKEN=\n')
  git(repo, ['init', '-q'])
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'leak'])
  const commit = git(repo, ['rev-parse', 'HEAD'])
  const res = spawnSync('sh', [packScript, '0.1.0-beta.5', commit, join(box.root, 'out')], {
    cwd: repo,
    encoding: 'utf8',
  })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /config\/server\.pem/)
  assert.doesNotMatch(res.stderr, /\.env\.example/)
  assert.equal(existsSync(join(box.root, 'out')), false)
})

test('server install refuses a channel with no server build', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--server', '--dry-run'], { MARU_CHANNEL: 'nightly' })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /MARU_CHANNEL=nightly is not supported with --server/)
})

test('--service is refused without --server', { skip }, (t) => {
  const box = sandbox(t)
  const res = install(box, ['--service'])
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /--service needs --server/)
})
