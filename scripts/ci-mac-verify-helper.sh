#!/bin/sh
set -eu

APP="${1:?usage: ci-mac-verify-helper.sh <Classify.app>}"
HELPER="${APP}/Contents/Resources/Maru Server.app"
REQUIREMENT='identifier "com.chaeyn.maru.server" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]'

[ -d "${HELPER}" ] || { echo "Expected ${HELPER}" >&2; exit 1; }

team() {
  codesign -dv "$1" 2>&1 | sed -n 's/^TeamIdentifier=//p'
}

echo "== helper: codesign --verify --deep --strict =="
codesign --verify --deep --strict "${HELPER}"
echo "== helper: Developer ID requirement =="
codesign --verify --strict "--test-requirement==${REQUIREMENT}" "${HELPER}"
app_team="$(team "${APP}")"
helper_team="$(team "${HELPER}")"
if [ -z "${helper_team}" ] || [ "${app_team}" != "${helper_team}" ]; then
  echo "Helper team '${helper_team}' differs from the app team '${app_team}'" >&2
  exit 1
fi
echo "== helper: entitlements =="
codesign -d --entitlements - "${HELPER}" 2>/dev/null | grep -q 'com.apple.security.cs.disable-library-validation'
echo "== helper: pinned node runs =="
version="$("${HELPER}/Contents/MacOS/Maru Server" --version)"
pinned="v$(node -p "require('./apps/desktop/build/server-helper-node.json').version")"
if [ "${version}" != "${pinned}" ]; then
  echo "Helper node is ${version}, pinned ${pinned}" >&2
  exit 1
fi
echo "helper: ok (${helper_team}, node ${version})"

SERVER="${APP}/Contents/Resources/server"
SERVER_BIN="${SERVER}/app/apps/server/dist/cli/bin.js"
[ -f "${SERVER_BIN}" ] || { echo "Expected ${SERVER_BIN}" >&2; exit 1; }
echo "== server: native files signed by the app team =="
natives="$(find "${SERVER}" -type f \( -name '*.node' -o -name '*.dylib' -o -name spawn-helper \))"
[ -n "${natives}" ] || { echo "No native files under ${SERVER}" >&2; exit 1; }
printf '%s\n' "${natives}" | while IFS= read -r native; do
  codesign --verify --strict "${native}"
  native_team="$(team "${native}")"
  if [ "${native_team}" != "${app_team}" ]; then
    echo "${native} team '${native_team}' differs from the app team '${app_team}'" >&2
    exit 1
  fi
  case "${native}" in
    */spawn-helper) codesign -dv "${native}" 2>&1 | grep -q 'flags=.*runtime' ;;
  esac
done
echo "== server: maru starts under the helper's node =="
"${HELPER}/Contents/MacOS/Maru Server" "${SERVER_BIN}" --help >/dev/null
echo "== server: version matches the app =="
app_version="$(node -p "require('./apps/desktop/package.json').version")"
server_version="$(cat "${SERVER}/version")"
case "${server_version}" in
  "release v${app_version}" | "beta ${app_version} (commit "*")") ;;
  *)
    echo "Bundled server is '${server_version}', the app is ${app_version}" >&2
    exit 1
    ;;
esac
stamp="$(cat "${SERVER}/app/apps/server/release-version")"
if [ "${stamp}" != "${app_version}" ]; then
  echo "Bundled server stamp ${stamp} differs from the app ${app_version}" >&2
  exit 1
fi
echo "server: ok (${server_version})"

CUA="${APP}/Contents/Resources/cua-driver/cua-driver"
CUA_REQUIREMENT='identifier "com.chaeyn.maru.cua-driver" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]'
[ -x "${CUA}" ] || { echo "Expected ${CUA}" >&2; exit 1; }
[ -f "${APP}/Contents/Resources/cua-driver/LICENSE" ] || { echo "cua-driver LICENSE is missing" >&2; exit 1; }
echo "== cua-driver: codesign --verify --strict =="
codesign --verify --strict "${CUA}"
echo "== cua-driver: Developer ID requirement =="
codesign --verify --strict "--test-requirement==${CUA_REQUIREMENT}" "${CUA}"
cua_team="$(team "${CUA}")"
if [ -z "${cua_team}" ] || [ "${app_team}" != "${cua_team}" ]; then
  echo "cua-driver team '${cua_team}' differs from the app team '${app_team}'" >&2
  exit 1
fi
echo "== cua-driver: hardened runtime and entitlements =="
codesign -dv "${CUA}" 2>&1 | grep -q 'flags=.*runtime'
codesign -d --entitlements - "${CUA}" 2>/dev/null | grep -q 'com.apple.security.automation.apple-events'
echo "== cua-driver: pinned version runs =="
cua_version="$("${CUA}" --version)"
cua_pinned="$(node -p "require('./apps/desktop/build/cua-driver.json').version")"
case "${cua_version}" in
  *"${cua_pinned}"*) ;;
  *)
    echo "cua-driver reports '${cua_version}', pinned ${cua_pinned}" >&2
    exit 1
    ;;
esac
echo "cua-driver: ok (${cua_team}, ${cua_pinned})"
