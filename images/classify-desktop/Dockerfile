FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    DISPLAY=:1 \
    QT_ACCESSIBILITY=1 \
    GTK_MODULES=gail:atk-bridge \
    ACCESSIBILITY_ENABLED=1 \
    SAL_USE_VCLPLUGIN=gtk3

RUN if [ -f /etc/apt/sources.list.d/ubuntu.sources ]; then \
      sed -i 's/^Components: main$/Components: main universe/' /etc/apt/sources.list.d/ubuntu.sources; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      xvfb \
      x11vnc \
      novnc \
      python3-websockify \
      xfce4 \
      xfwm4 \
      thunar \
      dbus-x11 \
      at-spi2-core \
      xdotool \
      imagemagick \
      libreoffice-writer \
      libreoffice-gtk3 \
      fonts-noto-cjk \
      ibus \
      ibus-hangul \
      chromium \
    && rm -rf /var/lib/apt/lists/* \
    && bin="$(command -v chromium)" \
    && test -n "$bin" \
    && if grep -qi snap "$bin"; then echo "chromium is a snap stub"; exit 1; fi

ARG TARGETARCH
ARG NODE_VERSION=22.21.0
RUN case "$TARGETARCH" in \
      amd64) NODE_ARCH=x64 ;; \
      arm64) NODE_ARCH=arm64 ;; \
      *) echo "unsupported architecture"; exit 1 ;; \
    esac \
    && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz" \
      | tar -xz -C /usr/local --strip-components=1 \
    && npm install -g agent-desktop@1.3.1

RUN useradd --create-home --shell /bin/bash desktop \
    && mkdir -p /opt/maru /home/desktop/.agent-desktop \
    && chown -R desktop:desktop /home/desktop /opt/maru \
    && chmod 700 /home/desktop/.agent-desktop

COPY entrypoint.sh tool-server.mjs desktop-call.mjs coverage.mjs chromium-launch.sh /opt/maru/
RUN chmod 755 /opt/maru/entrypoint.sh /opt/maru/chromium-launch.sh /opt/maru/desktop-call.mjs /opt/maru/tool-server.mjs /opt/maru/coverage.mjs \
    && ln -sf /opt/maru/chromium-launch.sh /usr/local/bin/chromium

USER desktop
WORKDIR /home/desktop
EXPOSE 6080
ENTRYPOINT ["/opt/maru/entrypoint.sh"]
