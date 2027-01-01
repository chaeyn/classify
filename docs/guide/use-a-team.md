# Use a team

A team puts two to eight bots in one room. Each bot keeps its own memory and conversation. [한국어](../ko/guide/use-a-team.md)

You need at least two bots. Create another with **New bot** in the sidebar if you have only one.

## Create a team

1. Under **Teams** in the sidebar, click **New team**.
2. Enter a **Name**, such as `Research desk`.
3. Pick the bots under **Members**. Pick two to eight, including the leader.
4. Choose the **Leader**. When routing does not pick another bot, the leader answers.
5. Click **Create team**.

## Talk to a team

- Post as you would to one bot. Classify routes every post to the bots it is for; most bots skip it.
- To address a bot, use **Mention a team member** in the composer and pick it. Only the bots you name answer. A reply to a bot's message also goes only to that bot.
- For each post, Classify decides which bots answer, which start work, and which only read it. Every other member skips the post. Small talk, greetings, and general questions usually go to the leader.
- If the wrong bot answered, use **Let another bot answer** in the post's menu. Classify records the correction and, for an unaddressed post, learns a compact routing rule from the post's topic keywords for similar posts. Rules are listed under **Settings → Memory** when you pick the team, in **Routing rules**, and you can delete them there.
- If a bot receives an automatically routed post outside its scope and names the member that owns it, Classify hands the post over at once. When the owner is unclear, the team's leader picks or answers instead. Posts that name a member or were moved by hand are never changed this way.
- Workers a team starts show under **Workers**. Filter them by member.

Routing runs in three steps. With your own TypeSafe key in **Settings → Keys → Team routing**, Jev picks first, and each team post goes to TypeSafe with its recent thread, the team's routing rules, and recent corrections. When Jev is not set, is unsure, or fails, the team's leader bot picks. If the routers do not settle the post, the fixed rules apply: named members and replies first, then matching routing rules and recent corrections, then the leader.

## Working rules

Every team starts with the same general working rules built into Classify. They are product defaults, so you do not need to add them to team memory.

- Read the repository's own rules first (`AGENTS.md`, `CONTRIBUTING.md`, the README) and follow them.
- Commit each logical change on its own. Do not squash or rebase unless you ask, and never add an AI co-author line or a `Generated with` trailer.
- Keep files a bot makes for you in its `work/` or `artifacts/` folder, not in `/tmp` or the home folder. Workers keep their files in their own folder.
- Give each Worker its own branch, worktree, or folder when Workers run in parallel.
- Run the checks for the files that changed and leave the full suite to CI.
- Keep real hostnames, IP addresses, personal data, and screenshots of the real app out of a public repository. Use invented data, and put screenshots in a private gist or a pull request attachment.
- Use a cheaper model for routine work and a stronger one for hard design or implementation.

Team memory is for your own rules for the team, such as a release process, a language, or a model to avoid. Set one with `classify team memory add <rule>`, or ask a member to save it. Team rules add to the defaults above and never change them. Permissions and approvals stay in code, and a rule cannot waive a card.

## Change or delete a team

Open the team's menu in the sidebar: **Edit team** (name and members) or **Delete team**. The leader stays in the team. Deleting a team removes the team's room and member list. Each bot keeps its own conversation and memory.
