/// <reference types="node" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  answerHandoffRoute,
  applyTeamClassifying,
  handoffComposerPresent,
  handoffCounts,
  handoffHoldRequest,
  handoffRemainingSeconds,
  holdHandoffRoute,
  normalizeTeamMembers,
  reroutedTeamRoute,
  routeLogForTeam,
  syncRouteLogWithRoute,
  teamCoordinatorId,
  teamDraftError,
  teamRouteCandidates,
  toggleTeamMember,
  undoHandoffRoute,
} from './teamOps.ts';
import type { Conversation, HandoffRoute, TeamRoute, TeamRouteLogRow } from '../protocol';

test('normalizeTeamMembers puts the coordinator first and enforces the team size', () => {
  assert.deepEqual(normalizeTeamMembers('lead', ['scout', 'lead', ' ada ']), ['lead', 'scout', 'ada']);
  assert.deepEqual(normalizeTeamMembers('lead', ['scout', 'scout', 'ada']), ['lead', 'scout', 'ada']);
  assert.equal(normalizeTeamMembers('lead', []), null);
  assert.equal(normalizeTeamMembers('lead', ['lead', 'a', 'b', 'c', 'd', 'e', 'f']), null);
});

test('teamDraftError rejects missing names, short teams, and a coordinator outside the team', () => {
  assert.equal(teamDraftError('', ['lead', 'scout'], 'lead'), 'name');
  assert.equal(teamDraftError('  ', ['lead', 'scout'], 'lead'), 'name');
  assert.equal(teamDraftError('Desk', ['lead'], 'lead'), 'members');
  assert.equal(teamDraftError('Desk', ['lead', 'scout'], 'other'), 'coordinator');
  assert.equal(teamDraftError('Desk', ['lead', 'scout'], 'lead'), null);
});

test('toggleTeamMember moves the coordinator when the coordinator leaves and stops at the cap', () => {
  assert.deepEqual(toggleTeamMember(['lead', 'scout'], 'ada', 'lead', 3), {
    members: ['lead', 'scout', 'ada'],
    coordinator: 'lead',
  });
  assert.deepEqual(toggleTeamMember(['lead', 'scout', 'ada'], 'design', 'lead', 3), {
    members: ['lead', 'scout', 'ada'],
    coordinator: 'lead',
  });
  assert.deepEqual(toggleTeamMember(['lead', 'scout', 'ada'], 'lead', 'lead', 6), {
    members: ['scout', 'ada'],
    coordinator: 'scout',
  });
  assert.deepEqual(toggleTeamMember([], 'lead', '', 6), {
    members: ['lead'],
    coordinator: 'lead',
  });
});

test('teamCoordinatorId reads the leader member and falls back to the bot', () => {
  const team = {
    bot: 'lead',
    members: [
      { bot: 'scout', role: 'member' },
      { bot: 'ada', role: 'leader' },
    ],
  } as unknown as Pick<Conversation, 'bot' | 'members'>;
  assert.equal(teamCoordinatorId(team), 'ada');
  assert.equal(teamCoordinatorId({ bot: 'lead', members: [] }), 'lead');
});

test('teamRouteCandidates lists members who do not answer and reroute swaps the answerer', () => {
  const route: TeamRoute = {
    backend: 'jev',
    roles: [
      { bot: 'ada', role: 'answer' },
      { bot: 'scout', role: 'work' },
      { bot: 'lead', role: 'read' },
    ],
    done: [],
  };
  assert.deepEqual(teamRouteCandidates(route, ['lead', 'ada', 'scout']), ['lead', 'scout']);
  assert.deepEqual(teamRouteCandidates(undefined, ['lead', 'ada']), []);
  const next = reroutedTeamRoute(route, 'lead', '2026-12-24T00:00:00.000Z');
  assert.deepEqual(next.roles, [
    { bot: 'lead', role: 'answer' },
    { bot: 'ada', role: 'read' },
    { bot: 'scout', role: 'work' },
  ]);
  assert.deepEqual(next.corrections, [{ bot: 'lead', at: '2026-12-24T00:00:00.000Z' }]);
  assert.equal(reroutedTeamRoute(route, 'ada', '2026-12-24T00:00:00.000Z'), route);
});

test('applyTeamClassifying adds, moves, and clears entries without redundant updates', () => {
  const empty = {};
  const started = applyTeamClassifying(empty, {
    conversation: 'team-1',
    post: 'p1',
    bot: 'lead',
  });
  assert.deepEqual(started, { p1: { conversation: 'team-1', post: 'p1', bot: 'lead' } });
  assert.equal(
    applyTeamClassifying(started, { conversation: 'team-1', post: 'p1', bot: 'lead' }),
    started,
  );
  const moved = applyTeamClassifying(started, {
    conversation: 'team-1',
    post: 'p1',
    bot: 'ada',
  });
  assert.deepEqual(moved, { p1: { conversation: 'team-1', post: 'p1', bot: 'ada' } });
  const cleared = applyTeamClassifying(moved, {
    conversation: 'team-1',
    post: 'p1',
    bot: null,
  });
  assert.deepEqual(cleared, {});
  assert.equal(applyTeamClassifying(empty, { conversation: 'team-1', post: 'p1', bot: null }), empty);
});

test('handoff helpers count, release, hold, answer, and undo a route', () => {
  const route: HandoffRoute = {
    message: 'user-1',
    mode: 'ask',
    parts: [
      { bot: 'study', name: 'Study', topic: 'essay', reason: 'school work', state: 'offered' },
    ],
    recommendation: 'hand',
    seconds: 30,
  };
  assert.equal(handoffCounts(route), true);
  assert.equal(handoffRemainingSeconds(route, 0), null);
  const released = holdHandoffRoute(route, false, 0);
  assert.equal(released.expiresAt, '1970-01-01T00:00:30.000Z');
  assert.equal(handoffRemainingSeconds(released, 12_000), 18);
  assert.equal(holdHandoffRoute(released, false, 0), released);
  assert.equal(holdHandoffRoute(released, true, 0).expiresAt, undefined);
  const held = answerHandoffRoute(route, 'keep');
  assert.equal(held.parts[0].state, 'kept');
  assert.equal(handoffCounts(held), false);
  assert.equal(answerHandoffRoute(route, 'hand').parts[0].state, 'handed');
  assert.equal(undoHandoffRoute(answerHandoffRoute(route, 'hand'), 'study').parts[0].state, 'undone');
  assert.equal(undoHandoffRoute(route, 'study'), route);
  const auto: HandoffRoute = {
    ...route,
    mode: 'auto',
    parts: [{ ...route.parts[0], state: 'handed' }],
  };
  assert.equal(handoffCounts(auto), false);
  assert.equal(holdHandoffRoute(auto, false, 0), auto);
});

test('handoff composer presence pauses only for text or picked attachments', () => {
  assert.equal(handoffComposerPresent('', []), true);
  assert.equal(handoffComposerPresent(' \n\t ', []), true);
  assert.equal(handoffComposerPresent('note', []), false);
  assert.equal(handoffComposerPresent('  note  ', []), false);
  assert.equal(handoffComposerPresent('', ['pick']), false);
  assert.equal(handoffComposerPresent('note', ['pick']), false);
});

test('handoff hold requests pause and resume only for composer presence', () => {
  const route: HandoffRoute = {
    message: 'user-1',
    mode: 'ask',
    parts: [
      { bot: 'study', name: 'Study', topic: 'essay', reason: 'school work', state: 'offered' },
    ],
    recommendation: 'hand',
    seconds: 30,
  };
  assert.equal(handoffHoldRequest(route, true), false);
  assert.equal(handoffHoldRequest(route, false), null);
  const running = holdHandoffRoute(route, false, 1_000);
  assert.equal(handoffHoldRequest(running, false), true);
  assert.equal(handoffHoldRequest(running, true), null);
  assert.equal(handoffHoldRequest(answerHandoffRoute(route, 'keep'), false), null);
  assert.equal(handoffHoldRequest(answerHandoffRoute(route, 'hand'), false), null);
  assert.equal(handoffHoldRequest({ ...route, seconds: undefined }, false), null);
});

test('chat screen and handoff card do not tie the countdown to focus, background, or unmount', () => {
  const chatSource = readFileSync(new URL('../app/chat/[id].tsx', import.meta.url), 'utf8');
  const cardSource = readFileSync(new URL('../components/HandoffRouteCard.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(chatSource, /\b(focused|appActive|AppState|useFocusEffect)\b/);
  assert.match(chatSource, /handoffPresent\s*=\s*handoffComposerPresent\(text, picks\)/);
  assert.match(cardSource, /handoffHoldRequest\(shown, present\)/);
  assert.doesNotMatch(cardSource, /present !== !running/);
  assert.equal(cardSource.match(/holdHandoff\(/g)?.length, 1);
  assert.doesNotMatch(cardSource, /return\s*\(\)\s*=>\s*\{[^}]*holdHandoff/);
});

test('routeLogForTeam filters to the team and orders newest first', () => {
  const row = (id: string, conversation: string, createdAt: string) =>
    ({ id, conversation, createdAt }) as unknown as TeamRouteLogRow;
  const rows = [
    row('a', 'team-1', '2026-12-24T01:00:00.000Z'),
    row('b', 'team-2', '2026-12-24T02:00:00.000Z'),
    row('c', 'team-1', '2026-12-24T03:00:00.000Z'),
  ];
  assert.deepEqual(
    routeLogForTeam(rows, 'team-1').map((entry) => entry.id),
    ['c', 'a'],
  );
});

test('syncRouteLogWithRoute applies the new roles and keeps correction metadata', () => {
  const base = {
    id: 'log-1',
    post: 'p1',
    conversation: 'team-1',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    context: {
      post: 'hello',
      leader: 'lead',
      members: [],
      named: [],
      quotedAuthor: null,
      recent: [],
    },
    attempts: [],
    backend: 'jev',
    roles: [{ bot: 'ada', role: 'answer' }],
    corrections: [
      { bot: 'lead', at: '2026-12-24T01:00:00.000Z', source: 'handoff', from: ['ada'] },
    ],
  } as unknown as TeamRouteLogRow;
  const route: TeamRoute = {
    backend: 'jev',
    roles: [
      { bot: 'scout', role: 'answer' },
      { bot: 'ada', role: 'read' },
    ],
    done: [],
    corrections: [
      { bot: 'lead', at: '2026-12-24T01:00:00.000Z' },
      { bot: 'scout', at: '2026-12-24T02:00:00.000Z' },
    ],
  };
  const synced = syncRouteLogWithRoute([base], { id: 'p1', kind: 'user', teamRoute: route });
  assert.deepEqual(synced[0].roles, route.roles);
  assert.deepEqual(synced[0].corrections, [
    { bot: 'lead', at: '2026-12-24T01:00:00.000Z', source: 'handoff', from: ['ada'] },
    { bot: 'scout', at: '2026-12-24T02:00:00.000Z' },
  ]);
  const rows = [base];
  assert.equal(syncRouteLogWithRoute(rows, { id: 'other', kind: 'user', teamRoute: route }), rows);
  assert.equal(syncRouteLogWithRoute(rows, { id: 'p1', kind: 'assistant' }), rows);
});
