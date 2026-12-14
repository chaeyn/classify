# Team routing benchmark

Issue #1886. Measured 2026-12-14 at commit `9742182f`.

## Method

- **Set.** The labelled team-route eval set (`apps/server/src/conversations/team-route-eval/cases.test-util.ts`) and the synthetic threads in `threads.test-util.ts`. Every thread is fake data.
- **Broadcast baseline.** Every member gets every post in full and starts a turn. There is no router call, so router tokens are 0.
- **Maru (computed).** The routing is the labelled answer, work, readers, and attention. A member that answers, works, or gets a reader turn carries the full post; a passive reader carries one line, `[team] person: <gist>`; a skipped member carries nothing. Turns are answer + work + reader turns.
- **Live columns.** With `TYPESAFE_API_KEY`, each post runs through `decideTeamRoute` with the real TypeSafe Jev client. Router tokens are the input + output tokens TypeSafe reports. Carried tokens are computed from the live roles with the same tokenizer. Answer accuracy and work recall compare live roles with the labels.
- **Tokenizer.** `estimateTokens` (`apps/server/src/loop/tokens.ts`): `ceil(ascii/4) + non-ascii characters`. It is an estimate, not a provider tokenizer, and both sides use it.
- **Context pollution.** For each member, tokens from posts where that member is not labelled answer, orAnswer, reader, or worker, divided by all team-post tokens delivered to that member. The table aggregates total irrelevant tokens over total delivered tokens. Labelled readers and workers count as relevant.
- **Per post and per thread.** A per-post row counts one post. A thread row sums its posts: each post counts once per member that received it, not once per later turn.
- **Turns.** One per member that starts a turn on the post. Broadcast starts one for every member. A plan counts one turn per worker plus the answerer's report turn.

## Results

### Labelled set (57 posts)

| Metric | Broadcast (computed) | Maru (computed) |
| --- | --- | --- |
| Posts | 57 | 57 |
| Turns/post | 3.7 | 1.3 |
| Full-text tokens/post | 64.4 | 24.6 |
| One-line read tokens/post | 0.0 | 1.7 |
| Carried tokens/post | 64.4 | 26.3 |
| Router tokens/post | 0 | n/a |
| Router + carried tokens/post | 64.4 | n/a |
| Context pollution | 58.0% | 0.0% |

### Synthetic threads (3 threads, 18 posts)

| Metric | Broadcast (computed) | Maru (computed) |
| --- | --- | --- |
| Posts | 18 | 18 |
| Turns/post | 3.7 | 1.2 |
| Full-text tokens/post | 59.6 | 20.7 |
| One-line read tokens/post | 0.0 | 1.9 |
| Carried tokens/post | 59.6 | 22.7 |
| Router tokens/post | 0 | n/a |
| Router + carried tokens/post | 59.6 | n/a |
| Context pollution | 59.9% | 0.0% |

### Per member (labelled set)

| Member | Broadcast pollution | Maru pollution |
| --- | --- | --- |
| jarvis | 86.1% | 0.0% |
| pm | 47.6% | 0.0% |
| arch | 37.0% | 0.0% |
| qa | 75.8% | 0.0% |
| hana | 68.1% | 0.0% |
| mkt | 47.7% | 0.0% |
| cs | 65.8% | 0.0% |
| stock | 56.6% | 0.0% |
| lead | 74.6% | 0.0% |
| ada | 20.8% | 0.0% |
| scout | 45.4% | 0.0% |

### Per member (synthetic threads)

| Member | Broadcast pollution | Maru pollution |
| --- | --- | --- |
| jarvis | 88.1% | 0.0% |
| pm | 39.3% | 0.0% |
| arch | 57.1% | 0.0% |
| qa | 67.9% | 0.0% |
| hana | 91.4% | 0.0% |
| mkt | 30.5% | 0.0% |
| cs | 81.3% | 0.0% |
| stock | 44.5% | 0.0% |
| lead | 89.3% | n/a |
| ada | 13.3% | 0.0% |
| scout | 49.3% | 0.0% |

### Per thread

#### maru-release-week (6 posts)

| Metric | Broadcast (computed) | Maru (computed) |
| --- | --- | --- |
| Posts | 6 | 6 |
| Turns/post | 4.0 | 1.2 |
| Full-text tokens/post | 56.0 | 16.8 |
| One-line read tokens/post | 0.0 | 2.8 |
| Carried tokens/post | 56.0 | 19.7 |
| Router tokens/post | 0 | n/a |
| Router + carried tokens/post | 56.0 | n/a |
| Context pollution | 63.1% | 0.0% |

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M |
| --- | --- | --- | --- | --- | --- | --- |
| maru-release-week/status | 4 | 1 | 44 | 11 | 75.0% | 0.0% |
| maru-release-week/qa-320 | 4 | 1 | 56 | 14 | 75.0% | 0.0% |
| maru-release-week/websocket | 4 | 2 | 68 | 34 | 50.0% | 0.0% |
| maru-release-week/move-stable | 4 | 1 | 52 | 30 | 50.0% | 0.0% |
| maru-release-week/arch-comment | 4 | 1 | 76 | 19 | 75.0% | 0.0% |
| maru-release-week/weekend | 4 | 1 | 40 | 10 | 50.0% | 0.0% |

#### shop-restock-campaign (6 posts)

| Metric | Broadcast (computed) | Maru (computed) |
| --- | --- | --- |
| Posts | 6 | 6 |
| Turns/post | 4.0 | 1.3 |
| Full-text tokens/post | 85.3 | 30.7 |
| One-line read tokens/post | 0.0 | 0.0 |
| Carried tokens/post | 85.3 | 30.7 |
| Router tokens/post | 0 | n/a |
| Router + carried tokens/post | 85.3 | n/a |
| Context pollution | 61.9% | 0.0% |

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M |
| --- | --- | --- | --- | --- | --- | --- |
| shop-restock-campaign/draft | 4 | 1 | 88 | 22 | 75.0% | 0.0% |
| shop-restock-campaign/stock | 4 | 1 | 60 | 15 | 75.0% | 0.0% |
| shop-restock-campaign/slip | 4 | 2 | 96 | 48 | 50.0% | 0.0% |
| shop-restock-campaign/promo | 4 | 2 | 128 | 64 | 50.0% | 0.0% |
| shop-restock-campaign/cs-template | 4 | 1 | 96 | 24 | 75.0% | 0.0% |
| shop-restock-campaign/weekend | 4 | 1 | 44 | 11 | 50.0% | 0.0% |

#### lab-churn-report (6 posts)

| Metric | Broadcast (computed) | Maru (computed) |
| --- | --- | --- |
| Posts | 6 | 6 |
| Turns/post | 3.0 | 1.2 |
| Full-text tokens/post | 37.5 | 14.7 |
| One-line read tokens/post | 0.0 | 3.0 |
| Carried tokens/post | 37.5 | 17.7 |
| Router tokens/post | 0 | n/a |
| Router + carried tokens/post | 37.5 | n/a |
| Context pollution | 50.7% | 0.0% |

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M |
| --- | --- | --- | --- | --- | --- | --- |
| lab-churn-report/ada-churn | 3 | 1 | 39 | 13 | 66.7% | 0.0% |
| lab-churn-report/scout-papers | 3 | 1 | 30 | 10 | 66.7% | 0.0% |
| lab-churn-report/b2b | 3 | 2 | 39 | 26 | 33.3% | 0.0% |
| lab-churn-report/definition | 3 | 1 | 45 | 33 | 33.3% | 0.0% |
| lab-churn-report/csv | 3 | 1 | 48 | 16 | 66.7% | 0.0% |
| lab-churn-report/evening | 3 | 1 | 24 | 8 | 33.3% | 0.0% |

### Per post (labelled set)

B is broadcast, M is Maru. Carried tokens are the team-post tokens in member prompts.

| Post | Turns B | Turns M | Carried B | Carried M | Pollution B | Pollution M |
| --- | --- | --- | --- | --- | --- | --- |
| maru-morning | 4 | 1 | 24 | 6 | 75.0% | 0.0% |
| maru-follow-arch | 4 | 1 | 44 | 11 | 75.0% | 0.0% |
| maru-follow-pm | 4 | 1 | 40 | 10 | 75.0% | 0.0% |
| maru-reply-pm-names-arch | 4 | 1 | 84 | 21 | 75.0% | 0.0% |
| maru-reply-pm-means-arch | 4 | 1 | 112 | 28 | 75.0% | 0.0% |
| maru-xs-touches-pm-worker | 4 | 2 | 112 | 56 | 50.0% | 0.0% |
| maru-two-mentions | 4 | 2 | 104 | 52 | 50.0% | 0.0% |
| maru-follow-arch-ko | 4 | 1 | 60 | 15 | 75.0% | 0.0% |
| maru-lunch-ko | 4 | 1 | 44 | 11 | 75.0% | 0.0% |
| maru-release-moves-touches-qa | 4 | 1 | 44 | 26 | 50.0% | 0.0% |
| maru-channel-name | 4 | 1 | 40 | 10 | 75.0% | 0.0% |
| maru-follow-qa | 4 | 1 | 28 | 7 | 75.0% | 0.0% |
| maru-switch-to-pm | 4 | 1 | 32 | 8 | 75.0% | 0.0% |
| maru-mention-arch-after-leader | 4 | 1 | 56 | 14 | 75.0% | 0.0% |
| maru-approve-pm-starts | 4 | 2 | 60 | 30 | 50.0% | 0.0% |
| maru-drop-seats-touches-arch | 4 | 2 | 80 | 40 | 50.0% | 0.0% |
| maru-friday | 4 | 1 | 28 | 7 | 75.0% | 0.0% |
| maru-follow-qa-ko | 4 | 1 | 64 | 16 | 75.0% | 0.0% |
| maru-reply-arch-means-pm | 4 | 1 | 68 | 17 | 75.0% | 0.0% |
| maru-websocket-touches-arch | 4 | 1 | 112 | 60 | 50.0% | 0.0% |
| maru-two-mentions-ko | 4 | 2 | 140 | 70 | 50.0% | 0.0% |
| maru-lunch-in-thread | 4 | 1 | 64 | 16 | 50.0% | 0.0% |
| maru-thanks-arch | 4 | 1 | 16 | 4 | 50.0% | 0.0% |
| maru-mention-qa-touches-pm | 4 | 1 | 100 | 53 | 50.0% | 0.0% |
| shop-morning | 4 | 1 | 32 | 8 | 75.0% | 0.0% |
| shop-follow-mkt | 4 | 1 | 44 | 11 | 75.0% | 0.0% |
| shop-follow-stock | 4 | 1 | 56 | 14 | 75.0% | 0.0% |
| shop-restock-slips-touches-mkt | 4 | 2 | 96 | 48 | 50.0% | 0.0% |
| shop-reply-cs-means-mkt | 4 | 1 | 100 | 25 | 75.0% | 0.0% |
| shop-mention-cs | 4 | 1 | 48 | 12 | 75.0% | 0.0% |
| shop-refund-14-days | 4 | 2 | 104 | 52 | 50.0% | 0.0% |
| shop-follow-mkt-english | 4 | 1 | 40 | 10 | 75.0% | 0.0% |
| shop-weather-in-thread | 4 | 1 | 40 | 10 | 50.0% | 0.0% |
| shop-sale-confirmed-two-work | 4 | 3 | 172 | 129 | 25.0% | 0.0% |
| shop-two-mentions | 4 | 2 | 148 | 74 | 50.0% | 0.0% |
| shop-free-returns-touches-cs | 4 | 2 | 84 | 42 | 50.0% | 0.0% |
| shop-follow-cs | 4 | 1 | 68 | 17 | 75.0% | 0.0% |
| shop-reply-mkt-names-stock | 4 | 1 | 68 | 17 | 75.0% | 0.0% |
| shop-weekend | 4 | 1 | 44 | 11 | 50.0% | 0.0% |
| shop-week-plan | 4 | 1 | 52 | 13 | 75.0% | 0.0% |
| shop-two-topics-no-mention | 4 | 1 | 104 | 26 | 75.0% | 0.0% |
| shop-mention-stock-after-leader-ko | 4 | 1 | 92 | 23 | 75.0% | 0.0% |
| lab-follow-ada | 3 | 1 | 30 | 10 | 66.7% | 0.0% |
| lab-coffee | 3 | 1 | 24 | 8 | 66.7% | 0.0% |
| lab-b2b-only-touches-scout | 3 | 2 | 57 | 38 | 33.3% | 0.0% |
| lab-reply-scout-means-ada | 3 | 1 | 54 | 18 | 66.7% | 0.0% |
| lab-mention-scout | 3 | 1 | 48 | 16 | 66.7% | 0.0% |
| lab-bad-export-touches-ada | 3 | 2 | 54 | 36 | 33.3% | 0.0% |
| lab-export-csv | 3 | 1 | 30 | 10 | 66.7% | 0.0% |
| lab-follow-scout | 3 | 1 | 33 | 11 | 66.7% | 0.0% |
| lab-off-for-the-day | 3 | 1 | 42 | 14 | 33.3% | 0.0% |
| lab-mention-scout-own-work | 3 | 1 | 45 | 15 | 66.7% | 0.0% |
| lab-two-mentions | 3 | 2 | 84 | 56 | 33.3% | 0.0% |
| lab-follow-ada-ko | 3 | 1 | 48 | 16 | 66.7% | 0.0% |
| lab-plan-approved-two-work | 3 | 3 | 63 | 63 | 0.0% | 0.0% |
| lab-cohort-redefined-touches-scout | 3 | 1 | 63 | 45 | 33.3% | 0.0% |
| lab-mention-ada-after-leader | 3 | 1 | 45 | 15 | 66.7% | 0.0% |

## Limits

- One labelled set of 57 posts and 3 synthetic threads (18 posts). This is not production traffic.
- Token counts use `estimateTokens`, not a provider tokenizer. Full text is the post text only: reply quote blocks, attachments, plan dependency results, report prompts, system prompts, and member memory are not counted.
- Computed Maru routing uses the labels as the routing decision, so it prices the intended routing, not the router's accuracy. The live columns show real Jev decisions on this set.
- Router tokens are reported by TypeSafe for the live run only. Offline, router tokens are `n/a` and carried tokens exclude the router call.
- Broadcast is a model of a plain group chat, not a measured product. A plan is modelled as one turn per worker plus one report turn; extra leader planning calls are not in router tokens.
- One run per post. There are no variance or confidence intervals. Latency is from this machine and this run only.
