import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function speechBuildKind(sdkVersion) {
  const text = typeof sdkVersion === 'string' ? sdkVersion.trim() : ''
  const match = /^(\d+)/.exec(text)
  if (!match) return 'stub'
  return Number(match[1]) >= 26 ? 'real' : 'stub'
}

const ARCHITECTURES = ['arm64', 'x86_64']

function nodeHeaders() {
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
  return headers
}

function buildStub({ appDir, headers, output }) {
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
      join(appDir, 'src/main/macos-speech-stub.mm'),
      '-o',
      output,
    ],
    { stdio: 'inherit' },
  )
}

function buildReal({ appDir, headers, output, temporaryDir }) {
  const swiftSource = join(appDir, 'src/main/macos-speech.swift')
  const bridgeSource = join(appDir, 'src/main/macos-speech.mm')
  const header = join(appDir, 'src/main/macos-speech.h')
  const slices = []
  for (const arch of ARCHITECTURES) {
    const swiftObject = join(temporaryDir, `speech-${arch}.o`)
    const bridgeObject = join(temporaryDir, `speech-bridge-${arch}.o`)
    const slice = join(temporaryDir, `macos-speech-${arch}.node`)
    execFileSync(
      'xcrun',
      [
        '--sdk',
        'macosx',
        'swiftc',
        '-c',
        '-parse-as-library',
        '-O',
        '-swift-version',
        '5',
        '-target',
        `${arch}-apple-macos13.0`,
        '-import-objc-header',
        header,
        swiftSource,
        '-o',
        swiftObject,
      ],
      { stdio: 'inherit' },
    )
    execFileSync(
      'xcrun',
      [
        '--sdk',
        'macosx',
        'clang++',
        '-c',
        '-arch',
        arch,
        '-mmacosx-version-min=13.0',
        '-O2',
        '-fobjc-arc',
        '-std=c++17',
        '-DNAPI_VERSION=8',
        '-I',
        headers,
        bridgeSource,
        '-o',
        bridgeObject,
      ],
      { stdio: 'inherit' },
    )
    execFileSync(
      'xcrun',
      [
        '--sdk',
        'macosx',
        'swiftc',
        '-emit-library',
        '-target',
        `${arch}-apple-macos13.0`,
        swiftObject,
        bridgeObject,
        '-Xlinker',
        '-undefined',
        '-Xlinker',
        'dynamic_lookup',
        '-framework',
        'Speech',
        '-framework',
        'AVFoundation',
        '-framework',
        'Foundation',
        '-o',
        slice,
      ],
      { stdio: 'inherit' },
    )
    slices.push(slice)
  }
  execFileSync('xcrun', ['lipo', '-create', ...slices, '-output', output], { stdio: 'inherit' })
}

function build() {
  if (process.platform !== 'darwin') process.exit(0)
  const headers = nodeHeaders()
  const appDir = fileURLToPath(new URL('..', import.meta.url))
  const output = join(appDir, 'out/macos-speech.node')
  const temporaryOutput = `${output}.${process.pid}.tmp`
  const temporaryDir = join(appDir, 'out', `.macos-speech-${process.pid}`)
  mkdirSync(dirname(output), { recursive: true })
  const sdkVersion = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], {
    encoding: 'utf8',
  }).trim()
  const kind = speechBuildKind(sdkVersion)
  console.log(`macos-speech: building ${kind} module (macOS SDK ${sdkVersion})`)
  try {
    if (kind === 'real') {
      mkdirSync(temporaryDir, { recursive: true })
      const slice = join(temporaryDir, 'macos-speech.node')
      buildReal({ appDir, headers, output: slice, temporaryDir })
      renameSync(slice, temporaryOutput)
    } else {
      buildStub({ appDir, headers, output: temporaryOutput })
    }
    renameSync(temporaryOutput, output)
  } finally {
    rmSync(temporaryOutput, { force: true })
    rmSync(temporaryDir, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build()
