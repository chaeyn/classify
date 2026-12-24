import type { Conversation } from '../protocol';

export function unreadTotal(
  conversations: Readonly<Record<string, Conversation>>,
  hidden: readonly string[],
): number {
  const hiddenSet = new Set(hidden);
  let total = 0;
  for (const conversation of Object.values(conversations)) {
    // Seat conversations carry team-origin rows; their unread belongs to the team row.
    if (conversation.kind === 'seat') continue;
    if (conversation.kind === 'main' && hiddenSet.has(conversation.bot)) continue;
    total += conversation.unread;
  }
  return total;
}
