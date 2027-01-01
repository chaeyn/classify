/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Approval, Conversation } from '../protocol';
import { nextApprovalExpiry, pendingApprovalCount, unreadTotal } from './unread.ts';

function conversation(
  id: string,
  bot: string,
  kind: Conversation['kind'],
  unread: number,
  extra: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    bot,
    kind,
    title: null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 1,
    readSeq: 1,
    unread,
    ...extra,
  } as unknown as Conversation;
}

function approval(id: string, state: Approval['state'], expiresAt: number): Approval {
  return {
    id,
    bot: 'ada',
    conversation: null,
    tool: 'run',
    summary: 'Test approval',
    detail: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: new Date(expiresAt).toISOString(),
    state,
    decidedBy: null,
    decidedAt: null,
    kind: 'ask',
  } as unknown as Approval;
}

const NOW = Date.parse('2026-01-01T12:00:00.000Z');

test('counts only visible main and team conversations', () => {
  const conversations: Record<string, Conversation> = {
    'main-hidden': conversation('main-hidden', 'scout', 'main', 4),
    'main-shown': conversation('main-shown', 'ada', 'main', 2),
    team: conversation('team', 'scout', 'team', 3, {
      title: 'Desk',
      members: [
        { bot: 'scout', role: 'leader' },
        { bot: 'ada', role: 'member' },
      ],
      seats: [
        { bot: 'scout', conversation: 'seat-scout' },
        { bot: 'ada', conversation: 'seat-ada' },
      ],
    }),
    quick: conversation('quick', 'ada', 'quick', 1),
    briefing: conversation('briefing', 'ada', 'briefing', 1),
    'worker-one': conversation('worker-one', 'ada', 'worker', 400),
    'worker-two': conversation('worker-two', 'ada', 'worker', 51),
  };
  assert.equal(unreadTotal(conversations, []), 9);
  assert.equal(unreadTotal(conversations, ['scout']), 5);
});

test('does not count team-origin seat conversations as separate badge items', () => {
  const conversations: Record<string, Conversation> = {
    team: conversation('team', 'lead', 'team', 3),
    'seat-ada': conversation('seat-ada', 'ada', 'seat', 5, { team: 'team' }),
    'seat-lead': conversation('seat-lead', 'lead', 'seat', 2, { team: 'team' }),
  };
  assert.equal(unreadTotal(conversations, ['ada']), 3);
});

test('counts only pending approvals whose expiry is still in the future', () => {
  const approvals: Record<string, Approval> = {
    unexpired: approval('unexpired', 'pending', NOW + 60_000),
    expired: approval('expired', 'pending', NOW - 1),
    boundary: approval('boundary', 'pending', NOW),
    allowed: approval('allowed', 'allowed', NOW + 60_000),
    denied: approval('denied', 'denied', NOW + 60_000),
    expiredState: approval('expiredState', 'expired', NOW + 60_000),
  };
  assert.equal(pendingApprovalCount(approvals, NOW), 1);
  assert.equal(pendingApprovalCount(approvals, NOW + 60_000), 0);
});

test('finds the earliest future expiry of a pending approval', () => {
  const approvals: Record<string, Approval> = {
    late: approval('late', 'pending', NOW + 120_000),
    expired: approval('expired', 'pending', NOW - 1),
    soon: approval('soon', 'pending', NOW + 30_000),
    allowed: approval('allowed', 'allowed', NOW + 10_000),
  };
  assert.equal(nextApprovalExpiry(approvals, NOW), NOW + 30_000);
  assert.equal(nextApprovalExpiry(approvals, NOW + 30_000), NOW + 120_000);
  assert.equal(nextApprovalExpiry({ allowed: approvals.allowed }, NOW), null);
  assert.equal(nextApprovalExpiry({}, NOW), null);
});
