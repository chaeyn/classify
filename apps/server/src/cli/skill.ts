import { randomUUID } from "node:crypto";
import { SKILL_PROPOSAL_STATUSES, type SkillEvidence, type SkillLoop, type SkillProposal, type SkillRun } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

type ProposalStatus = SkillProposal["status"];

export type SkillArgs =
  | { readonly action: "ls" }
  | { readonly action: "evidence"; readonly conversation?: string; readonly bot?: string; readonly turn?: string; readonly limit?: number }
  | { readonly action: "reflect"; readonly bot?: string }
  | { readonly action: "proposal-ls"; readonly status?: ProposalStatus }
  | { readonly action: "proposal-show"; readonly id: string }
  | { readonly action: "proposal-approve"; readonly id: string }
  | { readonly action: "proposal-reject"; readonly id: string }
  | { readonly action: "loop"; readonly enabled?: boolean; readonly judge?: number; readonly bot?: string | null };

export const SKILL_USAGE = `  skill ls                             list skills with origin (shipped, user, auto) and provenance
  skill evidence [--conversation <id>] [--bot <id>] [--turn <id>] [--limit <n>]
                                       list skill loop evidence
  skill reflect [--bot <id>]           run the skill improvement loop once and print the run
  skill proposal ls [--status <status>]
                                       list skill proposals
  skill proposal show <id>             print one proposal with its checks and content
  skill proposal approve <id>          apply a proposal left waiting or verified (from an older
                                       version, or a run made while the loop was off)
  skill proposal reject <id>           decline a proposal left waiting or verified
  skill loop [on|off] [--judge <0-100>] [--bot <id>|none]
                                       show or change the skill improvement loop (on by default)
`;

const RUN_TIMEOUT_MS = 600_000;

export function parseSkillArgs(argv: readonly string[]): SkillArgs {
  const [action, ...rest] = argv;
  switch (action) {
    case "ls":
      if (rest.length > 0) throw new UsageError("skill ls takes no arguments");
      return { action };
    case "evidence": {
      const flags = parseFlags(rest, ["--conversation", "--bot", "--turn", "--limit"]);
      if (flags.positionals.length > 0) throw new UsageError("usage: classify skill evidence [--conversation <id>] [--bot <id>] [--turn <id>]");
      const limit = flags.values.get("--limit");
      return {
        action,
        ...optional("conversation", flags.values.get("--conversation")),
        ...optional("bot", flags.values.get("--bot")),
        ...optional("turn", flags.values.get("--turn")),
        ...(limit === undefined ? {} : { limit: positiveInteger(limit, "--limit") }),
      };
    }
    case "reflect": {
      const flags = parseFlags(rest, ["--bot"]);
      if (flags.positionals.length > 0) throw new UsageError("usage: classify skill reflect [--bot <id>]");
      return { action, ...optional("bot", flags.values.get("--bot")) };
    }
    case "proposal":
      return parseProposal(rest);
    case "loop":
      return parseLoop(rest);
    default:
      throw new UsageError("usage: classify skill ls | evidence | reflect | proposal | loop");
  }
}

function parseProposal(argv: readonly string[]): SkillArgs {
  const [verb, ...rest] = argv;
  if (verb === "ls") {
    const flags = parseFlags(rest, ["--status"]);
    if (flags.positionals.length > 0) throw new UsageError("usage: classify skill proposal ls [--status <status>]");
    const status = flags.values.get("--status");
    if (status === undefined) return { action: "proposal-ls" };
    if (!(SKILL_PROPOSAL_STATUSES as readonly string[]).includes(status)) {
      throw new UsageError(`--status must be one of ${SKILL_PROPOSAL_STATUSES.join(", ")}`);
    }
    return { action: "proposal-ls", status: status as ProposalStatus };
  }
  if (verb === "show" || verb === "approve" || verb === "reject") {
    const [id, ...extra] = rest;
    if (id === undefined || extra.length > 0) throw new UsageError(`usage: classify skill proposal ${verb} <id>`);
    return { action: `proposal-${verb}`, id };
  }
  throw new UsageError("usage: classify skill proposal ls | show | approve | reject");
}

function parseLoop(argv: readonly string[]): SkillArgs {
  const flags = parseFlags(argv, ["--judge", "--bot"]);
  if (flags.positionals.length > 1) throw new UsageError("usage: classify skill loop [on|off] [--judge <0-100>] [--bot <id>|none]");
  const [state] = flags.positionals;
  if (state !== undefined && state !== "on" && state !== "off") throw new UsageError("skill loop takes on or off");
  const judge = flags.values.get("--judge");
  const bot = flags.values.get("--bot");
  let judgeValue: number | undefined;
  if (judge !== undefined) {
    judgeValue = Number(judge);
    if (!/^\d+$/.test(judge) || judgeValue > 100) throw new UsageError("--judge must be a whole number from 0 to 100");
  }
  return {
    action: "loop",
    ...(state === undefined ? {} : { enabled: state === "on" }),
    ...(judgeValue === undefined ? {} : { judge: judgeValue }),
    ...(bot === undefined ? {} : { bot: bot === "none" ? null : bot }),
  };
}

export async function runSkill(args: SkillArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  switch (args.action) {
    case "ls": {
      const { skills } = await callMethod(socketPath, "skill.list", {}, undefined, env);
      if (skills.length === 0) return "no skills\n";
      return skills
        .map((skill) => {
          const origin = skill.origin ?? "user";
          const provenance =
            origin === "auto" && skill.version !== undefined && skill.version !== null
              ? ` v${String(skill.version)}${skill.proposal === undefined || skill.proposal === null ? "" : ` from ${skill.proposal}`}${skill.changedAt === undefined || skill.changedAt === null ? "" : ` at ${skill.changedAt}`}`
              : "";
          return `${skill.name}  [${origin}${provenance}]  ${skill.description}\n`;
        })
        .join("");
    }
    case "evidence": {
      const { action: _action, ...params } = args;
      const { evidence } = await callMethod(socketPath, "skill.evidence.list", params, undefined, env);
      return evidence.length === 0 ? "no evidence\n" : evidence.map(formatEvidence).join("");
    }
    case "reflect": {
      const run = await callMethod(
        socketPath,
        "skill.reflect",
        { key: randomUUID(), ...(args.bot === undefined ? {} : { bot: args.bot }) },
        RUN_TIMEOUT_MS,
        env,
      );
      return formatRun(run);
    }
    case "proposal-ls": {
      const { proposals } = await callMethod(
        socketPath,
        "skill.proposal.list",
        args.status === undefined ? {} : { status: args.status },
        undefined,
        env,
      );
      return proposals.length === 0 ? "no proposals\n" : proposals.map(formatProposalLine).join("");
    }
    case "proposal-show": {
      const { proposals } = await callMethod(socketPath, "skill.proposal.list", { limit: 200 }, undefined, env);
      const found = proposals.find((proposal) => proposal.id === args.id);
      if (found === undefined) throw new UsageError(`no proposal ${args.id} among the newest 200`);
      return formatProposal(found);
    }
    case "proposal-approve": {
      const proposal = await callMethod(socketPath, "skill.proposal.approve", { id: args.id, key: randomUUID() }, undefined, env);
      return formatProposalLine(proposal);
    }
    case "proposal-reject": {
      const proposal = await callMethod(socketPath, "skill.proposal.reject", { id: args.id, key: randomUUID() }, undefined, env);
      return formatProposalLine(proposal);
    }
    case "loop": {
      const change = args.enabled !== undefined || args.judge !== undefined || args.bot !== undefined;
      const loop = change
        ? await callMethod(
            socketPath,
            "skill.loop.set",
            {
              key: randomUUID(),
              ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
              ...(args.judge === undefined ? {} : { judge: args.judge }),
              ...(args.bot === undefined ? {} : { bot: args.bot }),
            },
            undefined,
            env,
          )
        : await callMethod(socketPath, "skill.loop.get", {}, undefined, env);
      return formatLoop(loop);
    }
    default: {
      const unreachable: never = args;
      throw new UsageError(`unknown skill action ${JSON.stringify(unreachable)}`);
    }
  }
}

function formatLoop(loop: SkillLoop): string {
  return [
    `loop: ${loop.enabled ? "on" : "off"}`,
    `judge: ${String(loop.judge)}%`,
    `bot: ${loop.bot ?? "(oldest bot with a model)"}`,
    `last run: ${loop.lastRunAt ?? "never"}`,
    `next run: ${loop.nextRunAt ?? "none"}`,
  ].join("\n") + "\n";
}

function formatEvidence(item: SkillEvidence): string {
  const where = [item.skill === null ? null : `skill=${item.skill}`, item.tool === null ? null : `tool=${item.tool}`]
    .filter((part) => part !== null)
    .join(" ");
  return `${item.createdAt}  ${item.id}  ${item.kind}  turn=${item.turn}  bot=${item.bot}${where.length === 0 ? "" : `  ${where}`}  ${item.detail.replace(/\s+/g, " ")}\n`;
}

function formatRun(run: SkillRun): string {
  const head = `run ${run.id}  ${run.status}${run.note === null ? "" : `  ${run.note}`}\n`;
  return head + run.proposals.map(formatProposalLine).join("");
}

function formatProposalLine(proposal: SkillProposal): string {
  const failed = proposal.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.message}`);
  const judge = proposal.judge === null ? "" : `  judge: ${proposal.judge.verdict}`;
  const why = failed.length === 0 ? "" : `  (${failed.join("; ")})`;
  return `${proposal.id}  ${proposal.status}  ${proposal.action} ${proposal.skill}${proposal.retire === null ? "" : ` retiring ${proposal.retire}`}  occurrences=${String(proposal.occurrences)}${judge}${why}\n`;
}

function formatProposal(proposal: SkillProposal): string {
  const lines = [
    formatProposalLine(proposal).trimEnd(),
    `run: ${proposal.run}`,
    `created: ${proposal.createdAt}`,
    `evidence: ${proposal.evidence.join(", ")}`,
    `reasoning: ${proposal.reasoning}`,
  ];
  if (proposal.retire !== null) lines.push(`retire: ${proposal.retire} because ${proposal.retireReason ?? ""}`);
  for (const check of proposal.checks) lines.push(`check ${check.name}: ${check.ok ? "ok" : check.message}`);
  if (proposal.judge !== null) lines.push(`judge: ${proposal.judge.verdict}: ${proposal.judge.reason}`);
  if (proposal.decidedAt !== null) lines.push(`decided: ${proposal.decidedBy ?? ""} at ${proposal.decidedAt}`);
  if (proposal.content !== null) lines.push("", proposal.content.trimEnd());
  return `${lines.join("\n")}\n`;
}

function parseFlags(argv: readonly string[], known: readonly string[]): { values: Map<string, string>; positionals: string[] } {
  const values = new Map<string, string>();
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg.startsWith("--")) {
      if (!known.includes(arg)) throw new UsageError(`unknown flag ${arg}`);
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      values.set(arg, value);
      index += 1;
    } else {
      positionals.push(arg);
    }
  }
  return { values, positionals };
}

function optional<K extends string>(key: K, value: string | undefined): { [P in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };
}

function positiveInteger(value: string, flag: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 200) throw new UsageError(`${flag} must be from 1 to 200`);
  return Number(value);
}
