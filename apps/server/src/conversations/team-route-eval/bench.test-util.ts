import { teamReadLine } from "../../loop/context.js";
import { estimateTokens } from "../../loop/tokens.js";
import { TEAMS, type RouteCase } from "./cases.test-util.js";
import { grade, type CaseResult } from "./run.test-util.js";

export type Delivery = "full" | "gist" | "none";

export interface Routing {
  readonly id: string;
  readonly team: keyof typeof TEAMS;
  readonly post: string;
  readonly answer: readonly string[];
  readonly work: readonly string[];
  readonly readers: readonly string[];
  readonly readerTurns: readonly string[];
  readonly relevant: readonly string[];
}

export interface MemberCount {
  readonly bot: string;
  readonly delivery: Delivery;
  readonly tokens: number;
  readonly relevant: boolean;
  readonly turn: boolean;
}

export interface PostCount {
  readonly id: string;
  readonly turns: number;
  readonly fullTokens: number;
  readonly gistTokens: number;
  readonly carriedTokens: number;
  readonly irrelevantTokens: number;
  readonly routerTokens: number | null;
  readonly members: readonly MemberCount[];
}

export interface Totals {
  readonly posts: number;
  readonly turns: number;
  readonly fullTokens: number;
  readonly gistTokens: number;
  readonly carriedTokens: number;
  readonly irrelevantTokens: number;
  readonly routerTokens: number | null;
  readonly pollution: number | null;
}

export interface LiveQuality {
  readonly posts: number;
  readonly answerOk: number;
  readonly workNeeded: number;
  readonly workHit: number;
  readonly byJev: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
}

export interface BenchRow {
  readonly id: string;
  readonly broadcast: PostCount;
  readonly maru: PostCount;
}

export interface LiveRow {
  readonly id: string;
  readonly count: PostCount;
  readonly result: CaseResult;
}

export interface ThreadBench {
  readonly id: string;
  readonly rows: readonly BenchRow[];
}

export interface ThreadBenchLive {
  readonly id: string;
  readonly rows: readonly LiveRow[];
}

export interface BenchReport {
  readonly date: string;
  readonly commit: string;
  readonly evalRows: readonly BenchRow[];
  readonly threadRows: readonly ThreadBench[];
  readonly set: {
    readonly evalPosts: number;
    readonly threadPosts: number;
    readonly threads: number;
  };
  readonly live: {
    readonly evalRows: readonly LiveRow[];
    readonly threadRows: readonly ThreadBenchLive[];
    readonly quality: LiveQuality;
  } | null;
}

export interface MemberPollution {
  readonly bot: string;
  readonly delivered: number;
  readonly irrelevant: number;
  readonly pollution: number | null;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function relevantOf(item: RouteCase): string[] {
  return unique([...item.answer, ...(item.orAnswer ?? []), ...item.readers, ...item.workers]);
}

export function labelledRouting(item: RouteCase): Routing {
  const answer = unique(item.answer);
  const work = unique(item.workers).filter((bot) => !answer.includes(bot));
  const readers = unique(item.readers).filter((bot) => !answer.includes(bot) && !work.includes(bot));
  const readerTurns = unique(item.attention ?? []).filter((bot) => readers.includes(bot));
  return { id: item.id, team: item.team, post: item.post, answer, work, readers, readerTurns, relevant: relevantOf(item) };
}

export function liveRouting(result: CaseResult): Routing {
  const roles = result.roles;
  const answer = roles.filter((entry) => entry.role === "answer").map((entry) => entry.bot);
  const work = roles.filter((entry) => entry.role === "work").map((entry) => entry.bot);
  const readers = roles.filter((entry) => entry.role === "read").map((entry) => entry.bot);
  const readerTurns = roles
    .filter((entry) => entry.role === "read" && entry.turn !== false)
    .map((entry) => entry.bot);
  return {
    id: result.item.id,
    team: result.item.team,
    post: result.item.post,
    answer,
    work,
    readers,
    readerTurns,
    relevant: relevantOf(result.item),
  };
}

export function deliveryFor(routing: Routing, bot: string): Delivery {
  if (routing.answer.includes(bot) || routing.work.includes(bot) || routing.readerTurns.includes(bot)) return "full";
  if (routing.readers.includes(bot)) return "gist";
  return "none";
}

function summarize(id: string, members: readonly MemberCount[], routerTokens: number | null): PostCount {
  const fullTokens = members.reduce((total, member) => total + (member.delivery === "full" ? member.tokens : 0), 0);
  const gistTokens = members.reduce((total, member) => total + (member.delivery === "gist" ? member.tokens : 0), 0);
  return {
    id,
    turns: members.filter((member) => member.turn).length,
    fullTokens,
    gistTokens,
    carriedTokens: fullTokens + gistTokens,
    irrelevantTokens: members.reduce((total, member) => total + (member.relevant ? 0 : member.tokens), 0),
    routerTokens,
    members,
  };
}

export function countPost(routing: Routing, members: readonly string[], routerTokens: number | null = null): PostCount {
  const full = estimateTokens(routing.post);
  const gist = estimateTokens(teamReadLine("person", routing.post));
  const counted = members.map((bot): MemberCount => {
    const delivery = deliveryFor(routing, bot);
    return {
      bot,
      delivery,
      tokens: delivery === "full" ? full : delivery === "gist" ? gist : 0,
      relevant: routing.relevant.includes(bot),
      turn: delivery === "full",
    };
  });
  return summarize(routing.id, counted, routerTokens);
}

export function countBroadcast(item: RouteCase, members: readonly string[]): PostCount {
  const routing: Routing = {
    id: item.id,
    team: item.team,
    post: item.post,
    answer: [...members],
    work: [],
    readers: [],
    readerTurns: [],
    relevant: relevantOf(item),
  };
  return countPost(routing, members);
}

export function totalOf(counts: readonly PostCount[]): Totals {
  const sum = (pick: (count: PostCount) => number): number => counts.reduce((total, count) => total + pick(count), 0);
  const carriedTokens = sum((count) => count.carriedTokens);
  const irrelevantTokens = sum((count) => count.irrelevantTokens);
  const reported = counts.filter((count) => count.routerTokens !== null);
  return {
    posts: counts.length,
    turns: sum((count) => count.turns),
    fullTokens: sum((count) => count.fullTokens),
    gistTokens: sum((count) => count.gistTokens),
    carriedTokens,
    irrelevantTokens,
    routerTokens:
      reported.length === 0 ? null : reported.reduce((total, count) => total + (count.routerTokens ?? 0), 0),
    pollution: carriedTokens === 0 ? null : irrelevantTokens / carriedTokens,
  };
}

export function memberPollution(counts: readonly PostCount[]): MemberPollution[] {
  const byBot = new Map<string, { delivered: number; irrelevant: number }>();
  for (const count of counts) {
    for (const member of count.members) {
      const entry = byBot.get(member.bot) ?? { delivered: 0, irrelevant: 0 };
      entry.delivered += member.tokens;
      if (!member.relevant) entry.irrelevant += member.tokens;
      byBot.set(member.bot, entry);
    }
  }
  return [...byBot].map(([bot, entry]) => ({
    bot,
    delivered: entry.delivered,
    irrelevant: entry.irrelevant,
    pollution: entry.delivered === 0 ? null : entry.irrelevant / entry.delivered,
  }));
}

function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

export function qualityOf(results: readonly CaseResult[]): LiveQuality {
  let answerOk = 0;
  let workNeeded = 0;
  let workHit = 0;
  let byJev = 0;
  for (const result of results) {
    const graded = grade(result);
    if (graded.answerOk) answerOk += 1;
    workNeeded += result.item.workers.length;
    workHit += graded.workHits;
    if (result.backend === "jev") byJev += 1;
  }
  const ms = results.map((result) => result.ms);
  return {
    posts: results.length,
    answerOk,
    workNeeded,
    workHit,
    byJev,
    p50Ms: percentile(ms, 0.5),
    p95Ms: percentile(ms, 0.95),
  };
}

export function buildReport(args: {
  readonly date: string;
  readonly commit: string;
  readonly evalItems: readonly RouteCase[];
  readonly threads: readonly { readonly id: string; readonly items: readonly RouteCase[] }[];
  readonly liveResults?: ReadonlyMap<string, CaseResult>;
}): BenchReport {
  const membersOf = (item: RouteCase): string[] => TEAMS[item.team].members.map((member) => member.id);
  const rowFor = (item: RouteCase): BenchRow => ({
    id: item.id,
    broadcast: countBroadcast(item, membersOf(item)),
    maru: countPost(labelledRouting(item), membersOf(item)),
  });
  const liveRow = (item: RouteCase): LiveRow => {
    const result = args.liveResults?.get(item.id);
    if (result === undefined) throw new Error(`missing live result for ${item.id}`);
    const usage = result.usage === null ? null : result.usage.input + result.usage.output;
    return { id: item.id, count: countPost(liveRouting(result), membersOf(item), usage), result };
  };
  const threadItems = args.threads.flatMap((thread) => thread.items);
  const liveResults = args.liveResults;
  return {
    date: args.date,
    commit: args.commit,
    evalRows: args.evalItems.map(rowFor),
    threadRows: args.threads.map((thread) => ({ id: thread.id, rows: thread.items.map(rowFor) })),
    set: {
      evalPosts: args.evalItems.length,
      threadPosts: threadItems.length,
      threads: args.threads.length,
    },
    live:
      liveResults === undefined
        ? null
        : {
            evalRows: args.evalItems.map(liveRow),
            threadRows: args.threads.map((thread) => ({ id: thread.id, rows: thread.items.map(liveRow) })),
            quality: qualityOf([...args.evalItems, ...threadItems].map((item) => {
              const result = liveResults.get(item.id);
              if (result === undefined) throw new Error(`missing live result for ${item.id}`);
              return result;
            })),
          },
  };
}

interface SummaryRow {
  readonly label: string;
  readonly broadcast: string;
  readonly maru: string;
  readonly live: string;
}

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function perPost(total: Totals, pick: (totals: Totals) => number): string {
  return total.posts === 0 ? "n/a" : (pick(total) / total.posts).toFixed(1);
}

function routerPerPost(total: Totals): string {
  return total.routerTokens === null || total.posts === 0 ? "n/a" : (total.routerTokens / total.posts).toFixed(0);
}

function allPerPost(total: Totals): string {
  return total.routerTokens === null || total.posts === 0
    ? "n/a"
    : ((total.routerTokens + total.carriedTokens) / total.posts).toFixed(1);
}

function summaryRows(broadcast: Totals, maru: Totals, live: Totals | null, quality: LiveQuality | null): SummaryRow[] {
  const rows: SummaryRow[] = [
    {
      label: "Posts",
      broadcast: String(broadcast.posts),
      maru: String(maru.posts),
      live: live === null ? "n/a" : String(live.posts),
    },
    {
      label: "Turns/post",
      broadcast: perPost(broadcast, (total) => total.turns),
      maru: perPost(maru, (total) => total.turns),
      live: live === null ? "n/a" : perPost(live, (total) => total.turns),
    },
    {
      label: "Full-text tokens/post",
      broadcast: perPost(broadcast, (total) => total.fullTokens),
      maru: perPost(maru, (total) => total.fullTokens),
      live: live === null ? "n/a" : perPost(live, (total) => total.fullTokens),
    },
    {
      label: "One-line read tokens/post",
      broadcast: perPost(broadcast, (total) => total.gistTokens),
      maru: perPost(maru, (total) => total.gistTokens),
      live: live === null ? "n/a" : perPost(live, (total) => total.gistTokens),
    },
    {
      label: "Carried tokens/post",
      broadcast: perPost(broadcast, (total) => total.carriedTokens),
      maru: perPost(maru, (total) => total.carriedTokens),
      live: live === null ? "n/a" : perPost(live, (total) => total.carriedTokens),
    },
    {
      label: "Router tokens/post",
      broadcast: "0",
      maru: "n/a",
      live: live === null ? "n/a" : routerPerPost(live),
    },
    {
      label: "Router + carried tokens/post",
      broadcast: perPost(broadcast, (total) => total.carriedTokens),
      maru: "n/a",
      live: live === null ? "n/a" : allPerPost(live),
    },
    {
      label: "Context pollution",
      broadcast: percent(broadcast.pollution),
      maru: percent(maru.pollution),
      live: live === null ? "n/a" : percent(live.pollution),
    },
  ];
  if (quality !== null) {
    rows.push(
      {
        label: "Answer accuracy",
        broadcast: "n/a",
        maru: "n/a",
        live:
          quality.posts === 0
            ? "n/a"
            : `${String(quality.answerOk)}/${String(quality.posts)} (${percent(quality.answerOk / quality.posts)})`,
      },
      {
        label: "Work recall",
        broadcast: "n/a",
        maru: "n/a",
        live:
          quality.workNeeded === 0
            ? "n/a"
            : `${String(quality.workHit)}/${String(quality.workNeeded)} (${percent(quality.workHit / quality.workNeeded)})`,
      },
      {
        label: "Routed by Jev",
        broadcast: "n/a",
        maru: "n/a",
        live: `${String(quality.byJev)}/${String(quality.posts)}`,
      },
      {
        label: "Latency p50 / p95",
        broadcast: "n/a",
        maru: "n/a",
        live: `${quality.p50Ms.toFixed(0)} / ${quality.p95Ms.toFixed(0)} ms`,
      },
    );
  }
  return rows;
}

function summaryTable(rows: readonly SummaryRow[], withLive: boolean): string {
  const header = ["Metric", "Broadcast (computed)", "Maru (computed)", ...(withLive ? ["Maru (Jev live)"] : [])];
  const body = rows.map((row) =>
    [row.label, row.broadcast, row.maru, ...(withLive ? [row.live] : [])].join(" | "),
  );
  return [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...body.map((line) => `| ${line} |`)].join(
    "\n",
  );
}

function pollutionOf(count: PostCount): number | null {
  return count.carriedTokens === 0 ? null : count.irrelevantTokens / count.carriedTokens;
}

function postTable(rows: readonly BenchRow[], liveRows: readonly LiveRow[] | null, withLive: boolean): string {
  const liveById = new Map((liveRows ?? []).map((row) => [row.id, row] as const));
  const header = [
    "Post",
    "Turns B",
    "Turns M",
    "Carried B",
    "Carried M",
    "Pollution B",
    "Pollution M",
    ...(withLive ? ["Turns live", "Answer live"] : []),
  ];
  const lines = rows.map((row) => {
    const live = liveById.get(row.id);
    const answer = live === undefined ? "n/a" : grade(live.result).answerOk ? "ok" : "miss";
    return [
      row.id,
      String(row.broadcast.turns),
      String(row.maru.turns),
      String(row.broadcast.carriedTokens),
      String(row.maru.carriedTokens),
      percent(pollutionOf(row.broadcast)),
      percent(pollutionOf(row.maru)),
      ...(withLive ? [live === undefined ? "n/a" : String(live.count.turns), answer] : []),
    ].join(" | ");
  });
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...lines.map((line) => `| ${line} |`),
  ].join("\n");
}

function memberTable(
  broadcastCounts: readonly PostCount[],
  maruCounts: readonly PostCount[],
  liveCounts: readonly PostCount[] | null,
  withLive: boolean,
): string {
  const broadcast = new Map(memberPollution(broadcastCounts).map((entry) => [entry.bot, entry] as const));
  const maru = new Map(memberPollution(maruCounts).map((entry) => [entry.bot, entry] as const));
  const live = new Map((liveCounts === null ? [] : memberPollution(liveCounts)).map((entry) => [entry.bot, entry] as const));
  const header = ["Member", "Broadcast pollution", "Maru pollution", ...(withLive ? ["Live pollution"] : [])];
  const lines = [...broadcast].map(([bot, entry]) => {
    const maruEntry = maru.get(bot);
    const liveEntry = live.get(bot);
    return [
      bot,
      percent(entry.pollution),
      maruEntry === undefined ? "n/a" : percent(maruEntry.pollution),
      ...(withLive ? [liveEntry === undefined ? "n/a" : percent(liveEntry.pollution)] : []),
    ].join(" | ");
  });
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...lines.map((line) => `| ${line} |`),
  ].join("\n");
}

const METHOD = [
  "- **Set.** The labelled team-route eval set (`apps/server/src/conversations/team-route-eval/cases.test-util.ts`) and the synthetic threads in `threads.test-util.ts`. Every thread is fake data.",
  "- **Broadcast baseline.** Every member gets every post in full and starts a turn. There is no router call, so router tokens are 0.",
  "- **Maru (computed).** The routing is the labelled answer, work, readers, and attention. A member that answers, works, or gets a reader turn carries the full post; a passive reader carries one line, `[team] person: <gist>`; a skipped member carries nothing. Turns are answer + work + reader turns.",
  "- **Live columns.** With `TYPESAFE_API_KEY`, each post runs through `decideTeamRoute` with the real TypeSafe Jev client. Router tokens are the input + output tokens TypeSafe reports. Carried tokens are computed from the live roles with the same tokenizer. Answer accuracy and work recall compare live roles with the labels.",
  "- **Tokenizer.** `estimateTokens` (`apps/server/src/loop/tokens.ts`): `ceil(ascii/4) + non-ascii characters`. It is an estimate, not a provider tokenizer, and both sides use it.",
  "- **Context pollution.** For each member, tokens from posts where that member is not labelled answer, orAnswer, reader, or worker, divided by all team-post tokens delivered to that member. The table aggregates total irrelevant tokens over total delivered tokens. Labelled readers and workers count as relevant.",
  "- **Per post and per thread.** A per-post row counts one post. A thread row sums its posts: each post counts once per member that received it, not once per later turn.",
  "- **Turns.** One per member that starts a turn on the post. Broadcast starts one for every member. A plan counts one turn per worker plus the answerer's report turn.",
];

function limits(report: BenchReport): string[] {
  return [
    `- One labelled set of ${String(report.set.evalPosts)} posts and ${String(report.set.threads)} synthetic threads (${String(report.set.threadPosts)} posts). This is not production traffic.`,
    "- Token counts use `estimateTokens`, not a provider tokenizer. Full text is the post text only: reply quote blocks, attachments, plan dependency results, report prompts, system prompts, and member memory are not counted.",
    "- Computed Maru routing uses the labels as the routing decision, so it prices the intended routing, not the router's accuracy. The live columns show real Jev decisions on this set.",
    "- Router tokens are reported by TypeSafe for the live run only. Offline, router tokens are `n/a` and carried tokens exclude the router call.",
    "- Broadcast is a model of a plain group chat, not a measured product. A plan is modelled as one turn per worker plus one report turn; extra leader planning calls are not in router tokens.",
    "- One run per post. There are no variance or confidence intervals. Latency is from this machine and this run only.",
  ];
}

export function renderMarkdown(report: BenchReport): string {
  const withLive = report.live !== null;
  const evalBroadcast = totalOf(report.evalRows.map((row) => row.broadcast));
  const evalMaru = totalOf(report.evalRows.map((row) => row.maru));
  const evalLive = report.live === null ? null : totalOf(report.live.evalRows.map((row) => row.count));
  const threadBroadcast = totalOf(report.threadRows.flatMap((thread) => thread.rows.map((row) => row.broadcast)));
  const threadMaru = totalOf(report.threadRows.flatMap((thread) => thread.rows.map((row) => row.maru)));
  const threadLive =
    report.live === null ? null : totalOf(report.live.threadRows.flatMap((thread) => thread.rows.map((row) => row.count)));
  const threadQuality =
    report.live === null
      ? null
      : qualityOf(report.live.threadRows.flatMap((thread) => thread.rows.map((row) => row.result)));
  const lines: string[] = [
    "# Team routing benchmark",
    "",
    `Issue #1886. Measured ${report.date} at commit \`${report.commit}\`.`,
    "",
    "## Method",
    "",
    ...METHOD,
    "",
    "## Results",
    "",
    `### Labelled set (${String(report.set.evalPosts)} posts)`,
    "",
    summaryTable(summaryRows(evalBroadcast, evalMaru, evalLive, report.live?.quality ?? null), withLive),
    "",
    `### Synthetic threads (${String(report.set.threads)} threads, ${String(report.set.threadPosts)} posts)`,
    "",
    summaryTable(summaryRows(threadBroadcast, threadMaru, threadLive, threadQuality), withLive),
    "",
    "### Per member (labelled set)",
    "",
    memberTable(
      report.evalRows.map((row) => row.broadcast),
      report.evalRows.map((row) => row.maru),
      report.live === null ? null : report.live.evalRows.map((row) => row.count),
      withLive,
    ),
    "",
    "### Per member (synthetic threads)",
    "",
    memberTable(
      report.threadRows.flatMap((thread) => thread.rows.map((row) => row.broadcast)),
      report.threadRows.flatMap((thread) => thread.rows.map((row) => row.maru)),
      report.live === null
        ? null
        : report.live.threadRows.flatMap((thread) => thread.rows.map((row) => row.count)),
      withLive,
    ),
    "",
    "### Per thread",
    "",
  ];
  for (const [index, thread] of report.threadRows.entries()) {
    const liveThread = report.live?.threadRows[index];
    const broadcast = totalOf(thread.rows.map((row) => row.broadcast));
    const maru = totalOf(thread.rows.map((row) => row.maru));
    const live = liveThread === undefined ? null : totalOf(liveThread.rows.map((row) => row.count));
    const quality = liveThread === undefined ? null : qualityOf(liveThread.rows.map((row) => row.result));
    lines.push(
      `#### ${thread.id} (${String(thread.rows.length)} posts)`,
      "",
      summaryTable(summaryRows(broadcast, maru, live, quality), withLive),
      "",
      postTable(thread.rows, liveThread?.rows ?? null, withLive),
      "",
    );
  }
  lines.push(
    "### Per post (labelled set)",
    "",
    "B is broadcast, M is Maru. Carried tokens are the team-post tokens in member prompts.",
    "",
    postTable(report.evalRows, report.live?.evalRows ?? null, withLive),
    "",
    "## Limits",
    "",
    ...limits(report),
    "",
  );
  return lines.join("\n");
}

export function renderConsole(report: BenchReport): string {
  const withLive = report.live !== null;
  const evalBroadcast = totalOf(report.evalRows.map((row) => row.broadcast));
  const evalMaru = totalOf(report.evalRows.map((row) => row.maru));
  const evalLive = report.live === null ? null : totalOf(report.live.evalRows.map((row) => row.count));
  const threadBroadcast = totalOf(report.threadRows.flatMap((thread) => thread.rows.map((row) => row.broadcast)));
  const threadMaru = totalOf(report.threadRows.flatMap((thread) => thread.rows.map((row) => row.maru)));
  const threadLive =
    report.live === null ? null : totalOf(report.live.threadRows.flatMap((thread) => thread.rows.map((row) => row.count)));
  const threadQuality =
    report.live === null
      ? null
      : qualityOf(report.live.threadRows.flatMap((thread) => thread.rows.map((row) => row.result)));
  const lines: string[] = [
    `team-route benchmark ${report.date} ${report.commit}`,
    `set: ${String(report.set.evalPosts)} labelled posts, ${String(report.set.threads)} synthetic threads (${String(report.set.threadPosts)} posts)`,
    `live Jev columns: ${withLive ? "yes" : "no (set TYPESAFE_API_KEY)"}`,
    "",
    "== labelled set ==",
    summaryTable(summaryRows(evalBroadcast, evalMaru, evalLive, report.live?.quality ?? null), withLive),
    "",
    "== synthetic threads ==",
    summaryTable(summaryRows(threadBroadcast, threadMaru, threadLive, threadQuality), withLive),
    "",
    "== per thread ==",
  ];
  for (const [index, thread] of report.threadRows.entries()) {
    const liveThread = report.live?.threadRows[index];
    const broadcast = totalOf(thread.rows.map((row) => row.broadcast));
    const maru = totalOf(thread.rows.map((row) => row.maru));
    const live = liveThread === undefined ? null : totalOf(liveThread.rows.map((row) => row.count));
    const quality = liveThread === undefined ? null : qualityOf(liveThread.rows.map((row) => row.result));
    lines.push(
      "",
      `-- ${thread.id} (${String(thread.rows.length)} posts) --`,
      summaryTable(summaryRows(broadcast, maru, live, quality), withLive),
      "",
      postTable(thread.rows, liveThread?.rows ?? null, withLive),
    );
  }
  lines.push(
    "",
    "== per post (labelled set) ==",
    "",
    postTable(report.evalRows, report.live?.evalRows ?? null, withLive),
  );
  return lines.join("\n");
}