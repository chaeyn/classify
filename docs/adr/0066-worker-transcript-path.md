# 0066. Persist a Worker's transcript path for settle-time usage

- Status: accepted
- Date: 2026-12-25
- Issue: #2525
- Related: spec [0120](../specs/0120-worker-usage-cost.md)

## Context

A Worker's transcript follower finds the CLI transcript once, then remembers its path in a `WeakMap` keyed by the database connection. When a Worker settles, `reportWorkerUsage` reads that path to record its usage. After a server restart the map is empty, so the settle-time report returns early and the Worker's usage is lost.

## Decision

1. **A column on the Worker row.** Migration 102, named `worker_transcript_path`, adds a nullable `transcript_path TEXT` column to `workers`.
2. **Written when the path changes.** `rememberTranscriptPath` stores a per-connection cache of the last path it wrote. It updates the column only when the path differs from the cached one, so transcript ticks that follow the same file do not write the database.
3. **Cleared when the follower forgets.** `forgetTranscript` stores `NULL` as before.
4. **Read through the database.** A connection with no cached entry reads the column, so a settling Worker finds the transcript followed before the restart.

## Alternatives

- **Derive the path from the run folder at settle time.** This needs the launch environment and an asynchronous transcript scan, and can pick the wrong file when one worktree holds several sessions.
- **Keep the path only in memory.** The path is lost on every server restart, which is the bug.

## Consequences

- Settle-time usage reporting works after a restart for a Worker whose transcript was followed.
- One nullable column is added to `workers`. The protocol `Worker` shape does not change.
- The remote SSH transcript path is stored as the remote path; settle-time reporting reads local files only, as before.
