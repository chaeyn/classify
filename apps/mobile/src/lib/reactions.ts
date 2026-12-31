import type { MessageKey } from '../i18n/messages';

export const ME = '';

export type ReactionView = {
  readonly emoji: string;
  readonly count: number;
  readonly mine: boolean;
};

export const REACTIONS: readonly { readonly emoji: string; readonly key: MessageKey }[] = [
  { emoji: '👍', key: 'chat.reaction.thumbsUp' },
  { emoji: '👎', key: 'chat.reaction.thumbsDown' },
  { emoji: '❤️', key: 'chat.reaction.heart' },
  { emoji: '😂', key: 'chat.reaction.laughing' },
  { emoji: '🎉', key: 'chat.reaction.party' },
  { emoji: '🙏', key: 'chat.reaction.thanks' },
];

export type ReactionActors = Readonly<Record<string, readonly string[]>>;
export type ReactionActorState = Readonly<Record<string, ReactionActors>>;

export function reactionKey(emoji: string): MessageKey | null {
  return REACTIONS.find((reaction) => reaction.emoji === emoji)?.key ?? null;
}

export function reactionActorOf(bot: string | null): string {
  return bot ?? ME;
}

export function toggleReaction(
  current: readonly ReactionView[],
  emoji: string,
): { views: ReactionView[]; remove: boolean } {
  const existing = current.find((view) => view.emoji === emoji);
  if (existing?.mine) {
    const views = current.flatMap((view): ReactionView[] =>
      view.emoji !== emoji
        ? [view]
        : view.count > 1
          ? [{ ...view, count: view.count - 1, mine: false }]
          : [],
    );
    return { views, remove: true };
  }
  const views = existing
    ? current.map((view) =>
        view.emoji === emoji ? { ...view, count: view.count + 1, mine: true } : view,
      )
    : [...current, { emoji, count: 1, mine: true }];
  return { views, remove: false };
}

export function applyReactionActor(
  actors: ReactionActors,
  emoji: string,
  actor: string,
  removed: boolean,
): ReactionActors {
  const current = actors[emoji] ?? [];
  const next = removed
    ? current.filter((candidate) => candidate !== actor)
    : current.includes(actor)
      ? current
      : [...current, actor];
  if (next === current) return actors;
  if (removed && next.length === current.length) return actors;
  const copy: Record<string, readonly string[]> = { ...actors };
  if (next.length === 0) delete copy[emoji];
  else copy[emoji] = next;
  return copy;
}

export function applyReactionEvent(
  state: ReactionActorState,
  event: {
    readonly message: string;
    readonly emoji: string;
    readonly bot: string | null;
    readonly removed: boolean;
  },
): ReactionActorState {
  const actors = state[event.message] ?? {};
  const next = applyReactionActor(actors, event.emoji, reactionActorOf(event.bot), event.removed);
  if (next === actors) return state;
  const copy: Record<string, ReactionActors> = { ...state };
  if (Object.keys(next).length === 0) delete copy[event.message];
  else copy[event.message] = next;
  return copy;
}

export function restoreReactionPage(
  state: ReactionActorState,
  messages: readonly { id: string }[],
  reactions: readonly { message: string; bot: string | null; emoji: string }[],
): ReactionActorState {
  const next: Record<string, ReactionActors> = { ...state };
  for (const { id } of messages) delete next[id];
  for (const { message, bot, emoji } of reactions) {
    next[message] = applyReactionActor(next[message] ?? {}, emoji, reactionActorOf(bot), false);
  }
  return next;
}

export function reactionViews(actors: ReactionActors | undefined): ReactionView[] {
  if (actors === undefined) return [];
  return Object.entries(actors).flatMap(([emoji, list]) =>
    list.length === 0 ? [] : [{ emoji, count: list.length, mine: list.includes(ME) }],
  );
}
