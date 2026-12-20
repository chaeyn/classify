import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
  extractLinkUrl,
  isSelectableTextAvailable,
  normalizeFontWeight,
  normalizeTextAlign,
  resolveContentInset,
  runStyle,
  splitSelectableStyle,
} = await import('../src/normalize.ts');

test('extracts link URLs from direct and native event payloads', () => {
  assert.equal(extractLinkUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(extractLinkUrl({ url: 'https://example.com/b' }), 'https://example.com/b');
  assert.equal(extractLinkUrl({ nativeEvent: { url: 'mailto:test@example.com' } }), 'mailto:test@example.com');
  assert.equal(extractLinkUrl({ nativeEvent: 'maru://open' }), 'maru://open');
  assert.equal(extractLinkUrl({ url: '' }), undefined);
  assert.equal(extractLinkUrl({ nativeEvent: {} }), undefined);
  assert.equal(extractLinkUrl(null), undefined);
  assert.equal(extractLinkUrl(42), undefined);
});

test('normalizes font weights to the four supported steps', () => {
  assert.equal(normalizeFontWeight('400'), '400');
  assert.equal(normalizeFontWeight('600'), '600');
  assert.equal(normalizeFontWeight('normal'), '400');
  assert.equal(normalizeFontWeight('bold'), '700');
  assert.equal(normalizeFontWeight(500), '500');
  assert.equal(normalizeFontWeight('650'), '600');
  assert.equal(normalizeFontWeight('900'), '700');
  assert.equal(normalizeFontWeight('heavy'), undefined);
  assert.equal(normalizeFontWeight(undefined), undefined);
});

test('accepts only the supported text alignments', () => {
  assert.equal(normalizeTextAlign('left'), 'left');
  assert.equal(normalizeTextAlign('center'), 'center');
  assert.equal(normalizeTextAlign('right'), 'right');
  assert.equal(normalizeTextAlign('justify'), undefined);
  assert.equal(normalizeTextAlign(undefined), undefined);
});

test('splits box and text style keys', () => {
  const { box, text } = splitSelectableStyle({
    marginTop: 4,
    minWidth: 96,
    maxWidth: 240,
    paddingHorizontal: 12,
    paddingVertical: 8,
    lineHeight: 20,
    color: '#111111',
    fontSize: 13,
    textAlign: 'center',
    letterSpacing: 0.2,
  });
  assert.deepEqual(box, {
    marginTop: 4,
    minWidth: 96,
    maxWidth: 240,
    paddingHorizontal: 12,
    paddingVertical: 8,
  });
  assert.deepEqual(text, {
    lineHeight: 20,
    color: '#111111',
    fontSize: 13,
    textAlign: 'center',
    letterSpacing: 0.2,
  });
  assert.deepEqual(splitSelectableStyle(undefined), { box: {}, text: {} });
});

test('resolves padding and border insets with edge precedence', () => {
  assert.deepEqual(resolveContentInset(undefined), { top: 0, right: 0, bottom: 0, left: 0 });
  assert.deepEqual(
    resolveContentInset({
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderWidth: 1,
      borderBottomWidth: 2,
    }),
    { top: 9, right: 13, bottom: 10, left: 13 },
  );
  assert.deepEqual(
    resolveContentInset({
      padding: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      paddingTop: 2,
      paddingStart: 7,
      borderLeftWidth: 3,
    }),
    { top: 2, right: 10, bottom: 6, left: 10 },
  );
  assert.deepEqual(
    resolveContentInset({ paddingHorizontal: '10%', paddingLeft: Number.NaN, paddingRight: 5 }),
    { top: 0, right: 5, bottom: 0, left: 0 },
  );
});

test('builds run text styles like the React Native fallback', () => {
  assert.deepEqual(
    runStyle({
      text: 'code',
      bold: true,
      italic: true,
      strikethrough: true,
      monospace: true,
      color: '#ffb08a',
      fontSize: 14.5,
      lineHeight: 18,
    }),
    {
      fontWeight: '700',
      fontStyle: 'italic',
      textDecorationLine: 'line-through',
      fontFamily: 'Menlo',
      color: '#ffb08a',
      fontSize: 14.5,
      lineHeight: 18,
    },
  );
  assert.equal(runStyle({ text: 'x', monospace: true }, 'SFMono-Regular').fontFamily, 'SFMono-Regular');
  assert.deepEqual(runStyle({ text: 'plain' }), {
    fontWeight: undefined,
    fontStyle: undefined,
    textDecorationLine: undefined,
    fontFamily: undefined,
    color: undefined,
    fontSize: undefined,
    lineHeight: undefined,
  });
});

test('is available only when iOS finds the native module', () => {
  assert.equal(isSelectableTextAvailable('ios', {}), true);
  assert.equal(isSelectableTextAvailable('ios', null), false);
  assert.equal(isSelectableTextAvailable('android', {}), false);
  assert.equal(isSelectableTextAvailable('web', {}), false);
});
