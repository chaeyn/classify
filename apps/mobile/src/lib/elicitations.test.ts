/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, Elicitation } from '../protocol';
import {
  ELICITATION_RESOLVED_TTL_MS,
  classifyElicitationAnswerError,
  dropElicitation,
  effectiveElicitationState,
  elicitationAnswerParams,
  elicitationCards,
  elicitationConversationIds,
  elicitationCountdown,
  elicitationMethodSupported,
  elicitationOutcomeOfAction,
  elicitationOutcomeOfState,
  isElicitationExpired,
  pendingElicitationsById,
  pruneLocalOutcomes,
  rememberLocalOutcome,
  resolveExpiredElicitation,
  sendElicitationAnswer,
  toolDisplayName,
  upsertElicitation,
  upsertElicitations,
  type ElicitationRecord,
} from './elicitations.ts';

const SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Confirm' },
    mode: { type: 'string', title: 'Mode', enum: ['short', 'long'] },
  },
  required: ['confirm', 'mode'],
};

function item(extra: Partial<Elicitation> = {}): Elicitation {
  return {
    id: 'el-1',
    bot: 'scout',
    conversation: 'team-1',
    turn: 'turn-1',
    step: 'step-1',
    connectionId: 'drive-work',
    connector: 'drive-mcp',
    label: 'work',
    address: 'drive-mcp/work',
    tool: 'add_comment_reply',
    message: 'Confirm this reply.',
    requestedSchema: SCHEMA,
    state: 'pending',
    createdAt: '2026-01-02T03:04:05.000Z',
    expiresAt: '2026-01-02T03:14:05.000Z',
    decidedBy: null,
    decidedAt: null,
    ...extra,
  };
}

function accepted(extra: Partial<Elicitation> = {}): Elicitation {
  return item({
    state: 'accepted',
    decidedBy: 'device',
    decidedAt: '2026-01-02T03:05:00.000Z',
    ...extra,
  });
}

test('elicitation methods require the server feature list', () => {
  assert.equal(elicitationMethodSupported(['elicitation.list'], 'elicitation.list'), true);
  assert.equal(elicitationMethodSupported(['elicitation.list'], 'elicitation.answer'), false);
  assert.equal(elicitationMethodSupported(['elicitation.list', 'elicitation.answer'], 'elicitation.answer'), true);
  assert.equal(elicitationMethodSupported(['bot.list'], 'elicitation.list'), false);
  assert.equal(elicitationMethodSupported([], 'elicitation.answer'), false);
  assert.equal(elicitationMethodSupported(null, 'elicitation.list'), true);
  assert.equal(elicitationMethodSupported(undefined, 'elicitation.list'), false);
});

test('upsertElicitation ignores repeated frames and never resurrects a resolved card', () => {
  const first = upsertElicitation({}, item());
  assert.equal(first['el-1']?.state, 'pending');
  const repeated = upsertElicitation(first, item());
  assert.equal(repeated, first);
  const updated = upsertElicitation(first, item({ expiresAt: '2026-01-02T03:15:05.000Z' }));
  assert.equal(updated['el-1']?.expiresAt, '2026-01-02T03:15:05.000Z');

  const resolved = upsertElicitation(updated, accepted());
  assert.equal(resolved['el-1']?.state, 'accepted');
  assert.equal(upsertElicitation(resolved, accepted()), resolved);
  assert.equal(upsertElicitation(resolved, item({ state: 'declined', decidedAt: '2026-01-02T03:06:00.000Z' })), resolved);
  assert.equal(upsertElicitation(resolved, item()), resolved);

  const blocked = new Set(['el-1']);
  const empty: ElicitationRecord = {};
  assert.equal(upsertElicitations(empty, [item()], blocked), empty);
});

test('pendingElicitationsById keeps pending requests and drops old history', () => {
  const record = pendingElicitationsById([
    item(),
    accepted({ id: 'el-old' }),
    item({ id: 'el-2', state: 'expired', decidedAt: '2026-01-02T03:06:00.000Z' }),
  ]);
  assert.deepEqual(Object.keys(record), ['el-1']);
});

test('dropElicitation removes a pending item and is stable when absent', () => {
  const record = upsertElicitation({}, item());
  const dropped = dropElicitation(record, 'el-1');
  assert.deepEqual(dropped, {});
  assert.equal(dropElicitation(dropped, 'el-1'), dropped);
});

test('outcome helpers map states and actions', () => {
  assert.equal(elicitationOutcomeOfState('pending'), null);
  assert.equal(elicitationOutcomeOfState('accepted'), 'accepted');
  assert.equal(elicitationOutcomeOfState('declined'), 'declined');
  assert.equal(elicitationOutcomeOfState('cancelled'), 'cancelled');
  assert.equal(elicitationOutcomeOfState('expired'), 'expired');
  assert.equal(elicitationOutcomeOfAction('accept'), 'accepted');
  assert.equal(elicitationOutcomeOfAction('decline'), 'declined');
  assert.equal(elicitationOutcomeOfAction('cancel'), 'cancelled');
});

test('expiry resolves from the server expiresAt', () => {
  const pending = item();
  const expiresAt = Date.parse(pending.expiresAt);
  assert.equal(effectiveElicitationState(pending, expiresAt - 1), 'pending');
  assert.equal(isElicitationExpired(pending, expiresAt - 1), false);
  assert.equal(effectiveElicitationState(pending, expiresAt), 'expired');
  assert.equal(isElicitationExpired(pending, expiresAt), true);
  assert.equal(resolveExpiredElicitation(pending, expiresAt - 1), pending);
  const expired = resolveExpiredElicitation(pending, expiresAt);
  assert.equal(expired.state, 'expired');
  assert.equal(expired.decidedBy, null);
  assert.equal(expired.decidedAt, pending.expiresAt);
  const done = accepted();
  assert.equal(resolveExpiredElicitation(done, expiresAt), done);
});

test('elicitationConversationIds keeps team seats like pending approvals', () => {
  const team = {
    kind: 'team',
    seats: [
      { bot: 'lead', conversation: 'seat-1' },
      { bot: 'scout', conversation: 'seat-2' },
    ],
  } as unknown as Pick<Conversation, 'kind' | 'seats'>;
  assert.deepEqual(elicitationConversationIds('team-1', team), ['team-1', 'seat-1', 'seat-2']);
  assert.deepEqual(elicitationConversationIds('main-1', { kind: 'main' }), ['main-1']);
  assert.deepEqual(elicitationConversationIds('quick-1', undefined), ['quick-1']);
});

test('elicitationCards filters by chat and team seat conversations', () => {
  const ids = new Set(['team-1', 'seat-1']);
  const cards = elicitationCards({
    items: [
      item({ id: 'el-main' }),
      item({ id: 'el-seat', conversation: 'seat-1', bot: 'lead' }),
      item({ id: 'el-other', conversation: 'other' }),
    ],
    conversationIds: ids,
    now: Date.parse('2026-01-02T03:05:00.000Z'),
  });
  assert.deepEqual(
    cards.pending.map((entry) => entry.id),
    ['el-main', 'el-seat'],
  );
  assert.deepEqual(cards.resolved, []);
});

test('elicitationCards turns a pending card into Expired at expiresAt and removes it after 8 seconds', () => {
  const pending = item();
  const expiresAt = Date.parse(pending.expiresAt);
  const ids = new Set(['team-1']);
  const before = elicitationCards({ items: [pending], conversationIds: ids, now: expiresAt - 1 });
  assert.deepEqual(before.pending.map((entry) => entry.id), ['el-1']);
  assert.deepEqual(before.resolved, []);

  const due = elicitationCards({ items: [pending], conversationIds: ids, now: expiresAt });
  assert.deepEqual(due.pending, []);
  assert.deepEqual(due.resolved.map((entry) => [entry.item.id, entry.outcome]), [['el-1', 'expired']]);

  const stillShown = elicitationCards({
    items: [pending],
    conversationIds: ids,
    now: expiresAt + ELICITATION_RESOLVED_TTL_MS - 1,
  });
  assert.deepEqual(stillShown.resolved.map((entry) => entry.outcome), ['expired']);

  const removed = elicitationCards({
    items: [pending],
    conversationIds: ids,
    now: expiresAt + ELICITATION_RESOLVED_TTL_MS,
  });
  assert.deepEqual(removed, { pending: [], resolved: [] });
});

test('elicitationCards shows resolved server cards for 8 seconds and then removes them', () => {
  const decided = accepted();
  const at = Date.parse(decided.decidedAt ?? '');
  const ids = new Set(['team-1']);
  const shown = elicitationCards({ items: [decided], conversationIds: ids, now: at + 1_000 });
  assert.deepEqual(shown.pending, []);
  assert.deepEqual(shown.resolved.map((entry) => [entry.item.id, entry.outcome]), [['el-1', 'accepted']]);

  const removed = elicitationCards({
    items: [decided],
    conversationIds: ids,
    now: at + ELICITATION_RESOLVED_TTL_MS,
  });
  assert.deepEqual(removed, { pending: [], resolved: [] });
});

test('local Already answered cards replace pending items and leave after the resolved delay', () => {
  const pending = item();
  const ids = new Set(['team-1']);
  const now = Date.parse('2026-01-02T03:05:00.000Z');
  const local = rememberLocalOutcome({}, pending, 'already-answered', now);
  const shown = elicitationCards({ items: [pending], conversationIds: ids, local, now: now + 1_000 });
  assert.deepEqual(shown.pending, []);
  assert.deepEqual(shown.resolved.map((entry) => entry.outcome), ['already-answered']);

  const dropped = elicitationCards({ items: [], conversationIds: ids, local, now: now + 1_000 });
  assert.deepEqual(dropped.resolved.map((entry) => [entry.item.id, entry.outcome]), [['el-1', 'already-answered']]);

  const removed = elicitationCards({
    items: [],
    conversationIds: ids,
    local,
    now: now + ELICITATION_RESOLVED_TTL_MS,
  });
  assert.deepEqual(removed, { pending: [], resolved: [] });

  assert.deepEqual(pruneLocalOutcomes(local, now + ELICITATION_RESOLVED_TTL_MS - 1), local);
  assert.deepEqual(pruneLocalOutcomes(local, now + ELICITATION_RESOLVED_TTL_MS), {});
});

test('elicitationCountdown formats the remaining time from expiresAt', () => {
  const now = Date.parse('2026-01-02T03:04:05.000Z');
  assert.equal(elicitationCountdown('2026-01-02T03:14:05.000Z', now), '10:00');
  assert.equal(elicitationCountdown('2026-01-02T04:04:05.000Z', now), '1:00:00');
  assert.equal(elicitationCountdown('2026-01-02T03:04:05.000Z', now), null);
  assert.equal(elicitationCountdown('not-a-date', now), null);
});

test('toolDisplayName formats MCP and plain tool ids', () => {
  assert.equal(toolDisplayName('add_comment_reply'), 'add_comment_reply');
  assert.equal(toolDisplayName('mcp__drive__add_comment_reply'), 'Drive: add comment reply');
  assert.equal(toolDisplayName('drive/work create_doc'), 'Drive (work): create doc');
  assert.equal(toolDisplayName('drive create_doc'), 'Drive: create doc');
});

test('answer params send content only on accept and always use the item address', () => {
  const pending = item();
  assert.deepEqual(elicitationAnswerParams(pending, 'accept', { confirm: true, mode: 'short' }), {
    id: 'el-1',
    connection: 'drive-mcp/work',
    tool: 'add_comment_reply',
    step: 'step-1',
    action: 'accept',
    content: { confirm: true, mode: 'short' },
  });
  assert.deepEqual(elicitationAnswerParams(pending, 'decline'), {
    id: 'el-1',
    connection: 'drive-mcp/work',
    tool: 'add_comment_reply',
    step: 'step-1',
    action: 'decline',
  });
  assert.deepEqual(elicitationAnswerParams(pending, 'cancel', { confirm: true }), {
    id: 'el-1',
    connection: 'drive-mcp/work',
    tool: 'add_comment_reply',
    step: 'step-1',
    action: 'cancel',
  });
});

async function rejectsWith(error: unknown): Promise<never> {
  throw error;
}

test('classifyElicitationAnswerError maps conflict, not_found, invalid_params, unsupported, and failures', async () => {
  const conflict = { code: 'conflict', message: 'already answered' };
  const notFound = { code: 'not_found', message: 'gone' };
  assert.deepEqual(classifyElicitationAnswerError(conflict), { ok: false, reason: 'already-answered' });
  assert.deepEqual(classifyElicitationAnswerError(notFound), { ok: false, reason: 'already-answered' });
  assert.deepEqual(classifyElicitationAnswerError({ code: 'invalid_params', message: 'confirm is required' }), {
    ok: false,
    reason: 'invalid_params',
    message: 'confirm is required',
  });
  assert.deepEqual(classifyElicitationAnswerError({ code: 'unknown_method', message: 'no method' }), {
    ok: false,
    reason: 'unsupported',
    message: 'no method',
  });
  assert.deepEqual(classifyElicitationAnswerError({ code: 'outdated', message: 'old server' }), {
    ok: false,
    reason: 'unsupported',
    message: 'old server',
  });
  assert.deepEqual(classifyElicitationAnswerError(new Error('offline')), {
    ok: false,
    reason: 'failed',
    message: 'offline',
  });

  const conflictResult = await sendElicitationAnswer({
    item: item(),
    action: 'decline',
    send: () => rejectsWith(conflict),
  });
  assert.deepEqual(conflictResult, { ok: false, reason: 'already-answered' });
});

test('sendElicitationAnswer locks duplicate concurrent submissions for the same item', async () => {
  let release: (value: Elicitation) => void = () => undefined;
  const sent: unknown[] = [];
  const inFlight = new Set<string>();
  const pending = item();
  const first = sendElicitationAnswer({
    item: pending,
    action: 'accept',
    content: { confirm: true, mode: 'long' },
    inFlight,
    send: (params) => {
      sent.push(params);
      return new Promise<Elicitation>((resolve) => {
        release = resolve;
      });
    },
  });
  assert.equal(inFlight.has('el-1'), true);
  const second = await sendElicitationAnswer({
    item: pending,
    action: 'decline',
    inFlight,
    send: (params) => {
      sent.push(params);
      return Promise.resolve(accepted());
    },
  });
  assert.deepEqual(second, { ok: false, reason: 'busy' });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    id: 'el-1',
    connection: 'drive-mcp/work',
    tool: 'add_comment_reply',
    step: 'step-1',
    action: 'accept',
    content: { confirm: true, mode: 'long' },
  });
  release(accepted());
  const firstResult = await first;
  assert.equal(firstResult.ok, true);
  assert.equal(inFlight.has('el-1'), false);

  const repeatedAfterResolve = await sendElicitationAnswer({
    item: accepted(),
    action: 'decline',
    send: (params) => {
      sent.push(params);
      return Promise.resolve(accepted());
    },
  });
  assert.deepEqual(repeatedAfterResolve, { ok: false, reason: 'already-answered' });
  assert.equal(sent.length, 1);
});

test('sendElicitationAnswer patches from the server result and ignores duplicate events', async () => {
  const pending = item();
  const result = await sendElicitationAnswer({
    item: pending,
    action: 'decline',
    send: () => Promise.resolve(item({ state: 'declined', decidedAt: '2026-01-02T03:05:00.000Z' })),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const record: ElicitationRecord = upsertElicitation(upsertElicitation({}, pending), result.item);
  assert.equal(record['el-1']?.state, 'declined');
  const duplicateEvent = upsertElicitation(record, item({ state: 'declined', decidedAt: '2026-01-02T03:05:00.000Z' }));
  assert.equal(duplicateEvent, record);
  const latePending = upsertElicitation(record, pending);
  assert.equal(latePending, record);
});
