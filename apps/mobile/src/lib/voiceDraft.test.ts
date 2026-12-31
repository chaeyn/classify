/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  beginVoiceDraft,
  cleanupVoiceForSend,
  commitVoiceDraft,
  previewVoiceDraft,
  restoreVoiceDraft,
} from './voiceDraft.ts';

test('a draft snapshots the base text and selection at the start', () => {
  const selection = { start: 6, end: 6 };
  const draft = beginVoiceDraft('Hello world', selection);
  selection.start = 0;
  selection.end = 0;
  assert.deepEqual(draft, { base: 'Hello world', selection: { start: 6, end: 6 } });
});

test('preview replaces the previous preview each time without accumulating', () => {
  const draft = beginVoiceDraft('Hello world', { start: 6, end: 6 });
  const first = previewVoiceDraft(draft, 'there');
  const second = previewVoiceDraft(draft, 'there friend');
  assert.equal(first.text, 'Hello there world');
  assert.equal(second.text, 'Hello there friend world');
  const third = previewVoiceDraft(draft, '');
  assert.equal(third.text, 'Hello world');
  const blank = previewVoiceDraft(draft, '   ');
  assert.equal(blank.text, 'Hello world');
});

test('preview and commit insert provisional and final text at the same base position', () => {
  const draft = beginVoiceDraft('Hello world', { start: 6, end: 6 });
  const preview = previewVoiceDraft(draft, 'there');
  assert.deepEqual(preview, {
    text: 'Hello there world',
    selection: { start: 12, end: 12 },
  });
  const committed = commitVoiceDraft(draft, 'there');
  assert.deepEqual(committed, preview);
});

test('commit replaces a selected range from the base snapshot', () => {
  const draft = beginVoiceDraft('Hello world', { start: 6, end: 11 });
  assert.deepEqual(commitVoiceDraft(draft, 'there'), {
    text: 'Hello there',
    selection: { start: 11, end: 11 },
  });
});

test('insertion adds desktop-style spacing around the transcript', () => {
  assert.equal(commitVoiceDraft(beginVoiceDraft('Hello', null), 'world').text, 'Hello world');
  assert.equal(commitVoiceDraft(beginVoiceDraft('Hello ', null), 'world').text, 'Hello world');
  assert.equal(commitVoiceDraft(beginVoiceDraft('', null), 'Hello').text, 'Hello');
  assert.equal(
    commitVoiceDraft(beginVoiceDraft('Hello world', { start: 5, end: 5 }), 'there').text,
    'Hello there world',
  );
  assert.equal(
    commitVoiceDraft(beginVoiceDraft('Hello world', { start: 6, end: 6 }), 'there').text,
    'Hello there world',
  );
  assert.equal(
    commitVoiceDraft(beginVoiceDraft('Hello\nworld', { start: 6, end: 6 }), 'there').text,
    'Hello\nthere world',
  );
  assert.equal(
    commitVoiceDraft(beginVoiceDraft('Hello world', { start: 6, end: 11 }), 'there').text,
    'Hello there',
  );
});

test('insertion clamps out-of-range and reversed selections', () => {
  assert.deepEqual(commitVoiceDraft(beginVoiceDraft('Hello', { start: 99, end: 99 }), '!'), {
    text: 'Hello !',
    selection: { start: 7, end: 7 },
  });
  assert.deepEqual(commitVoiceDraft(beginVoiceDraft('Hello', { start: 2, end: 1 }), 'X'), {
    text: 'He X llo',
    selection: { start: 5, end: 5 },
  });
});

test('restore returns the original base text and selection when dictation ends without a transcript', () => {
  const range = beginVoiceDraft('Hello world', { start: 6, end: 11 });
  assert.deepEqual(restoreVoiceDraft(range), {
    text: 'Hello world',
    selection: { start: 6, end: 11 },
  });
  const caret = beginVoiceDraft('Hello world', { start: 3, end: 3 });
  assert.deepEqual(restoreVoiceDraft(caret), {
    text: 'Hello world',
    selection: { start: 3, end: 3 },
  });
  const end = beginVoiceDraft('Hello world', null);
  assert.deepEqual(restoreVoiceDraft(end), {
    text: 'Hello world',
    selection: { start: 11, end: 11 },
  });
  assert.deepEqual(restoreVoiceDraft(beginVoiceDraft('Hello', { start: 99, end: 99 })), {
    text: 'Hello',
    selection: { start: 5, end: 5 },
  });
});

test('a blank partial keeps the base text and original cursor', () => {
  const draft = beginVoiceDraft('Hello world', { start: 3, end: 3 });
  assert.deepEqual(previewVoiceDraft(draft, ''), {
    text: 'Hello world',
    selection: { start: 3, end: 3 },
  });
  assert.deepEqual(previewVoiceDraft(draft, '  '), {
    text: 'Hello world',
    selection: { start: 3, end: 3 },
  });
  assert.deepEqual(commitVoiceDraft(draft, 'there'), {
    text: 'Hel there lo world',
    selection: { start: 10, end: 10 },
  });
});

test('a send while voice is active cancels and discards the draft so restore does nothing', () => {
  const draft = beginVoiceDraft('Hello world', { start: 6, end: 6 });
  for (const phase of ['starting', 'recording', 'transcribing'] as const) {
    const cleanup = cleanupVoiceForSend(phase, draft);
    assert.deepEqual(cleanup, { cancel: true, draft: null });
    assert.equal(cleanup.draft ? restoreVoiceDraft(cleanup.draft) : null, null);
  }
});

test('a send while voice is idle leaves voice and draft untouched', () => {
  const draft = beginVoiceDraft('Hello world', { start: 6, end: 6 });
  assert.deepEqual(cleanupVoiceForSend('idle', draft), { cancel: false, draft });
  assert.deepEqual(cleanupVoiceForSend('idle', null), { cancel: false, draft: null });
});
