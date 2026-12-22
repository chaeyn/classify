#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SHELLCHECK_VERSION="0.10.0"
ACTIONLINT_VERSION="1.7.12"
LOCAL_BIN="${HOME}/.local/bin"
LOCK_STAMP="node_modules/.maru-package-lock.sha256"

log() {
  printf '%s\n' "$*"
}

prefer_node24_on_path() {
  if [[ -x /usr/bin/node ]] && /usr/bin/node -v 2>/dev/null | grep -qE '^v(2[4-9]|[3-9][0-9])'; then
    export PATH="/usr/bin:${LOCAL_BIN}:${PATH}"
  else
    export PATH="${LOCAL_BIN}:${PATH}"
  fi
  hash -r 2>/dev/null || true
}

node_major_ok() {
  node -v 2>/dev/null | grep -qE '^v(2[4-9]|[3-9][0-9])'
}

ensure_node24() {
  prefer_node24_on_path
  if node_major_ok; then
    log "Node $(node -v) (npm $(npm -v))"
    return
  fi
  log "Installing Node.js 24 from NodeSource…"
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
  prefer_node24_on_path
  if ! node_major_ok; then
    log "error: Node >= 24 required after install; got $(node -v 2>/dev/null || echo missing)"
    exit 1
  fi
  log "Node $(node -v) (npm $(npm -v))"
}

host_arch() {
  local m
  m="$(uname -m)"
  case "$m" in
    x86_64 | amd64) echo x86_64 ;;
    aarch64 | arm64) echo aarch64 ;;
    *)
      log "error: unsupported arch for shellcheck/actionlint: $m"
      exit 1
      ;;
  esac
}

ensure_ci_tools() {
  mkdir -p "${LOCAL_BIN}"
  local arch sc_arch al_arch
  arch="$(host_arch)"
  if [[ "$arch" == x86_64 ]]; then
    sc_arch="x86_64"
    al_arch="amd64"
  else
    sc_arch="aarch64"
    al_arch="arm64"
  fi

  if [[ -x "${LOCAL_BIN}/shellcheck" ]] &&
    "${LOCAL_BIN}/shellcheck" --version 2>/dev/null | grep -q "version: ${SHELLCHECK_VERSION}"; then
    log "shellcheck ${SHELLCHECK_VERSION} already installed"
  else
    log "Installing shellcheck v${SHELLCHECK_VERSION}…"
    curl --fail --silent --show-error --location \
      "https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/shellcheck-v${SHELLCHECK_VERSION}.linux.${sc_arch}.tar.xz" |
      tar -xJ --strip-components=1 -C "${LOCAL_BIN}" "shellcheck-v${SHELLCHECK_VERSION}/shellcheck"
    chmod +x "${LOCAL_BIN}/shellcheck"
  fi

  if [[ -x "${LOCAL_BIN}/actionlint" ]] &&
    "${LOCAL_BIN}/actionlint" --version 2>/dev/null | head -n1 | grep -q "${ACTIONLINT_VERSION}"; then
    log "actionlint ${ACTIONLINT_VERSION} already installed"
  else
    log "Installing actionlint v${ACTIONLINT_VERSION}…"
    curl --fail --silent --show-error --location \
      "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_${al_arch}.tar.gz" |
      tar -xz -C "${LOCAL_BIN}" actionlint
    chmod +x "${LOCAL_BIN}/actionlint"
  fi
}

lockfile_sha() {
  sha256sum package-lock.json | awk '{print $1}'
}

npm_ci_if_needed() {
  local want have
  want="$(lockfile_sha)"
  if [[ -d node_modules ]] &&
    [[ -x node_modules/.bin/vitest ]] &&
    [[ -x node_modules/.bin/oxlint ]] &&
    [[ -x node_modules/.bin/bun ]] &&
    [[ -f "${LOCK_STAMP}" ]]; then
    have="$(cat "${LOCK_STAMP}")"
    if [[ "$have" == "$want" ]]; then
      log "Skipping npm ci (node_modules matches package-lock.json)"
      return
    fi
  fi
  log "Running npm ci…"
  npm ci
  printf '%s\n' "$want" >"${LOCK_STAMP}"
}

if [[ "${1:-}" == "--tools-only" ]]; then
  ensure_ci_tools
  log "cloud-agent-setup --tools-only done (${LOCAL_BIN})."
  exit 0
fi

ensure_node24
ensure_ci_tools
prefer_node24_on_path
npm_ci_if_needed
log "cloud-agent-setup done. PATH prefers Node 24 and ${LOCAL_BIN}."
