# 0017. A Linux desktop runs in Docker on a device

- Status: accepted
- Date: 2026-11-25

## Context

Bots need a full Linux desktop, not only a browser. The desktop has to stay off the host filesystem, and the user has to watch it and take over through the daemon they already use. Spec [0045](../specs/0045-linux-computer-use.md) is the design. Issue #849.

Running a desktop on the host would mix bot actions with the user's session. Publishing noVNC on a public interface would expose that session. agent-desktop 1.3.0 can start a macOS sandbox VM. That does not provide the Ubuntu desktop this issue asks for.

## Decision

1. **One container per bot, on the device the user picks.** The image is built from `images/classify-desktop` (Ubuntu 24.04, Xvfb, XFCE, x11vnc, noVNC). The daemon starts and stops it with Docker. Home is a named volume. Idle stop keeps the volume.
2. **The container is not a peer of the host.** No Docker socket, no `--privileged`, no host mount except the home volume and the bot share folder. Ports publish on `127.0.0.1` only. The daemon proxies noVNC over the existing server connection.
3. **agent-desktop is the default action layer inside the image**, pinned to 1.3.1. It is not an npm dependency of this repository. Coordinate tools are a fallback and run in the container. Typed text crosses the host boundary on stdin.
4. **The bot reaches the desktop through an MCP connector** (`maru desktop mcp`), with the same approval path as other connector tools. Outbound send, pay, delete, and post from that connector stop for approval.

## Consequences

- A device that runs desktops needs Docker. A machine without Docker can still run the daemon. `desktop.start` fails with `unavailable` until Docker can start the container.
- Image builds are a separate workflow (amd64 and arm64), not part of `npm run check`.
- Snapshots stay text. Fallback screenshots are media objects and follow media retention.
- Ideas were read from the projects listed in `docs/PROVENANCE.md`. No code from those projects is copied.
