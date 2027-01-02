export const REPLY = `Got it. This is **fake mode**, so nothing was sent to Classify Server.

When the desktop app is connected, this chat streams the agent's real reply instead.`

export const LONG_REPLY = [
  REPLY,
  ...Array.from(
    { length: 12 },
    (_, index) =>
      `Paragraph ${index + 1}: a streamed reply grows one word at a time, so every word re-parses the **whole draft** and lays the thread out again. A long answer makes that cost easy to see.`,
  ),
  '- first point\n- second point\n- third point',
  '```ts\nconst total = prices.reduce((sum, price) => sum + price, 0)\n```',
  'That is the end of the long fake reply.',
].join('\n\n')

export const LONG_THREAD_REPLIES = [
  'Here is the short version: the **second option** is cheaper and ships a day earlier. I would take it unless the warranty matters to you.',
  `Three things changed since yesterday:

- The review moved to **15:00**
- The draft has two open comments
- Nobody has claimed the follow-up yet

Want me to claim it for you?`,
  `This is the helper I would use:

\`\`\`ts
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size))
  return out
}
\`\`\`

It keeps the input untouched and the last chunk may be shorter.`,
  `| Shop | Price | Ships |
| --- | --- | --- |
| North | 41,000 | 2 days |
| Harbor | 39,500 | 4 days |
| Hill | 43,200 | tomorrow |

Harbor is cheapest; Hill is fastest.`,
  'Done. I saved the note and linked it from the weekly page, so it shows up in the next briefing. See [the example page](https://example.com/weekly) for the format.',
]

export const CODE_BLOCKS_REPLY = [
  'Run the checks with:',
  '```sh\nnpm run check\n```',
  'Then commit the change:',
  '```sh\ngit add apps/desktop/src/renderer/assistant/Markdown.tsx\ngit commit -m "feat(desktop): copy code blocks in messages"\n```',
].join('\n\n')

export const WIDE_CODE_LINE = 'a'.repeat(300)
export const WIDE_LINK = `https://example.com/${'north-campus-library-'.repeat(8)}notes`
export const WIDE_TABLE = [
  '| Shop | Window | Note |',
  '| --- | --- | --- |',
  `| North campus library | ${'tomorrow '.repeat(12).trim()} | ${'unbroken-token-'.repeat(8)} |`,
].join('\n')

export const WIDE_REPLY = [
  `The notes are at ${WIDE_LINK}.`,
  WIDE_TABLE,
  `\`\`\`text\n${WIDE_CODE_LINE}\n\`\`\``,
].join('\n\n')

export const VISUALIZE_REPLY = [
  'The status card below should render as a card without an inner scrollbar.',
  '```visualize\n' +
    '<div class="vz-wrap" role="region" aria-label="Classify inline visualize status">\n' +
    '  <div class="vz-head">\n' +
    '    <svg class="vz-icon" viewBox="0 0 20 20" width="18" height="18" role="img" aria-label="Ready">\n' +
    '      <circle cx="10" cy="10" r="8" fill="none" stroke="var(--viz-good, #2ea043)" stroke-width="2"></circle>\n' +
    '      <path d="M6.5 10.2 L9 12.7 L13.8 7.5" fill="none" stroke="var(--viz-good, #2ea043)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>\n' +
    '    </svg>\n' +
    '    <span class="vz-title">Inline Visualize</span>\n' +
    '    <span class="vz-badge">20261227.0.0</span>\n' +
    '  </div>\n' +
    '  <div class="vz-grid">\n' +
    '    <div class="vz-item">\n' +
    '      <div class="vz-label">Skill &amp; Sanitizer</div>\n' +
    '      <div class="vz-val">Installed</div>\n' +
    '    </div>\n' +
    '    <div class="vz-item">\n' +
    '      <div class="vz-label">Desktop</div>\n' +
    '      <div class="vz-val">Supported (#2487)</div>\n' +
    '    </div>\n' +
    '    <div class="vz-item">\n' +
    '      <div class="vz-label">Mobile</div>\n' +
    '      <div class="vz-val">Supported (#2489)</div>\n' +
    '    </div>\n' +
    '  </div>\n' +
    '</div>\n' +
    '<style>\n' +
    '  .vz-wrap, .vz-wrap * { box-sizing: border-box; }\n' +
    '  .vz-wrap {\n' +
    '    width: 100%;\n' +
    '    padding: 12px 14px;\n' +
    '    border: 1px solid var(--viz-border, #d0d7de);\n' +
    '    border-radius: 10px;\n' +
    '    background: var(--viz-card, rgba(127, 127, 127, 0.08));\n' +
    '    color: var(--viz-fg, currentColor);\n' +
    '  }\n' +
    '  .vz-head {\n' +
    '    display: flex;\n' +
    '    align-items: center;\n' +
    '    gap: 8px;\n' +
    '    flex-wrap: wrap;\n' +
    '    margin-bottom: 10px;\n' +
    '  }\n' +
    '  .vz-icon { flex: 0 0 auto; display: block; }\n' +
    '  .vz-title { font-size: 14px; font-weight: 600; }\n' +
    '  .vz-badge {\n' +
    '    margin-left: auto;\n' +
    '    font-size: 11px;\n' +
    '    padding: 2px 7px;\n' +
    '    border-radius: 999px;\n' +
    '    border: 1px solid var(--viz-border, #d0d7de);\n' +
    '    color: var(--viz-muted, #6e7781);\n' +
    '    background: var(--viz-card-2, rgba(127, 127, 127, 0.06));\n' +
    '  }\n' +
    '  .vz-grid {\n' +
    '    display: grid;\n' +
    '    grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));\n' +
    '    gap: 8px;\n' +
    '  }\n' +
    '  .vz-item {\n' +
    '    padding: 8px 10px;\n' +
    '    border-radius: 8px;\n' +
    '    border: 1px solid var(--viz-border, #d0d7de);\n' +
    '    background: var(--viz-card-2, rgba(127, 127, 127, 0.05));\n' +
    '  }\n' +
    '  .vz-label { font-size: 11px; color: var(--viz-muted, #6e7781); margin-bottom: 2px; }\n' +
    '  .vz-val { font-size: 13px; font-weight: 600; color: var(--viz-accent, #4c8dff); }\n' +
    '</style>\n```',
].join('\n\n')

export const LONG_THREAD_QUESTIONS = [
  'Which of the two options would you pick, and why?',
  'What changed since yesterday?',
  'Can you show me a small helper for splitting a list into pages?',
  'Compare the three shops for me.',
  'Please save that and link it from the weekly page.',
]
