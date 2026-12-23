#!/bin/sh
set -eu
export DISPLAY=:1
export QT_ACCESSIBILITY=1
export GTK_MODULES=gail:atk-bridge
export ACCESSIBILITY_ENABLED=1
export SAL_USE_VCLPLUGIN=gtk3
export LANG=C.UTF-8
export XDG_RUNTIME_DIR=/tmp/runtime-desktop
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/.agent-desktop"
chmod 700 "$XDG_RUNTIME_DIR" "$HOME/.agent-desktop"

if ! command -v dbus-launch >/dev/null 2>&1; then
  echo "dbus-launch is missing" >&2
  exit 1
fi
eval "$(dbus-launch --sh-syntax)"

Xvfb :1 -screen 0 1280x800x24 >/tmp/xvfb.log 2>&1 &
xvfb_pid=$!
sleep 0.4
if ! kill -0 "$xvfb_pid" 2>/dev/null; then
  echo "Xvfb failed to start" >&2
  exit 1
fi

if [ -x /usr/libexec/at-spi-bus-launcher ]; then
  /usr/libexec/at-spi-bus-launcher >/tmp/at-spi.log 2>&1 &
elif [ -x /usr/lib/at-spi2-core/at-spi-bus-launcher ]; then
  /usr/lib/at-spi2-core/at-spi-bus-launcher >/tmp/at-spi.log 2>&1 &
else
  echo "at-spi bus launcher is missing" >&2
  exit 1
fi

xfwm4 >/tmp/xfwm.log 2>&1 &
if ! command -v x11vnc >/dev/null 2>&1 || ! command -v websockify >/dev/null 2>&1; then
  echo "vnc proxy is missing" >&2
  exit 1
fi
x11vnc -display :1 -forever -shared -rfbport 5900 -localhost -nopw >/tmp/x11vnc.log 2>&1 &
websockify --web /usr/share/novnc 127.0.0.1:6080 localhost:5900 >/tmp/novnc.log 2>&1 &
if command -v ibus-daemon >/dev/null 2>&1; then
  ibus-daemon -drx >/tmp/ibus.log 2>&1 || echo "ibus did not start" >> /tmp/ibus.log
fi
exec node /opt/maru/tool-server.mjs
