# Set up pstack

In this page you install the plugin, pick which models pstack uses, and run your first task. Setup is one command plus a short conversation.

## Install the plugin

This bundle is installed in DeepSeek Harness as `pstack-dsh`. To install it elsewhere, open **Plugins**, choose **Add plugin**, and pick the bundle directory, or install it with the DSH plugin manager. The upstream Cursor (`/add-plugin pstack`) and Claude Code install instructions live on the [upstream repository](https://github.com/cursor/plugins/tree/main/pstack) and do not apply to DSH.

## Pick your models

Run:

```text
/setup-pstack
```

[`/setup-pstack`](../../skills/setup-pstack/SKILL.md) lists the DSH subagent routes available to you, asks for a reasoning budget, shows you each role (code delegates, judgment, the review panels), and asks what you want. Answer the questions. It writes `$DSH_HOME/pstack-models.md`, which the DSH adapter reads in each task.

DSH has no fixed model families to assume. Every role starts at `inherit-parent`, the session's own model. The panel roles repeat `inherit-parent` so the default fan-out survives: three arena runners, two cross-judge seats, and three interrogate reviewers. `large` targets `xhigh` reasoning for any real route you assign, `medium` targets `high`, and `small` targets `medium`. No role targets above `xhigh`. Assign real routes only from what `list_subagent_models` confirms.

You only override what you care about. A role with no line in the file inherits the parent model. To restore that behavior, delete that role's line. A rerun of `/setup-pstack` keeps the role lines you already set and drops lines whose label is not in the current list.

You might be wondering what happens with the session's own model. Set a role to `inherit-parent` or `auto` and the DSH adapter omits `provider`, `model`, and `reasoning_effort`, so the subagent inherits your parent session model. Both values mean the same thing, and neither is a model slug. For a panel role the value is a list, and one subagent runs per entry, so the list length sets the panel size. Setup also configures `swarm workers`, the default route for every `/swarm` worker unless a race names a route for each arm.

## Accept the verification offers, or don't

At the end of setup, `/setup-pstack` looks for a way to prove app behavior in your project, either a `verify-*` skill or an existing harness. If it finds neither, it offers once to generate one with [`/create-verification-skill`](../../skills/create-verification-skill/SKILL.md).

Say yes and it writes `.dsh/skills/verify-<app>/`, a project-local skill that teaches agents to drive your app the way a user does. It proves the skill works once before handing it over. It writes the generated skill to `.dsh/skills/verify-<app>/` for a project skill. Say no and setup moves on. You can run `/create-verification-skill` yourself any time. [Verify and ship](./06-verify-and-ship.md#create-a-project-verification-skill) covers it in depth.

If you're new to pstack, say yes. An agent that can check its own work keeps going until the check passes. An agent that can't hands every result back to you to check by hand. Of everything in this guide, the verification skill pays off the most.

Then setup offers once to generate a formal verification skill with [`/create-formal-verification-skill`](../../skills/create-formal-verification-skill/SKILL.md), unless the project already has one. Tests check the cases someone thought to write. A formal verification skill checks one key property of your code, such as "a job never runs twice at once", in every case within a stated scope. Say yes when your code has concurrency, retries, a state machine, or a parser, where a bug is costly and tests rarely reach the case that breaks. Otherwise say no, and run it later if that changes. [Verify and ship](./06-verify-and-ship.md#prove-a-property-with-a-formal-verification-skill) covers it.

After setup, start a new task. The DSH adapter reads `$DSH_HOME/pstack-models.md` at the start of each task.

## Keep the cost in check

pstack spends extra tokens on subagents and review panels. That's the price of the rigor. To spend fewer:

- Rerun `/setup-pstack` and pick a smaller reasoning budget or cheaper models. A strong model in the main chat with cheaper, faster models in the code roles is a good split.
- Set a role to `auto` or `inherit-parent` so it runs on the chat's own model.
- Shorten a panel list. Each entry runs one subagent.
- Save `/poteto-mode` for work that needs rigor. A small, obvious edit doesn't.

## Run your first task

Pick something real but small, and describe it the way you'd describe it to a colleague:

```text
/poteto-mode add a --json flag to this command. text output stays byte-identical. verify both.
```

Watch the todo list. Its first items are the matched playbook's steps copied in, the Feature playbook for this prompt.

From here you can type normal follow-ups. In DSH, `/poteto-mode` applies to the message that invoked it; type it again for the next task. DSH has no custom mode that keeps the skill in context every turn.

Next: [Route work through `/poteto-mode`](./02-poteto-mode.md).
