#!/bin/sh
set -eu
export ACCESSIBILITY_ENABLED=1
browser=""
if [ -x /usr/bin/chromium ] && ! grep -qi snap /usr/bin/chromium; then
  browser=/usr/bin/chromium
elif [ -x /usr/bin/google-chrome ]; then
  browser=/usr/bin/google-chrome
elif command -v chromium >/dev/null 2>&1; then
  browser=$(command -v chromium)
else
  echo "chromium binary is missing" >&2
  exit 1
fi
exec "$browser" --force-renderer-accessibility --no-sandbox "$@"
