---
name: create-skill
description: Author or update a DeepSeek Harness skill (SKILL.md) for a project or the current user. Use when the user asks to create a skill, turn a repeatable workflow into a skill, or edit an existing skill.
---

# Create a skill (DeepSeek Harness)

A DSH skill is a Markdown instruction file with YAML frontmatter that an agent loads on demand. The user invokes it in the composer with `/<name>`. When it is model-invocable, the model can also load it through the `skill` tool. This is the DSH replacement for Cursor's built-in `create-skill`; it is bundled with the pstack port.

## Where skills live

- Project: `<projectRoot>/.dsh/skills/<name>/SKILL.md`. `<projectRoot>` is the nearest ancestor with `.git`, or the current directory. The shared `.agents/skills/<name>/SKILL.md` root is scanned at lower priority.
- User: `$DSH_HOME/skills/<name>/SKILL.md`. `~/.agents/skills/<name>/SKILL.md` is scanned at lower priority.
- Discovery is exactly one level below a scan root: `<root>/<name>/SKILL.md` or a flat `<root>/<name>.md`. Nested `**/SKILL.md` and category subdirectories are not discovered. `<name>` must equal the frontmatter name and be kebab-case: `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
- Never edit a skill inside an installed bundle or another plugin directory, such as the pstack bundle's own `skills/` or a profile's `node_modules`. Copy the skill folder into a project or user root and edit the copy. DSH ranks project roots above user roots above bundled roots.

## Frontmatter

Required: `name` and `description`, both non-empty. Optional: `whenToUse` for extra routing guidance, `disable-model-invocation: true` to hide it from the model catalog and offer it only as a user slash command, `user-invocable: false` to hide the slash command, and `metadata`.

DSH ignores Cursor-only fields such as `icon`, `color`, `mode`, `paths`, and `alwaysApply`; do not add them for a DSH skill. The file starts with YAML frontmatter delimited by `---`. Follow these YAML rules:

- Keep `description` as one YAML scalar. Quote it or use `description: >-` with indented continuation lines when it contains punctuation or wrapping.
- `disable-model-invocation` and `user-invocable` accept YAML booleans (plus the case-insensitive `true`/`false`, `yes`/`no`, `on`/`off`, `1`/`0` forms). An invalid value drops the whole skill with a warning.
- `name` must match the folder name and stay kebab-case.

Make the description trigger on what the user says or types, including the slash name. Do not pad it with generic keywords like "write code". A skill meant to run only when the user types `/<name>` sets `disable-model-invocation: true`. A skill the model should route to on its own leaves it unset.

## Body

- Write imperative instructions an agent can follow cold. State the goal, the inputs, the steps, the boundaries, and the output shape. Skip motivation that does not change a decision.
- Point at supporting files by relative path from the skill folder (for example `references/checklist.md`). The folder ships with the skill, so keep every referenced file inside it and verify the link.
- Keep the body scannable. Push long reference material, examples, or lookup tables into `references/` and say when to read them.
- Any script in the skill must be executable and its invocation shown in the body. Never rely on a helper the reader has to reverse-engineer.
- Say what "done" means and how to verify it. A skill that cannot be checked is a draft.

A directory bundle looks like this:

```text
<root>/<name>/
├── SKILL.md
├── references/   # optional
└── scripts/      # optional, executable helpers
```

## Write it

1. State the repeated workflow or correction the skill captures. If one conversation caused it, generalize only what will still hold later.
2. Pick the name and location. Project skills travel with the repo; user skills apply across projects. Use `.dsh/skills/<name>/SKILL.md` in the project or `$DSH_HOME/skills/<name>/SKILL.md` for the user.
3. Create the folder and `SKILL.md`. For an existing skill, read it first and edit in place; preserve sections the user has not contradicted.
4. Validate: folder name matches `name`, the name is kebab-case, frontmatter has a non-empty `description`, the invocation value is valid, every referenced file exists, and every relative link resolves.
5. Test it the way the user will. A project or user skill appears in the catalog without a restart, but start a new conversation and type `/<name>` to confirm the loaded body is the one the user sees. For a bundle, install it through the DSH plugin manager before testing.
6. Report where the skill lives, how to invoke it, what was verified, and any limitation.

## When not to use

- Turning the user's working conventions into a personal `-mode` skill: `/automate-me` handles the mining, interviews, placement, and `create-skill` steps.
- Editing a skill that shipped in a bundle: copy it to a project or user root first, or change the bundle source in a workspace and reinstall.
