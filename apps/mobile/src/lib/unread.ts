import type { Approval, Conversation } from '../protocol';

export function unreadTotal(
  conversations: Readonly<Record<string, Conversation>>,
  hidden: readonly string[],
): number {
  const hiddenSet = new Set(hidden);
  let total = 0;
  for (const conversation of Object.values(conversations)) {
    if (conversation.kind === 'team') {
      total += conversation.unread;
      continue;
    }
    if (conversation.kind !== 'main') continue;
    if (hiddenSet.has(conversation.bot)) continue;
    total += conversation.unread;
  }
  return total;
}

export function pendingApprovalCount(
  approvals: Readonly<Record<string, Approval>>,
  now: number,
): number {
  let count = 0;
  for (const approval of Object.values(approvals)) {
    if (approval.state === 'pending' && Date.parse(approval.expiresAt) > now) count += 1;
  }
  return count;
}

export function nextApprovalExpiry(
  approvals: Readonly<Record<string, Approval>>,
  now: number,
): number | null {
  let earliest: number | null = null;
  for (const approval of Object.values(approvals)) {
    if (approval.state !== 'pending') continue;
    const expiry = Date.parse(approval.expiresAt);
    if (!(expiry > now)) continue;
    if (earliest === null || expiry < earliest) earliest = expiry;
  }
  return earliest;
}
