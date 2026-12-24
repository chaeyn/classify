#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'usage: %s [--version X.Y.Z[-tag.N]] [--unsigned]\n' "$0" >&2
  printf 'Builds Classify for this Mac with notarization off and uploads nothing.\n' >&2
}

VERSION=""
UNSIGNED=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2 || {
        usage
        exit 2
      }
      ;;
    --unsigned)
      UNSIGNED=true
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  printf 'mac-local-build needs an Apple silicon Mac\n' >&2
  exit 1
fi
if [ -n "${VERSION}" ] && ! printf '%s' "${VERSION}" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$'; then
  printf 'version must look like X.Y.Z or X.Y.Z-tag.N (got %s)\n' "${VERSION}" >&2
  exit 2
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
PKG=apps/desktop/package.json
RELEASE_DIR=apps/desktop/release

if [ -n "${VERSION}" ]; then
  BACKUP="$(mktemp)"
  cp "${PKG}" "${BACKUP}"
  trap 'cp "${BACKUP}" "${PKG}"; rm -f "${BACKUP}"' EXIT
  node -e '
    const fs = require("node:fs");
    const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    pkg.version = process.argv[2];
    fs.writeFileSync(process.argv[1], JSON.stringify(pkg, null, 2) + "\n");
  ' "${PKG}" "${VERSION}"
fi
if [ "${UNSIGNED}" = true ]; then
  export CSC_IDENTITY_AUTO_DISCOVERY=false
fi

rm -rf "${RELEASE_DIR}"
npm run dist:mac:dev -w @chaeyn/classify-desktop

APP="${RELEASE_DIR}/mac-arm64/Classify.app"
test -d "${APP}"
if codesign --verify --deep --strict "${APP}" 2>/dev/null; then
  codesign -dv "${APP}" 2>&1 | grep -E '^(Authority|TeamIdentifier)=' | head -n 2
  printf 'signed, not notarized\n'
else
  printf 'unsigned: this build does not update itself, and Keychain asks again after each rebuild\n'
fi
ZIPS=("${RELEASE_DIR}"/*.zip)
ls -1 "${ZIPS[@]}" "${RELEASE_DIR}"/*.dmg
printf 'Nothing was uploaded. Install: ditto -x -k %s /Applications\n' "${ZIPS[0]}"
