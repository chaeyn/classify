# Team routing benchmark

Issue #1886. Measured 2026-12-14 at commit `4c6ba796`.

## Method

- **Set.** The labelled team-route eval set (`apps/server/src/conversations/team-route-eval/cases.test-util.ts`) and the synthetic threads in `threads.test-util.ts`. Every thread is fake data.
- **Broadcast baseline.** Every member gets every post in full and starts a turn. There is no router call, so router tokens are 0.
- **Classify (computed).** The routing is the labelled answer, work, readers, and attention. A member that answers, works, or gets a reader turn carries the full post; a passive reader carries one line, `[team] person: <gist>`; a skipped member carries nothing. Turns are answer + work + reader turns.
- **Live columns.** With `TYPESAFE_API_KEY`, each post runs through `decideTeamRoute` with the real TypeSafe Jev client. Router tokens are the input + output tokens TypeSafe reports. Carried tokens are computed from the live roles with the same tokenizer. Answer accuracy and work recall compare live roles with the labels.
- **Tokenizer.** `estimateTokens` (`apps/server/src/loop/tokens.ts`): `ceil(ascii/4) + non-ascii characters`. It is an estimate, not a provider tokenizer, and both sides use it.
- **Context pollution.** For each member, tokens from posts where that member is not labelled answer, orAnswer, reader, or worker, divided by all team-post tokens delivered to that member. The table aggregates total irrelevant tokens over total delivered tokens. Labelled readers and workers count as relevant.
- **Per post and per thread.** A per-post row counts one post. A thread row sums its posts: each post counts once per member that received it, not once per later turn.
- **Turns.** One per member that starts a turn on the post. Broadcast starts one for every member. A plan counts one turn per worker plus the answerer's report turn.

## Results

### Labelled set (57 posts)

| Metric | Broadcast (computed) | Classify (computed) | Classify (Jev live) |
| --- | --- | --- | --- |
| Posts | 57 | 57 | 57 |
| Turns/post | 3.7 | 1.3 | 1.1 |
| Full-text tokens/post | 64.4 | 24.6 | 20.5 |
| One-line read tokens/post | 0.0 | 1.7 | 0.4 |
| Carried tokens/post | 64.4 | 26.3 | 20.9 |
| Router tokens/post | 0 | n/a | 1660 |
| Router + carried tokens/post | 64.4 | n/a | 1680.6 |
| Context pollution | 58.0% | 0.0% | 7.4% |
| Answer accuracy | n/a | n/a | 52/57 (91.2%) |
| Work recall | n/a | n/a | 3/5 (60.0%) |
| Routed by Jev | n/a | n/a | 55/57 |
| Latency p50 / p95 | n/a | n/a | 161 / 202 ms |

### Synthetic threads (3 threads, 18 posts)

| Metric | Broadcast (computed) | Classify (computed) | Classify (Jev live) |
| --- | --- | --- | --- |
| Posts | 18 | 18 | 18 |
| Turns/post | 3.7 | 1.2 | 1.2 |
| Full-text tokens/post | 59.6 | 20.7 | 19.6 |
| One-line read tokens/post | 0.0 | 1.9 | 0.0 |
| Carried tokens/post | 59.6 | 22.7 | 19.6 |
| Router tokens/post | 0 | n/a | 1771 |
| Router + carried tokens/post | 59.6 | n/a | 1790.7 |
| Context pollution | 59.9% | 0.0% | 17.3% |
| Answer accuracy | n/a | n/a | 15/18 (83.3%) |
| Work recall | n/a | n/a | n/a |
| Routed by Jev | n/a | n/a | 16/18 |
| Latency p50 / p95 | n/a | n/a | 160 / 170 ms |

### Per member (labelled set)

| Member | Broadcast pollution | Classify pollution | Live pollution |
| --- | --- | --- | --- |
| jarvis | 86.1% | 0.0% | 0.0% |
| pm | 47.6% | 0.0% | 18.7% |
| arch | 37.0% | 0.0% | 8.9% |
| qa | 75.8% | 0.0% | 0.0% |
| hana | 68.1% | 0.0% | 0.0% |
| mkt | 47.7% | 0.0% | 0.0% |
| cs | 65.8% | 0.0% | 20.3% |
| stock | 56.6% | 0.0% | 0.0% |
| lead | 74.6% | 0.0% | 0.0% |
| ada | 20.8% | 0.0% | 0.0% |
| scout | 45.4% | 0.0% | 20.5% |

### Per member (synthetic threads)

| Member | Broadcast pollution | Classify pollution | Live pollution |
| --- | --- | --- | --- |
| jarvis | 88.1% | 0.0% | 0.0% |
| pm | 39.3% | 0.0% | 0.0% |
| arch | 57.1% | 0.0% | 0.0% |
| qa | 67.9% | 0.0% | 0.0% |
| hana | 91.4% | 0.0% | 68.6% |
| mkt | 30.5% | 0.0% | 0.0% |
| cs | 81.3% | 0.0% | 31.4% |
| stock | 44.5% | 0.0% | 19.0% |
| lead | 89.3% | n/a | 65.2% |
| ada | 13.3% | 0.0% | 0.0% |
| scout | 49.3% | 0.0% | 0.0% |

### Per thread

#### classify-release-week (6 posts)

| Metric | Broadcast (computed) | Classify (computed) | Classify (Jev live) |
| --- | --- | --- | --- |
| Posts | 6 | 6 | 6 |
| Turns/post | 4.0 | 1.2 | 1.0 |
| Full-text tokens/post | 56.0 | 16.8 | 14.0 |
| One-line read tokens/post | 0.0 | 2.8 | 0.0 |
| Carried tokens/post | 56.0 | 19.7 | 14.0 |
| Router tokens/post | 0 | n/a | 1870 |
| Router + carried tokens/post | 56.0 | n/a | 1884.3 |
| Context pollution | 63.1% | 0.0% | 0.0% |
| Answer accuracy | n/a | n/a | 5/6 (83.3%) |
| Work recall | n/a | n/a | n/a |
| Routed by Jev | n/a | n/a | 6/6 |
| Latency p50 / p95 | n/a | n/a | 161 / 170 ms |

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M | Turns live | Answer live |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| classify-release-week/status | 4 | 1 | 44 | 11 | 75.0% | 0.0% | 1 | ok |
| classify-release-week/qa-320 | 4 | 1 | 56 | 14 | 75.0% | 0.0% | 1 | ok |
| classify-release-week/websocket | 4 | 2 | 68 | 34 | 50.0% | 0.0% | 1 | miss |
| classify-release-week/move-stable | 4 | 1 | 52 | 30 | 50.0% | 0.0% | 1 | ok |
| classify-release-week/arch-comment | 4 | 1 | 76 | 19 | 75.0% | 0.0% | 1 | ok |
| classify-release-week/weekend | 4 | 1 | 40 | 10 | 50.0% | 0.0% | 1 | ok |

#### shop-restock-campaign (6 posts)

| Metric | Broadcast (computed) | Classify (computed) | Classify (Jev live) |
| --- | --- | --- | --- |
| Posts | 6 | 6 | 6 |
| Turns/post | 4.0 | 1.3 | 1.7 |
| Full-text tokens/post | 85.3 | 30.7 | 32.2 |
| One-line read tokens/post | 0.0 | 0.0 | 0.0 |
| Carried tokens/post | 85.3 | 30.7 | 32.2 |
| Router tokens/post | 0 | n/a | 2020 |
| Router + carried tokens/post | 85.3 | n/a | 2051.8 |
| Context pollution | 61.9% | 0.0% | 23.8% |
| Answer accuracy | n/a | n/a | 5/6 (83.3%) |
| Work recall | n/a | n/a | n/a |
| Routed by Jev | n/a | n/a | 5/6 |
| Latency p50 / p95 | n/a | n/a | 160 / 166 ms |

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M | Turns live | Answer live |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| shop-restock-campaign/draft | 4 | 1 | 88 | 22 | 75.0% | 0.0% | 1 | ok |
| shop-restock-campaign/stock | 4 | 1 | 60 | 15 | 75.0% | 0.0% | 1 | ok |
| shop-restock-campaign/slip | 4 | 2 | 96 | 48 | 50.0% | 0.0% | 1 | miss |
| shop-restock-campaign/promo | 4 | 2 | 128 | 64 | 50.0% | 0.0% | 2 | ok |
| shop-restock-campaign/cs-template | 4 | 1 | 96 | 24 | 75.0% | 0.0% | 1 | ok |
| shop-restock-campaign/weekend | 4 | 1 | 44 | 11 | 50.0% | 0.0% | 4 | ok |

#### lab-churn-report (6 posts)

| Metric | Broadcast (computed) | Classify (computed) | Classify (Jev live) |
| --- | --- | --- | --- |
| Posts | 6 | 6 | 6 |
| Turns/post | 3.0 | 1.2 | 1.0 |
| Full-text tokens/post | 37.5 | 14.7 | 12.5 |
| One-line read tokens/post | 0.0 | 3.0 | 0.0 |
| Carried tokens/post | 37.5 | 17.7 | 12.5 |
| Router tokens/post | 0 | n/a | 1423 |
| Router + carried tokens/post | 37.5 | n/a | 1435.8 |
| Context pollution | 50.7% | 0.0% | 20.0% |
| Answer accuracy | n/a | n/a | 5/6 (83.3%) |
| Work recall | n/a | n/a | n/a |
| Routed by Jev | n/a | n/a | 5/6 |
| Latency p50 / p95 | n/a | n/a | 158 / 166 ms |

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M | Turns live | Answer live |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lab-churn-report/ada-churn | 3 | 1 | 39 | 13 | 66.7% | 0.0% | 1 | ok |
| lab-churn-report/scout-papers | 3 | 1 | 30 | 10 | 66.7% | 0.0% | 1 | ok |
| lab-churn-report/b2b | 3 | 2 | 39 | 26 | 33.3% | 0.0% | 1 | ok |
| lab-churn-report/definition | 3 | 1 | 45 | 33 | 33.3% | 0.0% | 1 | miss |
| lab-churn-report/csv | 3 | 1 | 48 | 16 | 66.7% | 0.0% | 1 | ok |
| lab-churn-report/evening | 3 | 1 | 24 | 8 | 33.3% | 0.0% | 1 | ok |

### Per post (labelled set)

B is broadcast, M is Classify. Carried tokens are the team-post tokens in member prompts.

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M | Turns live | Answer live |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| classify-morning | 4 | 1 | 24 | 6 | 75.0% | 0.0% | 1 | ok |
| classify-follow-arch | 4 | 1 | 44 | 11 | 75.0% | 0.0% | 1 | ok |
| classify-follow-pm | 4 | 1 | 40 | 10 | 75.0% | 0.0% | 1 | ok |
| classify-reply-pm-names-arch | 4 | 1 | 84 | 21 | 75.0% | 0.0% | 1 | ok |
| classify-reply-pm-means-arch | 4 | 1 | 112 | 28 | 75.0% | 0.0% | 1 | miss |
| classify-xs-touches-pm-worker | 4 | 2 | 112 | 56 | 50.0% | 0.0% | 1 | ok |
| classify-two-mentions | 4 | 2 | 104 | 52 | 50.0% | 0.0% | 2 | ok |
| classify-follow-arch-ko | 4 | 1 | 60 | 15 | 75.0% | 0.0% | 1 | ok |
| classify-lunch-ko | 4 | 1 | 44 | 11 | 75.0% | 0.0% | 1 | ok |
| classify-release-moves-touches-qa | 4 | 1 | 44 | 26 | 50.0% | 0.0% | 1 | ok |
| classify-channel-name | 4 | 1 | 40 | 10 | 75.0% | 0.0% | 1 | ok |
| classify-follow-qa | 4 | 1 | 28 | 7 | 75.0% | 0.0% | 1 | ok |
| classify-switch-to-pm | 4 | 1 | 32 | 8 | 75.0% | 0.0% | 1 | ok |
| classify-mention-arch-after-leader | 4 | 1 | 56 | 14 | 75.0% | 0.0% | 1 | ok |
| classify-approve-pm-starts | 4 | 2 | 60 | 30 | 50.0% | 0.0% | 1 | ok |
| classify-drop-seats-touches-arch | 4 | 2 | 80 | 40 | 50.0% | 0.0% | 1 | miss |
| classify-friday | 4 | 1 | 28 | 7 | 75.0% | 0.0% | 1 | ok |
| classify-follow-qa-ko | 4 | 1 | 64 | 16 | 75.0% | 0.0% | 1 | ok |
| classify-reply-arch-means-pm | 4 | 1 | 68 | 17 | 75.0% | 0.0% | 1 | miss |
| classify-websocket-touches-arch | 4 | 1 | 112 | 60 | 50.0% | 0.0% | 1 | ok |
| classify-two-mentions-ko | 4 | 2 | 140 | 70 | 50.0% | 0.0% | 2 | ok |
| classify-lunch-in-thread | 4 | 1 | 64 | 16 | 50.0% | 0.0% | 1 | ok |
| classify-thanks-arch | 4 | 1 | 16 | 4 | 50.0% | 0.0% | 1 | ok |
| classify-mention-qa-touches-pm | 4 | 1 | 100 | 53 | 50.0% | 0.0% | 1 | ok |
| shop-morning | 4 | 1 | 32 | 8 | 75.0% | 0.0% | 1 | ok |
| shop-follow-mkt | 4 | 1 | 44 | 11 | 75.0% | 0.0% | 1 | ok |
| shop-follow-stock | 4 | 1 | 56 | 14 | 75.0% | 0.0% | 1 | ok |
| shop-restock-slips-touches-mkt | 4 | 2 | 96 | 48 | 50.0% | 0.0% | 2 | ok |
| shop-reply-cs-means-mkt | 4 | 1 | 100 | 25 | 75.0% | 0.0% | 1 | miss |
| shop-mention-cs | 4 | 1 | 48 | 12 | 75.0% | 0.0% | 1 | ok |
| shop-refund-14-days | 4 | 2 | 104 | 52 | 50.0% | 0.0% | 1 | ok |
| shop-follow-mkt-english | 4 | 1 | 40 | 10 | 75.0% | 0.0% | 1 | ok |
| shop-weather-in-thread | 4 | 1 | 40 | 10 | 50.0% | 0.0% | 1 | ok |
| shop-sale-confirmed-two-work | 4 | 3 | 172 | 129 | 25.0% | 0.0% | 2 | ok |
| shop-two-mentions | 4 | 2 | 148 | 74 | 50.0% | 0.0% | 2 | ok |
| shop-free-returns-touches-cs | 4 | 2 | 84 | 42 | 50.0% | 0.0% | 1 | ok |
| shop-follow-cs | 4 | 1 | 68 | 17 | 75.0% | 0.0% | 1 | ok |
| shop-reply-mkt-names-stock | 4 | 1 | 68 | 17 | 75.0% | 0.0% | 1 | ok |
| shop-weekend | 4 | 1 | 44 | 11 | 50.0% | 0.0% | 1 | ok |
| shop-week-plan | 4 | 1 | 52 | 13 | 75.0% | 0.0% | 1 | ok |
| shop-two-topics-no-mention | 4 | 1 | 104 | 26 | 75.0% | 0.0% | 1 | ok |
| shop-mention-stock-after-leader-ko | 4 | 1 | 92 | 23 | 75.0% | 0.0% | 1 | ok |
| lab-follow-ada | 3 | 1 | 30 | 10 | 66.7% | 0.0% | 1 | ok |
| lab-coffee | 3 | 1 | 24 | 8 | 66.7% | 0.0% | 1 | ok |
| lab-b2b-only-touches-scout | 3 | 2 | 57 | 38 | 33.3% | 0.0% | 1 | ok |
| lab-reply-scout-means-ada | 3 | 1 | 54 | 18 | 66.7% | 0.0% | 1 | miss |
| lab-mention-scout | 3 | 1 | 48 | 16 | 66.7% | 0.0% | 1 | ok |
| lab-bad-export-touches-ada | 3 | 2 | 54 | 36 | 33.3% | 0.0% | 1 | ok |
| lab-export-csv | 3 | 1 | 30 | 10 | 66.7% | 0.0% | 1 | ok |
| lab-follow-scout | 3 | 1 | 33 | 11 | 66.7% | 0.0% | 1 | ok |
| lab-off-for-the-day | 3 | 1 | 42 | 14 | 33.3% | 0.0% | 1 | ok |
| lab-mention-scout-own-work | 3 | 1 | 45 | 15 | 66.7% | 0.0% | 1 | ok |
| lab-two-mentions | 3 | 2 | 84 | 56 | 33.3% | 0.0% | 2 | ok |
| lab-follow-ada-ko | 3 | 1 | 48 | 16 | 66.7% | 0.0% | 1 | ok |
| lab-plan-approved-two-work | 3 | 3 | 63 | 63 | 0.0% | 0.0% | 1 | ok |
| lab-cohort-redefined-touches-scout | 3 | 1 | 63 | 45 | 33.3% | 0.0% | 1 | ok |
| lab-mention-ada-after-leader | 3 | 1 | 45 | 15 | 66.7% | 0.0% | 1 | ok |

## Limits

- One labelled set of 57 posts and 3 synthetic threads (18 posts). This is not production traffic.
- Token counts use `estimateTokens`, not a provider tokenizer. Full text is the post text only: reply quote blocks, attachments, plan dependency results, report prompts, system prompts, and member memory are not counted.
- Computed Classify routing uses the labels as the routing decision, so it prices the intended routing, not the router's accuracy. The live columns show real Jev decisions on this set.
- Router tokens are reported by TypeSafe for the live run only. Offline, router tokens are `n/a` and carried tokens exclude the router call.
- Broadcast is a model of a plain group chat, not a measured product. A plan is modelled as one turn per worker plus one report turn; extra leader planning calls are not in router tokens.
- One run per post. There are no variance or confidence intervals. Latency is from this machine and this run only.
