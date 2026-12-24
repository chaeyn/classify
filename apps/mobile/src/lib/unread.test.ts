/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation } from '../protocol';
import { unreadTotal } from './unread.ts';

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

test('leaves a hidden bot main out while counting its team and other chats', () => {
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
  };
  assert.equal(unreadTotal(conversations, []), 11);
  assert.equal(unreadTotal(conversations, ['scout']), 7);
});

test('does not count team-origin seat conversations as separate badge items', () => {
  const conversations: Record<string, Conversation> = {
    team: conversation('team', 'lead', 'team', 3),
    'seat-ada': conversation('seat-ada', 'ada', 'seat', 5, { team: 'team' }),
    'seat-lead': conversation('seat-lead', 'lead', 'seat', 2, { team: 'team' }),
  };
  assert.equal(unreadTotal(conversations, ['ada']), 3);
});
