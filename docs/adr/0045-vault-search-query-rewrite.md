# 0045. Vault search may call the fast task model to rewrite the query

- Status: accepted
- Date: 2026-12-12
- Issue: #1758
- Related: spec [0074](../specs/0074-second-brain.md) (§4.2, §4.6, §6), spec [0043](../specs/0043-task-models.md) (the Fast tier), spec [0076](../specs/0076-model-call-usage.md) (usage kinds), [ADR 0043](0043-vault-vectors-in-the-database.md) (fusion of vectors and FTS)

## Context

The owner's private comparison (spec 0074 §7) found 3 real misses in 30 questions. Two are gaps of meaning: the question says one thing and the note says another, such as a question about checks before starting the AI server and a note titled "preflight". Keyword search cannot close that gap, and the optional embeddings server is not always set.

Until now `search_documents` made no model call. A model call on the search path adds latency and cost to every bot search, and it sends text to a model that may run on another provider than the bot's.

## Decision

1. **Rewrite only when the Fast tier is set.** `search_documents` asks the fast task model (spec 0043) for one line of keywords. With no fast model set, search makes no call and works as before.
2. **Send only the query.** The prompt is the query text without `#tag` words. Note contents, titles, paths, and private folders are never sent. The query is the bot's own text, which its model already saw.
3. **A short budget, and the keyword result on any failure.** The call has a 3 second timeout and at most 300 output tokens. A timeout, an error, or an empty answer gives the result of the original query alone. The failure is logged, with no toast and no notice in a chat.
4. **Fuse, do not replace.** The original and the rewritten terms are each matched with the rules of §4.2, cut to 50, and merged with the vector list when there is one, by reciprocal rank fusion (`k = 60`), the same as ADR 0043. The rewrite cannot push a note out of the result on its own, and the BM25 weights and the usage boost do not change.
5. **Metered as `vault-tidy`.** Each call is a row in `model_usage` with the searching bot. A new usage kind would need a protocol change that the Usage screen of an older app rejects (`usage.tokens` results are checked against `USAGE_KINDS`), so the rewrite shares the kind of the other vault calls on the fast model.

## Consequences

- With the Fast tier set, a bot search waits for one fast model call, up to 3 seconds, in parallel with the query embedding.
- Every search with keywords costs one small fast model call. Settings → Usage shows it under Notes tidying.
- The rewrite runs on the provider of the fast model. A person who does not want queries sent there leaves the Fast tier empty.
- When a later release needs search calls apart from tidy calls in Usage, it adds a usage kind with the joint-update rules of spec 0048.
