#!/bin/sh

set -eu

MARU_VERSION="${MARU_VERSION:-latest}"
MARU_CHANNEL="${MARU_CHANNEL:-stable}"
MARU_INSTALL_DIR="${MARU_INSTALL_DIR:-}"
MARU_RELEASES_BASE="${MARU_RELEASES_BASE:-https://releases.classify.chaeyn.com/desktop}"
MARU_SERVER_DIR="${MARU_SERVER_DIR:-${XDG_DATA_HOME:-${HOME}/.local/share}/maru-server}"
MARU_BIN_DIR="${MARU_BIN_DIR:-${HOME}/.local/bin}"
MARU_SERVER_SOURCE="${MARU_SERVER_SOURCE:-}"
MARU_SERVER_SHA256="${MARU_SERVER_SHA256:-}"
MARU_SERVER_KEEP_PREVIOUS="${MARU_SERVER_KEEP_PREVIOUS:-0}"
DRY_RUN=0
NO_DEPS=0
INSTALL_TARGET="desktop"
RUN_SERVICE_INSTALL=0

SERVER_LAUNCHER_MARK="# maru-server-launcher"
SERVER_NODE_MAJOR=24

usage() {
  cat <<'EOF'
Usage: install.sh [--dry-run] [--no-deps] [--server [--service]]

Env:
  MARU_VERSION         release tag or "latest" (default: latest)
  MARU_CHANNEL         stable (default) or beta (desktop/0/…)
  MARU_INSTALL_DIR     install directory override
  MARU_RELEASES_BASE   release root (default: https://releases.classify.chaeyn.com/desktop)

Env (--server only):
  MARU_CHANNEL         stable (default) or beta: the server source of the newest release of that line
  MARU_SERVER_DIR      server install directory (default: ~/.local/share/maru-server)
  MARU_BIN_DIR         directory that gets the classify and maru commands (default: ~/.local/bin)
  MARU_SERVER_SOURCE   build from this local source directory instead of a release (also on macOS)
  MARU_SERVER_SHA256   expected SHA-256 of the source archive (optional pin)
  MARU_SERVER_KEEP_PREVIOUS  1 keeps the replaced build as app.previous (the self-update; also on macOS)

Flags:
  --dry-run            print the plan; do not download, install, or change packages
  --no-deps            turn off the background install of host tools (tmux, cua-driver)
  --server             install Classify Server instead of the desktop app (needs Node 24+ and npm).
                       On macOS the app installs and runs Classify Server, so this only says so
  --service            with --server: run "classify service install" after the install
EOF
}

for arg in "$@"; do
  case "${arg}" in
    --dry-run) DRY_RUN=1 ;;
    --no-deps) NO_DEPS=1 ;;
    --server) INSTALL_TARGET="server" ;;
    --service) RUN_SERVICE_INSTALL=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'classify install: unknown argument: %s\n' "${arg}" >&2
      usage >&2
      exit 1
      ;;
  esac
done

die() {
  printf 'classify install: %s\n' "$*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

info() {
  printf 'classify install: %s\n' "$*"
}

normalize_version_path() {
  version="${1#v}"
  base="${version%%-*}"
  case "${base}" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].*.*) ;;
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].*) version="${base}.0${version#"${base}"}" ;;
  esac
  printf 'v%s\n' "${version}"
}

[ "${MARU_VERSION}" = latest ] || MARU_VERSION="$(normalize_version_path "${MARU_VERSION}")"

if [ "${RUN_SERVICE_INSTALL}" -eq 1 ] && [ "${INSTALL_TARGET}" != "server" ]; then
  die "--service needs --server"
fi

os="$(uname -s)"
arch="$(uname -m)"

is_server_command() {
  [ -L "$1" ] && [ -f "$1" ] && grep -Fqx "${SERVER_LAUNCHER_MARK}" "$1" 2>/dev/null
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    die "need sha256sum or shasum to verify download"
  fi
}

server_check_paths() {
  case "${SERVER_DIR}" in
    /*) ;;
    *) die "MARU_SERVER_DIR must be an absolute path: ${SERVER_DIR}" ;;
  esac
  case "${SERVER_DIR}" in
    *\'*) die "MARU_SERVER_DIR must not contain a single quote: ${SERVER_DIR}" ;;
  esac
  case "${SERVER_BIN_DIR}" in
    /*) ;;
    *) die "MARU_BIN_DIR must be an absolute path: ${SERVER_BIN_DIR}" ;;
  esac
  if [ -n "${MARU_SERVER_SOURCE}" ]; then
    [ -f "${MARU_SERVER_SOURCE}/apps/server/package.json" ] \
      || die "MARU_SERVER_SOURCE is not a Classify source directory (no apps/server/package.json): ${MARU_SERVER_SOURCE}"
  fi
}

server_check_node() {
  command -v node >/dev/null 2>&1 \
    || die "Classify Server needs Node ${SERVER_NODE_MAJOR} or newer, and node was not found. Install Node (https://nodejs.org) and re-run."
  SERVER_NODE="$(command -v node)"
  node_version="$(node -p 'process.versions.node' 2>/dev/null || true)"
  node_major="${node_version%%.*}"
  case "${node_major}" in
    '' | *[!0-9]*) die "could not read the Node version from ${SERVER_NODE}" ;;
  esac
  [ "${node_major}" -ge "${SERVER_NODE_MAJOR}" ] \
    || die "Classify Server needs Node ${SERVER_NODE_MAJOR} or newer; ${SERVER_NODE} is ${node_version}. Upgrade Node and re-run."
  command -v npm >/dev/null 2>&1 \
    || die "Classify Server is built with npm, and npm was not found. Install npm with Node and re-run."
  info "node=${SERVER_NODE} (${node_version}) npm=$(command -v npm)"
}

server_check_build_tools() {
  [ "${os}" = "Linux" ] || return 0
  missing=""
  command -v make >/dev/null 2>&1 || missing="${missing} make"
  command -v python3 >/dev/null 2>&1 || missing="${missing} python3"
  if ! command -v "${CXX:-c++}" >/dev/null 2>&1 && ! command -v g++ >/dev/null 2>&1; then
    missing="${missing} g++"
  fi
  [ -z "${missing}" ] \
    || die "Classify Server compiles node-pty on Linux and these build tools are missing:${missing}. Install them (e.g. sudo apt-get install -y build-essential python3) and re-run."
}

server_check_link() {
  for link in "${SERVER_LINK}" "${SERVER_ALIAS_LINK}"; do
    if [ -e "${link}" ] || [ -L "${link}" ]; then
      is_server_command "${link}" \
        || die "${link} exists and is not the Classify Server command (on Linux the desktop app installs there). Move it, or set MARU_BIN_DIR to another directory on PATH."
    fi
  done
}

feed_field() {
  printf '%s\n' "${feed_json}" | sed -n "s/^[[:space:]]*\"$1\":[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1
}

server_resolve_feed() {
  case "${MARU_CHANNEL}" in
    beta) feed_line="Beta" feed_dir="0/beta" ;;
    *) feed_line="stable" feed_dir="0/latest" ;;
  esac
  feed_base="${MARU_RELEASES_BASE%/}/${feed_dir}"
  feed_url="${feed_base}/support.json"
  feed_json="$(curl -fsSL -H 'User-Agent: classify-install' "${feed_url}")" \
    || die "could not read the ${feed_line} line at ${feed_url}"
  SERVER_STAMP="$(feed_field latest)"
  SERVER_COMMIT="$(feed_field commit)"
  feed_archive="$(feed_field serverArchive)"
  SERVER_ARCHIVE_SHA256="$(feed_field serverSha256)"
  case "${feed_line}:${SERVER_STAMP}" in
    *:*[!0-9a-z.-]*) die "${feed_url} names an invalid version: ${SERVER_STAMP}" ;;
    Beta:[0-9]*.[0-9]*.[0-9]*-beta.[0-9]*) ;;
    *:[0-9]*.[0-9]*.[0-9]*-*) die "${feed_url} names ${SERVER_STAMP}, which is not on the ${feed_line} line" ;;
    *:[0-9]*.[0-9]*.[0-9]*) ;;
    *) die "${feed_url} names no ${feed_line} version" ;;
  esac
  case "${SERVER_COMMIT}" in
    *[!0-9a-f]*) SERVER_COMMIT="" ;;
  esac
  [ "${#SERVER_COMMIT}" -eq 40 ] \
    || die "${feed_line} ${SERVER_STAMP} names no source commit, so Classify Server cannot be built from it. Wait for the next ${feed_line} build."
  case "${MARU_VERSION}" in
    latest | "v${SERVER_STAMP}" | "${SERVER_STAMP}") ;;
    *) die "MARU_VERSION=${MARU_VERSION} is not the newest ${feed_line} release (${SERVER_STAMP}); only the newest one can be installed. Unset MARU_VERSION, or build a checkout with MARU_SERVER_SOURCE." ;;
  esac
  [ -n "${feed_archive}" ] \
    || die "${feed_line} ${SERVER_STAMP} has no Classify Server source at ${feed_base}; it was built before releases published one. Wait for the next ${feed_line} build."
  [ "${feed_archive}" = "maru-server-${SERVER_STAMP}.tar.gz" ] \
    || die "${feed_url} names ${feed_archive}, not the source of ${SERVER_STAMP}"
  case "${SERVER_ARCHIVE_SHA256}" in
    *[!0-9a-f]*) SERVER_ARCHIVE_SHA256="" ;;
  esac
  [ "${#SERVER_ARCHIVE_SHA256}" -eq 64 ] || die "${feed_url} names no sha256 for ${feed_archive}"
  SERVER_ARCHIVE_URL="${feed_base}/${feed_archive}"
}

server_fetch_archive() {
  archive_path="${SERVER_WORK}/source.tar.gz"
  info "downloading ${SERVER_ARCHIVE_URL}"
  curl -fsSL -H 'User-Agent: classify-install' -o "${archive_path}" "${SERVER_ARCHIVE_URL}" \
    || die "source download failed: ${SERVER_ARCHIVE_URL}. Check that ${MARU_RELEASES_BASE%/} is reachable."

  actual="$(sha256_of "${archive_path}")"
  info "source sha256=${actual}"
  for expected in "${SERVER_ARCHIVE_SHA256}" "${MARU_SERVER_SHA256}"; do
    [ -n "${expected}" ] || continue
    [ "${expected}" = "${actual}" ] \
      || die "checksum mismatch for the source archive (expected ${expected}, got ${actual})"
    info "checksum ok"
  done

  listing="${SERVER_WORK}/source.list"
  tar -tzf "${archive_path}" >"${listing}" || die "the source archive is not a readable tar.gz"
  bad_entry="$(awk -F/ '
    NR == 1 { top = $1 }
    $1 != top || top == "" || top == "." || top == ".." { print; exit }
    { for (i = 2; i <= NF; i++) if ($i == "..") { print; exit } }
  ' "${listing}")"
  [ -z "${bad_entry}" ] || die "the source archive has an entry outside its top directory: ${bad_entry}"

  mkdir "${SERVER_SRC}"
  tar -xzf "${archive_path}" -C "${SERVER_SRC}" --strip-components 1 \
    || die "failed to extract the source archive"

  top="$(awk -F/ 'NR == 1 { print $1; exit }' "${listing}")"
  [ "${top}" = "maru-${SERVER_STAMP}-${SERVER_COMMIT}" ] \
    || die "the source archive is ${top}, not ${SERVER_STAMP} at commit ${SERVER_COMMIT}"
}

server_copy_local_source() {
  info "copying source from ${MARU_SERVER_SOURCE} (local source; not verified)"
  mkdir "${SERVER_SRC}"
  (cd "${MARU_SERVER_SOURCE}" && tar -cf - --exclude node_modules --exclude .git .) \
    | (cd "${SERVER_SRC}" && tar -xf -) \
    || die "failed to copy ${MARU_SERVER_SOURCE}"
}

server_fix_pty_helpers() {
  find "${SERVER_SRC}" -type f -name spawn-helper -path '*/node_modules/node-pty/*' -exec chmod 0755 {} + \
    || die "failed to make node-pty's spawn-helper executable"
}

server_build() {
  [ -f "${SERVER_SRC}/apps/server/package.json" ] \
    || die "${SERVER_LABEL} does not contain Classify Server (no apps/server). Pick a newer release with MARU_VERSION."
  package_json="${SERVER_SRC}/apps/server/package.json"
  # The workspace name comes from the source tree: a kept installer runs against newer archives after a rename.
  SERVER_WORKSPACE="$(sed -n 's/.*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "${package_json}" | head -n 1)"
  [ -n "${SERVER_WORKSPACE}" ] \
    || die "could not read the server workspace name from ${package_json}"
  printf '%s\n' "${SERVER_WORKSPACE}" | grep -Eq '^(@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._-]*$' \
    || die "invalid server workspace name in ${package_json}: ${SERVER_WORKSPACE}"
  info "installing build dependencies (npm ci)"
  (cd "${SERVER_SRC}" && npm ci --workspace "${SERVER_WORKSPACE}" --no-audit --no-fund) \
    || die "npm ci failed. node-pty compiles native code: it needs a C++20 compiler, make and python3."
  info "building Classify Server"
  (cd "${SERVER_SRC}" && npm run build --workspace "${SERVER_WORKSPACE}") \
    || die "the Classify Server build failed"
  info "dropping build-only dependencies"
  (cd "${SERVER_SRC}" && npm ci --workspace "${SERVER_WORKSPACE}" --omit=dev --no-audit --no-fund) \
    || die "npm ci --omit=dev failed"
  server_fix_pty_helpers
  [ -f "${SERVER_SRC}/apps/server/dist/cli/bin.js" ] \
    || die "the build produced no apps/server/dist/cli/bin.js"
  "${SERVER_NODE}" "${SERVER_SRC}/apps/server/dist/cli/bin.js" --help >/dev/null \
    || die "the built classify command does not start"
}

server_write_launcher() {
  launcher_node="${SERVER_NODE}"
  case "${launcher_node}" in
    *\'*) launcher_node="node" ;;
  esac
  launcher_tmp="${SERVER_LAUNCHER}.new.$$"
  mkdir -p "${SERVER_DIR}/bin"
  # shellcheck disable=SC2016
  printf '%s\n' \
    '#!/bin/sh' \
    "${SERVER_LAUNCHER_MARK}" \
    'set -eu' \
    "NODE='${launcher_node}'" \
    'if [ ! -x "${NODE}" ]; then' \
    '  NODE=node' \
    'fi' \
    "exec \"\${NODE}\" '${SERVER_APP}/apps/server/dist/cli/bin.js' \"\$@\"" >"${launcher_tmp}" \
    || die "failed to write ${SERVER_LAUNCHER}"
  chmod +x "${launcher_tmp}" || die "failed to chmod ${SERVER_LAUNCHER}"
  mv -f "${launcher_tmp}" "${SERVER_LAUNCHER}" || die "failed to install ${SERVER_LAUNCHER}"
}

server_keep_installer() {
  for candidate in "${SERVER_APP}/scripts/install.sh" "$0"; do
    if [ -f "${candidate}" ] && grep -q 'one-line installer' "${candidate}"; then
      cp "${candidate}" "${SERVER_DIR}/install.sh.new" || die "failed to keep the installer in ${SERVER_DIR}"
      chmod 0755 "${SERVER_DIR}/install.sh.new" || die "failed to keep the installer in ${SERVER_DIR}"
      mv -f "${SERVER_DIR}/install.sh.new" "${SERVER_DIR}/install.sh" || die "failed to keep the installer in ${SERVER_DIR}"
      return 0
    fi
  done
  info "note: no installer copy kept; a move of the main device cannot install Classify on another computer from here"
}

server_place() {
  rm -rf "${SERVER_APP}.old"
  if [ -d "${SERVER_APP}" ]; then
    mv "${SERVER_APP}" "${SERVER_APP}.old" || die "failed to move the previous install aside"
  fi
  if ! mv "${SERVER_SRC}" "${SERVER_APP}"; then
    if [ -d "${SERVER_APP}.old" ]; then
      mv "${SERVER_APP}.old" "${SERVER_APP}" || true
    fi
    die "failed to place the build in ${SERVER_APP}"
  fi
  if [ "${MARU_SERVER_KEEP_PREVIOUS}" = "1" ] && [ -d "${SERVER_APP}.old" ]; then
    rm -rf "${SERVER_APP}.previous"
    mv "${SERVER_APP}.old" "${SERVER_APP}.previous" || die "failed to keep the previous install"
  fi
  rm -rf "${SERVER_APP}.old"
  printf '%s\n' "${SERVER_LABEL}" >"${SERVER_DIR}/version"
  server_keep_installer

  server_write_launcher

  mkdir -p "${SERVER_BIN_DIR}" || die "failed to create ${SERVER_BIN_DIR}"
  for link_name in maru classify; do
    link_path="${SERVER_BIN_DIR}/${link_name}"
    link_tmp="${SERVER_BIN_DIR}/.${link_name}.new.$$"
    rm -f "${link_tmp}"
    ln -s "${SERVER_LAUNCHER}" "${link_tmp}" || die "failed to link ${link_path}"
    mv -f "${link_tmp}" "${link_path}" || die "failed to link ${link_path}"
  done
}

server_path_notes() {
  case ":${PATH}:" in
    *":${SERVER_BIN_DIR}:"*) ;;
    *) info "note: add ${SERVER_BIN_DIR} to PATH to run classify or maru from any shell" ;;
  esac
  for command_name in maru classify; do
    link_path="${SERVER_BIN_DIR}/${command_name}"
    first_command="$(command -v "${command_name}" 2>/dev/null || true)"
    if [ -n "${first_command}" ] && [ "${first_command}" != "${link_path}" ]; then
      info "note: another ${command_name} comes first on PATH: ${first_command}. Remove it, or put ${SERVER_BIN_DIR} before it."
    fi
  done
}

server_service_step() {
  if [ "${SERVER_UPGRADE}" -eq 1 ]; then
    case "${os}" in
      Linux) info "a running service keeps the old code until restarted: systemctl --user restart maru.service" ;;
      Darwin) info "a running service keeps the old code until restarted: launchctl kickstart -k gui/\$(id -u)/com.maru.server" ;;
    esac
  fi
  if [ "${RUN_SERVICE_INSTALL}" -eq 1 ]; then
    info "running: ${SERVER_LINK} service install"
    "${SERVER_LINK}" service install || die "classify service install failed; fix the cause above and run: classify service install"
    return 0
  fi
  info "next: classify service install   (writes and starts the user service; never as root)"
}

server_cleanup() {
  rm -rf "${SERVER_WORK}"
}

host_tools_step() {
  deps_dir="${MARU_HOME:-${HOME}/.maru}/deps"
  if [ "${NO_DEPS}" -eq 1 ]; then
    if [ "${DRY_RUN}" -eq 1 ]; then
      info "dry-run: would turn the background tool install off (--no-deps)"
      return 0
    fi
    if mkdir -p "${deps_dir}" && chmod 700 "${deps_dir}" && printf '{"background":false}\n' >"${deps_dir}/settings.json"; then
      info "host tools: the background install is off (--no-deps)"
    else
      info "could not write ${deps_dir}/settings.json; set MARU_NO_DEPS=1 for the daemon instead"
    fi
    return 0
  fi
  if [ "${DRY_RUN}" -eq 1 ]; then
    info "dry-run: Classify installs tmux (and cua-driver on a Mac) in the background when it first starts"
    return 0
  fi
  rm -f "${deps_dir}/settings.json"
  info "host tools: Classify installs tmux (and cua-driver on a Mac) in the background when it first starts"
}

install_server() {
  if [ "${os}" = "Darwin" ] && [ "${MARU_SERVER_KEEP_PREVIOUS}" != "1" ] && [ -z "${MARU_SERVER_SOURCE}" ]; then
    info "On a Mac, Classify Server comes with the Classify app. Install it with: sh install.sh"
    return 0
  fi
  case "${os}" in
    Darwin | Linux) ;;
    *) die "unsupported OS for Classify Server: ${os} (supported: macOS, Linux)" ;;
  esac

  SERVER_DIR="${MARU_SERVER_DIR%/}"
  SERVER_BIN_DIR="${MARU_BIN_DIR%/}"
  SERVER_APP="${SERVER_DIR}/app"
  SERVER_LAUNCHER="${SERVER_DIR}/bin/maru"
  SERVER_LINK="${SERVER_BIN_DIR}/classify"
  SERVER_ALIAS_LINK="${SERVER_BIN_DIR}/maru"

  need_cmd tar
  need_cmd awk
  need_cmd mktemp
  need_cmd grep
  need_cmd sed
  server_check_paths

  SERVER_COMMIT=""
  SERVER_STAMP=""
  SERVER_ARCHIVE_SHA256=""
  if [ -n "${MARU_SERVER_SOURCE}" ]; then
    SERVER_LABEL="local source ${MARU_SERVER_SOURCE}"
    SERVER_ARCHIVE_URL=""
  else
    need_cmd curl
    case "${MARU_CHANNEL}" in
      stable | latest | beta) server_resolve_feed ;;
      *) die "Classify Server installs the stable or the Beta line; MARU_CHANNEL=${MARU_CHANNEL} is not supported with --server" ;;
    esac
    case "${SERVER_STAMP}" in
      *-*) SERVER_LABEL="beta ${SERVER_STAMP} (commit ${SERVER_COMMIT})" ;;
      *) SERVER_LABEL="release v${SERVER_STAMP}" ;;
    esac
  fi

  info "target=server os=${os} arch=${arch} source=${SERVER_LABEL}"
  if [ -n "${SERVER_ARCHIVE_URL}" ]; then
    info "source-archive=${SERVER_ARCHIVE_URL}"
  fi
  info "server-dir=${SERVER_DIR}"
  info "command=${SERVER_LINK} -> ${SERVER_LAUNCHER}"
  info "command=${SERVER_ALIAS_LINK} -> ${SERVER_LAUNCHER}"

  server_check_node
  server_check_build_tools
  server_check_link

  SERVER_UPGRADE=0
  if [ -d "${SERVER_APP}" ]; then
    SERVER_UPGRADE=1
    info "replacing the installed $(cat "${SERVER_DIR}/version" 2>/dev/null || printf '%s' 'Classify Server')"
  fi

  if [ "${DRY_RUN}" -eq 1 ]; then
    info "dry-run: no download, build, or install"
    if [ -n "${SERVER_ARCHIVE_URL}" ]; then
      HTTP_CODE="$(curl -sIL -o /dev/null -w '%{http_code}' "${SERVER_ARCHIVE_URL}" || true)"
      info "dry-run: source archive probe returned HTTP ${HTTP_CODE:-000}"
    fi
    info "dry-run: would build the server workspace from apps/server with npm in a temporary directory under ${SERVER_DIR}"
    info "dry-run: would replace ${SERVER_APP} and write ${SERVER_LAUNCHER}"
    info "dry-run: would link ${SERVER_LINK} -> ${SERVER_LAUNCHER}"
    info "dry-run: would link ${SERVER_ALIAS_LINK} -> ${SERVER_LAUNCHER}"
    if [ "${RUN_SERVICE_INSTALL}" -eq 1 ]; then
      info "dry-run: would run: ${SERVER_LINK} service install"
    else
      info "dry-run: would print the next step: classify service install"
    fi
    host_tools_step
    info "done (dry-run)"
    return 0
  fi

  mkdir -p "${SERVER_DIR}" || die "failed to create ${SERVER_DIR}"
  SERVER_WORK="$(mktemp -d "${SERVER_DIR}/.install.XXXXXX")"
  trap server_cleanup EXIT
  trap 'exit 130' INT TERM HUP
  SERVER_SRC="${SERVER_WORK}/src"

  if [ -n "${MARU_SERVER_SOURCE}" ]; then
    server_copy_local_source
  else
    server_fetch_archive
  fi
  if [ -n "${SERVER_STAMP}" ]; then
    printf '%s\n' "${SERVER_STAMP}" >"${SERVER_SRC}/apps/server/release-version" \
      || die "failed to stamp the server version"
  fi
  server_build
  server_place

  info "installed Classify Server (${SERVER_LABEL}) in ${SERVER_APP}"
  info "installed ${SERVER_LINK}"
  info "installed ${SERVER_ALIAS_LINK}"
  server_path_notes
  host_tools_step
  server_service_step
  info "done (server)"
}

if [ "${INSTALL_TARGET}" = "server" ]; then
  install_server
  exit 0
fi

case "${os}:${arch}" in
  Darwin:arm64 | Darwin:aarch64)
    PLATFORM="macos-arm64"
    ;;
  Darwin:x86_64 | Darwin:amd64)
    die "unsupported OS/arch: ${os}/${arch} (desktop publishes macOS arm64 only)"
    ;;
  Linux:*)
    die "the desktop app is macOS arm64 only. On Linux, install Classify Server with: sh install.sh --server"
    ;;
  *)
    die "unsupported OS/arch: ${os}/${arch} (desktop publishes macOS arm64 only)"
    ;;
esac

need_cmd curl
need_cmd mktemp
need_cmd awk
need_cmd tr
need_cmd sed

resolve_release_path() {
  case "${MARU_VERSION}" in
    latest)
      case "${MARU_CHANNEL}" in
        stable | latest) printf '%s\n' "0/latest" ;;
        beta) printf '%s\n' "0/beta" ;;
        *) printf '%s\n' "" ;;
      esac
      ;;
    *)
      normalize_version_path "${MARU_VERSION}"
      ;;
  esac
}

case "${MARU_VERSION}" in
  latest)
    case "${MARU_CHANNEL}" in
      stable | latest | beta) ;;
      *) die "unknown MARU_CHANNEL: ${MARU_CHANNEL} (use stable or beta)" ;;
    esac
    ;;
esac

CHANNEL="$(resolve_release_path)"
[ -n "${CHANNEL}" ] || die "unknown MARU_CHANNEL: ${MARU_CHANNEL} (use stable or beta)"
BASE="${MARU_RELEASES_BASE%/}/${CHANNEL}"
FEED_URL="${BASE}/latest-mac.yml"

info "platform=${PLATFORM} version=${MARU_VERSION} channel=${MARU_CHANNEL} path=${CHANNEL}"
info "releases-base=${MARU_RELEASES_BASE}"
if [ "${DRY_RUN}" -eq 1 ]; then
  info "dry-run: no download or install"
fi

default_install_dir() {
  if [ -n "${MARU_INSTALL_DIR}" ]; then
    printf '%s\n' "${MARU_INSTALL_DIR}"
  elif [ -w /Applications ] 2>/dev/null; then
    printf '%s\n' "/Applications"
  else
    printf '%s\n' "${HOME}/Applications"
  fi
}

DEST_DIR="$(default_install_dir)"

info "feed=${FEED_URL}"
info "install-dir=${DEST_DIR}"

feed_value() {
  sed -n "s/^$1:[[:space:]]*['\"]\{0,1\}\([^'\"[:space:]]*\).*/\1/p" "$2" | head -n 1
}

resolve_zip() {
  zip_ref="$(feed_value path "$1")"
  ZIP_SHA512="$(feed_value sha512 "$1")"
  case "${zip_ref}" in
    ../../v*/*)
      zip_tag="${zip_ref#../../}"
      zip_tag="${zip_tag%%/*}"
      ZIP_NAME="${zip_ref#../../"${zip_tag}"/}"
      zip_root="${MARU_RELEASES_BASE%/}/${zip_tag}"
      ;;
    *)
      zip_tag="v0.0.0"
      ZIP_NAME="${zip_ref}"
      zip_root="${BASE}"
      ;;
  esac
  case "${zip_tag}" in
    v[0-9]*.[0-9]*.[0-9]*) ;;
    *) die "${FEED_URL} names an invalid version folder: ${zip_ref}" ;;
  esac
  case "${zip_tag}/${ZIP_NAME}" in
    */.* | *[!A-Za-z0-9._+/-]* | */*/*) die "${FEED_URL} names an invalid file: ${zip_ref}" ;;
  esac
  case "${ZIP_NAME}" in
    ?*.zip) ;;
    *) die "${FEED_URL} names no zip: ${zip_ref:-nothing}" ;;
  esac
  case "${ZIP_SHA512}" in
    *[!A-Za-z0-9+/=]*) die "${FEED_URL} names an invalid sha512 for ${ZIP_NAME}" ;;
  esac
  [ "${#ZIP_SHA512}" -eq 88 ] || die "${FEED_URL} names no sha512 for ${ZIP_NAME}"
  ZIP_URL="${zip_root}/${ZIP_NAME}"
}

sha512_base64() {
  command -v openssl >/dev/null 2>&1 || die "need openssl to verify download"
  openssl dgst -sha512 -binary "$1" | openssl base64 -A
}

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/classify-install.XXXXXX")"
cleanup() {
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT INT TERM HUP

FEED_PATH="${WORK_DIR}/latest-mac.yml"

if [ "${DRY_RUN}" -eq 1 ]; then
  if curl -fsSL -H 'User-Agent: classify-install' -o "${FEED_PATH}" "${FEED_URL}" 2>/dev/null; then
    resolve_zip "${FEED_PATH}"
    info "dry-run: would download ${ZIP_URL}"
  else
    info "dry-run: could not read ${FEED_URL} (publish may not have run yet)"
  fi
  info "dry-run: would install into ${DEST_DIR}"
  host_tools_step
  info "done (dry-run)"
  exit 0
fi

curl -fsSL -H 'User-Agent: classify-install' -o "${FEED_PATH}" "${FEED_URL}" \
  || die "could not read ${FEED_URL}. Publish desktop assets to ${BASE}/ (desktop-build on a release tag)."
resolve_zip "${FEED_PATH}"

ARTIFACT_PATH="${WORK_DIR}/${ZIP_NAME}"
info "downloading ${ZIP_URL}"
curl -fsSL -H 'User-Agent: classify-install' -o "${ARTIFACT_PATH}" "${ZIP_URL}" \
  || die "download failed: ${ZIP_URL}"

ACTUAL="$(sha512_base64 "${ARTIFACT_PATH}")"
[ "${ZIP_SHA512}" = "${ACTUAL}" ] \
  || die "checksum mismatch for ${ZIP_NAME} (expected sha512 ${ZIP_SHA512}, got ${ACTUAL})"
info "checksum ok"

confirm_sudo() {
  if [ ! -t 0 ]; then
    die "install directory ${DEST_DIR} is not writable and no TTY to ask for sudo. Set MARU_INSTALL_DIR to a writable path (e.g. ~/Applications or ~/.local/bin)."
  fi
  printf 'classify install: %s is not writable. Use sudo for this install? [y/N] ' "${DEST_DIR}" >&2
  read -r answer || die "aborted (no answer for sudo prompt)"
  case "${answer}" in
    y | Y | yes | YES) ;;
    *) die "aborted (refusing sudo). Set MARU_INSTALL_DIR to a writable path." ;;
  esac
  need_cmd sudo
}

install_macos_zip() {
  need_cmd ditto
  UNPACK_DIR="${WORK_DIR}/unpack"
  mkdir -p "${UNPACK_DIR}"
  ditto -x -k "${ARTIFACT_PATH}" "${UNPACK_DIR}" || die "failed to extract ${ZIP_NAME}"

  if [ -d "${UNPACK_DIR}/Classify.app" ]; then
    APP_NAME="Classify.app"
    APP_SRC="${UNPACK_DIR}/Classify.app"
  elif [ -d "${UNPACK_DIR}/Maru.app" ]; then
    APP_NAME="Maru.app"
    APP_SRC="${UNPACK_DIR}/Maru.app"
  else
    die "Classify.app not found inside ${ZIP_NAME}"
  fi

  DEST_APP="${DEST_DIR}/${APP_NAME}"
  if mkdir -p "${DEST_DIR}" 2>/dev/null \
    && rm -rf "${DEST_APP}" \
    && cp -R "${APP_SRC}" "${DEST_APP}"; then
    :
  else
    confirm_sudo
    sudo mkdir -p "${DEST_DIR}"
    sudo rm -rf "${DEST_APP}"
    sudo cp -R "${APP_SRC}" "${DEST_APP}" || die "failed to copy ${APP_NAME} to ${DEST_DIR}"
  fi

  info "installed ${DEST_APP}"
  if [ "${APP_NAME}" = "Classify.app" ]; then
    info "open with: open -a Classify"
  else
    info "open with: open -a Maru"
  fi
}

install_macos_zip

host_tools_step

info "done (channel=${CHANNEL})"
