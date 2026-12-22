# Use a team

A team puts two to six bots in one room. Each bot keeps its own memory and conversation. [한국어](../ko/guide/use-a-team.md)

You need at least two bots. Create another with **New bot** in the sidebar if you have only one.

## Create a team

1. Under **Teams** in the sidebar, click **New team**.
2. Enter a **Name**, such as `Research desk`.
3. Pick the bots under **Members**. Pick two to six, including the leader.
4. Choose the **Leader**. When routing does not pick another bot, the leader answers.
5. Click **Create team**.

## Talk to a team

- Post as you would to one bot. Classify routes every post to the bots it is for; most bots skip it.
- To address a bot, use **Mention a team member** in the composer and pick it. Only the bots you name answer. A reply to a bot's message also goes only to that bot.
- For each post, Classify decides which bots answer, which start work, and which only read it. Every other member skips the post. Small talk, greetings, and general questions usually go to the leader.
- If the wrong bot answered, use **Let another bot answer** in the post's menu. Classify records the correction and, for an unaddressed post, learns a routing rule for similar posts. Rules are listed under **Settings → Memory** when you pick the team, in **Routing rules**, and you can delete them there.
- Workers a team starts show under **Workers**. Filter them by member.

Routing runs in three steps. With your own TypeSafe key in **Settings → Keys → Team routing**, Jev picks first, and each team post goes to TypeSafe with its recent thread, the team's routing rules, and recent corrections. When Jev is not set, is unsure, or fails, the team's leader bot picks. If the routers do not settle the post, the fixed rules apply: named members and replies first, then matching routing rules and recent corrections, then the leader.

## Change or delete a team

Open the team's menu in the sidebar: **Edit team** (name and members) or **Delete team**. The leader stays in the team. Deleting a team removes the team's room and member list. Each bot keeps its own conversation and memory.
