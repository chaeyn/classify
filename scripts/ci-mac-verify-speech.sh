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
  echo "speech: ok (${file})"
}

check "${MODULE}"

if [ -n "${APP}" ]; then
  packaged="$(find "${APP}" -name 'macos-speech.node' -type f | head -n 1)"
  [ -n "${packaged}" ] || { echo "No macos-speech.node inside ${APP}" >&2; exit 1; }
  check "${packaged}"
fi
