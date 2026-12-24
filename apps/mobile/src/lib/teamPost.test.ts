/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot, Conversation, Message, TeamRoute } from '../protocol';
import {
  answeringBots,
  rerouteCandidates,
  reroutedPost,
  routeWithAnswer,
} from './teamPost.ts';

function bot(id: string, name: string): Bot {
  return { id, name, appearance: { avatar: 'ball', color: '#66CDF9' } } as unknown as Bot;
}

const bots: Readonly<Record<string, Bot>> = {
  lead: bot('lead', 'Lead'),
  ada: bot('ada', 'Ada'),
  scout: bot('scout', 'Scout'),
  ghost: bot('ghost', 'Ghost'),
};

const team: Pick<Conversation, 'members' | 'seats'> = {
  members: [
    { bot: 'lead', role: 'leader' },
    { bot: 'ada', role: 'member' },
    { bot: 'scout', role: 'member' },
  ],
  seats: [
    { bot: 'lead', conversation: 'seat-lead' },
    { bot: 'ada', conversation: 'seat-ada' },
    { bot: 'scout', conversation: 'seat-scout' },
  ],
};

const route: TeamRoute = {
  backend: 'jev',
  roles: [
    { bot: 'ada', role: 'answer' },
    { bot: 'scout', role: 'work' },
    { bot: 'lead', role: 'read' },
  ],
  done: [],
};

test('offers every team member except the bots already answering', () => {
  assert.deepEqual(answeringBots(route), ['ada']);
  assert.deepEqual(rerouteCandidates({ team, route, bots }), [
    { id: 'lead', name: 'Lead' },
    { id: 'scout', name: 'Scout' },
  ]);
});

test('keeps member order, adds seat-only members, and skips missing bots', () => {
  const input: Pick<Conversation, 'members' | 'seats'> = {
    members: [
      { bot: 'lead', role: 'leader' },
      { bot: 'missing', role: 'member' },
    ],
    seats: [{ bot: 'scout', conversation: 'seat-scout' }],
  };
  const empty: TeamRoute = { backend: 'rules', roles: [], done: [] };
  assert.deepEqual(rerouteCandidates({ team: input, route: empty, bots }), [
    { id: 'lead', name: 'Lead' },
    { id: 'scout', name: 'Scout' },
  ]);
});

test('moves the answer role and turns the previous answerer into a reader', () => {
  const at = '2026-12-24T10:00:00.000Z';
  const next = routeWithAnswer(route, 'scout', at);
  assert.notEqual(next, route);
  assert.deepEqual(next.roles, [
    { bot: 'scout', role: 'answer' },
    { bot: 'ada', role: 'read' },
    { bot: 'lead', role: 'read' },
  ]);
  assert.deepEqual(next.done, []);
  assert.deepEqual(next.corrections, [{ bot: 'scout', at }]);

  const again = routeWithAnswer(next, 'scout', '2026-12-24T10:01:00.000Z');
  assert.equal(again, next);
});

test('patches only a person post with the returned route', () => {
  const post = {
    id: 'p1',
    conversation: 'team-1',
    seq: 1,
    turn: null,
    createdAt: '2026-12-24T10:00:00.000Z',
    replaced: false,
    kind: 'user',
    text: 'Who should answer?',
    attachments: [],
    teamRoute: route,
  } as unknown as Message;
  const next = routeWithAnswer(route, 'lead', '2026-12-24T10:00:00.000Z');
  const patched = reroutedPost(post, next);
  assert.equal(patched.kind, 'user');
  assert.deepEqual(patched.kind === 'user' ? patched.teamRoute : null, next);

  const reply = {
    ...post,
    kind: 'assistant',
    post: 'reply',
    model: null,
  } as unknown as Message;
  assert.equal(reroutedPost(reply, next), reply);
});
