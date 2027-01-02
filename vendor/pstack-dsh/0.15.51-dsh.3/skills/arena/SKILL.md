---
name: arena
description: "Spawn N parallel candidates at the same task, pick a base, graft the strongest parts of the losers into it. Use for /arena, 'arena this', 'throw it in the arena', or when one attempt at a non-trivial artifact would lock in the wrong shape."
disable-model-invocation: true
---

# Arena

Open a todolist with one entry per phase (Frame, Fan out, Cross-judge, Pick, Graft, Verify) before launching anything.

## Phase A: Frame

Every candidate gets the same prompt, so the prompt is the contract.

1. State the artifact each candidate is producing.
2. Derive the rubric, 3-6 concrete gradeable criteria for what success looks like on *this* task. It is the picker's tool in Phase D. Candidates only see the task.
3. Pick the runners from the `arena runners` line in `$DSH_HOME/pstack-models.md`. Setup defaults that line to three `inherit-parent` entries so the default fan-out survives; each entry runs one candidate. An `inherit-parent` or `auto` entry is the parent model, so omit `provider`, `model`, and `reasoning_effort` and spawn a plain `subagent` (no poteto-agent role prompt). A real entry is `<provider> <model> <effort>`; pass its three tokens as `provider`, `model`, and `reasoning_effort`, using only routes and efforts confirmed by `list_subagent_models`. Never pass a Cursor model slug. A route's vendor family comes from the provider or model name; if you cannot tell two routes apart, say the vendor check did not run. If a call rejects a route or effort, move to the next entry, drop a seat only when nothing can fill it, keep at least two runners when possible, and say so. Spawn more for multiple design directions, and repeat one route when the work is generation-bound, not judgment-sensitive. Pick each subagent's reasoning level per the Subagents section of the **poteto-mode** skill.
4. Give each candidate its own output location (a git worktree where possible, otherwise `/tmp/arena-<slug>/candidate-<n>/`), per the **separate-before-serializing-shared-state** principle skill.

## Phase B: Fan out

Spawn all N subagents in one assistant message with the `subagent` tool. Each gets the task, the path to the shared grounding, its own output path, and instructions to produce the artifact and a short rationale naming the alternatives it considered and what it rejected. Children run in the background; collect them with `wait_agent`.

If a candidate produces no output, proceed with N-1 and note the dropout.

## Phase C: Cross-judge

After all Phase B candidates complete, spawn one read-only judge subagent, instructed not to edit files, from the `arena cross-judge pool` line in `$DSH_HOME/pstack-models.md`. Setup defaults that line to two `inherit-parent` entries. When the environment confirms a route from another vendor than the parent's, prefer it. An `auto` or `inherit-parent` entry is the parent model. If only the parent route is available, run the judge on it and say that the vendor check did not run. Enter the judge as `<provider> <model> <effort>` tokens only when confirmed by `list_subagent_models`; never pass Cursor slugs. If a call rejects a route or effort, move to the next entry, or skip the judge, and say so. While you read in Phase D, the judge scores each candidate, by path label, on each rubric criterion and recommends a base.

## Phase D: Pick a base

Read every candidate end to end before picking. Score each against the rubric criterion by criterion, not on holistic feel, and compare with the cross-judge when Phase C ran one. Agreement on the base confirms the pick. Disagreement means one of you is biased or the rubric was ambiguous. Read both rationales before deciding.

Pick the base a future maintainer can extend most easily without breaking invariants. When two feel tied, prefer the cleaner boundary or smaller API, per the Laziness Protocol.

## Phase E: Graft

Walk each losing candidate once more for what is worth porting into the base, usually one or two things per candidate, not most of it. Fold each graft in by hand, per the **redesign-from-first-principles** principle skill, so the result stays coherent under one mental model. Don't paste mechanically.

If the candidates converge on one shape, that is strong agreement. Note it and ship the consensus shape. No graft is needed. If they wildly diverge, Phase A was under-specified. Reframe and re-run rather than averaging the divergence.

## Phase F: Verify

Verify the synthesized artifact like any other output, per the **prove-it-works** principle skill. If verification finds a problem the arena missed, either Phase A was wrong (re-frame and re-run) or a candidate caught it and you missed the graft (go back to Phase E). Don't paper over it.

## Outputs

One synthesized artifact, with a short synthesis note alongside naming the base and why, the cross-judge's verdict or that Phase C skipped the judge, each graft with its source candidate, what was rejected and why, any convergence or dropouts, and the verification result.
