#!/bin/sh
set -eu

MODULE="${1:?usage: ci-mac-verify-speech.sh <macos-speech.node> [<Classify.app>]}"
APP="${2:-}"

check() {
  file="$1"
  [ -f "${file}" ] || { echo "Expected ${file}" >&2; exit 1; }
  node - "${file}" <<'NODE'
const path = require('node:path')
const file = process.argv[2]
const speech = require(path.resolve(file))
if (typeof speech.isSupported !== 'function' || !speech.isSupported()) {
  console.error(`${file} is the macOS 26 stub; on-device speech is not enabled`)
  process.exit(1)
}
console.log(`speech: ok (${file})`)
NODE
}

check "${MODULE}"

if [ -n "${APP}" ]; then
  packaged="$(find "${APP}" -name 'macos-speech.node' -type f | head -n 1)"
  [ -n "${packaged}" ] || { echo "No macos-speech.node inside ${APP}" >&2; exit 1; }
  check "${packaged}"
fi
