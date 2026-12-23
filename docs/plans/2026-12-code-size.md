# Code size plan, December 2026

Issue #1648 asks to cut the TypeScript in `apps/`, `packages/`, and `workers/` by 2 to 4 times without losing behavior. This plan is step 1 of that issue. It measures where the lines are, lists what can go, and ranks the slices that later PRs will each take on. It changes no code.

All numbers are from commit `7ca46080`. "Lines" means code lines as `scc` counts them: blank lines and comment lines are left out.

## Summary

- The tree has 433,498 lines of TypeScript: 241,802 in product code and 191,696 in tests, test helpers, proofs, and benches.
- `apps/desktop` (209,266) and `apps/server` (204,330) hold 95% of it. The desktop assistant renderer alone holds 94,103.
- Dead code is small. knip finds 215 lines of unused files and 190 exports that nothing reads.
- Exact copy-paste is small. jscpd finds 292 duplicated lines in clones of 15 lines or more.
- The large duplication is structural. Each server method crosses up to five desktop layers, and two hand-written fakes copy the server's behavior.
- The ranked slices below save an estimated 50,000 to 115,000 lines, which is 1.13 to 1.36 times smaller. They do not reach the 2x goal by themselves. See [The gap to 2x](#the-gap-to-2x).

## Lines per package

| Package | Product | Tests | Files |
| --- | ---: | ---: | ---: |
| `apps/desktop` | 124,763 | 84,503 | 1,316 |
| `apps/server` | 103,898 | 100,432 | 1,066 |
| `packages/protocol` | 4,836 | 3,928 | 38 |
| `packages/runner` | 2,804 | 2,497 | 44 |
| `packages/sign-in` | 1,889 | 1,594 | 13 |
| `workers/google-mcp` | 1,682 | 1,372 | 27 |
| `packages/classify-jobs` | 1,048 | 307 | 10 |
| `packages/memory-import` | 830 | 415 | 14 |
| `workers/install` | 141 | 170 | 4 |
| `apps/web` | 155 (JavaScript) | 0 | 1 |

A file counts as a test when its path matches `.test.`, `.test-util`, `/test/`, `/fixtures/`, `/proofs/`, or `/bench/`. The `apps/server` tests include `proofs/` (2,766) and `bench/` (3,522).

## Lines per area

### Desktop

| Area | Product | Tests |
| --- | ---: | ---: |
| `src/renderer/assistant` | 52,793 | 41,310 |
| `src/main/server` | 14,308 | 10,373 |
| `src/shared` (of which `i18n` 6,530) | 17,056 | 6,114 |
| `src/renderer/artifacts` | 8,129 | 3,304 |
| `src/renderer/workspace` | 5,195 | 4,936 |
| `src/renderer/runs` | 3,207 | 1,485 |
| `src/main/documents` | 2,345 | 1,113 |
| `src/main` (all other folders) | 13,069 | 10,505 |
| `src/renderer` (all other folders) | 7,419 | 4,490 |
| `src/preload` | 1,007 | 0 |
| Other files in `apps/desktop` | 182 | 873 |

### Server (`apps/server/src`)

| Area | Product | Tests |
| --- | ---: | ---: |
| `import` | 10,267 | 6,920 |
| `cli` | 10,397 | 3,851 |
| `documents` | 8,497 | 5,510 |
| `providers` | 5,358 | 3,989 |
| `workers` | 4,564 | 6,927 |
| `conversations` | 4,134 | 6,112 |
| `vault` | 3,890 | 2,896 |
| `connectors` | 3,632 | 3,565 |
| `loop` | 3,539 | 4,292 |
| `engines` | 2,564 | 2,498 |
| `join` | 2,847 | 1,727 |
| `desktop` | 2,867 | 1,443 |
| `accounts` | 2,552 | 3,909 |
| 39 smaller folders and `index.ts` | 38,770 | 40,505 |

## Largest files

Product files with more than 1,000 lines:

| Lines | File |
| ---: | --- |
| 3,561 | `apps/desktop/src/main/server/fake-server.ts` (used only by tests) |
| 2,887 | `apps/desktop/src/renderer/assistant/fake.ts` |
| 2,547 | `apps/desktop/src/renderer/assistant/store.ts` |
| 2,086 | `apps/server/src/loop/engine.ts` |
| 1,845 | `apps/server/src/db/schema.ts` |
| 1,623 | `packages/protocol/src/model.ts` |
| 1,463 | `apps/server/src/connectors/connectors.ts` |
| 1,419 | `apps/server/src/providers/agent/pool.ts` |
| 1,404 | `apps/desktop/src/main/server/accounts.ts` |
| 1,376 | `apps/desktop/src/renderer/assistant/Thread.tsx` |
| 1,362 | `packages/protocol/src/methods.ts` |
| 1,307 | `apps/desktop/src/renderer/assistant/timeline.ts` |
| 1,295 | `apps/desktop/src/renderer/assistant/Sidebar.tsx` |
| 1,214 | `apps/desktop/src/main/index.ts` |
| 1,176 | `apps/server/src/import/read.ts` |
| 1,152 | `apps/desktop/src/main/server/assistant.ts` |
| 1,152 | `apps/server/src/tools/run.ts` |
| 1,133 | `apps/desktop/src/renderer/assistant/SubscriptionsSettings.tsx` |
| 1,126 | `apps/desktop/src/renderer/assistant/DevicesSettings.tsx` |
| 1,077 | `apps/server/src/workers/launch.ts` |
| 1,070 | `apps/desktop/src/shared/subscriptions.ts` |
| 1,021 | `apps/desktop/src/renderer/workspace/workspaceStore.ts` |

96 product files have more than 500 lines and hold 83,208 lines between them. The largest test files are `Thread.test.tsx` (2,608), `packages/protocol/src/test/samples.ts` (2,413), `store.test.ts` (1,862), `plugins/icloud.test.ts` (1,833), and `timeline.test.ts` (1,827).

Large files are a symptom. Splitting a file saves no lines, so no slice splits files for its own sake.

## Duplicated logic

### One server call crosses five desktop layers

A typical feature, such as the bot's SOUL file, has these parts:

1. `src/shared/soul.ts` declares the IPC channel names, the `SoulApi` type, and its result type.
2. `src/main/server/soul.ts` calls the server method.
3. `src/main/server/soul-ipc.ts` checks the sender and the arguments, then registers `ipcMain.handle` for each channel.
4. `src/preload/index.ts` bridges each channel to `window`.
5. `src/renderer/assistant/soulClient.ts` calls the bridge, and holds fake data for fake mode.

Sizes of these layers across the app:

| Layer | Files | Product lines | Test lines |
| --- | ---: | ---: | ---: |
| `src/main/server/*.ts` wrappers (not IPC, not fakes) | 40 | 9,293 | 10,373 (whole folder) |
| `src/main/**/*ipc*.ts` | 46 | 4,944 | 2,545 |
| `src/preload` (240 `ipcRenderer.invoke` calls) | 6 | 1,007 | 0 |
| `src/shared/*.ts` (channels, API types, parsers) | 92 | 10,526 | 6,114 |

### Two fakes copy the server

- `src/main/server/fake-server.ts` (3,561 lines) is a second WebSocket server that speaks the protocol. Only tests use it: 40 test files import it.
- Fake mode (`?fake=1` and `?fake=demo`) uses 17 `src/renderer/assistant/fake*.ts` files (6,545 lines), plus `isFake` or `isDemo` branches in 25 other renderer files. `npm run ui:audit` and the demo depend on fake mode.
- `src/main/documents/fake-documents.ts` and `src/main/server/fake-provider.ts` add 579 lines.

The server already has a fake model provider (`apps/server/src/providers/agent/fake-agent.ts`, 636 lines). The real server, started on a temporary folder with that provider, could stand in for both fakes.

### Protocol types declared again

- `apps/desktop/src` exports 22 type names that `packages/protocol` also exports, for example `Agent`, `Message`, `Routine`, `Run`, `RunCard`, `PermissionMode`, `VaultStatus`, and `VoiceStatus`.
- `apps/server/src` exports 7, for example `PermissionMode`, `SignInPhase`, `Turn`, and `VaultStatus`.
- `apps/desktop/src/shared/jobs.ts` and `packages/classify-jobs` keep `Worker*` and `Job*` names as aliases of each other. knip reports 15 such alias pairs.

### Helpers copied between server and desktop

35 exported function names exist in both `apps/server/src` and `apps/desktop/src`. Spot checks show copies, for example:

- `encodeBase64Url` and `decodeBase64Url` in `apps/desktop/src/main/documents/bytes.ts` and `apps/server/src/documents/bytes.ts`.
- `applyTextDiff` in `apps/desktop/src/shared/text-revert.ts` and `apps/server/src/documents/text-diff.ts`.
- `stableJson` in `apps/desktop/src/renderer/artifacts/collections/yjson.ts` and `apps/server/src/documents/derive-props.ts`.
- `matchesAllowlist` in `apps/desktop/src/main/import/allow.ts` and `apps/server/src/import/agents/registry.ts`.
- Six `redact` variants across the two apps.

## Dead code

knip 5 ran with entry points set for the Electron main process, preload, renderer, the server CLI, and the voice worker threads. Without entry points it reports 88 unused files, and nearly all of them are false positives.

- **Unused files:** 215 lines. The main one is `apps/desktop/src/renderer/assistant/SubscriptionsRail.tsx` (183 lines). Others are small barrel files.
- **Unused exports:** 711 values and 720 types in `apps/` and `packages/`. 190 of them appear only in their own declaration, so nothing reads them. The other 1,241 are used inside their own file and only need `export` removed.
- `apps/server/src/import/fixture.ts` (395 lines) and `sqlite-fixture.ts` sit in product folders, but only tests use them.

## Migration code

No migration carries a removal version or date, so none of it is "past its removal version" by a written rule. Each piece moves old local data once:

| Code | Lines | Added |
| --- | ---: | --- |
| `renderer/assistant/legacyTeams.ts` (teams from `localStorage` to the server) | 61 | 2026-12-02 |
| `renderer/assistant/legacyQueue.ts` (queued messages from `localStorage`) | 58 | 2026-11-30 |
| `renderer/assistant/migratedStorage.ts` and old keys in `hiddenBots.ts`, `pinnedBots.ts`, `botOrder.ts` | about 30 | 2026-12-02 |
| `main/identity.ts`, `main/connection/settings-files.ts` (old Gateway file names) | 66 | 2026-11-24 |
| `main/server/media-cache-dir.ts` (`removeLegacyMediaCache`) | 22 | |
| `shared/bot-appearance.ts` old avatar ids and colors | about 50 | |
| `main/bot-appearance/store.ts` and `runs-settings.json` moves in `main/index.ts` | about 15 | |
| `server/src/db/database.ts` `reconcileLegacyChatGptVersion` | about 50 | |
| `server/src/plugins/migrate-google.ts` | 176 | 2026-11-25 |

The total is about 530 lines. `release-floor.json` sets `minSupported` to `0.1.0-beta.1`, so an install that has not run these moves yet can still update today.

## Features with no users

Maru has no usage telemetry, so this plan cannot measure which features have no users. The owner decides. These are the largest optional features, with their sizes:

| Feature | Product | Tests |
| --- | ---: | ---: |
| Import from OpenClaw and other agents (`server/src/import`, `desktop/src/main/import`) | 10,934 | 7,434 |
| Voice (`server/src/voice`, `desktop/src/renderer/voice`) | 3,567 | 2,513 |
| iCloud (files with `icloud` in their path under `apps/`) | 1,355 | 2,922 |
| Discord profile status (`desktop/src/main/discord`) | 631 | 551 |
| Sign-in for many agent CLIs (`server/src/accounts/*-login.ts`, `*-auth.ts`) | 804 | 1,743 |

## Ranked slices

Each slice is one PR. Each PR runs the full test suite and states the line count before and after with the command in [Reproduce the numbers](#reproduce-the-numbers). Savings count product and test lines. "Measured" means that the number comes from the tools above. "Estimate" means a judgment from the measured size of the code that the slice replaces.

The rank weighs savings against risk. The order also puts removal first, so later slices start from a smaller base.

| Rank | Slice | Saves | Risk | Needs first |
| ---: | --- | --- | --- | --- |
| 1 | S1. Dead code and knip in `npm run check` | 1,000 to 2,000 (measured 215 file lines and 190 declarations, plus their tests) | Low | Nothing |
| 2 | S2. One copy of each shared helper and protocol type | 1,500 to 3,000 (estimate) | Low | Nothing |
| 3 | S3. Real server in place of `fake-server.ts` in desktop tests | 3,500 to 5,000 (measured 3,561, plus test setup) | Medium | S1 |
| 4 | S4. One generic desktop call bridge | 15,000 to 25,000 (estimate from 25,770 product and 19,032 test lines in the four layers) | High | ADR, S3 |
| 5 | S5. Fake mode served by the real server | 5,000 to 7,000 (measured 7,124 fake lines, plus 25 files of branches) | Medium | S3, S4 |
| 6 | S6. CLI commands generated from the protocol method table | 4,000 to 6,000 (estimate from 14,248 lines in `server/src/cli`) | Medium | Spec |
| 7 | S7. Tests rewritten per behavior after S4 to S6 | 20,000 to 40,000 (estimate) | Medium | S4 to S6 |
| 8 | S8. Expired migrations and a removal-date rule | 500 to 800 (measured about 530, plus tests) | Low, after a decision | Owner sets the cutoff |
| 9 | S9. Features the owner retires | 0 to 30,000 (measured sizes above) | Product risk | Owner decision |

### S1. Dead code and knip in `npm run check`

Add a `knip.jsonc` at the root with the entry points listed in [Dead code](#dead-code), and add knip to the `static` group of `scripts/check.mjs`. Delete the unused files and the 190 unread exports. Remove `export` from the 1,241 exports used only in their own file. Move `import/fixture.ts` and `sqlite-fixture.ts` next to their tests. The knip step then blocks new dead code, which is step 3 of the issue.

Risk is low. A false positive fails typecheck or the build, not a user.

### S2. One copy of each shared helper and protocol type

Delete the 22 desktop and 7 server re-declarations of protocol types and import them from `@chaeyn/classify-protocol`. Drop the `Worker*` and `Job*` alias pairs, keeping one name. Move each copied helper (the byte encoders, `applyTextDiff`, `stableJson`, `matchesAllowlist`, and the `redact` family) into `packages/protocol` or into the one app that needs it, and delete the other copy and its tests. A new shared package would be a dependency change and would need an ADR, so the default target is `packages/protocol`.

Risk is low. Types that drifted apart cause compile errors, and each one is fixed where it fails.

### S3. Real server in place of `fake-server.ts` in desktop tests

Add one test helper that starts the built `apps/server` daemon on a temporary folder with the fake model provider. Move the 40 test files that import `fake-server.ts` to it, one folder per commit. Delete `fake-server.ts`. Desktop tests then check against the server that ships, so a protocol change can no longer pass against an outdated fake.

Risk is medium. Tests get slower, and the speed must stay within the CI budget. Measure the test time before and after.

### S4. One generic desktop call bridge

Replace the per-feature channel, wrapper, IPC, preload, and client files with one typed bridge. The renderer calls `server.call(method, params)`. The main process checks the sender and parses `params` with the protocol schema of that method. It then sends the call over the connection it already holds, so device keys stay in the main process. Native features (browser panes, windows, files, the updater) keep their own IPC.

This changes the security boundary between the renderer and the main process, so it needs an ADR. It is the largest single saving. Migrate one feature folder per commit, and delete each old layer in the same commit.

Risk is high. A wrong sender check or a missing parse opens server methods to a page. Each commit keeps the existing IPC security tests passing against the new bridge.

### S5. Fake mode served by the real server

Give fake mode and demo mode a seed for the real server, built from the data in `fake*.ts`. Then delete the 17 fake files and the `isFake` and `isDemo` branches. `npm run ui:audit` must show the same screens before and after.

Risk is medium. The audit compares many screens, and a seed that misses a state hides a screen from review.

### S6. CLI commands generated from the protocol method table

`server/src/cli` writes a parser, help text, and output format per command. Generate the parser and the help from the protocol method table, and keep hand-written code only for commands with local work (sign-in, import, `serve`). Write a spec first. Skills and bots call these commands, so the spec must list every command and its output that a skill reads.

Risk is medium. The CLI output is an interface for skills and bots.

### S7. Tests rewritten per behavior

After S4 to S6, many tests check layers that no longer exist. Rewrite the remaining tests per behavior that a user or a peer can see, and merge tests that check the same behavior at different layers. Start with the largest test files listed above.

Risk is medium. Each PR shows which behaviors its tests cover before and after.

### S8. Expired migrations and a removal-date rule

The owner sets a cutoff, for example "installs older than the release of 2026-12-07 must reinstall". Delete the migration code from before the cutoff and raise `minSupported` to match. Add a rule that each new migration names its removal date in its spec.

Risk is low after the owner sets the cutoff. Without one, deleting a migration loses data on an install that has not run it.

### S9. Features the owner retires

The owner picks features from [Features with no users](#features-with-no-users) to retire. Each retired feature gets its own PR, which removes the feature from `docs/PRODUCT.md` and its spec.

## The gap to 2x

The 2x goal means removing about 217,000 lines. Slices S1 to S9 remove an estimated 50,000 to 115,000. The rest of the code is the product's own logic: the assistant renderer (94,103 lines with tests) and the server folders that do the work (198,022 lines with tests). Reaching 2x means rewriting areas such as `store.ts`, `timeline.ts`, and `Thread.tsx` on the protocol types directly, after S4 removes the layers in between. This plan does not estimate that rewrite. Measure again after S4 and decide then.

## Reproduce the numbers

Line counts use `scc` 3.5.0 from its GitHub release, run from the repository root:

```sh
scc --no-cocomo -i ts,tsx,mjs,js --by-file --format csv \
  --exclude-dir node_modules,dist,out,build,.vite \
  apps packages workers scripts > files.csv
```

Sum column 5 (`Code`) per path prefix, and treat a path as a test when it matches the patterns in [Lines per package](#lines-per-package).

Duplicates use jscpd 4:

```sh
npx -y jscpd@4 --silent --min-lines 15 --min-tokens 120 --format typescript,tsx \
  --ignore "**/node_modules/**,**/dist/**,**/out/**,**/*.test.ts,**/*.test.tsx,**/test/**" \
  --reporters json --output jscpd apps packages workers
```

Dead code uses knip 5 with a config that sets the entry points:

```jsonc
{
  "workspaces": {
    "apps/desktop": {
      "entry": ["src/main/index.ts", "src/preload/*.ts", "src/renderer/src/main.tsx", "src/renderer/artifacts/boot.ts", "src/main/cleanup/cli.ts", "electron.vite.config.ts", "scripts/*.{cjs,mjs}", "src/**/*.test.{ts,tsx}"],
      "project": ["src/**/*.{ts,tsx}"]
    },
    "apps/server": {
      "entry": ["src/cli/bin.ts", "src/voice/*-worker.ts", "src/providers/agent/mcp-stdio.ts", "src/**/*.test.ts", "proofs/**/*.ts", "bench/**/*.{ts,mjs}"],
      "project": ["src/**/*.ts"]
    }
  }
}
```

```sh
npx -y knip@5 --config knip.jsonc --reporter json --no-progress > knip.json
```

An export is unread when its name appears only once in its own file and knip reports it as unused.
