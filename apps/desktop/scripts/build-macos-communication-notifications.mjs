import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') process.exit(0)

const nodeIncludes = [
  process.env.CLASSIFY_NODE_INCLUDE_DIR,
  resolve(dirname(process.execPath), '../include/node'),
  resolve(dirname(realpathSync(process.execPath)), '../include/node'),
]
const headers = nodeIncludes.find((path) => path && existsSync(join(path, 'node_api.h')))
if (!headers) {
  throw new Error(
    'Node headers not found. Set CLASSIFY_NODE_INCLUDE_DIR to the installed Node headers.',
  )
}

const appDir = fileURLToPath(new URL('..', import.meta.url))
const source = join(appDir, 'src/main/macos-communication-notifications.mm')
const output = join(appDir, 'out/macos-communication-notifications.node')
const temporaryOutput = `${output}.${process.pid}.tmp`
mkdirSync(dirname(output), { recursive: true })

try {
  execFileSync(
    'xcrun',
    [
      '--sdk',
      'macosx',
      'clang++',
      '-arch',
      'arm64',
      '-arch',
      'x86_64',
      '-mmacosx-version-min=13.0',
      '-O2',
      '-fobjc-arc',
      '-DNAPI_VERSION=8',
      '-I',
      headers,
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-framework',
      'Foundation',
      '-framework',
      'Intents',
      '-framework',
      'Security',
      '-framework',
      'UserNotifications',
      source,
      '-o',
      temporaryOutput,
    ],
    { stdio: 'inherit' },
  )
  renameSync(temporaryOutput, output)
} finally {
  rmSync(temporaryOutput, { force: true })
}
