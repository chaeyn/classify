import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { TEAM_MEMBER_LIMIT, type Choice, type CommentInput, type Conversation, type MessageComment, type Params, type TeamMember, type TeamPostRole } from "@chaeyn/classify-protocol";
import { readBot, readConversation } from "../bots/bots.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { jsonOrNull, text, textOrNull } from "../db/rows.js";
import { choiceOf } from "./choice.js";
import { bodyWithComments, resolveCommentDetails } from "./comments.js";
import { dropConversation } from "./drop.js";
import { MethodError } from "../protocol/errors.js";

const KEY_LIMIT = 256;
const updateKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const deleteKeys = new WeakMap<DatabaseSync, Map<string, string>>();

export interface TeamRosterMember {
  readonly id: string;
  readonly name: string;
}

type TeamLineKind = "progress" | "choice";

export interface TeamThreadLine {
  readonly author: string;
  readonly botId: string | null;
  readonly text: string;
  readonly kind?: TeamLineKind;
  readonly choice?: Choice;
}

export const TEAM_THREAD_LIMIT = 12;
export const TEAM_THREAD_LINE_LIMIT = 300;
export const TEAM_ROUTING_THREAD_LIMIT = 18;
export const TEAM_ROUTING_THREAD_LINE_LIMIT = 450;

export function clipHeadTail(value: string, limit: number): string {
  if (value.length <= limit) return value;
  if (limit <= 1) return "…".slice(0, Math.max(0, limit));
  const head = Math.floor(limit * 0.6);
  const tail = Math.max(0, limit - head - 1);
  return `${value.slice(0, head)}…${tail === 0 ? "" : value.slice(value.length - tail)}`;
}

export function recentTeamLines(
  db: DatabaseSync,
  teamId: string,
  options: {
    readonly limit?: number;
    readonly lineLimit?: number;
    readonly excludePost?: string | readonly string[];
    readonly routing?: boolean;
  } = {},
): TeamThreadLine[] {
  const excluded = options.excludePost === undefined ? [] : Array.isArray(options.excludePost) ? options.excludePost : [options.excludePost];
  const routing = options.routing === true ? 1 : 0;
  const rows = db
    .prepare(
      `SELECT messages.id AS id, messages.text AS text, messages.kind AS kind, messages.data AS data,
              messages.author_bot_id AS bot_id, bots.name AS author
       FROM messages
       JOIN conversations ON conversations.id = messages.conversation_id
       LEFT JOIN bots ON bots.id = messages.author_bot_id
       LEFT JOIN turns ON turns.id = messages.turn_id
       WHERE messages.replaced_by IS NULL
         AND json_extract(messages.data, '$.planStep') IS NULL
         AND (? = 0 OR turns.plan_step IS NULL)
         AND ((messages.conversation_id = ? AND (messages.kind IN ('user', 'assistant') OR (? = 1 AND messages.kind = 'progress')))
           OR (conversations.kind = 'seat' AND conversations.team_id = ? AND (
             (messages.kind = 'assistant'
               AND (json_extract(turns.team, '$.role') IS NULL
                 OR json_extract(turns.team, '$.role') = 'answer'
                 OR (? = 1 AND json_extract(messages.data, '$.choice') IS NOT NULL)))
             OR (? = 1 AND messages.kind = 'progress' AND json_extract(messages.data, '$.send') = 1))))
       ORDER BY messages.created_at DESC, messages.seq DESC
       LIMIT ?`,
    )
    .all(
      routing,
      teamId,
      routing,
      teamId,
      routing,
      routing,
      (options.limit ?? TEAM_THREAD_LIMIT) + excluded.length,
    )
    .reverse()
    .filter((row) => !excluded.includes(text(row, "id")))
    .slice(-(options.limit ?? TEAM_THREAD_LIMIT));
  const lineLimit = options.lineLimit ?? TEAM_THREAD_LINE_LIMIT;
  return rows.map((row) => {
    const raw = textOrNull(row, "text") ?? "";
    const kind = text(row, "kind");
    const data = jsonOrNull(row, "data");
    const marker = routing === 1 ? lineKind(kind, data) : undefined;
    const choice = routing === 1 && marker === "choice" ? lineChoice(data) : null;
    return {
      author: kind === "user" ? "person" : (textOrNull(row, "author") ?? "a bot"),
      botId: textOrNull(row, "bot_id"),
      text: clipHeadTail(raw, lineLimit),
      ...(marker === undefined ? {} : { kind: marker }),
      ...(choice === null ? {} : { choice }),
    };
  });
}

function lineKind(kind: string, data: unknown): TeamLineKind | undefined {
  if (kind === "progress") return "progress";
  if (kind !== "assistant" || data === null || typeof data !== "object" || Array.isArray(data)) return undefined;
  const choice = (data as Record<string, unknown>)["choice"];
  return choice === undefined || choice === null ? undefined : "choice";
}

function lineChoice(data: unknown): Choice | null {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  return choiceOf((data as Record<string, unknown>)["choice"]);
}

export function teamThreadBlock(lines: readonly TeamThreadLine[], botId: string): string {
  const others = lines.filter((line) => line.botId !== botId);
  if (others.length === 0) return "";
  return `Recent team messages:\n${others.map((line) => `${line.author}: ${line.text}`).join("\n")}`;
}

interface MemberMention {
  readonly botId: string;
  readonly start: number;
  readonly end: number;
}

export function memberMentions(text: string, members: readonly TeamRosterMember[]): MemberMention[] {
  const candidates = mentionCandidates(members);
  const mentions: MemberMention[] = [];
  let offset = 0;
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (!quotedLine(line)) {
      if (index === 0) {
        const started = matchAt(line, 0, candidates);
        const next = started === null ? undefined : line[started.end];
        if (started !== null && (next === "," || next === ":")) {
          mentions.push({ botId: started.botId, start: offset, end: offset + started.end + 1 });
        }
      }
      let at = 0;
      while (at < line.length) {
        const char = line[at];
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
        mentions.push({ botId: matched.botId, start: offset + at, end: offset + matched.end });
        at = matched.end;
      }
    }
    offset += line.length + 1;
  });
  return mentions;
}

export function namedMembers(text: string, members: readonly TeamRosterMember[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const mention of memberMentions(text, members)) {
    if (seen.has(mention.botId)) continue;
    seen.add(mention.botId);
    found.push(mention.botId);
  }
  return found;
}

export interface TeamAssignment {
  readonly bot: string;
  readonly role: TeamPostRole;
  readonly turn?: boolean;
}

interface TeamCommentMember {
  readonly botId: string;
  readonly inSeat: boolean;
}

export interface TeamPostFacts {
  readonly roster: readonly TeamRosterMember[];
  readonly leader: string;
  readonly named: readonly string[];
  readonly quoted: QuotedRow | null;
  readonly author: { readonly botId: string; readonly inSeat: boolean } | null;
  readonly comments: readonly MessageComment[];
  readonly commentBotIds: readonly (string | null)[];
  readonly commentMembers: readonly TeamCommentMember[];
}

interface TeamDelivery {
  readonly bot: string;
  readonly conversationId: string;
  readonly text: string;
  readonly replyTo: string | undefined;
  readonly role: TeamPostRole;
  readonly turn: boolean;
}

interface TeamPlan {
  readonly leaderInTeam: boolean;
  readonly deliveries: readonly TeamDelivery[];
}

export function teamPostFacts(
  db: DatabaseSync,
  teamId: string,
  body: string,
  replyTo: string | undefined,
  comments: readonly CommentInput[] = [],
  hasAttachments = false,
): TeamPostFacts {
  const roster = teamRoster(db, teamId);
  const leader = roster[0]?.id;
  if (leader === undefined) throw new MethodError("not_found", `team ${teamId} has no members`);
  const quoted = replyTo === undefined ? null : quotedRow(db, replyTo);
  if (replyTo !== undefined && quoted === null) throw new MethodError("not_found", `no message ${replyTo} in this conversation`);
  const author = quoted === null ? null : memberOf(db, teamId, quoted, roster);
  const resolved = resolveCommentDetails(db, teamId, comments, { text: body, hasAttachments });
  const commentBotIds = resolved.map((entry) =>
    entry.authorBotId !== null && roster.some((member) => member.id === entry.authorBotId) ? entry.authorBotId : null,
  );
  const members = new Map<string, { botId: string; inSeat: boolean }>();
  resolved.forEach((entry, index) => {
    const botId = commentBotIds[index];
    if (botId === null || botId === undefined) return;
    const existing = members.get(botId);
    if (existing === undefined) members.set(botId, { botId, inSeat: entry.inSeat });
    else if (entry.inSeat && !existing.inSeat) members.set(botId, { botId, inSeat: true });
  });
  return {
    roster,
    leader,
    named: namedMembers(body, roster),
    quoted,
    author,
    comments: resolved.map((entry) => entry.comment),
    commentBotIds,
    commentMembers: [...members.values()],
  };
}

export function rulesRoles(facts: TeamPostFacts): TeamAssignment[] {
  const referenced = [
    ...(facts.author === null ? [] : [facts.author.botId]),
    ...facts.commentMembers.map((member) => member.botId),
  ];
  const named = facts.named.filter((botId) => !referenced.includes(botId));
  const answerers: string[] = [];
  for (const botId of [...referenced, ...named]) {
    if (!answerers.includes(botId)) answerers.push(botId);
  }
  if (answerers.length === 0) return [{ bot: facts.leader, role: "answer" }];
  return answerers.map((bot) => ({ bot, role: "answer" }));
}

export function planDeliveries(
  db: DatabaseSync,
  teamId: string,
  facts: TeamPostFacts,
  roles: readonly TeamAssignment[],
  body: string,
  replyTo: string | undefined,
  now: string,
): TeamPlan {
  const leaderInTeam =
    facts.author === null &&
    !facts.named.includes(facts.leader) &&
    roles.some((item) => item.bot === facts.leader && item.role === "answer");
  const commentedBody = bodyWithComments(facts.comments, body);
  const deliveries = roles
    .filter((item) => !(leaderInTeam && item.bot === facts.leader))
    .map(({ bot, role, turn }): TeamDelivery => {
      const seat = seatOf(db, teamId, bot, now);
      const run = role !== "read" || turn !== false;
      const author = facts.author;
      const own = author !== null && bot === author.botId;
      if (facts.quoted === null || (own && author.inSeat)) {
        return { bot, conversationId: seat, text: commentedBody, replyTo: own ? replyTo : undefined, role, turn: run };
      }
      return { bot, conversationId: seat, text: `${quoteLines(facts.quoted)}${commentedBody}`, replyTo: undefined, role, turn: run };
    });
  return { leaderInTeam, deliveries };
}

export function seatOf(db: DatabaseSync, teamId: string, botId: string, now: string): string {
  const row = db.prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ? AND bot_id = ?").get(teamId, botId);
  if (row !== undefined) return text(row, "id");
  if (readBot(db, botId) === null) throw new MethodError("not_found", `no conversation for ${botId}`);
  const id = insertSeat(db, teamId, botId, now);
  appendEvent(db, { type: "conversation", ref: teamId, createdAt: now });
  return id;
}

function insertSeat(db: DatabaseSync, teamId: string, botId: string, now: string): string {
  const id = randomUUID();
  db.prepare("INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES (?, ?, 'seat', ?, ?)").run(id, botId, teamId, now);
  return id;
}

function ensureSeats(db: DatabaseSync, teamId: string, memberIds: readonly string[], now: string): boolean {
  const existing = new Set(
    db
      .prepare("SELECT bot_id FROM conversations WHERE kind = 'seat' AND team_id = ?")
      .all(teamId)
      .map((row) => text(row, "bot_id")),
  );
  let added = false;
  for (const botId of memberIds) {
    if (existing.has(botId)) continue;
    insertSeat(db, teamId, botId, now);
    existing.add(botId);
    added = true;
  }
  return added;
}

export function teamOfSeat(db: DatabaseSync, conversationId: string): string | null {
  const row = db.prepare("SELECT team_id FROM conversations WHERE id = ? AND kind = 'seat'").get(conversationId);
  return row === undefined ? null : textOrNull(row, "team_id");
}

interface QuotedRow {
  readonly conversationId: string;
  readonly authorBotId: string | null;
  readonly text: string;
  readonly author: string | null;
}

function quotedRow(db: DatabaseSync, messageId: string): QuotedRow | null {
  const row = db
    .prepare(
      `SELECT messages.conversation_id AS conversation_id, messages.author_bot_id AS author_bot_id,
              messages.text AS text, bots.name AS author
       FROM messages LEFT JOIN bots ON bots.id = messages.author_bot_id
       WHERE messages.id = ?`,
    )
    .get(messageId);
  if (row === undefined) return null;
  return {
    conversationId: text(row, "conversation_id"),
    authorBotId: textOrNull(row, "author_bot_id"),
    text: textOrNull(row, "text") ?? "",
    author: textOrNull(row, "author"),
  };
}

function memberOf(
  db: DatabaseSync,
  teamId: string,
  quoted: QuotedRow,
  roster: readonly TeamRosterMember[],
): { readonly botId: string; readonly inSeat: boolean } | null {
  const row = db.prepare("SELECT bot_id, kind, team_id FROM conversations WHERE id = ?").get(quoted.conversationId);
  if (row === undefined) return null;
  const kind = text(row, "kind");
  const inRoster = (botId: string | null): botId is string =>
    botId !== null && roster.some((member) => member.id === botId);
  if (kind === "team") {
    if (quoted.conversationId !== teamId) return null;
    return inRoster(quoted.authorBotId) ? { botId: quoted.authorBotId, inSeat: false } : null;
  }
  const inSeat = kind === "seat" && textOrNull(row, "team_id") === teamId;
  if (!inSeat && kind !== "main") return null;
  const botId = text(row, "bot_id");
  return inRoster(botId) ? { botId, inSeat } : null;
}

function quoteLines(quoted: QuotedRow): string {
  const head = quoted.author === null ? "" : `${quoted.author} wrote:\n`;
  const lines = `${head}${quoted.text}`.split("\n").map((line) => (line.length > 0 ? `> ${line}` : ">"));
  return `${lines.join("\n")}\n\n`;
}

export function quotePrefix(db: DatabaseSync, messageId: string | undefined): string {
  if (messageId === undefined) return "";
  const quoted = quotedRow(db, messageId);
  return quoted === null ? "" : quoteLines(quoted);
}

export function teamRoster(db: DatabaseSync, conversationId: string): TeamRosterMember[] {
  return db
    .prepare(
      `SELECT bots.id AS id, bots.name AS name
       FROM team_members
       JOIN bots ON bots.id = team_members.bot_id
       WHERE team_members.conversation_id = ? AND bots.archived_at IS NULL AND bots.built_in IS NULL
       ORDER BY CASE team_members.role WHEN 'leader' THEN 0 ELSE 1 END, bots.id`,
    )
    .all(conversationId)
    .map((row) => ({ id: text(row, "id"), name: text(row, "name") }));
}

export function createTeam(db: DatabaseSync, params: Params<"team.create">, now: string): Conversation {
  return withTransaction(db, () => {
    const existing = db.prepare("SELECT kind FROM conversations WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      if (text(existing, "kind") !== "team") throw new MethodError("conflict", `conversation ${params.id} is not a team`);
      const conversation = readConversation(db, params.id);
      if (conversation === null) throw new MethodError("not_found", `no team ${params.id}`);
      return conversation;
    }
    const memberIds = uniqueBots(params.members);
    requireTeamSet(memberIds, params.coordinator);
    for (const botId of memberIds) requireLiveBot(db, botId);
    db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES (?, ?, 'team', ?, ?)").run(
      params.id,
      params.coordinator,
      params.title,
      now,
    );
    writeMembers(db, params.id, params.coordinator, memberIds);
    ensureSeats(db, params.id, memberIds, now);
    appendEvent(db, { type: "conversation", ref: params.id, createdAt: now });
    const conversation = readConversation(db, params.id);
    if (conversation === null) throw new Error("team insert did not return a row");
    return conversation;
  });
}

export type TeamUpdateRequest = Omit<Params<"team.update">, "key">;

export interface TeamUpdatePlan {
  readonly current: Conversation;
  readonly title: string | null;
  readonly coordinator: string;
  readonly memberIds: readonly string[];
  readonly nextMembers: readonly TeamMember[];
  readonly sameTitle: boolean;
  readonly sameOwner: boolean;
  readonly sameMembers: boolean;
  readonly membersChanged: boolean;
  readonly changed: boolean;
  readonly removed: readonly string[];
}

export function planTeamUpdate(db: DatabaseSync, params: TeamUpdateRequest): TeamUpdatePlan {
  const current = readConversation(db, params.id);
  if (current === null || current.kind !== "team") throw new MethodError("not_found", `no team ${params.id}`);
  const title = params.title === undefined ? current.title : params.title;
  const coordinator = params.coordinator ?? current.bot;
  const memberIds =
    params.members === undefined ? (current.members ?? []).map((member) => member.bot) : uniqueBots(params.members);
  requireTeamSet(memberIds, coordinator);
  for (const botId of memberIds) requireLiveBot(db, botId);
  const nextMembers = rolesFor(coordinator, memberIds);
  const sameTitle = current.title === title;
  const sameOwner = current.bot === coordinator;
  const sameMembers = sameMembership(current.members ?? [], nextMembers);
  const membersChanged = !sameOwner || !sameMembers;
  const changed = !sameTitle || membersChanged;
  const remaining = new Set(memberIds);
  const removed = (current.members ?? []).map((member) => member.bot).filter((botId) => !remaining.has(botId));
  return { current, title, coordinator, memberIds, nextMembers, sameTitle, sameOwner, sameMembers, membersChanged, changed, removed };
}

export function updateTeam(db: DatabaseSync, params: Params<"team.update">, now: string): Conversation {
  const remembered = updateKeys.get(db)?.get(params.key);
  if (remembered !== undefined) {
    const conversation = readConversation(db, remembered);
    if (conversation === null || conversation.kind !== "team") throw new MethodError("not_found", `no team ${remembered}`);
    return conversation;
  }
  const conversation = withTransaction(db, () => {
    const plan = planTeamUpdate(db, params);
    const current = plan.current;
    if (plan.changed) {
      db.prepare("UPDATE conversations SET title = ?, bot_id = ? WHERE id = ?").run(plan.title, plan.coordinator, current.id);
      if (plan.membersChanged) writeMembers(db, current.id, plan.coordinator, plan.memberIds);
    }
    if (ensureSeats(db, current.id, plan.memberIds, now) || plan.changed) {
      appendEvent(db, { type: "conversation", ref: current.id, createdAt: now });
    }
    const stored = readConversation(db, current.id);
    if (stored === null) throw new Error("team update did not return a row");
    return stored;
  });
  remember(updateKeys, db, params.key, conversation.id);
  return conversation;
}

export function teamDeletedWithKey(db: DatabaseSync, key: string, id: string): boolean {
  return deleteKeys.get(db)?.get(key) === id;
}

export function deleteTeam(db: DatabaseSync, params: Params<"team.delete">): boolean {
  if (teamDeletedWithKey(db, params.key, params.id)) return false;
  withTransaction(db, () => {
    const existing = db.prepare("SELECT kind FROM conversations WHERE id = ?").get(params.id);
    if (existing === undefined || text(existing, "kind") !== "team") {
      throw new MethodError("not_found", `no team ${params.id}`);
    }
    dropConversation(db, params.id);
  });
  remember(deleteKeys, db, params.key, params.id);
  return true;
}

function writeMembers(db: DatabaseSync, conversationId: string, coordinator: string, memberIds: readonly string[]): void {
  db.prepare("DELETE FROM team_members WHERE conversation_id = ?").run(conversationId);
  const insert = db.prepare("INSERT INTO team_members (conversation_id, bot_id, role) VALUES (?, ?, ?)");
  for (const botId of memberIds) insert.run(conversationId, botId, botId === coordinator ? "leader" : "member");
}

function rolesFor(coordinator: string, memberIds: readonly string[]): TeamMember[] {
  return memberIds.map((botId) => ({ bot: botId, role: botId === coordinator ? "leader" : "member" }));
}

function sameMembership(current: readonly TeamMember[], next: readonly TeamMember[]): boolean {
  if (current.length !== next.length) return false;
  const roles = new Map(current.map((member) => [member.bot, member.role]));
  return next.every((member) => roles.get(member.bot) === member.role);
}

function requireTeamSet(memberIds: readonly string[], coordinator: string): void {
  if (memberIds.length < 2 || memberIds.length > TEAM_MEMBER_LIMIT)
    throw new MethodError("invalid_params", `a team has 2 to ${String(TEAM_MEMBER_LIMIT)} bots`);
  if (!memberIds.includes(coordinator)) throw new MethodError("invalid_params", "the coordinator is not a member");
}

function requireLiveBot(db: DatabaseSync, id: string): void {
  const bot = readBot(db, id);
  if (bot === null || bot.builtIn !== undefined) throw new MethodError("not_found", `no bot ${id}`);
}

function uniqueBots(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

interface MentionCandidate {
  readonly botId: string;
  readonly label: string;
  readonly order: number;
}

function mentionCandidates(members: readonly TeamRosterMember[]): MentionCandidate[] {
  const candidates: MentionCandidate[] = [];
  members.forEach((member, order) => {
    [member.id, member.name].forEach((label, place) => {
      if (label.length === 0) return;
      candidates.push({ botId: member.id, label: label.toLowerCase(), order: order * 2 + place });
    });
  });
  candidates.sort((left, right) => right.label.length - left.label.length || left.order - right.order);
  return candidates;
}

function matchAt(source: string, index: number, candidates: readonly MentionCandidate[]): { botId: string; end: number } | null {
  const rest = source.slice(index).toLowerCase();
  for (const candidate of candidates) {
    if (!rest.startsWith(candidate.label)) continue;
    const after = rest[candidate.label.length];
    if (after !== undefined && wordChar(after) && !/\p{Script=Hangul}/u.test(after)) continue;
    return { botId: candidate.botId, end: index + candidate.label.length };
  }
  return null;
}

function quotedLine(line: string): boolean {
  return line.trimStart().startsWith(">");
}

function wordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}

function remember(map: WeakMap<DatabaseSync, Map<string, string>>, db: DatabaseSync, key: string, id: string): void {
  const keys = map.get(db) ?? new Map<string, string>();
  if (!map.has(db)) map.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, id);
}
