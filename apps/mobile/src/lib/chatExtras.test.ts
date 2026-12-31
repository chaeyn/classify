/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, Message, QueuedItem, Turn } from '../protocol';
import {
  applyQueueAction,
  conversationSearchIds,
  createComposerDrafts,
  editableMessage,
  errorCode,
  errorMessage,
  failedReply,
  hitsForConversation,
  includeTeamReplies,
  matchParts,
  queueCounts,
  queueEditOffset,
  retryableTurnId,
  searchQuery,
  snippetParts,
  suggestionAfter,
  type MessageSearchHit,
} from './chatExtras.ts';

function queueItem(turn: string, position: number, extra: Partial<QueuedItem> = {}): QueuedItem {
  return {
    turn,
    message: `m-${turn}`,
    text: `text ${turn}`,
    attachments: [],
    createdAt: '2026-12-24T00:00:00.000Z',
    editedAt: null,
    position,
    ...extra,
  } as QueuedItem;
}

function turnsOf(items: readonly QueuedItem[]): string[] {
  return items.map((item) => item.turn);
}

test('applyQueueAction edits, removes, sends now, and moves queued turns', () => {
  const items = [queueItem('a', 0), queueItem('b', 1), queueItem('c', 2)];

  const edited = applyQueueAction(items, { kind: 'edit', turn: 'b', text: 'beta' });
  assert.equal(edited[1]?.text, 'beta');
  assert.equal(items[1]?.text, 'text b');

  assert.deepEqual(turnsOf(applyQueueAction(items, { kind: 'remove', turn: 'a' })), ['b', 'c']);
  assert.deepEqual(turnsOf(applyQueueAction(items, { kind: 'send-now', turn: 'c' })), ['a', 'b']);

  const moved = applyQueueAction(items, { kind: 'move', turn: 'c', index: 0 });
  assert.deepEqual(turnsOf(moved), ['c', 'a', 'b']);
  assert.deepEqual(moved.map((item) => item.position), [0, 1, 2]);
  assert.deepEqual(turnsOf(applyQueueAction(items, { kind: 'move', turn: 'a', index: 99 })), ['b', 'c', 'a']);

  assert.deepEqual(applyQueueAction(items, { kind: 'move', turn: 'z', index: 0 }), items);
  assert.deepEqual(turnsOf(applyQueueAction(items, { kind: 'remove', turn: 'z' })), ['a', 'b', 'c']);
});

test('queueCounts separates own turns from deliveries waiting on other members', () => {
  const items = [queueItem('a', 0), queueItem('b', 1, { waitingFor: 'bot-2' })];
  assert.deepEqual(queueCounts(items), { own: 1, waiting: 1 });
  assert.deepEqual(queueCounts([]), { own: 0, waiting: 0 });
});

test('searchQuery needs two trimmed characters', () => {
  assert.equal(searchQuery('  '), null);
  assert.equal(searchQuery(' a '), null);
  assert.equal(searchQuery('한'), null);
  assert.equal(searchQuery(' ab '), 'ab');
  assert.equal(searchQuery('한글'), '한글');
});

function conversation(id: string, kind: Conversation['kind'], seats?: Conversation['seats']): Conversation {
  return {
    id,
    bot: 'bot',
    kind,
    title: null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 1,
    readSeq: 1,
    unread: 0,
    ...(seats ? { seats } : {}),
  } as Conversation;
}

function hit(message: string, conversationId: string, snippet = 'snippet'): MessageSearchHit {
  return {
    message,
    conversation: conversationId,
    bot: 'bot',
    seq: 1,
    createdAt: '2026-12-24T00:00:00.000Z',
    snippet,
  };
}

test('hitsForConversation keeps only hits from this conversation and its team seats', () => {
  const main = conversation('c-main', 'main');
  assert.deepEqual(hitsForConversation([hit('m1', 'c-main'), hit('m2', 'c-other')], main), [hit('m1', 'c-main')]);

  const team = conversation('c-team', 'team', [
    { bot: 'a', conversation: 'c-seat-a' },
    { bot: 'b', conversation: 'c-seat-b' },
  ]);
  assert.deepEqual(conversationSearchIds(team), ['c-team', 'c-seat-a', 'c-seat-b']);
  const hits = [hit('m1', 'c-team'), hit('m2', 'c-seat-a'), hit('m3', 'c-other')];
  assert.deepEqual(hitsForConversation(hits, team), [hits[0], hits[1]]);
});

test('snippetParts marks server «highlights» and drops empty pieces', () => {
  assert.deepEqual(snippetParts('…hello «world» and «friends»'), [
    { text: '…hello ', marked: false },
    { text: 'world', marked: true },
    { text: ' and ', marked: false },
    { text: 'friends', marked: true },
  ]);
  assert.deepEqual(snippetParts(''), []);
  assert.deepEqual(snippetParts('plain'), [{ text: 'plain', marked: false }]);
});

test('matchParts highlights every case-insensitive match in message text', () => {
  assert.deepEqual(matchParts('Ship the Beta then ship again', 'ship'), [
    { text: 'Ship', marked: true },
    { text: ' the Beta then ', marked: false },
    { text: 'ship', marked: true },
    { text: ' again', marked: false },
  ]);
  assert.deepEqual(matchParts('nothing here', 'ship'), [{ text: 'nothing here', marked: false }]);
  assert.deepEqual(matchParts('nothing here', '  '), [{ text: 'nothing here', marked: false }]);
});

function message(kind: 'user' | 'assistant' | 'event', id: string, seq: number, extra: Record<string, unknown> = {}): Message {
  const common = {
    id,
    conversation: 'c1',
    seq,
    turn: null,
    createdAt: '2026-12-24T00:00:00.000Z',
    replaced: false,
    text: '',
  };
  if (kind === 'user') return { kind, ...common, attachments: [], ...extra } as unknown as Message;
  if (kind === 'assistant') {
    return { kind, ...common, post: 'reply', attachments: [], model: null, ...extra } as unknown as Message;
  }
  return { kind, ...common, type: 'turn-failed', ...extra } as unknown as Message;
}

function turn(id: string, state: Turn['state'], startedAt: string, attempts: Turn['attempts'] = []): Turn {
  return {
    id,
    conversation: 'c1',
    trigger: 'user',
    state,
    status: null,
    attempts,
    partial: null,
    startedAt,
    endedAt: null,
  } as Turn;
}

test('suggestionAfter offers the newest finished assistant reply seq', () => {
  const messages = [message('user', 'u1', 1), message('assistant', 'a1', 2, { text: 'Done', turn: 't1' })];
  const turns = { t1: turn('t1', 'done', '2026-12-24T00:00:01.000Z') };
  assert.equal(suggestionAfter(messages, turns, false), 2);
  assert.equal(suggestionAfter(messages, turns, true), null);
  assert.equal(suggestionAfter([message('user', 'u1', 1)], {}, false), null);
  assert.equal(suggestionAfter([...messages, message('user', 'u2', 3)], turns, false), null);
});

test('suggestionAfter skips cards and replies that wait for an answer', () => {
  const openChoice = message('assistant', 'a1', 2, {
    text: 'Pick one',
    choice: { question: 'Pick one', options: [{ key: 'A', label: 'Yes' }] },
  });
  assert.equal(suggestionAfter([message('user', 'u1', 1), openChoice], {}, false), null);
  assert.equal(suggestionAfter([openChoice], {}, false), null);
  const answered = message('assistant', 'a1', 2, {
    text: 'Picked',
    choice: { question: 'Pick one', options: [{ key: 'A', label: 'Yes' }], answer: { by: 'option', key: 'A' } },
  });
  assert.equal(suggestionAfter([message('user', 'u1', 1), answered], {}, false), 2);

  const openRun = message('assistant', 'a1', 2, {
    text: 'Run?',
    run: { command: 'npm test', reason: 'check', binding: 'b', approval: 'ap', outcome: undefined },
  });
  assert.equal(suggestionAfter([openRun], {}, false), null);
  const openSecret = message('assistant', 'a1', 2, {
    text: 'Key?',
    secret: { label: 'Key', reason: 'auth', target: 'env:KEY', expiresAt: '2026-12-24T01:00:00.000Z' },
  });
  assert.equal(suggestionAfter([openSecret], {}, false), null);
  assert.equal(suggestionAfter([message('assistant', 'a1', 2, { text: 'Progress', post: 'progress' })], {}, false), null);
  assert.equal(suggestionAfter([message('assistant', 'a1', 2, { text: '   ' })], {}, false), null);
  assert.equal(
    suggestionAfter(
      [message('assistant', 'a1', 2, { text: 'Done', turn: 't1' })],
      { t1: turn('t1', 'error', '2026-12-24T00:00:01.000Z') },
      false,
    ),
    null,
  );
  assert.equal(suggestionAfter([message('event', 'e1', 2, { text: 'failed' })], {}, false), null);
});

test('failedReply reads the failure error and attempts from the turn', () => {
  const attempts = [
    { account: 'a', accountLabel: 'Alpha', model: 'model-1', outcome: 'failed' as const, error: 'Overloaded' },
    { account: 'b', accountLabel: 'Beta', model: 'model-2', outcome: 'failed' as const, error: 'timeout' },
  ];
  const row = message('event', 'e1', 3, { text: 'All models failed', turn: 't1' });
  const turns = { t1: turn('t1', 'error', '2026-12-24T00:00:01.000Z', attempts) };
  assert.deepEqual(failedReply(row, turns), {
    turnId: 't1',
    error: 'All models failed',
    attempts,
    model: 'model-2',
  });
  assert.deepEqual(failedReply(message('event', 'e2', 4, { text: 'failed', turn: 'gone' }), turns), {
    turnId: 'gone',
    error: 'failed',
    attempts: [],
    model: null,
  });
  assert.equal(failedReply(message('assistant', 'a1', 2, { text: 'ok' }), turns), null);
  assert.equal(failedReply(message('event', 'e3', 4, { text: 'notice', type: 'notice' }), turns), null);
});

test('retryableTurnId marks only the newest failed or interrupted turn', () => {
  const failed = turn('t1', 'error', '2026-12-24T00:00:01.000Z');
  const done = turn('t2', 'done', '2026-12-24T00:00:02.000Z');
  const interrupted = turn('t3', 'interrupted', '2026-12-24T00:00:03.000Z');
  const running = turn('t4', 'running', '2026-12-24T00:00:04.000Z');

  assert.equal(retryableTurnId({ t1: failed }, false), 't1');
  assert.equal(retryableTurnId({ t3: interrupted }, false), 't3');
  assert.equal(retryableTurnId({ t1: failed, t2: done }, false), null);
  assert.equal(retryableTurnId({ t1: failed, t2: done, t4: running }, false), null);
  assert.equal(retryableTurnId({ t1: failed }, true), null);
  assert.equal(retryableTurnId({}, false), null);
});

test('editableMessage picks the newest own prompt when the chat is idle', () => {
  const first = message('user', 'u1', 1, { text: 'first' });
  const reply = message('assistant', 'a1', 2, { text: 'reply' });
  const second = message('user', 'u2', 3, { text: 'second' });
  assert.equal(editableMessage([second, first, reply], false)?.id, 'u2');
  assert.equal(editableMessage([first, reply], false)?.id, 'u1');
  assert.equal(editableMessage([first, second], true), null);
});

test('editableMessage skips replaced and non-owner user rows', () => {
  const prompt = message('user', 'u1', 1, { text: 'prompt' });
  const replaced = message('user', 'u2', 2, { text: 'old', replaced: true });
  const team = message('user', 'u3', 3, { text: 'team', team: { conversation: 'c-team', post: 'u3' } });
  const plan = message('user', 'u4', 4, { text: 'plan', planInput: true });
  const result = message('user', 'u5', 5, { text: 'result', runResult: 'r1' });
  const exchange = message('user', 'u6', 6, { text: 'exchange', exchange: { id: 'e1' } });
  assert.equal(editableMessage([prompt, replaced, team, plan, result, exchange], false)?.id, 'u1');
  assert.equal(editableMessage([team, plan, result, exchange], false), null);
});

test('errorCode and errorMessage read RequestError-like and Error values', () => {
  assert.equal(errorCode({ code: 'conflict', message: 'busy' }), 'conflict');
  assert.equal(errorCode(new Error('plain')), null);
  assert.equal(errorCode('nope'), null);
  assert.equal(errorMessage(new Error('plain')), 'plain');
  assert.equal(errorMessage({ message: 'server said no' }), 'server said no');
  assert.equal(errorMessage('raw'), 'raw');
});

test('queue editing keeps the current row and save controls above the keyboard', () => {
  assert.equal(queueEditOffset({ y: 12, height: 100 }, 340), 0);
  const row = { y: 276, height: 208 };
  const top = queueEditOffset(row, 340);
  assert.equal(row.y - top, 12);
  assert.ok(row.y + row.height <= top + 340);
  const short = queueEditOffset(row, 160);
  assert.equal(row.y + row.height - short, 148);
});

test('composer drafts stay in their chat and forget cleared and unpaired conversations', () => {
  const drafts = createComposerDrafts();
  drafts.save('direct', 'first line\nsecond line', []);
  drafts.save('team', 'team note', [{ key: '1', name: 'pending.pdf', state: 'uploading' }]);
  assert.deepEqual(drafts.get('team'), { text: 'team note', picks: [] });
  assert.equal(drafts.get('direct')?.text, 'first line\nsecond line');
  drafts.save('direct', '', []);
  assert.equal(drafts.get('direct'), undefined);
  drafts.remove('team');
  assert.equal(drafts.get('team'), undefined);
  const attachment = { media: 'file', name: 'notes.pdf', type: 'application/pdf', size: 1024 };
  drafts.save('team', '', [{ key: '2', name: 'notes.pdf', state: 'ready', attachment }]);
  assert.equal(drafts.get('team')?.picks.length, 1);
  drafts.clear();
  assert.equal(drafts.get('team'), undefined);
});

test('team search includes visible seat replies once and leaves unrelated messages out', () => {
  const team = conversation('team', 'team', [{ bot: 'a', conversation: 'seat' }]);
  const rows = [
    message('assistant', 'new', 2, { conversation: 'seat', text: '다음 **금요일** 오전', createdAt: '2026-12-25T00:00:00Z' }),
    message('assistant', 'existing', 1, { conversation: 'seat', text: '금요일' }),
    message('assistant', 'private', 3, { conversation: 'other', text: '금요일' }),
    message('assistant', 'old', 4, { conversation: 'seat', text: '금요일', replaced: true }),
    message('user', 'copy', 5, { conversation: 'seat', text: '금요일' }),
  ];
  const result = includeTeamReplies([hit('existing', 'seat')], team, rows, '금요일');
  assert.deepEqual(result.map((item) => item.message), ['new', 'existing']);
  assert.equal(result[0]?.snippet, '다음 «금요일» 오전');
  assert.equal(result[0]?.bot, 'a');
});
