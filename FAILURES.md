# Failures

Every failure seen while building and running the plugin, matched to [PREDICTIONS.md](PREDICTIONS.md). Evidence is under [`traces/tuning/`](traces/tuning/): the router trace, Harbor's `result.json` and the verifier's last lines for each tuning trial. Held-out failures are added from `runs/heldout/` once those runs exist.

## 1. Scoring the predictions

The predictions were frozen at the interim (2026-12-09). Outcome = 1 if **our plugin** caused the incident in any tuning or held-out run so far.

| Incident | Predicted P | Outcome | Evidence |
|---|---|---|---|
| **I1** cached tokens read as zero | 0.35 | **0** | Usage mapping (`plugin/usage.ts`) reads Gemini's cached tokens: 81.1% cache hit rate reported in smoke-best-4 (486,393 of 599,556 input tokens). 11 of 135 traced calls carry `no_cache_hit`. On each of these the router expected a warm cache but Google reported 0 cached tokens. That is Google's best-effort caching, not a mapping fault: the warning exists so this case is visible instead of silent. |
| **I3** the engine we think we run is not the one answering | 0.25 | **0** | All 135 traced calls show `engine: rules, status: called`, and in all 135 the model that answered is the model the router chose (assistant `model` field in `pi.txt` against the trace). Jev was never run live, so its fallback risk remains untested (gap G2). |
| **I2** a floor silently stops applying | 0.05 | **0** (unobserved) | No tuning task touched `payments/` or `auth/`, so the path floors never had to fire. The new opening floor fired on all 74 calls where it applied. Floor tests: `tests/policy.test.ts`. |

**Brier score** over the three: ((0.35−0)² + (0.25−0)² + (0.05−0)²) / 3 = **0.0625**. Lower is better. Always answering 0.5 would score 0.25. The ranking was right (I1 riskiest, I2 safest), but I1 and I3 were set too high: the slice-5a usage test caught the mapping risk before any run, as the predictions said it would.

**What we did not predict.** The failures that actually hurt (F1 to F4 below) came from the providers' free tiers and from model behaviour, not from the three plugin incidents we scored. Our predictions looked only inside the plugin. That was the wrong boundary.

## 2. Failures seen

| # | What happened | Run (evidence) | Cause | Fixed? |
|---|---|---|---|---|
| **F1** | The cheap model (Gemini 2.5 Flash-Lite) answered the task in chat ("This sounds like a frustrating issue…") with no tool call; Pi ends the run when the model stops calling tools, so the router never got a second chance | smoke-best-1: copier, mx-bluesky, jsonargparse (1 call each, reward 0) | Model behaviour; the rules engine sent short, plain tasks to `cheap` | **Yes**, policy 1.3 `opening_floor`: `mid` until the first successful edit. smoke-best-2/3/4 on copier: 13, 25, 37 tool calls, 6 edits |
| **F2** | HTTP 429, Google free tier 15 requests/min per model; Pi stops on 429 | smoke-B-3 (16 calls in 40 s), smoke-best-2 (call 17) | Free-tier limit; no spacing | **Yes**, policy 1.4 `rate_limits_per_minute` (14/min); smoke-best-3 waited 37.5 s at call 17 instead of failing |
| **F3** | HTTP 429, Google free tier 250K input tokens/min per model (cached tokens count) | smoke-best-3 (call 27; ~30K-token prompts) | Every call resends the conversation; request spacing alone does not bound tokens | **Yes**, policy 1.5 `token_limits_per_minute` (230K). smoke-best-4: 38 calls, 17 waits, no 429, ended normally |
| **F4** | 7 tasks ran instead of 1, using 41 of ~50 daily OpenRouter calls | smoke-best-1 | Operator error: Harbor's `-n` is concurrency, `-l` is the task limit | **Yes**, commands use `-l`; SPEC §6.2 fixed |
| **F5** | Nemotron ran 41 calls on litellm and hit `max_turns=40` (aborted) | smoke-best-1/BerriAI__litellm-14715 | Task is hard ("race", "async" → `strong`); turn cap | No (cap is the same for A, B and Best) |
| **F6** | Gemini 503 "high demand" (5× in smoke-best-2) and 10 header timeouts (freezegun) | smoke-best-1, -2, -3 | Provider overload | Partly: Pi retries 503 on the same model (`no_switch.sticky_retry`); no provider failover yet (G1) |
| **F7** | The router never switched: 0 switches in 135 calls | all tuning runs | Step-down needs 6 clean calls in a row and must pay back; with the opening floor and frequent warning signals it never did | No. This is honest behaviour of the policy as written, but it means Best ≈ "mid with a cheap start rule" on these tasks (see CLAIMS C5) |
| **F8** | Harbor rejected `--ak engine=rules` ("Unknown option") | first Best launch | Harbor validates agent options before building the agent | **Yes**, `RoutedPiOptions` declares `engine` and `pin` |
| **F9** | Best's fix passed 6 of 7 target tests; reward 0 | smoke-best-4/copier | Model quality (`mid`) | No: a held-out-style miss, reported as a failure, not hidden |
| **F10** | Switch-cost estimate drifts from reported usage: smoke-best-4 call 31 estimated staying at $0.00098; reported usage gives $0.00149 for the input side (20,172 cached × $0.03/M + 2,934 uncached × $0.30/M) + $0.00007 output | `traces/tuning/smoke-best-4/*/router-trace-*.jsonl`, call 31 | Two known simplifications in `cost.ts`. (1) A warm call is priced as if the *whole* prefix were cached, but the tokens added since the last call (here 2,934) are always uncached, at 10× the price. (2) The prefix size is the larger of chars/4 of the serialized messages and the last reported usage. chars/4 over JSON over-counts (≈32.7K vs 23.1K reported). Errors (1) and (2) partly cancel. The **decision** was still right: switching to `cheap` would cost $0.0030 cold and save too little per call to pay back in the 1 call left (payback 3.1 calls) | No. Fix: price `new tokens since last call` at the input rate. Disclosed, not hidden |

## 3. Known gaps

| # | Gap | Effect on the results |
|---|---|---|
| **G1** | 429 retry and provider failover (the 413/429/503 table in SPEC §6.1) are not built. Spacing prevents most 429s; a daily-quota 429 still ends a task | A task ended by 429 is counted as failed and marked "fail (429)" by `scripts/results.py`, not as a model failure |
| **G2** | The Jev engine is built and unit-tested but never run live (needs TypeSafe credentials) | Best runs the `rules` engine. The policy file does not change between engines (R2), but no live comparison exists |
| **G3** | Sub-task routing (R4, the `delegate` tool) is not built | Routing is per call only |
| **G4** | The `/route` command and the live receipt (R7) are not built in the plugin. `scripts/results.py --write-receipts` builds `receipt.json` for each Best trial from its trace instead | The engineer sees the receipt after the task, not during it |
| **G5** | OpenRouter `:free` allows ~50 calls/day; one Nemotron task used 41 | Config A covers at most about one held-out task per day; ids not run are listed in RESULTS.md |
| **G6** | Cache lifetime and minimum prefix for Nemotron are guesses (300 s, 1,024 tokens) | Switch-cost estimates involving `strong` may be off; every trace records reported usage next to the estimate |
| **G7** | Effort changes are treated as cache-breaking from provider docs; not measured | No effort-only switches happened in tuning, so the question "is changing effort cheaper than changing model?" is unanswered |
