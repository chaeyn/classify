/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setPairSession, subscribePairSession, type PairSession } from './pairSession.ts';

const ADDRESS: PairSession = {
  kind: 'address',
  address: 'wss://classify.example.com',
  code: 'ABCDE-FGHJK',
  name: 'Test Phone',
};

test('a session saved before the pair screen mounts is delivered once on subscribe', () => {
  assert.equal(setPairSession(ADDRESS), false);
  setPairSession({ kind: 'key', name: 'iPhone' });
  const received: PairSession[] = [];
  const unsubscribe = subscribePairSession((session) => received.push(session));
  unsubscribe();
  assert.deepEqual(received, [ADDRESS, { kind: 'key', name: 'iPhone' }]);
  const again: PairSession[] = [];
  const second = subscribePairSession((session) => again.push(session));
  second();
  assert.deepEqual(again, []);
});

test('a mounted pair screen receives sessions directly and stops after unsubscribe', () => {
  const received: PairSession[] = [];
  const unsubscribe = subscribePairSession((session) => received.push(session));
  assert.equal(setPairSession({ kind: 'invalid' }), true);
  unsubscribe();
  assert.equal(setPairSession(ADDRESS), false);
  assert.deepEqual(received, [{ kind: 'invalid' }]);
});
