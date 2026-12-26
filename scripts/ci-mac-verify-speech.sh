#!/bin/sh
set -eu

MODULE="${1:?usage: ci-mac-verify-speech.sh <macos-speech.node> [<Classify.app>]}"
APP="${2:-}"

# SpeechTranscriber.isAvailable can be false on a host that lacks on-device speech
# (for example a CI runner), even for a real module. Ask the host before failing.
hostSpeech() {
  if [ -z "${HOST_SPEECH:-}" ]; then
    HOST_SPEECH="$(
      xcrun --sdk macosx swift - 2>/dev/null <<'SWIFT' || true
import Speech
if #available(macOS 26.0, *) {
  print(SpeechTranscriber.isAvailable ? "yes" : "no")
} else {
  print("no")
}
SWIFT
    )"
    HOST_SPEECH="$(printf '%s' "${HOST_SPEECH}" | tr -d '[:space:]')"
    [ -n "${HOST_SPEECH}" ] || HOST_SPEECH=unknown
  fi
  printf '%s' "${HOST_SPEECH}"
}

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
  node - "${file}" "$(hostSpeech)" <<'NODE'
const path = require('node:path')
const file = process.argv[2]
const host = process.argv[3]
let speech
try {
  speech = require(path.resolve(file))
} catch (error) {
  console.error(`${file} failed to load: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
if (typeof speech.isSupported !== 'function') {
  console.error(`${file} does not export isSupported()`)
  process.exit(1)
}
if (speech.isSupported()) {
  console.log(`speech: ok (${file})`)
} else if (host === 'yes') {
  console.error(`${file} reports on-device speech unavailable on a host where SpeechTranscriber is available`)
  process.exit(1)
} else {
  console.log(`speech: ok (${file}; host speech available: ${host})`)
}
NODE
}

check "${MODULE}"

if [ -n "${APP}" ]; then
  packaged="$(find "${APP}" -name 'macos-speech.node' -type f | head -n 1)"
  [ -n "${packaged}" ] || { echo "No macos-speech.node inside ${APP}" >&2; exit 1; }
  check "${packaged}"
fi
