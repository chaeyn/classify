# 0015. Faster typecheck, oxlint, timed shards, affected PR tests

- Status: accepted; timed shards retired (see ADR [0012](../adr/0012-faster-ci-tooling.md), decision 3)
- Issue: #162
- ADR: [0012-faster-ci-tooling](../adr/0012-faster-ci-tooling.md)

## Goal

Cut CI feedback time after the parallel-job split (#155) by speeding typecheck and lint, sharding tests by recorded duration on main/tags, and running only affected tests on pull requests—while keeping `npm run typecheck|lint|test|build` zero-extra-setup for contributors.

## Scope

- Switch typecheck to `bun check` (npm `bun` package).
- Replace ESLint with oxlint (+ Prettier for desktop format check).
- Root Vitest workspace with duration-balanced `--shard`; store `.vitest-timings.json`.
- PR: `vitest --changed` vs merge base plus tests whose import closure or project setup helpers reach changed repository files outside the import graph (spawned processes, files read from disk, dynamic requires, helper calls, and template paths), **and** timed shards (config-wide diffs may still select most tests).
- main + `v*` tags: full suite in three timed shards; refresh timings.
- Cache `node_modules` (includes Bun) and shellcheck/actionlint binaries to cut per-job setup.
- Keep parallel CI jobs + aggregate `check`; run actionlint on the workflow.

## Non-goals

- Migrating format to oxfmt.
- Enabling every pedantic/style/restriction/nursery rule in this change.
- Replacing `tsc` emit for package builds.

## Test plan

- Deliberate type error: `tsc` and `bun check` both report `TS2322`; revert.
- `npm run typecheck`, `lint`, `test`, `build` locally.
- actionlint on `.github/workflows/ci.yml`.
- Record before/after CI wall time in the PR.
