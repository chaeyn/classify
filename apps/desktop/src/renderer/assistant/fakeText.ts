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

export const LONG_THREAD_QUESTIONS = [
  'Which of the two options would you pick, and why?',
  'What changed since yesterday?',
  'Can you show me a small helper for splitting a list into pages?',
  'Compare the three shops for me.',
  'Please save that and link it from the weekly page.',
]
