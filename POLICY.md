# Routing policy (v1.5)

This page explains, in plain words, how the router picks a model for each step of a coding task. The rules live in one file, [`plugin/policy.yaml`](plugin/policy.yaml). Each rule below shows the **rule id** that appears in the decision records and traces, so any decision can be traced back to a sentence on this page.

## The three tiers
| Tier | Model | Price (input / output, USD per 1M tokens) |
|---|---|---|
| cheap | `google/gemini-2.5-flash-lite` | 0.10 / 0.40 |
| mid | `google/gemini-3.5-flash-lite` | 0.30 / 2.50 |
| strong | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | 0.50 / 2.15 |

Two providers: `strong` runs on OpenRouter's free endpoint, `cheap` and `mid` on Google's Gemini free tier. These are reference prices; nothing is actually paid (see `SPEC.md` §3). A move between `strong` and another tier changes provider, so the cache and reasoning are lost.

## Who decides
1. An **engine** gives *advice*: a model, a reasoning effort and how confident it is.
2. The **policy** (this page) makes the decision. The advice can never override a rule below.

## The rules, in the order they are applied

| Rule id | Plain-language rule |
|---|---|
| `no_switch.off` | **Routing off.** With `/route off` or `ROUTER_OFF=1`, every call uses `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, the same single model as configuration A. |
| `no_switch.pinned` | **One fixed model (configs A and B).** With `--ak pin=<model>` (`ROUTER_PIN`), every call uses that model. The engine is not asked and nothing switches. Only the free-tier spacing below applies, so A and B are measured under the same limits as Best. |
| `direct.tier` | **Summaries.** When Pi summarises a long conversation (compaction), the summary is written by the `mid` model, or by `strong` if sensitive code is involved. |
| `direct.window_fit` | **Summaries must fit.** If that model cannot hold the conversation, the cheapest model that can hold it writes the summary instead, even if that is below a floor (the only exception to floors; with today's three models it cannot happen, since all hold 1M tokens). If no model can hold it, the cheapest model is used. |
| `no_switch.sticky_retry` | **Retries stay put.** A failed call is retried on the same model, unless the error says the conversation was too long or the provider was overloaded. |
| `engine.advice` | **The engine's advice** is the starting point, and on the first call of a task it is taken as given (raised to any floor). Advice naming a model that is not in the list above is ignored: the router keeps the current tier (`mid` on the first call). |
| `step_up.signals` | **Step up on trouble.** When warning signals add up to a score of 3 or more, from at least 2 different kinds (failed commands, failing tests, the same code edited again and again, no progress), the router moves up one tier. |
| `step_down.clean_calls` | **Step down when calm.** After 6 calls in a row with no warning signals, the router may move down one tier, never more at once. |
| `no_switch.not_clean` | **Not calm yet.** If the engine suggests a cheaper tier before those 6 clean calls, the router stays. |
| `ceiling.reached` | **Spending limit ($3 per task).** Once a task has spent $3, the router stops stepping up and moves to the cheapest tier allowed. The task is never stopped. |
| `floor.payments`, `floor.auth` | **Sensitive code gets the strong model.** As soon as the task touches `payments/` or `auth/`, or the task text names the folder with its slash (`payments/`, `auth/`; the plain word "payments" does not count), the strong model is used. Nothing (not the engine, not the task text, not the spending limit) can push below this floor; the one exception is a summary too long for the strong model (`direct.window_fit`). Floors are approved by Security. |
| `floor.opening` | **Start on the middle model.** Every task starts on at least the `mid` model and stays there until its first successful file edit. After that this floor lifts and the usual rules apply. Why: in tuning run `smoke-best-1` (2026-12-11) the cheap model answered 3 of 7 tasks with a chat reply and no tool use. Pi then ends the task, so the router never gets a chance to step up. A sensitive-code floor above it still wins. |
| `latency.reduce_effort` | **Too slow.** If the typical (median) call over the last 5 takes longer than 25 seconds, and no floor or step-up is active, the reasoning effort is lowered one level. On sensitive code (a floor) the effort is never lowered. |
| `stay.same_tier` | **Nothing to change.** The decision matches the current model and effort. |

### Warning signals
The router watches what happens in the task and keeps a score over the last 8 model calls:

| Signal | Counts when | Weight |
|---|---|---|
| Failed command | A shell command fails, for example a build error. **Not counted:** answers that only look like failures, such as a search that finds nothing (`grep`, `rg` exit 1), files that differ (`diff`, `git diff --exit-code`), a `test` that is false, or pytest finding no tests | 1 |
| Failing tests | A test run reports failures. It is counted as this signal only, not also as a failed command | 1.5 |
| Thrashing | The same file is edited 3 times within 6 calls | 1 |
| No progress | 8 calls pass with no successful edit and no drop in failing tests | 1 |

A score of 3 from at least 2 different signals triggers `step_up.signals`. Six calls with no signal at all allow `step_down.clean_calls`.

### When the router will not switch
Even when a rule above suggests a different model, the router stays where it is if:

| Rule id | Reason |
|---|---|
| `no_switch.cooldown` | Fewer than 4 calls have passed since the last switch. This stops flip-flopping. |
| `no_switch.window` | The new model cannot hold the conversation, so switching would force Pi to summarise it and lose detail. |
| `no_switch.low_confidence` | The engine is less than 60% confident. |
| `no_switch.payback` | Switching would cost more now (the new model has to read the whole conversation at full price) than it would save in the calls left. The router assumes a task makes about 30 calls (`expected_calls_per_task`) and counts the calls left from that. |

**A floor overrides all four.** When a switch is forced into a model that cannot hold the conversation, the record says so ("forced compaction").

## Free-tier spacing (not a routing rule)

All three models run on free keys. Google allows 15 requests per minute per model, OpenRouter's free models about 20. When a model gets over its limit, Pi stops the task (HTTP 429). So before each request the router checks how many requests that model has had in the last 60 seconds. At 14 (Google) or 18 (OpenRouter) it waits until the oldest one is a minute old. Google also caps the input tokens a model receives per minute (250,000, cached tokens included). Every call resends the whole conversation, so the router adds up the size of the last minute's requests and waits if the next one would take the total past 230,000. The request itself is not changed. The wait is written to the trace as `wait_ms`, and it counts in the time per task but not in the time per call. The limits are in `rate_limits_per_minute` and `token_limits_per_minute`.

## Why moving up costs more than moving down
The current model has the conversation "cached", so re-reading it is cheap, at 10% of the normal price. A new model must read everything at full price. On a 60,000-token conversation:
- Moving from strong to cheap costs $0.006 once and saves about $0.004 on every later call.
- Moving from cheap to strong costs $0.045 once and saves nothing per call.

So the router moves **down** for money, and **up** only for a reason: warning signals or a floor.

**Effort changes** also reset the cache, according to OpenAI's and Google's documentation. So the router never changes effort on its own, except through the latency rule. When it switches model, the new model may get a different effort too, because the cache is lost anyway.

## Changing this policy
- Edit `plugin/policy.yaml`, raise `version`, and replay past traces to see what would have changed before merging.
- Floors need Security approval.
- Thresholds marked as starting values in `policy.yaml` are set from tuning runs, never from held-out results.
