/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Token } from 'marked';
import { decodeEntities, inlineTokensToRuns } from './markdownRuns.ts';
import type { SelectableRun } from './selectableTextContract.ts';

const opts = { codeColor: '#ffb08a', codeFontSize: 14.5, linkColor: '#1884fc' };
const token = (value: object): Token => value as Token;
const text = (value: string): Token => token({ type: 'text', text: value });

test('decodes the supported HTML entities', () => {
  assert.equal(decodeEntities('a &amp; b &lt; c &gt; &quot;d&quot; &#39;e&#39;'), `a & b < c > "d" 'e'`);
  assert.equal(decodeEntities('AT&T & unknown; stay'), 'AT&T & unknown; stay');
});

test('converts plain, escaped, and nested text tokens', () => {
  assert.deepEqual(
    inlineTokensToRuns(
      [
        text('a &amp; b'),
        token({ type: 'escape', text: '*' }),
        text('c'),
        token({
          type: 'text',
          tokens: [token({ type: 'strong', tokens: [token({ type: 'em', tokens: [text('deep')] })] })],
        }),
      ],
      opts,
    ),
    [{ text: 'a & b' }, { text: '*' }, { text: 'c' }, { text: 'deep', bold: true, italic: true }],
  );
});

test('marks bold, italic, strikethrough, and inline code runs', () => {
  assert.deepEqual(
    inlineTokensToRuns(
      [
        token({ type: 'strong', tokens: [text('bold')] }),
        text(' '),
        token({ type: 'em', tokens: [text('italic')] }),
        text(' '),
        token({ type: 'del', tokens: [text('gone')] }),
        text(' '),
        token({ type: 'codespan', text: 'a &amp; b' }),
      ],
      opts,
    ),
    [
      { text: 'bold', bold: true },
      { text: ' ' },
      { text: 'italic', italic: true },
      { text: ' ' },
      { text: 'gone', strikethrough: true },
      { text: ' ' },
      { text: 'a & b', monospace: true, color: opts.codeColor, fontSize: opts.codeFontSize },
    ],
  );
});

test('keeps link styling across nested bold, italic, and code runs', () => {
  assert.deepEqual(
    inlineTokensToRuns(
      [
        token({
          type: 'link',
          href: 'https://example.com',
          tokens: [
            token({ type: 'strong', tokens: [text('bold ')] }),
            token({ type: 'em', tokens: [text('italic ')] }),
            token({ type: 'codespan', text: 'run' }),
          ],
        }),
      ],
      opts,
    ),
    [
      { text: 'bold ', link: 'https://example.com', color: opts.linkColor, bold: true },
      { text: 'italic ', link: 'https://example.com', color: opts.linkColor, italic: true },
      { text: 'run', link: 'https://example.com', color: opts.codeColor, monospace: true, fontSize: opts.codeFontSize },
    ],
  );
});

test('renders images as linked runs with alt text or href', () => {
  assert.deepEqual(
    inlineTokensToRuns(
      [
        token({ type: 'image', href: 'https://example.com/a.png', text: 'diagram' }),
        token({ type: 'image', href: 'https://example.com/b.png', text: '' }),
      ],
      opts,
    ),
    [
      { text: '🖼 diagram', link: 'https://example.com/a.png', color: opts.linkColor },
      { text: '🖼 https://example.com/b.png', link: 'https://example.com/b.png', color: opts.linkColor },
    ],
  );
});

test('handles line breaks, html, and unknown text tokens', () => {
  assert.deepEqual(
    inlineTokensToRuns(
      [
        token({ type: 'br' }),
        token({ type: 'html', text: '<span>x</span>' }),
        token({ type: 'mystery', text: 'tail &amp; end' }),
      ],
      opts,
    ),
    [{ text: '\n' }, { text: '<span>x</span>' }, { text: 'tail & end' }],
  );
});

test('returns no runs for empty or missing tokens', () => {
  const empty: SelectableRun[] = [];
  assert.deepEqual(inlineTokensToRuns(undefined, opts), empty);
  assert.deepEqual(inlineTokensToRuns([], opts), empty);
  assert.deepEqual(inlineTokensToRuns([text('')], opts), empty);
});
