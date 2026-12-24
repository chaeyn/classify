/// <reference types="node" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Lexer, type Tokens } from 'marked';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'parse5') {
      const mobile = fileURLToPath(new URL('../../../node_modules/parse5/dist/index.js', import.meta.url));
      if (existsSync(mobile)) return nextResolve(pathToFileURL(mobile).href, context);
    }
    if (!context.parentURL || !specifier.startsWith('.')) return nextResolve(specifier, context);
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    if (specifier.endsWith('.js')) {
      const candidate = `${base.slice(0, -3)}.ts`;
      if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
      return nextResolve(specifier, context);
    }
    if (existsSync(`${base}.ts`)) return nextResolve(pathToFileURL(`${base}.ts`).href, context);
    const index = path.join(base, 'index.ts');
    if (existsSync(index)) return nextResolve(pathToFileURL(index).href, context);
    return nextResolve(specifier, context);
  },
});

const {
  VISUALIZE_MAX_HEIGHT,
  VISUALIZE_MIN_HEIGHT,
  parseVisualizeHeightMessage,
  prepareVisualizeBlock,
  visualizePalette,
  visualizeSource,
} = await import('./visualizeMarkdown.ts');
const { VISUALIZE_MAX_BYTES } = await import('../visualize/index.ts');

const DARK_THEME = {
  card: '#1b1b1b',
  elevated: '#1f1f1f',
  text: '#f5f5f5',
  textSecondary: 'rgba(245,245,245,0.66)',
  border: 'rgba(245,245,245,0.09)',
  accentBlue: '#1884fc',
  success: '#00ba69',
  warn: '#e28600',
  danger: '#ff6463',
};

const LIGHT_THEME = {
  card: '#ffffff',
  elevated: '#f4f4f5',
  text: '#111111',
  textSecondary: 'rgba(17,17,17,0.66)',
  border: 'rgba(17,17,17,0.09)',
  accentBlue: '#116dd2',
  success: '#00854a',
  warn: '#aa6300',
  danger: '#cd2834',
};

const codeTokens = (markdown: string): Tokens.Code[] =>
  Lexer.lex(markdown, { gfm: true, breaks: true }).filter(
    (token): token is Tokens.Code => token.type === 'code',
  );

test('only fenced visualize blocks are selected for rendering', () => {
  const tokens = codeTokens(
    [
      '```visualize',
      '<div class="flow">Build</div>',
      '```',
      '',
      '``` Visualize ',
      '<div>upper</div>',
      '```',
      '',
      '```html',
      '<div>plain</div>',
      '```',
      '',
      '```visualize extra',
      '<div>extra</div>',
      '```',
      '',
      '    ```visualize',
      '    <div>indented</div>',
      '    ```',
    ].join('\n'),
  );
  assert.deepEqual(
    tokens.map((token) => visualizeSource(token)),
    ['<div class="flow">Build</div>', '<div>upper</div>', null, null, null],
  );
  assert.equal(visualizeSource(tokens[0]!, true), null);
});

test('empty, sanitized-empty, oversized, and streaming blocks fall back to code', () => {
  const palette = visualizePalette(DARK_THEME, 16);
  const empty = codeTokens('```visualize\n\n```')[0]!;
  const emptySource = visualizeSource(empty);
  assert.ok(emptySource !== null);
  assert.equal(prepareVisualizeBlock(emptySource, palette, 'nonce-empty'), null);

  const oversized = codeTokens(
    `\`\`\`visualize\n<div>${'a'.repeat(VISUALIZE_MAX_BYTES)}</div>\n\`\`\``,
  )[0]!;
  const oversizedSource = visualizeSource(oversized);
  assert.ok(oversizedSource !== null);
  assert.equal(prepareVisualizeBlock(oversizedSource, palette, 'nonce-large'), null);

  assert.equal(prepareVisualizeBlock('<script>alert(1)</script>', palette, 'nonce-script'), null);
  assert.equal(prepareVisualizeBlock('', palette, 'nonce-blank'), null);

  const draft = codeTokens('```visualize\n<div>draft</div>\n```')[0]!;
  assert.equal(visualizeSource(draft), '<div>draft</div>');
  assert.equal(visualizeSource(draft, true), null);

  const html = prepareVisualizeBlock('<div class="flow">Build</div>', palette, 'nonce-ok');
  assert.ok(html !== null);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /script-src 'nonce-nonce-ok'/);
  assert.match(html, /<script nonce="nonce-ok">/);
  assert.match(html, /ResizeObserver/);
  assert.match(html, /--viz-card:#1b1b1b/);
});

test('each visualize block in a message is prepared separately', () => {
  const tokens = codeTokens(
    [
      '```visualize',
      '<div class="one">A</div>',
      '```',
      '',
      'Between.',
      '',
      '```html',
      '<div class="plain">P</div>',
      '```',
      '',
      '```visualize',
      '<div class="two">B</div>',
      '```',
    ].join('\n'),
  );
  const sources = tokens.map((token) => visualizeSource(token));
  assert.deepEqual(sources, ['<div class="one">A</div>', null, '<div class="two">B</div>']);
  const palette = visualizePalette(DARK_THEME, 16);
  const first = prepareVisualizeBlock(sources[0]!, palette, 'nonce-1');
  const second = prepareVisualizeBlock(sources[2]!, palette, 'nonce-2');
  assert.ok(first !== null);
  assert.ok(second !== null);
  assert.match(first, /<div class="one">A<\/div>/);
  assert.doesNotMatch(first, /class="two"/);
  assert.match(first, /nonce-1/);
  assert.doesNotMatch(first, /nonce-2/);
  assert.match(second, /<div class="two">B<\/div>/);
  assert.match(second, /nonce-2/);
});

test('maps the app theme to the --viz-* palette for dark and light', () => {
  const dark = visualizePalette(DARK_THEME, 16);
  assert.deepEqual(dark, {
    card: '#1b1b1b',
    card2: '#1f1f1f',
    fg: '#f5f5f5',
    muted: 'rgba(245,245,245,0.66)',
    border: 'rgba(245,245,245,0.09)',
    accent: '#1884fc',
    good: '#00ba69',
    warn: '#e28600',
    bad: '#ff6463',
    font: 'system-ui, -apple-system, sans-serif',
    fontSize: '16px',
  });
  const darkHtml = prepareVisualizeBlock('<div>dark</div>', dark, 'nonce-dark');
  assert.ok(darkHtml !== null);
  for (const variable of [
    '--viz-card:#1b1b1b',
    '--viz-card-2:#1f1f1f',
    '--viz-fg:#f5f5f5',
    '--viz-muted:rgba(245,245,245,0.66)',
    '--viz-border:rgba(245,245,245,0.09)',
    '--viz-accent:#1884fc',
    '--viz-good:#00ba69',
    '--viz-warn:#e28600',
    '--viz-bad:#ff6463',
    '--viz-font:system-ui, -apple-system, sans-serif',
    '--viz-font-size:16px',
  ]) {
    assert.ok(darkHtml.includes(variable), variable);
  }

  const light = visualizePalette(LIGHT_THEME, 16);
  assert.equal(light.card, '#ffffff');
  assert.equal(light.fg, '#111111');
  assert.equal(light.muted, 'rgba(17,17,17,0.66)');
  const lightHtml = prepareVisualizeBlock('<div>light</div>', light, 'nonce-light');
  assert.ok(lightHtml !== null);
  assert.match(lightHtml, /--viz-card:#ffffff/);
  assert.match(lightHtml, /--viz-fg:#111111/);
});

test('height messages accept only clamped viz-height payloads', () => {
  assert.equal(parseVisualizeHeightMessage('{"type":"viz-height","height":321}'), 321);
  assert.equal(
    parseVisualizeHeightMessage('{"type":"viz-height","height":10}'),
    VISUALIZE_MIN_HEIGHT,
  );
  assert.equal(
    parseVisualizeHeightMessage('{"type":"viz-height","height":-5}'),
    VISUALIZE_MIN_HEIGHT,
  );
  assert.equal(
    parseVisualizeHeightMessage('{"type":"viz-height","height":9999}'),
    VISUALIZE_MAX_HEIGHT,
  );
  assert.equal(
    parseVisualizeHeightMessage('{"type":"viz-height","height":640.5}'),
    VISUALIZE_MAX_HEIGHT,
  );
  for (const bad of [
    '',
    'not json',
    'null',
    '[]',
    '{}',
    '{"type":"other","height":100}',
    '{"type":"viz-height","height":"100"}',
    '{"type":"viz-height"}',
    '{"type":"viz-height","height":1e999}',
  ]) {
    assert.equal(parseVisualizeHeightMessage(bad), null, bad);
  }
});
