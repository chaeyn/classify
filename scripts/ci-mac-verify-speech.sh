#!/bin/sh
set -eu

MODULE="${1:?usage: ci-mac-verify-speech.sh <macos-speech.node> [<Classify.app>]}"
APP="${2:-}"

check() {
  file="$1"
  [ -f "${file}" ] || { echo "Expected ${file}" >&2; exit 1; }
  if ! otool -L "${file}" | grep -q 'Speech\.framework' &&
    ! otool -l "${file}" | grep -q '__swift5_'; then
    echo "${file} was built as the macOS 26 stub (no Speech.framework or Swift sections)" >&2
    otool -L "${file}" >&2
    exit 1
  fi
  if ! nm -gU "${file}" | grep -q '_classify_speech_supported$'; then
    echo "${file} does not export the C symbol _classify_speech_supported" >&2
    nm -gU "${file}" | grep -i 'classify_speech\|speech_supported' >&2 || true
    exit 1
  fi
  if ! nm -gU "${file}" | grep -q '_classify_speech_real_module$'; then
    echo "${file} does not export the C symbol _classify_speech_real_module" >&2
    nm -gU "${file}" | grep -i 'classify_speech\|real_module' >&2 || true
    exit 1
  fi
  node - "${file}" <<'NODE'
const path = require('node:path')
const file = process.argv[2]
const speech = require(path.resolve(file))
for (const name of ['isSupported', 'buildKind', 'localeSupported', 'locales', 'start', 'push', 'finish', 'cancel']) {
  if (typeof speech[name] !== 'function') {
    console.error(`${file} is the macOS 26 stub; missing ${name}()`)
    process.exit(1)
  }
}
if (speech.buildKind() !== 'real') {
  console.error(`${file} is the macOS 26 stub; on-device speech is not enabled`)
  process.exit(1)
}
// Loading the module and calling isSupported() exercises the Swift C symbol at runtime,
// but its value depends on the machine: SpeechTranscriber.isAvailable is false on
// GitHub-hosted runners and on Macs without on-device speech, so check only the shape.
const available = speech.isSupported()
if (typeof available !== 'boolean') {
  console.error(`${file} isSupported() did not return a boolean`)
  process.exit(1)
}
console.log(`speech: ok (${file}, on-device available: ${available})`)
NODE
}

check "${MODULE}"

if [ -n "${APP}" ]; then
  packaged="$(find "${APP}" -name 'macos-speech.node' -type f | head -n 1)"
  [ -n "${packaged}" ] || { echo "No macos-speech.node inside ${APP}" >&2; exit 1; }
  check "${packaged}"
fi
