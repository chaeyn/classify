import type { Attachment, Attempt, Conversation, Message, QueuedItem, Result, Turn } from '../protocol';

export type ComposerPick = { key: string; name: string } & (
  { state: 'uploading' } | { state: 'ready'; attachment: Attachment }
);

type ComposerDraft = { text: string; picks: ComposerPick[] };

export function createComposerDrafts() {
  const drafts = new Map<string, ComposerDraft>();
  return {
    get: (id: string) => drafts.get(id),
    save(id: string, text: string, picks: ComposerPick[]) {
      const ready = picks.filter((pick) => pick.state === 'ready');
      if (text || ready.length) drafts.set(id, { text, picks: ready });
      else drafts.delete(id);
    },
    remove: (id: string) => drafts.delete(id),
    clear: () => drafts.clear(),
  };
}

export type MessageSearchHit = Result<'message.search'>['hits'][number];

export const MESSAGE_SEARCH_MIN = 2;
export const MESSAGE_SEARCH_LIMIT = 50;
export const SEARCH_DEBOUNCE_MS = 150;

export type QueueAction =
  | { readonly kind: 'edit'; readonly turn: string; readonly text: string }
  | { readonly kind: 'remove'; readonly turn: string }
  | { readonly kind: 'move'; readonly turn: string; readonly index: number }
  | { readonly kind: 'send-now'; readonly turn: string };

export function queueEditOffset(row: { y: number; height: number }, viewport: number): number {
  const padding = 12;
  return Math.max(0, row.y - padding, row.y + row.height + padding - viewport);
}

function reindex(items: readonly QueuedItem[]): QueuedItem[] {
  return items.map((item, position) => (item.position === position ? item : { ...item, position }));
}

export function applyQueueAction(items: readonly QueuedItem[], action: QueueAction): QueuedItem[] {
  switch (action.kind) {
    case 'edit':
      return reindex(items.map((item) => (item.turn === action.turn ? { ...item, text: action.text } : item)));
    case 'remove':
    case 'send-now':
      return reindex(items.filter((item) => item.turn !== action.turn));
    case 'move': {
      const from = items.findIndex((item) => item.turn === action.turn);
      const to = Math.max(0, Math.min(action.index, items.length - 1));
      const item = items[from];
      if (item === undefined || from === to) return [...items];
      const next = items.filter((_, index) => index !== from);
      next.splice(to, 0, item);
      return reindex(next);
    }
  }
}

export function queueCounts(items: readonly QueuedItem[]): { own: number; waiting: number } {
  const own = items.filter((item) => item.waitingFor === undefined).length;
  return { own, waiting: items.length - own };
}

export function searchQuery(raw: string): string | null {
  const text = raw.trim();
  return [...text].length < MESSAGE_SEARCH_MIN ? null : text;
}

export function conversationSearchIds(conversation: Pick<Conversation, 'id' | 'kind' | 'seats'>): string[] {
  if (conversation.kind !== 'team') return [conversation.id];
  return [conversation.id, ...(conversation.seats ?? []).map((seat) => seat.conversation)];
}

export function hitsForConversation(
  hits: readonly MessageSearchHit[],
  conversation: Pick<Conversation, 'id' | 'kind' | 'seats'>,
): MessageSearchHit[] {
  const ids = new Set(conversationSearchIds(conversation));
  return hits.filter((hit) => ids.has(hit.conversation));
}

export function includeTeamReplies(
  hits: readonly MessageSearchHit[],
  conversation: Pick<Conversation, 'id' | 'kind' | 'seats'>,
  messages: readonly Message[],
  query: string,
): MessageSearchHit[] {
  const scoped = hitsForConversation(hits, conversation);
  if (conversation.kind !== 'team' || !query.trim()) return scoped;
  const seats = new Map(conversation.seats?.map((seat) => [seat.conversation, seat.bot]));
  const found = new Set(scoped.map((hit) => hit.message));
  const needle = query.trim().toLowerCase();
  for (const message of messages) {
    if (message.kind !== 'assistant' || message.replaced || found.has(message.id)) continue;
    const bot = seats.get(message.conversation);
    if (!bot) continue;
    const start = message.text.toLowerCase().indexOf(needle);
    if (start === -1) continue;
    const end = start + needle.length;
    const before = message.text.slice(Math.max(0, start - 42), start);
    const after = message.text.slice(end, end + 60);
    scoped.push({
      message: message.id,
      conversation: message.conversation,
      bot,
      seq: message.seq,
      createdAt: message.createdAt,
      snippet: (before + '«' + message.text.slice(start, end) + '»' + after).replace(/\*\*/g, ''),
    });
    found.add(message.id);
  }
  return scoped.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MESSAGE_SEARCH_LIMIT);
}

export type SnippetPart = { readonly text: string; readonly marked: boolean };

export function snippetParts(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  for (const piece of snippet.split(/(«[^»]*»)/u)) {
    if (piece === '') continue;
    if (piece.startsWith('«') && piece.endsWith('»')) {
      parts.push({ text: piece.slice(1, -1), marked: true });
    } else {
      parts.push({ text: piece, marked: false });
    }
  }
  return parts;
}

export function matchParts(text: string, query: string): SnippetPart[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [{ text, marked: false }];
  const lower = text.toLowerCase();
  const parts: SnippetPart[] = [];
  let from = 0;
  for (;;) {
    const at = lower.indexOf(needle, from);
    if (at < 0) break;
    if (at > from) parts.push({ text: text.slice(from, at), marked: false });
    parts.push({ text: text.slice(at, at + needle.length), marked: true });
    from = at + needle.length;
  }
  if (parts.length === 0) return [{ text, marked: false }];
  if (from < text.length) parts.push({ text: text.slice(from), marked: false });
  return parts;
}

const missing = (value: unknown): boolean => value === undefined || value === null;

export function suggestionAfter(
  messages: readonly Message[],
  turns: Readonly<Record<string, Turn>>,
  running: boolean,
): number | null {
  if (running) return null;
  let last: Message | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && !message.replaced) {
      last = message;
      break;
    }
  }
  if (!last || last.kind !== 'assistant') return null;
  if (last.post === 'progress') return null;
  if (last.text.trim() === '') return null;
  if (last.choice && missing(last.choice.answer)) return null;
  if (last.run && missing(last.run.outcome)) return null;
  if (last.secret && missing(last.secret.outcome)) return null;
  if (last.turn !== null) {
    const turn = turns[last.turn];
    if (turn && turn.state !== 'done') return null;
  }
  return last.seq;
}

export type FailedReply = {
  readonly turnId: string | null;
  readonly error: string;
  readonly attempts: readonly Attempt[];
  readonly model: string | null;
};

export function failedReply(message: Message, turns: Readonly<Record<string, Turn>>): FailedReply | null {
  if (message.kind !== 'event' || message.type !== 'turn-failed') return null;
  const turn = message.turn === null ? undefined : turns[message.turn];
  const attempts = turn?.attempts ?? [];
  const failed = [...attempts].reverse().find((attempt) => attempt.outcome === 'failed');
  return { turnId: message.turn, error: message.text, attempts, model: failed?.model ?? null };
}

export function retryableTurnId(turns: Readonly<Record<string, Turn>>, running: boolean): string | null {
  if (running) return null;
  let latest: Turn | null = null;
  for (const turn of Object.values(turns)) {
    if (latest === null) {
      latest = turn;
      continue;
    }
    const at = Date.parse(turn.startedAt);
    const best = Date.parse(latest.startedAt);
    if (at > best || (at === best && turn.id > latest.id)) latest = turn;
  }
  if (latest === null) return null;
  return latest.state === 'error' || latest.state === 'interrupted' ? latest.id : null;
}

function isOwnerPrompt(message: Extract<Message, { kind: 'user' }>): boolean {
  return !message.team && !message.exchange && !message.planInput && !message.runResult;
}

export function editableMessage(
  messages: readonly Message[],
  running: boolean,
): Extract<Message, { kind: 'user' }> | null {
  if (running) return null;
  const ordered = [...messages].filter((message) => !message.replaced).sort((a, b) => a.seq - b.seq);
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const message = ordered[index];
    if (message?.kind === 'user' && isOwnerPrompt(message)) return message;
  }
  return null;
}

export function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
  }
  return String(error);
}
