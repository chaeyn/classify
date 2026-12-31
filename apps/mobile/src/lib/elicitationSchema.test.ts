/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  initialElicitationValues,
  parseElicitationSchema,
  validateElicitationValues,
} from './elicitationSchema.ts';

test('parseElicitationSchema reads supported fields and choices', () => {
  const form = parseElicitationSchema({
    type: 'object',
    properties: {
      name: {
        type: 'string',
        title: 'Name',
        description: 'Your name',
        minLength: 2,
        maxLength: 8,
      },
      count: { type: 'number', minimum: 0.5, maximum: 2.5 },
      whole: { type: 'integer' },
      agree: { type: 'boolean', title: 'Agree' },
      mode: { type: 'string', enum: ['a', 'b'] },
      level: {
        oneOf: [{ const: 'low', title: 'Low' }, { const: 'high' }],
      },
    },
    required: ['name', 'mode'],
  });
  assert.equal(form.ok, true);
  if (!form.ok) return;
  assert.deepEqual(
    form.fields.map((field) => [field.key, field.kind, field.required]),
    [
      ['name', 'string', true],
      ['count', 'number', false],
      ['whole', 'number', false],
      ['agree', 'boolean', false],
      ['mode', 'select', true],
      ['level', 'select', false],
    ],
  );
  assert.deepEqual(form.fields[0], {
    key: 'name',
    kind: 'string',
    title: 'Name',
    description: 'Your name',
    required: true,
    minLength: 2,
    maxLength: 8,
    minimum: null,
    maximum: null,
    integer: false,
    options: [],
  });
  assert.equal(form.fields[1]?.minimum, 0.5);
  assert.equal(form.fields[1]?.maximum, 2.5);
  assert.equal(form.fields[1]?.integer, false);
  assert.equal(form.fields[2]?.integer, true);
  assert.deepEqual(form.fields[4]?.options, [
    { value: 'a', label: 'a' },
    { value: 'b', label: 'b' },
  ]);
  assert.deepEqual(form.fields[5]?.options, [
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'high' },
  ]);
});

test('parseElicitationSchema accepts nullable type lists for supported types', () => {
  const form = parseElicitationSchema({
    type: 'object',
    properties: {
      text: { type: ['string', 'null'] },
      flag: { type: ['boolean', 'null'] },
    },
  });
  assert.equal(form.ok, true);
  if (!form.ok) return;
  assert.equal(form.fields[0]?.kind, 'string');
  assert.equal(form.fields[1]?.kind, 'boolean');
});

test('parseElicitationSchema rejects malformed forms and unsupported fields', () => {
  assert.equal(parseElicitationSchema({ type: 'object' }).ok, false);
  assert.equal(parseElicitationSchema({ type: 'array', properties: {} }).ok, false);
  assert.equal(
    parseElicitationSchema({ type: 'object', properties: { a: { type: 'array' } } }).ok,
    false,
  );
  assert.equal(
    parseElicitationSchema({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['b'],
    }).ok,
    false,
  );
  assert.equal(
    parseElicitationSchema({ type: 'object', properties: { a: { type: 'string' } }, required: 'a' })
      .ok,
    false,
  );
  assert.equal(parseElicitationSchema({ type: 'object', properties: { a: { enum: [] } } }).ok, false);
  assert.equal(
    parseElicitationSchema({
      type: 'object',
      properties: { a: { oneOf: [{ title: 'No const' }] } },
    }).ok,
    false,
  );
  assert.equal(parseElicitationSchema({ type: 'object', properties: { a: {} } }).ok, false);
});

test('validateElicitationValues accepts required keys, false booleans, and filled optional keys', () => {
  const form = parseElicitationSchema({
    type: 'object',
    properties: {
      name: { type: 'string', title: 'Name', minLength: 2, maxLength: 4 },
      count: { type: 'integer', title: 'Count', minimum: 1, maximum: 3 },
      ratio: { type: 'number', title: 'Ratio' },
      agree: { type: 'boolean', title: 'Agree' },
      optionalFlag: { type: 'boolean', title: 'Optional flag' },
      mode: { type: 'string', title: 'Mode', enum: ['short', 'long'] },
      pick: {
        title: 'Pick',
        oneOf: [{ const: 1, title: 'One' }],
      },
    },
    required: ['name', 'count', 'mode', 'agree'],
  });
  assert.equal(form.ok, true);
  if (!form.ok) return;
  const result = validateElicitationValues(form.fields, {
    ...initialElicitationValues(form.fields),
    name: 'ok',
    count: '2',
    mode: '0',
    pick: '0',
    ratio: '1.5',
    agree: false,
  });
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.content, {
    name: 'ok',
    count: 2,
    mode: 'short',
    agree: false,
    ratio: 1.5,
    pick: 1,
  });
});

test('validateElicitationValues omits untouched optional keys', () => {
  const form = parseElicitationSchema({
    type: 'object',
    properties: {
      requiredFlag: { type: 'boolean' },
      optionalFlag: { type: 'boolean' },
      optionalText: { type: 'string' },
      optionalNumber: { type: 'number' },
    },
    required: ['requiredFlag'],
  });
  assert.equal(form.ok, true);
  if (!form.ok) return;
  const result = validateElicitationValues(form.fields, initialElicitationValues(form.fields));
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.content, { requiredFlag: false });
});

test('validateElicitationValues reports required, number, integer, and bounds errors', () => {
  const form = parseElicitationSchema({
    type: 'object',
    properties: {
      name: { type: 'string', title: 'Name', minLength: 2, maxLength: 4 },
      count: { type: 'integer', title: 'Count', minimum: 1, maximum: 3 },
      ratio: { type: 'number', title: 'Ratio' },
      mode: { type: 'string', title: 'Mode', enum: ['short', 'long'] },
    },
    required: ['name', 'count', 'mode'],
  });
  assert.equal(form.ok, true);
  if (!form.ok) return;
  const empty = validateElicitationValues(form.fields, initialElicitationValues(form.fields));
  assert.deepEqual(Object.keys(empty.errors).sort(), ['count', 'mode', 'name']);
  assert.deepEqual(empty.errors['name'], { code: 'required', field: 'Name' });
  assert.deepEqual(empty.errors['mode'], { code: 'required', field: 'Mode' });

  const full = { name: 'ok', count: '2', mode: '1', ratio: 'Infinity' };
  const nonFinite = validateElicitationValues(form.fields, full);
  assert.deepEqual(nonFinite.errors['ratio'], { code: 'number', field: 'Ratio' });

  const fractional = validateElicitationValues(form.fields, { ...full, ratio: '', count: '1.5' });
  assert.deepEqual(fractional.errors['count'], { code: 'integer', field: 'Count' });

  const low = validateElicitationValues(form.fields, { ...full, ratio: '', count: '0' });
  assert.deepEqual(low.errors['count'], { code: 'minimum', field: 'Count', min: 1 });

  const high = validateElicitationValues(form.fields, { ...full, ratio: '', count: '4' });
  assert.deepEqual(high.errors['count'], { code: 'maximum', field: 'Count', max: 3 });

  const short = validateElicitationValues(form.fields, { ...full, ratio: '', name: 'a' });
  assert.deepEqual(short.errors['name'], { code: 'minLength', field: 'Name', min: 2 });

  const long = validateElicitationValues(form.fields, { ...full, ratio: '', name: 'abcde' });
  assert.deepEqual(long.errors['name'], { code: 'maxLength', field: 'Name', max: 4 });

  const badSelect = validateElicitationValues(form.fields, { ...full, mode: '9' });
  assert.deepEqual(badSelect.errors['mode'], { code: 'required', field: 'Mode' });
});
