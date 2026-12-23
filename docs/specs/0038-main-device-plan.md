# 0038 plan. Choose the main device and move it

- Status: draft (task list for review)
- Issue: #666
- Related: spec [0038](0038-main-device.md) (the design; section names below point there), #665 and its pull request #676, #678

## Goal

Six issues that build spec 0038, in dependency order. Each one is one agent run of about 90 minutes, one branch, and one pull request. Nothing here is implemented yet.

## Order and dependencies

| # | Title | Side | Depends on |
| --- | --- | --- | --- |
| 1 | `feat(desktop): reach a paired Maru Server over an ssh port forward` | runner, desktop | #676 |
| 2 | `feat(desktop): choose where Maru lives at first run` | desktop | 1 |
| 3 | `feat(server): check and lock a move of the primary` | server, protocol | #678 |
| 4 | `feat(server): carry the data and the sealed secrets to the target` | server, protocol | 3, #676 |
| 5 | `feat(server): hand over to the new primary and keep a way back` | server, protocol, runner | 1, 4 |
| 6 | `feat(desktop): mark the main device and move it from Settings` | desktop | 1, 5 |

- Issues 1 and 3 have no dependency inside this plan and can run at the same time. Issue 2 can run beside issues 3 to 5.
- **#676** must merge before issues 1 and 4. Issue 1 extends its **Change address** form and its `maru-server:move` IPC. Issue 4 needs its relative connector folder, so a restored plugin connector starts under another home directory. Issue 5 rewrites the "Moving the primary" text that #676 adds to spec 0027 §2.9.
- **#678** must merge before issue 3. The check has to tell a Worker that never started from one that runs, and `maru primary` resolves `<device>` with the device-name rules of #678.

## Rules for every issue

- Follow AGENTS.md: run `npm run check` and report the command and the result in the pull request.
- Tests use synthetic hosts, keys, and data only (`test-box`, `example.com`). A test never runs the real `ssh` against a real host. It puts a dummy `ssh` in a temporary folder.
- An issue that changes a contract updates the spec it names in the same pull request.
- A server issue changes nothing under `apps/desktop`. A desktop issue changes nothing under `apps/server`.

## 1. feat(desktop): reach a paired Maru Server over an ssh port forward

**Problem.** The app stores one URL for its paired server. A server on another computer listens on loopback only, so the app reaches it only through a tunnel or a private network that the person set up first.

**Proposal.** Add the reach record and the forward of spec 0038 (The reach record, The ssh port forward).

- `packages/runner`: a forward module beside `sshOptions`. It starts the system `ssh` with the listed options on a free local port, reports the port, restarts with back-off, and stops on request.
- Desktop: the paired-server file becomes version 2 with `reach` and `previous`. A version 1 file is read as an `address` reach. The service starts a forward for an `ssh` reach and dials its local port.
- Settings → Connection: **Change address** offers both reach kinds and checks the new reach with a `hello` before it saves.

**Acceptance criteria.**

- [ ] A version 1 file loads as an `address` reach, and the app connects as before.
- [ ] With an `ssh` reach the app connects through the forward, and reconnects after the `ssh` process is killed.
- [ ] A host that asks for a password fails with the reason from the spec, and nothing is saved.
- [ ] A reach that fails its `hello` is not saved, and the form shows the reason.
- [ ] Live check: in the built app, change a paired local server to an `ssh` reach of a test host and see "Connected". Pass when the Live connection row reads Connected after the app restarts.
- [ ] `npm run ui:audit` covers the form with both kinds, and DESIGN.md describes it.

**Files likely touched.** `packages/runner/src/ssh.ts`, new `packages/runner/src/forward.ts`, `apps/desktop/src/shared/connection.ts`, `apps/desktop/src/main/server/service.ts`, `apps/desktop/src/main/connection/ipc.ts`, `apps/desktop/src/preload/index.ts`, `apps/desktop/src/renderer/assistant/ConnectionSettings.tsx`, `apps/desktop/src/renderer/assistant/fakeConnection.ts`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** #676.

## 2. feat(desktop): choose where Maru lives at first run

**Problem.** The Get started step "Connect Maru Server" sends the person to two settings screens and has no path for an always-on computer that they reach over ssh.

**Proposal.** Replace the step with "Choose where Maru lives" (spec 0038, First run). Three cards, one dialog with the stages Check, Install, Start, and Connect, and the failure handling of the spec. The ssh choice reuses `installClassifyServer` with the ssh target, gets the pairing code over ssh, and saves an `ssh` reach from issue 1.

**Acceptance criteria.**

- [ ] Each choice finishes the step with a fake target, and the step ticks off when the server status is connected.
- [ ] A failed stage shows the reason, **Try again** reruns from that stage, and **Choose another place** returns to the cards.
- [ ] A host that already runs Maru Server is paired with no install and no typed code.
- [ ] The paired-server file is written only after the `hello` succeeds.
- [ ] `npm run build` and `npm run e2e:get-started` pass with "This computer" chosen in the step.
- [ ] `npm run ui:audit` has states for the cards, the ssh check, and a failed stage.
- [ ] Spec 0032 (the step table and open question 3), spec 0022, and DESIGN.md describe the new step.

**Files likely touched.** `apps/desktop/src/renderer/assistant/GetStarted.tsx`, a new dialog component beside it, `apps/desktop/src/main/setup/server-install.ts`, `apps/desktop/src/main/setup/ipc.ts`, `apps/desktop/src/shared/setup.ts`, `scripts/get-started-e2e.mjs`, `scripts/ui-audit.mjs`, `docs/specs/0032-get-started-and-bot-templates.md`, `docs/specs/0022-required-tools-setup.md`, `DESIGN.md`.

**Depends on.** Issue 1.

## 3. feat(server): check and lock a move of the primary

**Problem.** Nothing tells a person whether the main device can move now, and nothing stops a write that would be lost while the data is copied.

**Proposal.** The source half of the move that changes no other machine (spec 0038, The move: the record, Check, Lock).

- `primary.check` with the source blockers and the sign-in table from `agent.list`. The target section is filled by issue 4.
- The record file beside the data directory, the `locked` phase, and the one gate that refuses every method outside the read list. The scheduler, hooks, and `/pair` obey the gate.
- `primary.status`, the passing `move` event, the 30-minute limit, and cancel at restart.
- `maru primary check` and `maru primary status`.

**Acceptance criteria.**

- [ ] One test per source blocker. A Worker that never started does not block.
- [ ] While `locked`, a write method answers `unavailable` with the message from the spec, a read answers, no routine or wake fires, a hook answers 503, and `/pair` is refused.
- [ ] A method that is not on the read list is refused without a change to the gate.
- [ ] A restart while `locked`, and a lock older than 30 minutes, end as `cancelled` with the server unlocked.
- [ ] A bot's turn token cannot call a `primary.*` method.
- [ ] Live check: against a daemon in a temporary `MARU_HOME`, `maru primary check <device>` with a running turn exits 1 and names the turn. Pass when the same command exits 0 after the turn ends.
- [ ] Protocol samples and the settings parity list include the new methods.

**Files likely touched.** new `apps/server/src/primary/` (check, record, gate), `apps/server/src/daemon/serve.ts`, `apps/server/src/daemon/http.ts`, `apps/server/src/routines/scheduler.ts`, new `apps/server/src/cli/primary.ts`, `packages/protocol/src/methods.ts`, `packages/protocol/src/model.ts`.

**Depends on.** #678.

## 4. feat(server): carry the data and the sealed secrets to the target

**Problem.** A backup leaves out `secrets.enc`, and a restore on another machine is three commands by hand on two machines.

**Proposal.** The Carry step and the Secrets section of spec 0038.

- `maru primary prepare` and `maru primary receive`, and the device requests `primary.prepare` and `primary.receive` for a joined target.
- The bundle: the backup archive with `move/manifest.json` and `move/secrets.sealed`, served at `GET /move/<id>/bundle` with a one-time token while the move is `locked`.
- The X25519 exchange, the sealed blob, the signature check for a joined target, and the fallback with `withoutSecrets`.
- Receive: the checks of `maru restore`, the two device row changes, `arrival.json` with the hold, the service install, and the start. The held target uses the gate of issue 3.
- The installer keeps a copy of itself in the server install directory, so the source can send it over ssh to a target that has no Maru yet.
- The target section of `primary.check`.

**Acceptance criteria.**

- [ ] Two daemons in temporary folders: after carry, the target has the same counts of bots, conversations, routines, and skills, its plugin connector starts, and its secrets open under its own key.
- [ ] The target is held: it answers reads and `primary.status`, refuses writes, and fires no routine.
- [ ] A wrong token, a wrong move id, a changed blob, and a target that already holds another main device's data are each refused, and the target's data is unchanged.
- [ ] No secret appears in the archive, a log, an argument list, or a file outside the target's sealed store.
- [ ] A target with no unattended sealing source gets no sealed blob. The check lists the accounts, connections, and hooks by name, and the move needs `withoutSecrets: true`.
- [ ] A second run of prepare or receive ends in the same state as one run.
- [ ] Live check: move a real data directory with one API-key account between two temporary homes with a dummy `ssh`. Pass when `maru account ls` on the target shows the account as usable.

**Files likely touched.** `apps/server/src/primary/` (bundle, prepare, receive, transfer), `apps/server/src/backup/backup.ts`, `apps/server/src/backup/archive.ts`, `apps/server/src/secrets/store.ts`, `apps/server/src/secrets/format.ts`, `apps/server/src/devices/devices.ts`, `apps/server/src/join/requests.ts`, `apps/server/src/daemon/http.ts`, `apps/server/src/cli/primary.ts`, `packages/protocol/src/device-requests.ts`, `scripts/install.sh`.

**Depends on.** Issue 3, #676.

## 5. feat(server): hand over to the new primary and keep a way back

**Problem.** After the data is on the target, the old machine still acts as the main device, other apps and joined devices do not know that anything moved, and there is no way back.

**Proposal.** The Hand over step, the `moved` answer, and Go back of spec 0038.

- `primary.move`, which runs check, lock, carry, and hand over in order, with the commit point and the failure rules.
- `primary.release` and `primary.abandon` on the target.
- `maru primary retire`: the old main device becomes a joined device with the reach in `join.json`. A joined daemon with an `ssh` reach keeps its own forward (the module of issue 1).
- The `moved` hello error from the record's device keys, the `primary.moved` request, and `maru primary follow`.
- `maru primary move`, `maru primary back`, and `maru primary forget`, and the delete of the copy after `keepUntil`.
- Spec 0027: §2.9 (the kinds change and the ids stay, moving the primary), §2.10 (the forward), §3.1 (the files beside the data directory), and the command table.

This is the largest issue. If it passes 90 minutes, land everything up to `maru primary move` first and open a second pull request for `back`, `forget`, and the delete after `keepUntil`.

**Acceptance criteria.**

- [ ] Two daemons in temporary folders: `maru primary move` ends with the target as the primary, the source as a joined device that is connected to it, and every device id unchanged.
- [ ] A test that samples both daemons through the move never sees both accept a write.
- [ ] A failure before the commit point leaves the source as the main device with its data unchanged. A restart after the commit point finishes the move.
- [ ] The old main device answers `moved` with the name and the address to a key that was paired at the move, and refuses an unknown key.
- [ ] A joined device that is online follows an `address` reach by itself. One that is told later follows only after `maru primary follow`.
- [ ] `maru primary back` makes the old main device the primary again with its data and its secrets. `maru primary forget` and the passing of `keepUntil` delete the copy and the old sealing key, and `moved` still answers.
- [ ] `primary.move`, `back`, and `forget` each write an audit row.
- [ ] Live check: on one machine with two temporary homes and a dummy `ssh`, run `maru primary move`, then send a message with `maru` on the target. Pass when the bot replies and `maru device ls` there shows the old main device as joined and online.
- [ ] `npx markdownlint-cli2 --config .markdownlint.jsonc docs/specs/0027-classify-server.md` reports no issue.

**Files likely touched.** `apps/server/src/primary/` (move, retire, moved, back), `apps/server/src/join/daemon.ts`, `apps/server/src/join/link.ts`, `apps/server/src/join/http.ts`, `apps/server/src/join/pair.ts`, `apps/server/src/daemon/websocket.ts`, `apps/server/src/service/install.ts`, `apps/server/src/cli/primary.ts`, `packages/protocol/src/frames.ts`, `packages/protocol/src/methods.ts`, `packages/protocol/src/device-requests.ts`, `docs/specs/0027-classify-server.md`.

**Depends on.** Issues 1 and 4. It also edits the spec text of #676.

## 6. feat(desktop): mark the main device and move it from Settings

**Problem.** Settings → Devices does not say how the app reaches the main device, and the move exists only as a command.

**Proposal.** Settings → Devices of spec 0038.

- The **Main device** pill, the reach line, and **Change**.
- **Make this the main device…** with the four steps: Check with the reach question and the sign-in table, Move from `move` events, Reconnect with `previous` saved, and Confirm with the counts and **Send a test message**.
- The row of the old main device with **Go back** and **Delete copy**. The app runs the command when the old main device is this computer or the ssh host of `previous`, and shows the command otherwise.
- The `moved` banner with **Switch** or **Choose how to reach it**.

**Acceptance criteria.**

- [ ] The first row has the pill and the reach line for both reach kinds.
- [ ] With a fake server, the dialog shows a blocker and keeps **Move** disabled, then completes a move and reconnects with the same device key and no pairing request.
- [ ] The confirmation before **Move** names every account, connection, and hook that will not carry over, and every agent CLI that needs a sign-in on the target.
- [ ] A `moved` error shows the banner. **Switch** saves the address only after a `hello` succeeds, and the app never switches without that press.
- [ ] **Go back** warns that work on the new main device is lost, and shows the command when the app cannot run it.
- [ ] `npm run ui:audit` has states for the Devices rows, each dialog step, and the banner. DESIGN.md describes them.
- [ ] Live check: in the built app against two real daemons in temporary homes, move the main device from Settings and send a test message. Pass when the reply shows in the dialog and the bot list is unchanged.

**Files likely touched.** `apps/desktop/src/renderer/assistant/DevicesSettings.tsx`, a new move dialog beside it, `apps/desktop/src/main/server/devices.ts`, `apps/desktop/src/main/server/devices-ipc.ts`, `apps/desktop/src/main/server/service.ts`, `apps/desktop/src/main/server/client.ts`, `apps/desktop/src/main/server/fake-server.ts`, `apps/desktop/src/preload/index.ts`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Issues 1 and 5.

## Follow-ups that are not in this plan

- Settings → Devices → **Add this computer**, which installs a joined daemon on the app's own computer. The first-run ssh choice leaves this out on purpose (spec 0038, First run).
- The five open questions of spec 0038. The Windows and macOS ones need a real machine.
