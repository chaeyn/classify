import type { Bot, Conversation } from '../protocol';

export const ROSTER_CACHE_VERSION = 1 as const;
export const ROSTER_CACHE_DIR = 'roster-cache';

const MAX_CACHE_TEXT = 8 * 1024 * 1024;
const MAX_BOTS = 1000;
const MAX_CONVERSATIONS = 5000;
const MAX_PREFS = 500;
const CONVERSATION_KINDS = new Set(['main', 'briefing', 'team', 'worker', 'quick', 'seat']);
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DIGEST = /^[0-9a-f]{64}$/;

export type RosterData = {
  bots: readonly Bot[];
  conversations: readonly Conversation[];
  pins: readonly string[];
  hidden: readonly string[];
};

export type RosterCacheEntry = RosterData & {
  version: typeof ROSTER_CACHE_VERSION;
  savedAt: string;
  dataId?: string;
};

export type RosterScope = {
  url: string;
  device: string;
};

export type RosterCacheStorage = {
  read(name: string): Promise<string | null>;
  write(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
  clear?(): Promise<void>;
};

export type RosterCacheOptions = {
  storage: RosterCacheStorage;
  digest: (text: string) => Promise<string>;
  now?: () => string;
};

export type RosterCache = {
  read(scope: RosterScope, dataId?: string): Promise<RosterCacheEntry | null>;
  write(scope: RosterScope, data: RosterData, dataId?: string): Promise<void>;
  discard(scope: RosterScope): Promise<void>;
  discardAll(): Promise<void>;
};

type Rec = Record<string, unknown>;

const isRecord = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';
const isOptionalNullableString = (value: unknown): boolean =>
  value === undefined || value === null || typeof value === 'string';

function isIdList(value: unknown, max: number): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(isId);
}

function isAppearance(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return ['emoji', 'color', 'avatar', 'role'].every((key) => isOptionalString(value[key]));
}

function isChain(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 64 &&
      value.every((entry) => isRecord(entry) && isOptionalString(entry.account) && isOptionalString(entry.model)))
  );
}

function isBot(value: unknown): value is Bot {
  if (!isRecord(value)) return false;
  if (!isId(value.id) || typeof value.name !== 'string' || value.name.length > 200) return false;
  if (!isAppearance(value.appearance)) return false;
  if (value.orchestrator !== undefined && typeof value.orchestrator !== 'boolean') return false;
  if (!isChain(value.chain)) return false;
  if (!isOptionalNullableString(value.effort)) return false;
  if (!isOptionalNullableString(value.permission)) return false;
  if (value.allowlist !== undefined && !(Array.isArray(value.allowlist) && value.allowlist.every((e) => typeof e === 'string'))) return false;
  if (!isOptionalNullableString(value.device)) return false;
  if (value.createdAt !== undefined && typeof value.createdAt !== 'string') return false;
  if (value.builtIn !== undefined && typeof value.builtIn !== 'string') return false;
  if (value.checkIn !== undefined && value.checkIn !== null && typeof value.checkIn !== 'number') return false;
  if (!isOptionalNullableString(value.tier)) return false;
  if (value.handoff !== undefined && typeof value.handoff !== 'string') return false;
  if (value.handoffCountdown !== undefined && typeof value.handoffCountdown !== 'boolean') return false;
  if (value.approvalMinutes !== undefined && typeof value.approvalMinutes !== 'number') return false;
  return true;
}

function isTeamMembers(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 6 &&
      value.every((member) => isRecord(member) && isId(member.bot) && (member.role === 'leader' || member.role === 'member')))
  );
}

function isTeamSeats(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 64 &&
      value.every(
        (seat) =>
          isRecord(seat) &&
          isId(seat.bot) &&
          isId(seat.conversation) &&
          (seat.model === undefined || seat.model === null || isChainEntry(seat.model)) &&
          isOptionalNullableString(seat.effort),
      ))
  );
}

function isChainEntry(value: unknown): boolean {
  return value === null || (isRecord(value) && isOptionalString(value.account) && isOptionalString(value.model));
}

function isConversation(value: unknown): value is Conversation {
  if (!isRecord(value)) return false;
  if (!isId(value.id) || !isId(value.bot) || typeof value.kind !== 'string' || !CONVERSATION_KINDS.has(value.kind)) return false;
  for (const key of ['lastSeq', 'readSeq', 'unread'] as const) {
    const n = value[key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return false;
  }
  if (!isOptionalNullableString(value.title)) return false;
  if (value.model !== undefined && value.model !== null && !isChainEntry(value.model)) return false;
  if (!isOptionalNullableString(value.effort)) return false;
  if (!isOptionalNullableString(value.permission)) return false;
  if (!isOptionalNullableString(value.lastAt)) return false;
  if (!isOptionalNullableString(value.preview)) return false;
  if (!isTeamMembers(value.members)) return false;
  if (!isTeamSeats(value.seats)) return false;
  if (value.team !== undefined && typeof value.team !== 'string') return false;
  if (value.replySuggest !== undefined && typeof value.replySuggest !== 'boolean') return false;
  return true;
}

export function validateRosterCache(value: unknown): RosterCacheEntry | null {
  if (!isRecord(value)) return null;
  if (value.version !== ROSTER_CACHE_VERSION) return null;
  if (typeof value.savedAt !== 'string' || !ISO_TIMESTAMP.test(value.savedAt) || Number.isNaN(Date.parse(value.savedAt))) return null;
  if (value.dataId !== undefined && (typeof value.dataId !== 'string' || value.dataId.length < 1 || value.dataId.length > 128)) return null;
  if (!Array.isArray(value.bots) || value.bots.length > MAX_BOTS || !value.bots.every(isBot)) return null;
  if (!Array.isArray(value.conversations) || value.conversations.length > MAX_CONVERSATIONS || !value.conversations.every(isConversation)) return null;
  if (!isIdList(value.pins, MAX_PREFS) || !isIdList(value.hidden, MAX_PREFS)) return null;
  return {
    version: ROSTER_CACHE_VERSION,
    savedAt: value.savedAt,
    ...(value.dataId !== undefined ? { dataId: value.dataId } : {}),
    bots: value.bots as Bot[],
    conversations: value.conversations as Conversation[],
    pins: value.pins as string[],
    hidden: value.hidden as string[],
  };
}

export function parseRosterCache(raw: string): RosterCacheEntry | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_CACHE_TEXT) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return validateRosterCache(value);
}

export function serializeRosterCache(entry: RosterCacheEntry): string {
  const valid = validateRosterCache(entry);
  if (!valid) throw new Error('invalid roster cache entry');
  return JSON.stringify(valid);
}

export function rosterScopeText(scope: RosterScope): string {
  return `roster-cache:v${ROSTER_CACHE_VERSION}\n${scope.url}\n${scope.device}`;
}

export function rosterFileName(digest: string): string {
  const clean = digest.trim().toLowerCase();
  if (!DIGEST.test(clean)) throw new Error('invalid roster cache digest');
  return `roster-${clean}.json`;
}

export function createRosterCache(options: RosterCacheOptions): RosterCache {
  const now = options.now ?? (() => new Date().toISOString());

  const fileNameFor = async (scope: RosterScope): Promise<string> =>
    rosterFileName(await options.digest(rosterScopeText(scope)));

  const remove = async (name: string): Promise<void> => {
    try {
      await options.storage.remove(name);
    } catch {}
  };

  return {
    async read(scope, dataId) {
      let name: string;
      try {
        name = await fileNameFor(scope);
      } catch {
        return null;
      }
      let raw: string | null;
      try {
        raw = await options.storage.read(name);
      } catch {
        return null;
      }
      if (raw === null || raw === undefined) return null;
      const entry = parseRosterCache(raw);
      if (!entry) {
        await remove(name);
        return null;
      }
      if (dataId !== undefined && entry.dataId !== undefined && entry.dataId !== dataId) {
        await remove(name);
        return null;
      }
      return entry;
    },

    async write(scope, data, dataId) {
      let name: string;
      try {
        name = await fileNameFor(scope);
      } catch {
        return;
      }
      let text: string;
      try {
        const entry: RosterCacheEntry = {
          version: ROSTER_CACHE_VERSION,
          savedAt: now(),
          ...(dataId !== undefined ? { dataId } : {}),
          bots: data.bots,
          conversations: data.conversations,
          pins: data.pins,
          hidden: data.hidden,
        };
        text = serializeRosterCache(entry);
      } catch {
        return;
      }
      try {
        await options.storage.write(name, text);
      } catch {}
    },

    async discard(scope) {
      try {
        await remove(await fileNameFor(scope));
      } catch {}
    },

    async discardAll() {
      try {
        await options.storage.clear?.();
      } catch {}
    },
  };
}

export type RosterTimingSnapshot = {
  startedAt: number | null;
  firstListMs: number | null;
  serverSyncMs: number | null;
};

export type RosterTimer = {
  start(): void;
  firstList(): void;
  serverSync(): void;
  snapshot(): RosterTimingSnapshot;
};

export function createRosterTimer(now: () => number = () => Date.now()): RosterTimer {
  let startedAt: number | null = null;
  let firstListAt: number | null = null;
  let serverSyncAt: number | null = null;
  const elapsed = (at: number | null): number | null =>
    at === null || startedAt === null ? null : Math.max(0, at - startedAt);
  return {
    start() {
      startedAt = now();
      firstListAt = null;
      serverSyncAt = null;
    },
    firstList() {
      if (startedAt !== null && firstListAt === null) firstListAt = now();
    },
    serverSync() {
      if (startedAt !== null && serverSyncAt === null) serverSyncAt = now();
    },
    snapshot() {
      return {
        startedAt,
        firstListMs: elapsed(firstListAt),
        serverSyncMs: elapsed(serverSyncAt),
      };
    },
  };
}
