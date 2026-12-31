/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildHomeSections, homeSectionOrder, mainConversations, splitBots } from './homeSections.ts';
import { teamMemberIds } from './teams.ts';
import type { Bot, Conversation } from '../protocol';

function bot(id: string, name: string): Bot {
  return { id, name, appearance: { avatar: 'ball', color: '#66CDF9' } } as unknown as Bot;
}

function conversation(
  id: string,
  botId: string,
  kind: Conversation['kind'],
  lastAt: string,
  extra: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    bot: botId,
    kind,
    title: null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 1,
    readSeq: 1,
    unread: 0,
    lastAt,
    preview: null,
    ...extra,
  } as Conversation;
}

const bots = {
  a: bot('a', 'Alpha'),
  b: bot('b', 'Beta'),
  c: bot('c', 'Gamma'),
};

const conversations: Record<string, Conversation> = {
  mainA: conversation('mainA', 'a', 'main', '2026-12-22T10:00:00.000Z'),
  mainB: conversation('mainB', 'b', 'main', '2026-12-22T12:00:00.000Z'),
  mainC: conversation('mainC', 'c', 'main', '2026-12-22T11:00:00.000Z'),
  teamOne: conversation('teamOne', 'a', 'team', '2026-12-22T13:00:00.000Z', {
    title: 'Launch week',
    members: [
      { bot: 'a', role: 'leader' },
      { bot: 'b', role: 'member' },
    ],
    seats: [
      { bot: 'a', conversation: 'seat-a' },
      { bot: 'b', conversation: 'seat-b' },
    ],
  }),
  teamTwo: conversation('teamTwo', 'c', 'team', '2026-12-22T09:00:00.000Z', {
    title: 'Research crew',
    members: [{ bot: 'c', role: 'leader' }],
    seats: [{ bot: 'c', conversation: 'seat-c' }],
  }),
  quick: conversation('quick', 'a', 'quick', '2026-12-22T08:00:00.000Z', {
    preview: 'Quick side chat',
  }),
  briefing: conversation('briefing', 'b', 'briefing', '2026-12-22T07:00:00.000Z'),
  orphan: conversation('orphan', 'missing', 'team', '2026-12-22T14:00:00.000Z', {
    title: 'No bot',
  }),
};

test('teams get their own section and stay out of the normal Chats list', () => {
  const sections = buildHomeSections({ conversations, bots, query: '', showSide: false });
  assert.equal(sections.searching, false);
  assert.deepEqual(
    sections.teams.map((team) => team.id),
    ['teamOne', 'teamTwo'],
  );
  assert.deepEqual(
    sections.items.map((item) => (item.type === 'row' ? item.conversation.id : `more:${item.count}:${item.open}`)),
    ['mainB', 'mainC', 'mainA', 'more:2:false'],
  );
});

test('expanding quick chats and briefings keeps them after main chats and still hides teams', () => {
  const sections = buildHomeSections({ conversations, bots, query: '', showSide: true });
  assert.deepEqual(
    sections.items.map((item) => (item.type === 'row' ? item.conversation.id : `more:${item.count}:${item.open}`)),
    ['mainB', 'mainC', 'mainA', 'more:2:true', 'quick', 'briefing'],
  );
});

test('searching finds matching teams once without showing the Teams section', () => {
  const sections = buildHomeSections({ conversations, bots, query: 'launch', showSide: false });
  assert.equal(sections.searching, true);
  assert.deepEqual(sections.teams, []);
  assert.deepEqual(
    sections.items.map((item) => (item.type === 'row' ? item.conversation.id : item.type)),
    ['teamOne'],
  );
  const byBot = buildHomeSections({ conversations, bots, query: 'Gamma', showSide: false });
  assert.deepEqual(
    byBot.items.map((item) => (item.type === 'row' ? item.conversation.id : item.type)),
    ['mainC', 'teamTwo'],
  );
  const none = buildHomeSections({ conversations, bots, query: 'nothing matches', showSide: false });
  assert.deepEqual(none.items, []);
});

test('home keeps pinned order and only shows shortcuts for bots without a chat', () => {
  const mainOf = mainConversations(conversations);
  assert.deepEqual(Object.keys(mainOf).sort(), ['a', 'b', 'c']);
  const { pinned, others } = splitBots({ ...bots, d: bot('d', 'Delta') }, ['b', 'missing', 'a'], mainOf);
  assert.deepEqual(
    pinned.map((entry) => entry.id),
    ['b', 'a'],
  );
  assert.deepEqual(
    others.map((entry) => entry.id),
    ['d'],
  );
});

test('home sections read pinned bots, teams, bots, then chats', () => {
  assert.deepEqual(
    homeSectionOrder({ searching: false, pinned: 1, teams: 1, bots: 1, chats: 1 }),
    ['pinned', 'teams', 'bots', 'chats'],
  );
  assert.deepEqual(
    homeSectionOrder({ searching: false, pinned: 0, teams: 1, bots: 0, chats: 1 }),
    ['teams', 'chats'],
  );
  assert.deepEqual(
    homeSectionOrder({ searching: true, pinned: 1, teams: 1, bots: 1, chats: 1 }),
    [],
  );
});

test('team members combine listed members and seats without duplicates', () => {
  assert.deepEqual(teamMemberIds(conversations.teamOne), ['a', 'b']);
  assert.deepEqual(
    teamMemberIds({
      members: [{ bot: 'a', role: 'leader' }],
      seats: [
        { bot: 'a', conversation: 'seat-a' },
        { bot: 'c', conversation: 'seat-c' },
      ],
    } as Pick<Conversation, 'members' | 'seats'>),
    ['a', 'c'],
  );
});
