/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePersonName } from './personName.ts';

test('a non-empty server person name wins over the fallback', () => {
  assert.equal(resolvePersonName('Test Person', 'You'), 'Test Person');
  assert.equal(resolvePersonName('  Test Person  ', 'You'), 'Test Person');
});

test('an empty or missing server person name falls back to the localized pronoun', () => {
  assert.equal(resolvePersonName(null, 'You'), 'You');
  assert.equal(resolvePersonName(undefined, '나'), '나');
  assert.equal(resolvePersonName('', 'You'), 'You');
  assert.equal(resolvePersonName('   ', '나'), '나');
});
