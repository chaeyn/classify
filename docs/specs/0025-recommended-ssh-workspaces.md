# 0025. Recommended SSH workspaces

- Status: accepted (with first implementation)
- Milestone: M2 Desktop workspace
- Issue: #314
- Related: spec 0005 (background runs), spec 0013 (workspace shell), spec 0021 (Workers), spec 0027 (Maru Server, §2.7·§2.9), DESIGN.md (Workspaces settings)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.

## Goal

Terminals, Worker terminals, and file panes work across the machines a user already has: this computer, the main device, and other devices paired with Maru Server. Maru suggests those machines as ssh locations instead of waiting for the user to find Settings → Workspaces and type the right host and runs folder.

## Problem

Maru reaches another machine only through a Workspaces location (`ssh:<host>`). A Worker started by a bot runs its tmux on the device it was placed on (spec 0027 §2.12) and registers a run under `runs/` in that device's data directory (`skills/jobs`). From a second device, such as a laptop whose primary is a home server:

- a device that is not a location yet cannot show the Worker's terminal, so Take control only shows `tmux attach -t …`;
- a hand-added host used to default to a different runs folder than the one Maru Server writes to (`~/.maru/runs`), so the Worker's run was not listed there either. The ssh default now matches.

The primary and each joined device are locations as soon as they are registered, with no ssh set-up (spec 0027 §2.7). For a machine that is only reachable over ssh, ssh is the way in; Maru Server has no transport that streams another machine's tty outside a registered device. The fix is a good default, not a new transport.

## User stories

- Maru on a laptop is connected to a primary on another machine. Settings → Workspaces shows "Add server-box as an SSH workspace" with the host and runs folder filled in. One click tests the login and adds it. The Worker pane's terminal view now works.
- The same card shows in an empty Runs list and under a Worker pane that can only offer `tmux attach`.
- The test fails because no key is loaded: the card says the host refused the key and how to fix it (ssh-add or IdentityFile), and still offers "Add anyway".
- The host key is unknown: the card says to run `ssh <host>` once in a terminal and accept it. Maru never accepts host keys for the user.
- The user does not want a suggestion: "Not now" hides it on this device.

## Scope / non-goals

- In: candidate detection, recommendation card, connection test, one-click add, wording of ssh failures.
- Out: storing keys or passwords, editing `~/.ssh/config` or `known_hosts`, accepting host keys, any server-side change, auto-adding without a click.

## Design

### Candidates (main process, `apps/desktop/src/main/runs/candidates.ts`)

`workspaceCandidates({ primaryUrl, devices, hostname, settings })` is pure:

1. **This computer** is always the `local` location. It is never a candidate.
2. **Primary host.** The hostname of the paired primary's URL, unless it is loopback (`localhost`, `127.*`, `::1`, `0.0.0.0`), this computer's name, or an IPv6 literal (not a valid location host).
3. **Paired devices** from `device.list` (spec 0027 §2.4; when the call fails the primary host is still suggested). A device is skipped when it is this computer (same name rule as the device status row), a phone or tablet (a client device, not a work device), or reports a loopback address (it is the primary). The host is the device's address when ssh can use it, else its name as a slug, with `.local` for a Mac.
4. Hosts already listed (ignoring `user@` and case) and duplicates are dropped.

Every candidate is prefilled with `{ host, session: 'maru', root: '~/.maru/runs' }`, the `runs/` folder of the default data directory (spec 0027 §2.7, §3.1), which is where Workers register runs by default, so a Worker's terminal is listed at that location.

### Connection test

`testSshHost` runs one `ssh` with Maru's usual options (`BatchMode=yes`, `ConnectTimeout`, the shared ControlMaster socket) and asks the login shell whether tmux is on its PATH. It returns `{ ok: true, tmux }` or `{ ok: false, problem, reason }` where `problem` is one of `no-key`, `host-key-unknown`, `host-key-changed`, `unknown-host`, `unreachable`, `timeout`, `no-ssh`, `other`. The same classifier now backs `describeSshFailure`, which also fixes a changed host key being reported as unknown.

Shared SSH connections pass the hashed socket path via `-S`, preserving spaces and escaping literal percent signs. Maru connects without reusing a socket if the path exceeds 80 bytes or contains an SSH environment-variable expression.

IPC: `runs:candidates` and `runs:test-host` (`RunsApi.candidates()`, `RunsApi.testHost(host)`). The host goes through `isSshHost`, so nothing ssh could read as an option reaches it.

### UI (`WorkspaceRecommendations`)

One card per candidate: title "Add <label> as an SSH workspace", where Maru found it, the runs folder, an editable host field (add `user@` if needed), **Add** (test, then save on success), **Test connection**, **Not now**. A failed test shows the reason, a fix hint, and turns Add into **Add anyway**. tmux missing is reported but does not block adding.

Shown in:

- Settings → Workspaces, above "This computer" (adding saves the form with the new host);
- the empty Runs list ("Add a machine");
- the Worker pane under the "Add <where> as a location…" hint.

"Not now" is kept in `localStorage` (per device, best effort).

## Security & approvals

- No secret is read, stored, or sent. ssh uses the user's own config, agent, and `known_hosts`; BatchMode makes a login that would prompt fail instead.
- Adding a location only writes the existing non-secret `workspaces.json`.
- Host keys are never accepted automatically.

## Test plan

- `candidates.test.ts`: primary host from URL (remote, loopback, this computer, IPv6, junk); devices by address and name, skipping this computer, unpaired, phones, loopback devices, existing and duplicate hosts; `testSshHost` success, tmux missing, each failure kind, timeout, missing ssh, and an option-like host that never reaches ssh; IPC lists the primary host when `device.list` is refused.
- `WorkspaceRecommendations.test.tsx`: test-then-add saves the prefilled host and the card goes away; no-key shows the ssh-add hint and Add anyway; unknown host key names the edited host; tmux missing; invalid host disables Add; Not now persists.
- `WorkspacesSettings.test.tsx`: one-click add from Settings saves the form with the host.
- Real macOS app: connect to a primary on another machine, add the suggested host, open a Worker's terminal view.

## Open questions

1. Whether a device's reported address is stable enough to suggest (a tailnet name is better than a NAT or loopback address).
2. Whether the runs folder of another device should be read from the server (for a custom runs root) instead of assumed.
