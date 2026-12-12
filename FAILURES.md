# Failures

Every failure seen while building and running the plugin, matched to [PREDICTIONS.md](PREDICTIONS.md). Evidence is under [`traces/tuning/`](traces/tuning/): the router trace, Harbor's `result.json` and the verifier's last lines for each tuning trial. Held-out failures (F11–F13) come from `runs/heldout/` and `traces/heldout/`.

## 1. Scoring the predictions

The predictions were frozen at the interim (2026-12-09). Outcome = 1 if **our plugin** caused the incident in any tuning or held-out run. Held-out re-check: 71 of 71 Best calls answered by the routed model (I3), cached tokens read on every call (I1; 6 `no_cache_hit` warnings, all Google best-effort caching), no floor path touched (I2).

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

| **F11** | Held-out: B made one chat reply and no tool call on all 3 tasks (reward 0, 1 call each) | `runs/heldout/B/` | Same as F1: Gemini 2.5 Flash-Lite does not act as an agent in Pi | Not fixable in a pinned baseline; Best's opening floor avoids it (C6) |
| **F12** | Held-out: Best's only switch lost money. On moto, call 22, it stepped down to `cheap` because the payback (2.3 calls) was below the 9 calls expected to remain. The task ended on that call, so no later call repaid the extra ≈$0.002 | `traces/heldout/getmoto__moto-9727.jsonl` | `expected_calls_per_task: 30` is a fixed guess; moto ended at 22 | No. Fix: estimate remaining calls from the session (e.g., stop stepping down once the model has started reporting) |
| **F13** | Held-out: every A task and Best on graphistry used all 40 turns (41 calls, `aborted`) | `runs/heldout/A/`, `runs/heldout/Best/graphistry*` | Turn cap, the same for all configs | No; A's moto pass came at the cap |

## Failures against the predictions

| Failure | Matching prediction | Why it was or wasn't predicted |
|---|---|---|
| F1, F11 cheap model chats and quits | none | Out of the predictions' scope: they covered faults *the plugin* causes (usage mapping, engine identity, floors), and this is model behaviour. It became a plugin decision once we saw it: the opening floor |
| F2, F3 free-tier 429s | none | Out of scope: provider limits, not plugin logic. The free-tier pool was chosen on 2026-12-10/11, after the predictions were frozen (2026-12-09), when the pool was still paid |
| F5, F13 turn limit | none | Harness setting, the same for every config |
| F6 provider overload (503, timeouts) | none | Provider behaviour; Pi retries it |
| F7, F12 rare switches; the one switch lost money | closest: I1 (wrong cost figures) | Not the same fault: I1 was about *reading* usage wrongly, which did not happen. F12 is an *assumption* in the estimate (30 calls per task). We did not predict errors in the cost model's assumptions, and should have |
| F10 estimate drift | closest: I1 | As above: usage is read correctly; the estimate's simplifications cause the drift |
| F4, F8 operator and adapter errors | none | Harness setup, outside the plugin |

## 3. Known gaps

Moved to [KNOWN_GAPS.md](KNOWN_GAPS.md).
