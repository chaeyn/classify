import type { Bot, Conversation } from '../protocol';

export type HomeItem =
  | { type: 'row'; conversation: Conversation }
  | { type: 'more'; count: number; open: boolean };

export type HomeSections = {
  searching: boolean;
  teams: Conversation[];
  items: HomeItem[];
};

const SHOWN_KINDS: readonly Conversation['kind'][] = ['main', 'team', 'quick', 'briefing'];

const byRecent = (a: Conversation, b: Conversation) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '');
const isSide = (c: Conversation) => c.kind === 'quick' || c.kind === 'briefing';

export function mainConversations(conversations: Readonly<Record<string, Conversation>>): Record<string, Conversation> {
  const map: Record<string, Conversation> = {};
  for (const c of Object.values(conversations)) if (c.kind === 'main') map[c.bot] = c;
  return map;
}

export function splitBots(
  bots: Readonly<Record<string, Bot>>,
  pins: readonly string[],
  mainOf: Readonly<Record<string, Conversation>>,
): { pinned: Bot[]; others: Bot[] } {
  const pinned = pins.map((id) => bots[id]).filter((b): b is Bot => !!b);
  const pinnedIds = new Set(pinned.map((b) => b.id));
  const others = Object.values(bots)
    .filter((b) => !pinnedIds.has(b.id))
    .sort((a, b) => (mainOf[b.id]?.lastAt ?? '').localeCompare(mainOf[a.id]?.lastAt ?? ''));
  return { pinned, others };
}

const SECTION_ORDER = ['pinned', 'teams', 'bots', 'chats'] as const;

export type HomeSection = (typeof SECTION_ORDER)[number];

export function homeSectionOrder(input: {
  searching: boolean;
  pinned: number;
  teams: number;
  bots: number;
  chats: number;
}): HomeSection[] {
  if (input.searching) return [];
  return SECTION_ORDER.filter((section) => input[section] > 0);
}

export function buildHomeSections(input: {
  conversations: Readonly<Record<string, Conversation>>;
  bots: Readonly<Record<string, Bot>>;
  query: string;
  showSide: boolean;
}): HomeSections {
  const q = input.query.trim().toLowerCase();
  const all = Object.values(input.conversations).filter(
    (c) => input.bots[c.bot] !== undefined && SHOWN_KINDS.includes(c.kind),
  );
  if (q) {
    return {
      searching: true,
      teams: [],
      items: all
        .filter((c) => [c.title, input.bots[c.bot]?.name, c.preview].some((s) => s?.toLowerCase().includes(q)))
        .sort(byRecent)
        .map((conversation) => ({ type: 'row', conversation })),
    };
  }
  const teams = Object.values(input.conversations).filter(
    (c) => c.kind === 'team' && input.bots[c.bot] !== undefined,
  );
  const items: HomeItem[] = all
    .filter((c) => c.kind !== 'team' && !isSide(c))
    .sort(byRecent)
    .map((conversation) => ({ type: 'row', conversation }));
  const side = all.filter(isSide).sort(byRecent);
  if (side.length) {
    items.push({ type: 'more', count: side.length, open: input.showSide });
    if (input.showSide) {
      items.push(...side.map((conversation): HomeItem => ({ type: 'row', conversation })));
    }
  }
  return { searching: false, teams, items };
}
