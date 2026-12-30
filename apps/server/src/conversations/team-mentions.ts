import type { TeamRosterMember } from "./teams.js";

interface MentionCandidate {
  readonly botId: string;
  readonly name: string;
  readonly label: string;
  readonly order: number;
}

interface ExplicitMemberMention {
  readonly botId: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

const ENGLISH_DIRECTIVE =
  /\b(?:please|pls|could you|can you|would you|take over|handle|implement|review|check|fix|investigate|start|proceed|follow up|update|deploy|merge|prepare|write|run|verify|reply|respond|look into|pick up|rebase|test|ship|publish|triage|confirm|share|notify|send|ping|coordinate|assign)\b/i;

const KOREAN_DIRECTIVE =
  /(?:\uBD80\uD0C1|\uC8FC\uC138\uC694|\uC8FC\uC2ED\uC2DC\uC624|\uC8FC\uC2DC|\uC918|\uC904\uB798|\uD558\uC138\uC694|\uD558\uC2ED\uC2DC\uC624|\uD574\uB77C|\uD558\uC790|\uD569\uC2DC\uB2E4|\uAC00\uC2DC\uC8E0|\uBCF4\uC2DC\uC8E0|\uBC14\uB78D\uB2C8\uB2E4|\uBC14\uB798\uC694|\uC694\uCCAD\uB4DC\uB9BD\uB2C8\uB2E4|\uC694\uCCAD\uD569\uB2C8\uB2E4|\uC694\uCCAD\uD574\uC694|\uD544\uC694\uD569\uB2C8\uB2E4|\uD544\uC694\uD574\uC694|\uD574\s*\uC57C|\uC9C4\uD589\uD574|\uD655\uC778\uD574|\uAC80\uD1A0\uD574|\uC218\uC815\uD574|\uAD6C\uD604\uD574|\uCC98\uB9AC\uD574|\uBC18\uC601\uD574|\uC791\uC5C5\uD574|\uB9E1\uC544|\uC774\uC5B4\uBC1B|\uB118\uAE41\uB2C8\uB2E4)/u;

const KOREAN_SUBJECT =
  /^(?:\uB2D8)?(?:\uC774|\uAC00|\uC740|\uB294|\uAED8\uC11C|\uC5D0\uC11C|\uCABD\uC5D0\uC11C|\uCE21\uC5D0\uC11C)(?:\s|$)/u;

const KOREAN_REPORT_PREDICATE =
  /(?:\uD588\uC2B5\uB2C8\uB2E4|\uD588\uC5B4\uC694|\uD588\uC74C|\uD588\uB2E4|\uC644\uB8CC|\uBA38\uC9C0|\uB2EB\uC558|\uB2EB\uD614|\uC5F4\uC5C8|\uC62C\uB838|\uB05D\uB0C8|\uB05D\uB0AC|\uC885\uB8CC|\uBC18\uC601\uB410|\uBC18\uC601\uB418\uC5C8|\uB410\uC2B5\uB2C8\uB2E4|\uB418\uC5C8\uC2B5\uB2C8\uB2E4|\uB410\uB2E4|\uB418\uC5C8\uB2E4|\uC9C4\uD589\s*\uC911|\uC2E4\uD589\s*\uC911|\uC791\uC5C5\s*\uC911|\uB300\uAE30\s*\uC911|\uCC98\uB9AC\s*\uC911|\uAC80\uD1A0\s*\uC911|\uB2F4\uB2F9\uC785\uB2C8\uB2E4|\uB9E1\uACE0\s*\uC788)/u;

const ENGLISH_REPORT_AFTER =
  /^\s+(?:(?:has|had|already|is|was)\s+)*(?:merged|closed|opened|pushed|fixed|implemented|completed|finished|shipped|deployed|replied|responded|reported|confirmed|updated|shared|notified|resolved|landed|working\s+on|running|handling|assigned\s+to|owns|in\s+progress|done|ready|idle|blocked|waiting)\b/i;

const VOCATIVE_AFTER = /^(?:\uB2D8)?\s*[:,]/u;

export function uncontactedActionableMentions(input: {
  readonly text: string;
  readonly roster: readonly TeamRosterMember[];
  readonly selfBotId: string;
  readonly contacted: ReadonlySet<string>;
}): TeamRosterMember[] {
  const others = input.roster.filter((member) => member.id !== input.selfBotId && !input.contacted.has(member.id));
  if (others.length === 0) return [];
  const mentions = explicitMemberMentions(input.text, others);
  if (mentions.length === 0) return [];
  const actionable = new Set<string>();
  for (const mention of mentions) {
    if (!isReportOnlyMention(input.text, mention)) actionable.add(mention.botId);
  }
  if (actionable.size === 0) return [];
  const byId = new Map(others.map((member) => [member.id, member] as const));
  const out: TeamRosterMember[] = [];
  const seen = new Set<string>();
  for (const mention of mentions) {
    if (!actionable.has(mention.botId) || seen.has(mention.botId)) continue;
    const member = byId.get(mention.botId);
    if (member === undefined) continue;
    seen.add(mention.botId);
    out.push(member);
  }
  return out;
}

export function teamMentionCheckCue(targets: readonly TeamRosterMember[], alreadyPosted: boolean): string {
  const list = targets.map((member) => `@${member.name} (${member.id})`).join(", ");
  if (alreadyPosted) {
    return [
      `Your posted team message mentioned ${list} with @, but you have not contacted them in this turn.`,
      "Writing @Name in a team reply is plain text and does not wake or notify that member.",
      "If you intended to ask them to act or respond, run classify bot message <bot> <text> now (using the bot id in parentheses) and end with no text or classify send --quiet so you do not post a duplicate chat message.",
      "If the mention was only a status report or reference and no action is needed from them, end with no text or classify send --quiet without calling classify bot message.",
    ].join(" ");
  }
  return [
    `Your draft team reply mentioned ${list} with @, but you have not contacted them in this turn.`,
    "Writing @Name in a team reply is plain text and does not wake or notify that member.",
    "If you intend to ask them to act or respond, run classify bot message <bot> <text> now (using the bot id in parentheses) and then write your final reply.",
    "If the mention is only a status report or reference and no action is needed from them, write your final reply directly without calling classify bot message (omit @ for plain references).",
  ].join(" ");
}

function explicitMemberMentions(source: string, members: readonly TeamRosterMember[]): ExplicitMemberMention[] {
  const candidates = mentionCandidates(members);
  if (candidates.length === 0) return [];
  const mentions: ExplicitMemberMention[] = [];
  const lines = source.split("\n");
  let offset = 0;
  let fence: string | null = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? "";
      if (fence === null) fence = marker[0] ?? null;
      else if (marker[0] === fence) fence = null;
      offset += line.length + 1;
      continue;
    }
    if (fence === null && !trimmed.startsWith(">")) {
      scanLine(line, offset, candidates, mentions);
    }
    offset += line.length + 1;
  }
  return mentions;
}

function scanLine(
  line: string,
  offset: number,
  candidates: readonly MentionCandidate[],
  out: ExplicitMemberMention[],
): void {
  let at = 0;
  let inCode = false;
  let tickCount = 0;
  while (at < line.length) {
    const char = line[at];
    if (char === "`") {
      let end = at;
      while (end < line.length && line[end] === "`") end += 1;
      const run = end - at;
      if (!inCode) {
        inCode = true;
        tickCount = run;
      } else if (run === tickCount) {
        inCode = false;
        tickCount = 0;
      }
      at = end;
      continue;
    }
    if (inCode) {
      at += 1;
      continue;
    }
    const previous = at === 0 ? undefined : line[at - 1];
    if (char !== "@" || (previous !== undefined && wordChar(previous))) {
      at += 1;
      continue;
    }
    const matched = matchAt(line, at + 1, candidates);
    if (matched === null) {
      at += 1;
      continue;
    }
    out.push({ botId: matched.botId, name: matched.name, start: offset + at, end: offset + matched.end });
    at = matched.end;
  }
}

function isReportOnlyMention(source: string, mention: ExplicitMemberMention): boolean {
  const { clause, after } = clauseFor(source, mention.start, mention.end);
  if (clause.includes("?") || clause.includes("\uFF1F")) return false;
  if (VOCATIVE_AFTER.test(after)) return false;
  if (KOREAN_DIRECTIVE.test(clause) || ENGLISH_DIRECTIVE.test(clause)) return false;
  if (KOREAN_SUBJECT.test(after) && KOREAN_REPORT_PREDICATE.test(clause)) return true;
  if (ENGLISH_REPORT_AFTER.test(after)) return true;
  return false;
}

function clauseFor(source: string, start: number, end: number): { readonly clause: string; readonly after: string } {
  const lineStart = source.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const lineEndFound = source.indexOf("\n", end);
  const lineEnd = lineEndFound === -1 ? source.length : lineEndFound;
  const line = source.slice(lineStart, lineEnd);
  const relStart = start - lineStart;
  const relEnd = end - lineStart;
  let clauseStart = 0;
  for (let i = relStart - 1; i >= 0; i -= 1) {
    const ch = line[i];
    if (ch === "\u3002" || ch === "\uFF01" || ch === "\uFF1F" || ch === ";") {
      clauseStart = i + 1;
      break;
    }
    if ((ch === "." || ch === "!" || ch === "?") && i + 1 < line.length && /\s/.test(line[i + 1] ?? "")) {
      clauseStart = i + 1;
      break;
    }
  }
  let clauseEnd = line.length;
  for (let i = relEnd; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\u3002" || ch === "\uFF01" || ch === "\uFF1F" || ch === ";") {
      clauseEnd = i + 1;
      break;
    }
    if ((ch === "." || ch === "!" || ch === "?") && (i + 1 === line.length || /\s/.test(line[i + 1] ?? ""))) {
      clauseEnd = i + 1;
      break;
    }
  }
  return {
    clause: line.slice(clauseStart, clauseEnd).trim(),
    after: line.slice(relEnd, clauseEnd),
  };
}

function mentionCandidates(members: readonly TeamRosterMember[]): MentionCandidate[] {
  const candidates: MentionCandidate[] = [];
  members.forEach((member, order) => {
    [member.id, member.name].forEach((label, place) => {
      if (label.length === 0) return;
      candidates.push({ botId: member.id, name: member.name, label: label.toLowerCase(), order: order * 2 + place });
    });
  });
  candidates.sort((left, right) => right.label.length - left.label.length || left.order - right.order);
  return candidates;
}

function matchAt(
  source: string,
  index: number,
  candidates: readonly MentionCandidate[],
): { readonly botId: string; readonly name: string; readonly end: number } | null {
  const rest = source.slice(index).toLowerCase();
  for (const candidate of candidates) {
    if (!rest.startsWith(candidate.label)) continue;
    const after = rest[candidate.label.length];
    if (after !== undefined && wordChar(after) && !/\p{Script=Hangul}/u.test(after)) continue;
    return { botId: candidate.botId, name: candidate.name, end: index + candidate.label.length };
  }
  return null;
}

function wordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}
