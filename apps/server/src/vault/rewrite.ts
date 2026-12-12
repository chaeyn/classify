import type { IngestModel } from "./ingest.js";

export type QueryRewriter = (query: string, bot: string | null) => Promise<string | null>;

const MAX_REWRITE_CHARS = 200;

const SYSTEM = `You turn a question into search keywords for a keyword search over personal Markdown notes.
Reply with one line of 2 to 6 keywords: the words a note's title or body would likely use, including synonyms and terms of art that the question does not say. Keep the question's language and add English terms when they fit.
Reply with the keywords only, with no explanation and no quotes.`;

export function queryRewriter(model: () => IngestModel | null, log: (message: string) => void = () => undefined): QueryRewriter {
  return async (query, bot) => {
    const call = model();
    if (call === null) return null;
    try {
      const answer = await call(SYSTEM, query, bot);
      const line = answer.text.split(/\r?\n/u).find((one) => one.trim().length > 0)?.trim() ?? "";
      return line.length === 0 ? null : line.slice(0, MAX_REWRITE_CHARS);
    } catch (error) {
      log(`vault search rewrite: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
}
