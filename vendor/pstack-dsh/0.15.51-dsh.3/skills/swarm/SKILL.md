---
name: swarm
description: "Fan out N parallel workers, drain them, and return one report. Use for /swarm, 'swarm this', or parallel coverage, races, gauntlets, and exploration."
disable-model-invocation: true
---

# Swarm

## Start

Open a todolist with one entry per phase before launching anything.

1. Frame
2. Fan out
3. Aggregate
4. Report

## Phase A: Frame

1. State the done predicate and the artifact or report the swarm must return.
2. Choose the shape. Partition into slices, race N workers on identical briefs, or mix both. For a race or mixed shape, declare `first pass`, `rank all`, or `best-of` before spawning.
3. Pick the worker route from the `swarm workers` line in `$DSH_HOME/pstack-models.md`. If the file or that line is missing, or it says `inherit-parent` or `auto`, omit `provider`, `model`, and `reasoning_effort` so workers run on the parent model. A real entry is `<provider> <model> <effort>`; pass its three tokens as `provider`, `model`, and `reasoning_effort`. Use only routes and efforts confirmed by `list_subagent_models`. Never pass a Cursor model slug. For a model race, name each arm's route up front, or say every arm inherits the parent. Pick each subagent's reasoning level for the job, per the Subagents section of the **poteto-mode** skill.
4. Give each worker its own writable output when it writes. When workers need isolation from each other, or must start from a non-default pushed branch, the parent first creates a git worktree per worker: `git worktree add <absolute-path> -b <branch> <base>` from `bash`, and names that absolute path in the brief. A worker runs commands with that path as `workdir` and uses absolute paths under it for file tools. Never let two writers share one checkout. When workers verify or measure commits, each brief names the exact SHAs. A measurement brief also names the method (sample count, what one sample is, order). The worker records both in its result.

## Phase B: Fan out

Spawn all N workers in one assistant message with the `subagent` tool. A plain subagent (no poteto-agent role prompt) is what upstream calls `generalPurpose`. Each child starts in the caller's workspace and runs in the background; it returns its name immediately and notifies you when it finishes. Collect each result with `wait_agent`. A worker that needs the poteto-agent style gets the kickoff shape in `docs/harness/dsh.md`.

Every brief stands alone. Include the goal, scope, exact slice or race arm, worktree path when it has one, how to verify, and what to report. Reports use `PASS`, `ISSUES`, or `BLOCKED` with evidence. A worker that can prove a defect reports `ISSUES` and lists every issue it can prove, not only the first.

If a worker drops out, proceed with N-1 and note it.

## Phase C: Aggregate

Read the terminal results. Drop a result that does not record the SHAs and method its brief names, and respawn that worker once. After a second miss, record a gap. A gap does not count as a pass. For coverage, every required slice needs a result. For a race, apply the selection rule declared up front. Use first pass, rank all, or best-of. Do not paste raw worker dumps.

## Phase D: Report

Return one consolidated in-chat report with a result table, issue one-liners, gaps or dropouts, and the race rule when used.
