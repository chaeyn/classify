import type { MessageKey } from '../i18n';
import type {
  Conversation,
  Elicitation,
  ElicitationAction,
  ElicitationState,
  Params,
} from '../protocol';

export type ElicitationOutcome =
  | 'accepted'
  | 'declined'
  | 'cancelled'
  | 'expired'
  | 'already-answered';

export const ELICITATION_OUTCOME_KEYS: Record<ElicitationOutcome, MessageKey> = {
  accepted: 'elicitations.resolved.accepted',
  declined: 'elicitations.resolved.declined',
  cancelled: 'elicitations.resolved.cancelled',
  expired: 'elicitations.resolved.expired',
  'already-answered': 'elicitations.resolved.alreadyAnswered',
};

export const ELICITATION_RESOLVED_TTL_MS = 8_000;

const TERMINAL_STATES: ReadonlySet<ElicitationState> = new Set([
  'accepted',
  'declined',
  'cancelled',
  'expired',
]);

export function isTerminalElicitationState(state: ElicitationState): boolean {
  return TERMINAL_STATES.has(state);
}

export function elicitationOutcomeOfState(state: ElicitationState): ElicitationOutcome | null {
  switch (state) {
    case 'accepted':
      return 'accepted';
    case 'declined':
      return 'declined';
    case 'cancelled':
      return 'cancelled';
    case 'expired':
      return 'expired';
    case 'pending':
      return null;
  }
}

export function elicitationOutcomeOfAction(action: ElicitationAction): ElicitationOutcome {
  switch (action) {
    case 'accept':
      return 'accepted';
    case 'decline':
      return 'declined';
    case 'cancel':
      return 'cancelled';
  }
}

export type ElicitationMethod = 'elicitation.list' | 'elicitation.answer';

export function elicitationMethodSupported(
  features: readonly string[] | null | undefined,
  method: ElicitationMethod,
): boolean {
  if (features === undefined) return false;
  return features === null || features.includes(method);
}

export type ElicitationRecord = Readonly<Record<string, Elicitation>>;

function sameElicitation(left: Elicitation, right: Elicitation): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function upsertElicitation(
  current: ElicitationRecord,
  incoming: Elicitation,
  blocked?: ReadonlySet<string>,
): ElicitationRecord {
  if (blocked?.has(incoming.id) === true) return current;
  const existing = current[incoming.id];
  if (existing === undefined) return { ...current, [incoming.id]: incoming };
  if (isTerminalElicitationState(existing.state)) return current;
  if (isTerminalElicitationState(incoming.state)) {
    return { ...current, [incoming.id]: incoming };
  }
  if (sameElicitation(existing, incoming)) return current;
  return { ...current, [incoming.id]: incoming };
}

export function upsertElicitations(
  current: ElicitationRecord,
  incoming: readonly Elicitation[],
  blocked?: ReadonlySet<string>,
): ElicitationRecord {
  let next = current;
  for (const item of incoming) next = upsertElicitation(next, item, blocked);
  return next;
}

export function dropElicitation(current: ElicitationRecord, id: string): ElicitationRecord {
  if (!(id in current)) return current;
  const next = { ...current };
  delete next[id];
  return next;
}

export function pendingElicitationsById(items: readonly Elicitation[]): ElicitationRecord {
  const record: Record<string, Elicitation> = {};
  for (const item of items) if (item.state === 'pending') record[item.id] = item;
  return record;
}

export function effectiveElicitationState(item: Elicitation, now: number): ElicitationState {
  if (item.state === 'pending' && Date.parse(item.expiresAt) <= now) return 'expired';
  return item.state;
}

export function isElicitationExpired(item: Elicitation, now: number): boolean {
  return effectiveElicitationState(item, now) === 'expired';
}

export function resolveExpiredElicitation(item: Elicitation, now: number): Elicitation {
  if (item.state !== 'pending' || Date.parse(item.expiresAt) > now) return item;
  return { ...item, state: 'expired', decidedBy: null, decidedAt: new Date(now).toISOString() };
}

export function elicitationConversationIds(
  conversationId: string,
  conversation?: Pick<Conversation, 'kind' | 'seats'>,
): string[] {
  const ids = [conversationId];
  if (conversation?.kind !== 'team') return ids;
  for (const seat of conversation.seats ?? []) {
    if (!ids.includes(seat.conversation)) ids.push(seat.conversation);
  }
  return ids;
}

export type LocalElicitationOutcome = {
  readonly item: Elicitation;
  readonly outcome: ElicitationOutcome;
  readonly at: number;
};

export type LocalElicitationOutcomes = Readonly<Record<string, LocalElicitationOutcome>>;

export function rememberLocalOutcome(
  current: LocalElicitationOutcomes,
  item: Elicitation,
  outcome: ElicitationOutcome,
  now: number,
): LocalElicitationOutcomes {
  return { ...current, [item.id]: { item, outcome, at: now } };
}

export function pruneLocalOutcomes(
  current: LocalElicitationOutcomes,
  now: number,
  ttlMs: number = ELICITATION_RESOLVED_TTL_MS,
): LocalElicitationOutcomes {
  let changed = false;
  const next: Record<string, LocalElicitationOutcome> = {};
  for (const [id, entry] of Object.entries(current)) {
    if (now - entry.at < ttlMs) next[id] = entry;
    else changed = true;
  }
  return changed ? next : current;
}

export type ResolvedElicitationCard = {
  readonly item: Elicitation;
  readonly outcome: ElicitationOutcome;
};

export type ElicitationCards = {
  readonly pending: readonly Elicitation[];
  readonly resolved: readonly ResolvedElicitationCard[];
};

export function elicitationCards(input: {
  readonly items: readonly Elicitation[];
  readonly conversationIds: ReadonlySet<string>;
  readonly local?: LocalElicitationOutcomes;
  readonly now: number;
  readonly resolvedTtlMs?: number;
}): ElicitationCards {
  const ttl = input.resolvedTtlMs ?? ELICITATION_RESOLVED_TTL_MS;
  const local = input.local ?? {};
  const pending: Elicitation[] = [];
  const resolved: ResolvedElicitationCard[] = [];
  const displayed = new Set<string>();
  for (const item of input.items) {
    if (!input.conversationIds.has(item.conversation)) continue;
    displayed.add(item.id);
    if (item.state !== 'pending') {
      const outcome = elicitationOutcomeOfState(item.state);
      if (outcome === null) continue;
      const decided = item.decidedAt ? Date.parse(item.decidedAt) : NaN;
      const at = Number.isFinite(decided) ? decided : Date.parse(item.expiresAt);
      if (Number.isFinite(at) && input.now - at >= ttl) continue;
      resolved.push({ item, outcome });
      continue;
    }
    const localOutcome = local[item.id];
    if (localOutcome !== undefined && input.now - localOutcome.at < ttl) {
      resolved.push({ item: localOutcome.item, outcome: localOutcome.outcome });
      continue;
    }
    const expiresAt = Date.parse(item.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt <= input.now) {
      if (input.now - expiresAt < ttl) resolved.push({ item, outcome: 'expired' });
      continue;
    }
    pending.push(item);
  }
  for (const [id, localOutcome] of Object.entries(local)) {
    if (displayed.has(id)) continue;
    if (!input.conversationIds.has(localOutcome.item.conversation)) continue;
    if (input.now - localOutcome.at >= ttl) continue;
    resolved.push({ item: localOutcome.item, outcome: localOutcome.outcome });
  }
  return { pending, resolved };
}

export function elicitationCountdown(expiresAt: string, now: number): string | null {
  const remainingMs = Date.parse(expiresAt) - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`;
}

const TOOL_WORDS = /[_-]+/g;

function capitalize(value: string): string {
  const words = value.replace(TOOL_WORDS, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

interface ToolParts {
  readonly service: string;
  readonly account: string | null;
  readonly action: string;
}

function parseToolId(raw: string): ToolParts | null {
  const text = raw.trim();
  const mcp = /^mcp__([^_][^\s]*?)__(\S+)$/i.exec(text);
  if (mcp) return { service: mcp[1] ?? '', account: null, action: mcp[2] ?? '' };
  const slash = /^([\w-]+)\/([\w.-]+)\s+(\w[\w-]*)$/.exec(text);
  if (slash) return { service: slash[1] ?? '', account: slash[2] ?? null, action: slash[3] ?? '' };
  const plain = /^([\w-]+)\s+(\w+_[\w-]+)$/.exec(text);
  if (plain) return { service: plain[1] ?? '', account: null, action: plain[2] ?? '' };
  return null;
}

export function toolDisplayName(raw: string): string {
  const parts = parseToolId(raw);
  if (!parts) return raw;
  const service = capitalize(parts.service);
  const account = parts.account ? ` (${parts.account})` : '';
  const action = parts.action.replace(TOOL_WORDS, ' ').trim().toLowerCase();
  return `${service}${account}: ${action}`;
}

export type ElicitationAnswerParams = Params<'elicitation.answer'>;

export function elicitationAnswerParams(
  item: Pick<Elicitation, 'id' | 'address' | 'tool' | 'step'>,
  action: ElicitationAction,
  content?: Record<string, unknown>,
): ElicitationAnswerParams {
  return {
    id: item.id,
    connection: item.address,
    tool: item.tool,
    step: item.step,
    action,
    ...(action === 'accept' && content !== undefined ? { content } : {}),
  };
}

export type ElicitationAnswerResult =
  | { readonly ok: true; readonly item: Elicitation }
  | {
      readonly ok: false;
      readonly reason:
        | 'already-answered'
        | 'invalid_params'
        | 'unsupported'
        | 'failed'
        | 'busy';
      readonly message?: string;
    };

function errorDetails(error: unknown): { code: string | null; message: string | undefined } {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; message?: unknown };
    return {
      code: typeof record.code === 'string' ? record.code : null,
      message:
        typeof record.message === 'string' && record.message !== '' ? record.message : undefined,
    };
  }
  if (typeof error === 'string' && error !== '') return { code: null, message: error };
  return { code: null, message: undefined };
}

export function classifyElicitationAnswerError(error: unknown): ElicitationAnswerResult {
  const { code, message } = errorDetails(error);
  if (code === 'conflict' || code === 'not_found') {
    return { ok: false, reason: 'already-answered' };
  }
  if (code === 'invalid_params') {
    return {
      ok: false,
      reason: 'invalid_params',
      ...(message === undefined ? {} : { message }),
    };
  }
  if (code === 'unknown_method' || code === 'outdated') {
    return {
      ok: false,
      reason: 'unsupported',
      ...(message === undefined ? {} : { message }),
    };
  }
  return {
    ok: false,
    reason: 'failed',
    ...(message === undefined ? {} : { message }),
  };
}

export async function sendElicitationAnswer(input: {
  readonly item: Elicitation;
  readonly action: ElicitationAction;
  readonly content?: Record<string, unknown>;
  readonly inFlight?: Set<string>;
  readonly send: (params: ElicitationAnswerParams) => Promise<Elicitation>;
}): Promise<ElicitationAnswerResult> {
  if (input.item.state !== 'pending') return { ok: false, reason: 'already-answered' };
  if (input.inFlight?.has(input.item.id) === true) return { ok: false, reason: 'busy' };
  input.inFlight?.add(input.item.id);
  try {
    const updated = await input.send(
      elicitationAnswerParams(input.item, input.action, input.content),
    );
    return { ok: true, item: updated };
  } catch (error) {
    return classifyElicitationAnswerError(error);
  } finally {
    input.inFlight?.delete(input.item.id);
  }
}
