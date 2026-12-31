/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyReactionActor,
  applyReactionEvent,
  ME,
  REACTIONS,
  reactionActorOf,
  reactionKey,
  reactionViews,
  restoreReactionPage,
  toggleReaction,
  type ReactionView,
} from './reactions.ts';

test('lists the desktop reactions in the same order with translated names', () => {
  assert.deepEqual(
    REACTIONS.map((reaction) => reaction.emoji),
    ['👍', '👎', '❤️', '😂', '🎉', '🙏'],
  );
  assert.equal(reactionKey('👍'), 'chat.reaction.thumbsUp');
  assert.equal(reactionKey('🙏'), 'chat.reaction.thanks');
  assert.equal(reactionKey('bolt'), null);
});

test('toggling adds the person reaction and removes it again', () => {
  const empty: ReactionView[] = [];
  const added = toggleReaction(empty, '👍');
  assert.equal(added.remove, false);
  assert.deepEqual(added.views, [{ emoji: '👍', count: 1, mine: true }]);
  assert.deepEqual(empty, []);

  const removed = toggleReaction(added.views, '👍');
  assert.equal(removed.remove, true);
  assert.deepEqual(removed.views, []);
});

test('toggling keeps another actor count while taking back the person reaction', () => {
  const current: ReactionView[] = [{ emoji: '❤️', count: 2, mine: true }];
  const removed = toggleReaction(current, '❤️');
  assert.equal(removed.remove, true);
  assert.deepEqual(removed.views, [{ emoji: '❤️', count: 1, mine: false }]);

  const added = toggleReaction(removed.views, '❤️');
  assert.equal(added.remove, false);
  assert.deepEqual(added.views, [{ emoji: '❤️', count: 2, mine: true }]);
});

test('reaction events count people and bots once each and keep unknown emoji', () => {
  const person = reactionActorOf(null);
  assert.equal(person, ME);
  assert.equal(reactionActorOf('scout'), 'scout');

  let state = applyReactionEvent({}, {
    message: 'm1',
    emoji: '⭐',
    bot: null,
    removed: false,
  });
  state = applyReactionEvent(state, {
    message: 'm1',
    emoji: '⭐',
    bot: 'scout',
    removed: false,
  });
  state = applyReactionEvent(state, {
    message: 'm1',
    emoji: '⭐',
    bot: 'scout',
    removed: false,
  });
  state = applyReactionEvent(state, {
    message: 'm1',
    emoji: '👍',
    bot: 'ada',
    removed: false,
  });
  assert.deepEqual(reactionViews(state['m1']), [
    { emoji: '⭐', count: 2, mine: true },
    { emoji: '👍', count: 1, mine: false },
  ]);

  state = applyReactionEvent(state, {
    message: 'm1',
    emoji: '👍',
    bot: null,
    removed: true,
  });
  assert.deepEqual(reactionViews(state['m1']), [
    { emoji: '⭐', count: 2, mine: true },
    { emoji: '👍', count: 1, mine: false },
  ]);

  state = applyReactionEvent(state, {
    message: 'm1',
    emoji: '⭐',
    bot: 'scout',
    removed: true,
  });
  assert.deepEqual(reactionViews(state['m1']), [
    { emoji: '⭐', count: 1, mine: true },
    { emoji: '👍', count: 1, mine: false },
  ]);
});

test('removing the last actor drops the emoji from the message', () => {
  const actors = applyReactionActor({}, '🎉', ME, false);
  assert.deepEqual(reactionViews(actors), [{ emoji: '🎉', count: 1, mine: true }]);
  const cleared = applyReactionActor(actors, '🎉', ME, true);
  assert.deepEqual(cleared, {});
  assert.deepEqual(reactionViews(undefined), []);

  const state = applyReactionEvent(
    { m1: actors },
    { message: 'm1', emoji: '🎉', bot: null, removed: true },
  );
  assert.deepEqual(state, {});
});

test('page snapshots restore reactions once and clear only removed reactions on that page', () => {
  const page = [{ id: 'm1' }, { id: 'm2' }];
  const rows = [
    { message: 'm1', bot: null, emoji: '❤️' },
    { message: 'm1', bot: 'bot-1', emoji: '❤️' },
  ];
  const restored = restoreReactionPage({ m2: { '👍': [ME] }, older: { '👍': [ME] } }, page, rows);
  assert.deepEqual(reactionViews(restored.m1), [{ emoji: '❤️', count: 2, mine: true }]);
  assert.deepEqual(restoreReactionPage(restored, page, rows), restored);
  assert.deepEqual(restoreReactionPage(restored, page, []), { older: { '👍': [ME] } });
});
