import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerFor, demoChoiceAnswers, shownOf } from './choiceCardState.ts';

const options = [
  { key: 'A', label: 'Merge' },
  { key: 'B', label: 'Wait', description: 'until CI is green' },
  { key: 'C', label: 'Close' },
];

const card = (answer) => ({ question: 'Pick one', options, ...(answer ? { answer } : {}) });

const message = (id, extra) => ({
  kind: 'assistant',
  id,
  conversation: 'c1',
  seq: 1,
  turn: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  replaced: false,
  text: 'Pick one',
  attachments: [],
  post: 'reply',
  model: null,
  ...extra,
});

test('shownOf reports an unanswered card as open until a pick is sent', () => {
  const open = card(null);
  assert.deepEqual(shownOf(open, null), { state: 'open' });
  assert.deepEqual(shownOf(open, 'B'), { state: 'picked', key: 'B' });
});

test('shownOf uses the server answer over an optimistic pick', () => {
  assert.deepEqual(shownOf(card({ by: 'option', key: 'A' }), 'B'), {
    state: 'picked',
    key: 'A',
  });
  assert.deepEqual(shownOf(card({ by: 'text' }), 'B'), { state: 'text' });
});

test('answerFor resolves an option only when replying to the card with its label', () => {
  assert.deepEqual(answerFor(card(null), 'c1', { text: 'Wait', replyTo: 'c1' }), {
    by: 'option',
    key: 'B',
  });
  assert.deepEqual(answerFor(card(null), 'c1', { text: '  Wait  ', replyTo: 'c1' }), {
    by: 'option',
    key: 'B',
  });
  assert.deepEqual(answerFor(card(null), 'c1', { text: 'Wait' }), { by: 'text' });
  assert.deepEqual(answerFor(card(null), 'c1', { text: 'Do both', replyTo: 'c1' }), {
    by: 'text',
  });
  assert.deepEqual(answerFor(card(null), 'c1', { text: 'Wait', replyTo: 'm2' }), {
    by: 'text',
  });
});

test('demoChoiceAnswers answers only the replied card with a matching option label', () => {
  const first = message('c1', { choice: card(null) });
  const second = message('c2', { choice: card(null) });
  const done = message('c3', { choice: card({ by: 'option', key: 'A' }) });
  const answers = demoChoiceAnswers([first, second, done], {
    text: 'Wait',
    replyTo: 'c1',
  });
  assert.deepEqual(answers, { c1: { by: 'option', key: 'B' } });
});

test('demoChoiceAnswers answers a free-text message as text on every open card', () => {
  const first = message('c1', { choice: card(null) });
  const second = message('c2', { choice: card(null) });
  const done = message('c3', { choice: card({ by: 'option', key: 'A' }) });
  assert.deepEqual(demoChoiceAnswers([first, second, done], { text: 'Do both' }), {
    c1: { by: 'text' },
    c2: { by: 'text' },
  });
});

test('demoChoiceAnswers leaves other open cards open after a text reply to one card', () => {
  const first = message('c1', { choice: card(null) });
  const second = message('c2', { choice: card(null) });
  assert.deepEqual(
    demoChoiceAnswers([first, second], { text: 'Do both', replyTo: 'c1' }),
    { c1: { by: 'text' } },
  );
});

test('demoChoiceAnswers marks open cards answered by text when replying to another message', () => {
  const first = message('c1', { choice: card(null) });
  const second = message('c2', { choice: card(null) });
  assert.deepEqual(
    demoChoiceAnswers([first, second], { text: 'Wait', replyTo: 'm2' }),
    { c1: { by: 'text' }, c2: { by: 'text' } },
  );
});
